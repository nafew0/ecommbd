import {
    combineRisk,
    type Courier,
    COURIERS,
    courierPhone,
    type RiskAssessment,
    successRate,
    sumHistories,
} from '@ecommbd/shared';
import { Inject, Injectable } from '@nestjs/common';
import {
    CacheService,
    type ID,
    Logger,
    Order,
    OrderService,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { createHmac } from 'node:crypto';
import { RiskService } from '../fraud-guard';
import { COURIERS_OPTIONS, loggerCtx, SCORE_CACHE_PREFIX } from './constants';
import { CourierClients } from './courier-clients.service';
import { CourierSettingsService } from './courier-settings.service';
import { FRAUD_CHECK_DRIVERS } from './drivers/fraud-check';
import type { CustomerHistory } from './drivers/types';
import type { CouriersPluginOptions } from './types';

const HOUR = 60 * 60_000;
/** A courier's answer about a phone is kept for 24 hours. */
const KEEP_MS = 24 * HOUR;
/** A failure (an error, a timeout, "too many requests") is asked again after 10 minutes. */
const KEEP_FAILURE_MS = 10 * 60_000;

/** What one courier says about the phone. `pending`: still asking (look again in a moment). */
export interface CourierScoreRow {
    courier: Courier;
    status: 'ok' | 'notFound' | 'rateLimited' | 'error' | 'pending';
    total: number;
    delivered: number;
    cancelled: number;
    /** Delivered out of all, in percent; null without parcels. */
    rate: number | null;
    fetchedAt: Date | null;
}

export interface CourierScore {
    /** This phone's orders in this store. */
    own: { total: number; delivered: number; returned: number; cancelled: number; rate: number | null };
    couriers: CourierScoreRow[];
    /** The store's finished parcels and the couriers' together. */
    total: number;
    delivered: number;
    rate: number | null;
    /** A courier is still being asked. */
    pending: boolean;
    /** The own-store risk score with courier history on top; null for orders placed before phase 11. */
    risk: RiskAssessment | null;
}

interface Cached {
    history: CustomerHistory;
    at: number;
}

/**
 * The courier score card (roadmap phase 25): for an order's phone, its orders and delivery rate in
 * this store, and what each courier with a lookup turned on says about it (parcels, delivered,
 * cancelled or returned).
 *
 * A courier's answer is cached for 24 hours (failures for 10 minutes) under a keyed hash of the
 * phone: the number itself is never in a cache key or a log line. A lookup runs in the background:
 * the caller waits a short moment for it and otherwise gets `pending`, so the order page never waits
 * on a courier, and a courier that fails, times out or limits us only shows as "couldn't check".
 * Staff only (`ReadRisk`, checked by the resolver): never part of the Shop API.
 */
@Injectable()
export class CourierScoreService {
    /** Lookups under way, by cache key: several requests for one phone share one call. */
    private readonly asking = new Map<string, Promise<Cached>>();

    constructor(
        @Inject(COURIERS_OPTIONS) private options: CouriersPluginOptions,
        private connection: TransactionalConnection,
        private cache: CacheService,
        private settings: CourierSettingsService,
        private clients: CourierClients,
        private orders: OrderService,
        private risk: RiskService,
    ) {}

    /** `waitMs`: how long to wait for couriers that aren't cached yet (0: don't wait at all). */
    async forOrder(ctx: RequestContext, orderId: ID, waitMs?: number): Promise<CourierScore | null> {
        const order = await this.orders.findOne(ctx, orderId);
        if (!order) return null;
        const own = await this.ownHistory(ctx, order);
        const phone = order.shippingAddress?.phoneNumber || order.customer?.phoneNumber || '';
        const couriers = phone
            ? await this.courierRows(ctx, courierPhone(phone), waitMs ?? this.options.scoreWaitMs ?? 1500)
            : [];
        const known = couriers.filter(row => row.status === 'ok');
        const fromCouriers = known.length ? sumHistories(known) : null;
        const all = sumHistories([
            { total: own.delivered + own.returned, delivered: own.delivered },
            ...(fromCouriers ? [fromCouriers] : []),
        ]);
        const stored = this.risk.stored(order);
        return {
            own,
            couriers,
            total: all.total,
            delivered: all.delivered,
            rate: successRate(all),
            pending: couriers.some(row => row.status === 'pending'),
            // Phase 46's network score joins here (combineRisk's third argument).
            risk: stored ? combineRisk(stored, fromCouriers) : null,
        };
    }

    /**
     * This phone's placed orders here (customers are keyed by phone), not counting the order itself:
     * how many, delivered, returned and cancelled. The rate is delivered out of those that reached an
     * end with the customer (delivered or returned).
     */
    private async ownHistory(ctx: RequestContext, order: Order): Promise<CourierScore['own']> {
        const none = { total: 0, delivered: 0, returned: 0, cancelled: 0 };
        const customerId = order.customerId ?? order.customer?.id;
        const [row] = customerId
            ? ((await this.connection.getRepository(ctx, Order).query(
                  `SELECT COUNT(*)::int AS total,
                          COUNT(*) FILTER (WHERE o."state" = 'Delivered')::int AS delivered,
                          COUNT(*) FILTER (WHERE o."state" = 'Returned')::int AS returned,
                          COUNT(*) FILTER (WHERE o."state" = 'Cancelled')::int AS cancelled
                   FROM "order" o
                   WHERE o."customerId" = $1 AND o."id" <> $2 AND o."orderPlacedAt" IS NOT NULL`,
                  [customerId, order.id],
              )) as Array<typeof none>)
            : [];
        const counts = { ...none, ...row };
        return {
            ...counts,
            rate: successRate({ total: counts.delivered + counts.returned, delivered: counts.delivered }),
        };
    }

    private async courierRows(
        ctx: RequestContext,
        phone: string,
        waitMs: number,
    ): Promise<CourierScoreRow[]> {
        const settings = await this.settings.get(ctx);
        const rows = await Promise.all(
            COURIERS.filter(courier => settings.fraudCheck[courier] && settings[courier].enabled).map(
                async (courier): Promise<CourierScoreRow | null> => {
                    const handle = await this.clients.handle(ctx, courier);
                    if (!handle) return null;
                    const key = this.key(courier, handle.mode, phone);
                    let answer = (await this.cache.get<Cached>(key)) ?? null;
                    if (!answer) {
                        const asking =
                            this.asking.get(key) ??
                            this.ask(key, courier, () =>
                                FRAUD_CHECK_DRIVERS[courier](
                                    { ...handle.call, http: this.clients.scoreHttp },
                                    phone,
                                ),
                            );
                        answer = waitMs > 0 ? await Promise.race([asking, after(waitMs)]) : null;
                    }
                    return row(courier, answer);
                },
            ),
        );
        return rows.filter((item): item is CourierScoreRow => !!item);
    }

    /** Starts a lookup in the background and caches its answer; never rejects. */
    private ask(key: string, courier: Courier, lookup: () => Promise<CustomerHistory>): Promise<Cached> {
        const asking = lookup()
            .catch((): CustomerHistory => ({ status: 'error' }))
            .then(async history => {
                const answer: Cached = { history, at: Date.now() };
                const failed = history.status === 'error' || history.status === 'rateLimited';
                if (failed) Logger.warn(`${courier} customer history lookup: ${history.status}`, loggerCtx);
                await this.cache
                    .set(key, answer, { ttl: failed ? KEEP_FAILURE_MS : KEEP_MS })
                    .catch(error => Logger.warn(`Courier score cache: ${String(error)}`, loggerCtx));
                return answer;
            })
            .finally(() => this.asking.delete(key));
        this.asking.set(key, asking);
        return asking;
    }

    /** Never the phone itself: a hash keyed with the store's secret (or a fixed word without one). */
    private key(courier: Courier, mode: string, phone: string): string {
        const hash = createHmac('sha256', this.options.keyring || 'ecommbd-courier-score')
            .update(phone)
            .digest('hex')
            .slice(0, 40);
        return `${SCORE_CACHE_PREFIX}:${courier}:${mode}:${hash}`;
    }
}

const after = (ms: number) => new Promise<null>(resolve => setTimeout(() => resolve(null), ms));

function row(courier: Courier, answer: Cached | null): CourierScoreRow {
    const known = answer?.history.status === 'ok' ? answer.history : null;
    return {
        courier,
        status: answer?.history.status ?? 'pending',
        total: known?.total ?? 0,
        delivered: known?.delivered ?? 0,
        cancelled: known?.cancelled ?? 0,
        rate: known ? successRate(known) : null,
        fetchedAt: answer ? new Date(answer.at) : null,
    };
}
