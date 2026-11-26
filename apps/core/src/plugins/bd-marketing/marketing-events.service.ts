import {
    gaClientIdFromHash,
    isMarketingPlatform,
    MARKETING_PLATFORMS,
    type MarketingPlatform,
    marketingTarget,
    parseGaClientId,
    parseGaSessionId,
    purchaseEventId,
    type PurchaseTrigger,
    sha256,
    tiktokEventName,
    tiktokProperties,
    tiktokUserData,
    TTCLID_PATTERN,
    TTP_PATTERN,
} from '@ecommbd/shared';
import { Inject, Injectable } from '@nestjs/common';
import { type ID, Logger, Order, RequestContext, TransactionalConnection } from '@vendure/core';
import { randomBytes } from 'node:crypto';
import { In, LessThan, LessThanOrEqual, Not, type Repository } from 'typeorm';
import {
    type CheckedBrowserEvent,
    type CheckoutBrowserInput,
    MetaService,
    type PurchaseFacts,
    type TrackingSink,
} from '../meta-capi';
import { loggerCtx, MARKETING_OPTIONS, MAX_AGE_MS, SEND_LIMITS } from './constants';
import { BdMarketingEvent, type MarketingPayload } from './entities';
import { MarketingSettingsService } from './marketing-settings.service';
import { type Ga4ValidationMessage, PLATFORM_BATCH, PlatformClients } from './platform-clients';
import type { BdMarketingPluginOptions } from './types';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_ATTEMPTS = 8;
const UNIQUE_VIOLATION = '23505';

/**
 * Our own reasons in an event's `error` (a platform's messages are stored as it wrote them). The
 * admin shows them in Bangla or English.
 */
export const MARKETING_EVENT_ERRORS = {
    /** Older than the platform takes (GA4: 72 hours; TikTok: our 7 days). */
    tooOld: 'tooOld',
    /** Dropped from a large backlog of browser events. */
    backlog: 'backlog',
} as const;

export interface MarketingTestResult {
    ok: boolean;
    /** noSecret, noTestCode (TikTok's test event needs one), off (no ID saved) or refused. */
    code: string | null;
    /** The platform's own message. */
    message: string | null;
    /** GA4: what its validation endpoint said (empty when the event is well formed). */
    validationMessages: Ga4ValidationMessage[];
}

type NewEvent = Pick<
    BdMarketingEvent,
    'eventName' | 'eventId' | 'source' | 'orderId' | 'eventTime' | 'payload' | 'clientIp' | 'userAgent'
>;

/** What one batch did: how many went, and whether to stop sending to this platform in this run. */
interface BatchOutcome {
    sent: number;
    stop: boolean;
}

/**
 * TikTok's Events API and GA4's Measurement Protocol (roadmap phase 31), built like Meta's
 * Conversions API (phase 20). Every event is a `bd_marketing_event` row (the outbox); a task sends
 * them every minute, Purchase first, with the platform's answer kept. Busy answers are retried with
 * backoff; a refused token or Pixel holds that platform (with a warning for the merchant) until a
 * new token is saved.
 *
 * - TikTok gets the storefront's four browser events (from Meta's `/bd-events` intake, checked and
 *   rate-limited once there) and Purchase, each with the event ID the browser Pixel uses, so TikTok
 *   keeps one of each.
 * - GA4 gets only `purchase`, once per order. The browser's gtag never sends a purchase, so nothing
 *   is counted twice.
 *
 * Purchase follows Meta's trigger, value and manual-order settings, whether or not Meta is on.
 */
@Injectable()
export class MarketingEventsService implements TrackingSink {
    constructor(
        @Inject(MARKETING_OPTIONS) private options: BdMarketingPluginOptions,
        private connection: TransactionalConnection,
        private settings: MarketingSettingsService,
        private meta: MetaService,
        private clients: PlatformClients,
    ) {}

    private get publicUrl(): string {
        return (this.options.publicUrl ?? '').replace(/\/$/, '');
    }

    // ── From the storefront (through Meta's intake) ──────────────────────────────────────────

    /** TikTok is on, has a Pixel code and a token: its browser events are worth queueing. */
    async wantsBrowserEvents(ctx: RequestContext): Promise<boolean> {
        const { tiktok } = await this.settings.get(ctx);
        return (
            tiktok.enabled &&
            !!tiktok.pixelCode &&
            (await this.settings.secretSaved(ctx, 'tiktok', tiktok.pixelCode))
        );
    }

    /** One checked browser event, queued for TikTok with the same event ID the browser Pixel uses. */
    async browserEvent(ctx: RequestContext, event: CheckedBrowserEvent): Promise<void> {
        const settings = await this.settings.get(ctx);
        const user: Record<string, unknown> = {};
        if (event.ttp) user.ttp = event.ttp;
        if (event.ttclid) user.ttclid = event.ttclid;
        await this.queue(ctx, 'tiktok', settings.tiktok.pixelCode, {
            eventName: event.event,
            eventId: event.eventId,
            source: 'browser',
            orderId: null,
            eventTime: event.time,
            payload: {
                event: tiktokEventName(event.event),
                event_id: event.eventId,
                user,
                page: { url: event.url },
                properties: tiktokProperties(event.data),
            },
            clientIp: event.ip,
            userAgent: event.userAgent,
        });
    }

    /**
     * Saved on the order at checkout, from the same call as Meta's cookies (`setBdMetaBrowser`):
     * TikTok's cookie and click ID, and GA's client and session IDs (given as they are, or as the
     * whole `_ga` and `_ga_<id>` cookies). Anything that doesn't look right is not kept.
     */
    async checkoutContext(ctx: RequestContext, order: Order, input: CheckoutBrowserInput): Promise<void> {
        await this.connection.getRepository(ctx, Order).update(order.id, {
            customFields: {
                tiktokTtp: input.ttp && TTP_PATTERN.test(input.ttp) ? input.ttp : null,
                tiktokTtclid: input.ttclid && TTCLID_PATTERN.test(input.ttclid) ? input.ttclid : null,
                gaClientId: parseGaClientId(input.gaClientId),
                gaSessionId: parseGaSessionId(input.gaSessionId),
            },
        });
    }

    // ── Purchase ─────────────────────────────────────────────────────────────────────────────

    /**
     * Purchase when the order reaches the store's trigger: one event per order for each platform
     * that is on. Returns how many were queued (a repeated trigger queues none: the outbox is unique).
     */
    async purchase(ctx: RequestContext, orderId: ID, trigger: PurchaseTrigger): Promise<number> {
        const settings = await this.settings.get(ctx);
        const tiktokOn = settings.tiktok.enabled && !!settings.tiktok.pixelCode;
        const ga4On = settings.ga4.enabled && !!settings.ga4.measurementId;
        if (!tiktokOn && !ga4On) return 0;
        const facts = await this.meta.purchaseFacts(ctx, orderId, trigger);
        if (!facts) return 0;
        let queued = 0;
        if (tiktokOn)
            queued += await this.queue(ctx, 'tiktok', settings.tiktok.pixelCode, this.tiktokPurchase(facts));
        if (ga4On)
            queued += await this.queue(ctx, 'ga4', settings.ga4.measurementId, this.ga4Purchase(facts));
        return queued;
    }

    private tiktokPurchase(facts: PurchaseFacts): NewEvent {
        const { order } = facts;
        const fields = order.customFields as Record<string, unknown>;
        const user: Record<string, unknown> = tiktokUserData(facts.customer);
        if (fields.tiktokTtp) user.ttp = fields.tiktokTtp;
        if (fields.tiktokTtclid) user.ttclid = fields.tiktokTtclid;
        return {
            eventName: 'Purchase',
            eventId: purchaseEventId(order.code),
            source: 'server',
            orderId: order.id,
            eventTime: new Date(),
            payload: {
                event: tiktokEventName('Purchase'),
                event_id: purchaseEventId(order.code),
                user,
                // TikTok wants a page for every web event: the thank-you page for a storefront
                // order, the store's home for one staff typed in.
                page: { url: `${this.publicUrl}${facts.source === 'web' ? '/checkout/thank-you/' : '/'}` },
                properties: {
                    currency: 'BDT',
                    value: facts.value,
                    content_type: 'product',
                    contents: facts.items.map(item => ({
                        content_id: item.id,
                        content_type: 'product',
                        content_name: item.name.slice(0, 200),
                        quantity: item.quantity,
                        price: item.price,
                    })),
                    num_items: facts.items.reduce((sum, item) => sum + item.quantity, 0),
                    order_id: facts.orderNumber,
                },
            },
            clientIp: facts.clientIp,
            userAgent: facts.userAgent,
        };
    }

    private ga4Purchase(facts: PurchaseFacts): NewEvent {
        const { order } = facts;
        const fields = order.customFields as Record<string, unknown>;
        const sessionId = fields.gaSessionId as string | null | undefined;
        return {
            eventName: 'Purchase',
            eventId: purchaseEventId(order.code),
            source: 'server',
            orderId: order.id,
            eventTime: new Date(),
            payload: this.ga4Payload({
                // The shopper's own GA client; without the cookie, one made from the order (always
                // the same for that order, so a resend is the same purchase).
                clientId:
                    (fields.gaClientId as string | null | undefined) ??
                    gaClientIdFromHash(sha256(`ga-client:${order.code}`)),
                sessionId: sessionId ?? null,
                transactionId: facts.orderNumber,
                value: facts.value,
                shipping: facts.shipping,
                items: facts.items,
            }),
            // GA4 gets neither the shopper's IP nor browser.
            clientIp: null,
            userAgent: null,
        };
    }

    /** A Measurement Protocol body with one `purchase` (Google's limits: 100 characters a value, 200 items). */
    private ga4Payload(purchase: {
        clientId: string;
        sessionId: string | null;
        transactionId: string;
        value: number;
        shipping: number;
        items: PurchaseFacts['items'];
    }): MarketingPayload {
        return {
            client_id: purchase.clientId,
            events: [
                {
                    name: 'purchase',
                    params: {
                        transaction_id: purchase.transactionId,
                        currency: 'BDT',
                        value: purchase.value,
                        shipping: purchase.shipping,
                        items: purchase.items.slice(0, 200).map(item => ({
                            item_id: item.id,
                            item_name: item.name.slice(0, 100),
                            price: item.price,
                            quantity: item.quantity,
                        })),
                        // With the session's ID, Google joins the purchase to the shopper's visit
                        // (within 24 hours of its start); it asks for an engagement time with it.
                        ...(purchase.sessionId ? { session_id: purchase.sessionId } : {}),
                        engagement_time_msec: 1,
                    },
                },
            ],
        };
    }

    /** Writes one event to the outbox. Returns 0 when it is already there (sent once). */
    private async queue(
        ctx: RequestContext,
        platform: MarketingPlatform,
        target: string,
        event: NewEvent,
    ): Promise<number> {
        try {
            await this.connection.getRepository(ctx, BdMarketingEvent).insert(
                new BdMarketingEvent({
                    ...event,
                    platform,
                    target,
                    status: 'queued',
                    attempts: 0,
                    nextAttemptAt: new Date(),
                }),
            );
            return 1;
        } catch (error) {
            // The same event again (a retried beacon, a repeated trigger, a reloaded checkout).
            if ((error as { code?: string }).code !== UNIQUE_VIOLATION) throw error;
            return 0;
        }
    }

    // ── Sending ──────────────────────────────────────────────────────────────────────────────

    /**
     * The sending task (every minute): each platform's due events, Purchase first. Bounded
     * (`SEND_LIMITS`), and every event it takes is leased first, so an overlapping run never sends
     * or updates the same event. Held platforms are skipped. Returns how many were sent.
     */
    async send(): Promise<number> {
        const started = Date.now();
        const ctx = await this.meta.background();
        const repository = this.connection.getRepository(ctx, BdMarketingEvent);
        for (const platform of MARKETING_PLATFORMS) {
            // Too old for the platform: recorded as skipped.
            const skipped = await repository.update(
                {
                    platform,
                    status: 'queued',
                    eventTime: LessThan(new Date(Date.now() - MAX_AGE_MS[platform])),
                },
                { status: 'skipped', error: MARKETING_EVENT_ERRORS.tooOld, clientIp: null, userAgent: null },
            );
            if (skipped.affected)
                Logger.warn(`Skipped ${skipped.affected} ${platform} events: too old to send`, loggerCtx);
        }
        const settings = await this.settings.get(ctx);
        const held = new Set((await this.settings.holds(ctx)).map(hold => hold.platform));
        let sent = 0;
        for (const platform of MARKETING_PLATFORMS) {
            // Only the ID in the settings now: events of an ID since replaced wait until they are too old.
            const target = marketingTarget(settings, platform);
            if (!target) continue;
            await this.pruneBacklog(repository, platform, target);
            // Held until a new token is saved: nothing goes, new events wait with the rest.
            if (held.has(platform)) continue;
            const secret = await this.settings.secret(ctx, platform, target);
            if (!secret) continue;
            const testCode = platform === 'tiktok' ? settings.tiktok.testEventCode : '';
            const budget = { requests: SEND_LIMITS.requests };
            for (let batch = 0; batch < SEND_LIMITS.batches[platform]; batch++) {
                if (Date.now() - started > SEND_LIMITS.runBudgetMs) return sent;
                const due = await this.claim(repository, platform, target);
                if (!due.length) break;
                const outcome = await this.sendBatch(ctx, platform, target, secret, due, testCode, budget);
                sent += outcome.sent;
                if (outcome.stop || due.length < PLATFORM_BATCH[platform]) break;
            }
        }
        return sent;
    }

    /**
     * Takes the next batch of a platform's due events: server events (Purchase) before browser
     * events, then oldest first. Each is leased in the same statement that checks it's still queued
     * and due, so two runs never take the same event.
     */
    private async claim(
        repository: Repository<BdMarketingEvent>,
        platform: MarketingPlatform,
        target: string,
    ): Promise<BdMarketingEvent[]> {
        const now = new Date();
        const candidates = await repository
            .createQueryBuilder('event')
            .select('event.id', 'id')
            .where('event.platform = :platform', { platform })
            .andWhere('event.target = :target', { target })
            .andWhere('event.status = :status', { status: 'queued' })
            .andWhere('event.nextAttemptAt <= :now', { now })
            .orderBy(`CASE WHEN event.source = 'server' THEN 0 ELSE 1 END`, 'ASC')
            .addOrderBy('event.id', 'ASC')
            .limit(PLATFORM_BATCH[platform])
            .getRawMany<{ id: number }>();
        if (!candidates.length) return [];
        const leased = await repository
            .createQueryBuilder()
            .update(BdMarketingEvent)
            .set({ nextAttemptAt: new Date(now.getTime() + SEND_LIMITS.leaseMs) })
            .where({
                id: In(candidates.map(row => row.id)),
                status: 'queued',
                nextAttemptAt: LessThanOrEqual(now),
            })
            .returning(['id'])
            .execute();
        const ids = (leased.raw as Array<{ id: number }>).map(row => row.id);
        if (!ids.length) return [];
        const rank = (event: BdMarketingEvent) => (event.source === 'server' ? 0 : 1);
        return (await repository.find({ where: { id: In(ids) } })).sort(
            (a, b) => rank(a) - rank(b) || Number(a.id) - Number(b.id),
        );
    }

    /**
     * A large backlog of browser events (the platform down for hours, or a flood) mustn't grow
     * without end: the newest `browserBacklog` are kept and older ones skipped. Never a Purchase.
     */
    private async pruneBacklog(
        repository: Repository<BdMarketingEvent>,
        platform: MarketingPlatform,
        target: string,
    ) {
        const [edge] = await repository
            .createQueryBuilder('event')
            .select('event.id', 'id')
            .where('event.platform = :platform', { platform })
            .andWhere('event.target = :target', { target })
            .andWhere('event.status = :status', { status: 'queued' })
            .andWhere('event.source = :source', { source: 'browser' })
            .orderBy('event.id', 'DESC')
            .offset(SEND_LIMITS.browserBacklog)
            .limit(1)
            .getRawMany<{ id: number }>();
        if (!edge) return;
        const skipped = await repository.update(
            { platform, target, status: 'queued', source: 'browser', id: LessThanOrEqual(edge.id) },
            { status: 'skipped', error: MARKETING_EVENT_ERRORS.backlog, clientIp: null, userAgent: null },
        );
        Logger.warn(
            `Skipped ${skipped.affected ?? 0} old ${platform} browser events: too many waiting`,
            loggerCtx,
        );
    }

    /** Puts leased events back: due after `delayMs` (now by default), still queued. */
    private async unlease(repository: Repository<BdMarketingEvent>, events: BdMarketingEvent[], delayMs = 0) {
        if (!events.length) return;
        await repository.update(
            { id: In(events.map(event => event.id)), status: 'queued' },
            { nextAttemptAt: new Date(Date.now() + delayMs) },
        );
    }

    private async sendBatch(
        ctx: RequestContext,
        platform: MarketingPlatform,
        target: string,
        secret: string,
        events: BdMarketingEvent[],
        testCode: string,
        budget: { requests: number },
    ): Promise<BatchOutcome> {
        const repository = this.connection.getRepository(ctx, BdMarketingEvent);
        budget.requests -= 1;
        const result = await this.clients.post(platform, target, secret, events, testCode);
        if (result.ok) {
            const response: MarketingPayload = { ...result.body, batch_size: events.length };
            await repository.update(
                { id: In(events.map(event => event.id)), status: 'queued' },
                {
                    status: 'sent',
                    sentAt: new Date(),
                    response,
                    error: null,
                    clientIp: null,
                    userAgent: null,
                },
            );
            return { sent: events.length, stop: false };
        }
        if (result.kind === 'token' || result.kind === 'pixel') {
            // A refused token or Pixel: hold all of this platform's events (these too, untouched) and
            // warn the merchant. Saving a new token, or a test event that works, releases them.
            await this.settings.hold(ctx, {
                platform,
                target,
                kind: result.kind,
                message: result.message,
                at: new Date().toISOString(),
            });
            Logger.error(`${platform} refused its ${result.kind}: ${result.message}`, loggerCtx);
            await this.unlease(repository, events);
            return { sent: 0, stop: true };
        }
        if (result.kind === 'invalid' && events.length > 1) {
            // The whole batch is refused for one bad event: split it in halves to find it. Out of
            // requests: the rest waits for the next run.
            if (budget.requests < 2) {
                await this.unlease(repository, events, MINUTE);
                return { sent: 0, stop: true };
            }
            const middle = Math.ceil(events.length / 2);
            const first = await this.sendBatch(
                ctx,
                platform,
                target,
                secret,
                events.slice(0, middle),
                testCode,
                budget,
            );
            if (first.stop) {
                await this.unlease(repository, events.slice(middle), MINUTE);
                return first;
            }
            const second = await this.sendBatch(
                ctx,
                platform,
                target,
                secret,
                events.slice(middle),
                testCode,
                budget,
            );
            return { sent: first.sent + second.sent, stop: second.stop };
        }
        for (const event of events) {
            const attempts = event.attempts + 1;
            const give = result.kind === 'invalid' || attempts >= MAX_ATTEMPTS;
            await repository.update(
                { id: event.id, status: 'queued' },
                {
                    attempts,
                    error: result.message.slice(0, 500),
                    status: give ? 'failed' : 'queued',
                    // Backoff with jitter: 1, 2, 4… minutes, at most an hour.
                    nextAttemptAt: give
                        ? null
                        : new Date(
                              Date.now() +
                                  Math.min(60, 2 ** (attempts - 1)) * MINUTE * (0.8 + Math.random() * 0.4),
                          ),
                    ...(give ? { clientIp: null, userAgent: null } : {}),
                },
            );
        }
        // The platform is busy: leave it alone until the next run.
        return { sent: 0, stop: result.kind === 'retry' };
    }

    // ── Test events ──────────────────────────────────────────────────────────────────────────

    /**
     * "Send test event".
     * - TikTok: a ViewContent straight to TikTok, only with a test event code (so it shows in Test
     *   Events and never counts as a real visit). If it works for a held Pixel, the hold ends.
     * - GA4: a sample purchase to Google's validation endpoint, which checks it and records nothing;
     *   its messages come back. Google has no way to check the API secret itself.
     * `code` is ours, for the admin's bilingual text; `message` is the platform's own.
     */
    async sendTest(ctx: RequestContext, platformName: string): Promise<MarketingTestResult> {
        const result = (
            ok: boolean,
            code: string | null,
            message: string | null = null,
            validationMessages: Ga4ValidationMessage[] = [],
        ): MarketingTestResult => ({ ok, code, message, validationMessages });
        if (!isMarketingPlatform(platformName)) return result(false, 'off');
        const platform = platformName;
        const settings = await this.settings.get(ctx);
        const target = marketingTarget(settings, platform);
        if (!target) return result(false, 'off');
        const secret = await this.settings.secret(ctx, platform, target);
        if (!secret) return result(false, 'noSecret');
        if (platform === 'tiktok' && !settings.tiktok.testEventCode) return result(false, 'noTestCode');
        const eventId = `test-${randomBytes(8).toString('hex')}`;
        const payload: MarketingPayload =
            platform === 'tiktok'
                ? {
                      event: tiktokEventName('ViewContent'),
                      event_id: eventId,
                      user: {},
                      page: { url: `${this.publicUrl}/` },
                      properties: {},
                  }
                : this.ga4Payload({
                      clientId: gaClientIdFromHash(sha256(eventId)),
                      sessionId: null,
                      transactionId: eventId,
                      value: 100,
                      shipping: 0,
                      items: [{ id: 'test', name: 'Test product', quantity: 1, price: 100 }],
                  });
        const repository = this.connection.getRepository(ctx, BdMarketingEvent);
        const saved = await repository.save(
            new BdMarketingEvent({
                platform,
                target,
                eventName: platform === 'tiktok' ? 'ViewContent' : 'Purchase',
                eventId,
                source: 'test',
                orderId: null,
                status: 'queued',
                eventTime: new Date(),
                payload,
                clientIp: null,
                userAgent: platform === 'tiktok' ? 'EcommBD test event' : null,
                attempts: 0,
                // Never due for the sending task: this event is sent right here.
                nextAttemptAt: null,
            }),
        );
        const finish = async (ok: boolean, response: MarketingPayload | null, error: string | null) =>
            repository.update(saved.id, {
                status: ok ? 'sent' : 'failed',
                sentAt: ok ? new Date() : null,
                response,
                error,
                userAgent: null,
            });
        if (platform === 'ga4') {
            const checked = await this.clients.ga4Validate(target, secret, saved);
            if (!checked.ok) {
                await finish(false, null, checked.message);
                return result(false, 'refused', checked.message);
            }
            const valid = checked.messages.length === 0;
            await finish(
                valid,
                { validationMessages: checked.messages },
                valid ? null : (checked.messages[0]?.description ?? 'invalid').slice(0, 500),
            );
            return result(valid, valid ? null : 'refused', null, checked.messages);
        }
        const posted = await this.clients.post(
            platform,
            target,
            secret,
            [saved],
            settings.tiktok.testEventCode,
        );
        await finish(
            posted.ok,
            posted.ok ? { ...posted.body, batch_size: 1 } : null,
            posted.ok ? null : posted.message,
        );
        if (!posted.ok) return result(false, 'refused', posted.message);
        await this.settings.release(ctx, platform);
        return result(true, null, String(posted.body.message ?? ''));
    }

    // ── Staff and housekeeping ───────────────────────────────────────────────────────────────

    /**
     * The event log, newest first, a page at a time: by platform, event, status and order (its
     * code or number). Browser events stay 7 days and Purchases 90 (`retention`).
     */
    async events(
        ctx: RequestContext,
        filter: {
            platform?: string | null;
            eventName?: string | null;
            status?: string | null;
            order?: string | null;
            skip?: number | null;
            take?: number | null;
        },
    ) {
        let orderId: ID | undefined;
        const order = filter.order?.trim();
        if (order) {
            const found = await this.connection
                .getRepository(ctx, Order)
                .createQueryBuilder('order')
                .select('order.id', 'id')
                .where('order.code = :order', { order })
                .orWhere('order.customFieldsOrdernumber = :order', { order })
                .limit(1)
                .getRawOne<{ id: ID }>();
            if (!found) return { items: [], totalItems: 0 };
            orderId = found.id;
        }
        const [items, totalItems] = await this.connection.getRepository(ctx, BdMarketingEvent).findAndCount({
            where: {
                ...(filter.platform ? { platform: filter.platform as MarketingPlatform } : {}),
                ...(filter.eventName ? { eventName: filter.eventName } : {}),
                ...(filter.status ? { status: filter.status as BdMarketingEvent['status'] } : {}),
                ...(orderId !== undefined ? { orderId } : {}),
            },
            order: { id: 'DESC' },
            skip: Math.max(0, filter.skip ?? 0),
            take: Math.min(100, Math.max(1, filter.take ?? 50)),
        });
        return { items, totalItems };
    }

    /**
     * Retention (daily), as Meta's: browser and test events are kept 7 days and Purchases 90 for
     * the log. (The shopper's IP and browser on orders are cleared by Meta's own task, phase 20.)
     */
    async retention(): Promise<number> {
        const ctx = await this.meta.background();
        const repository = this.connection.getRepository(ctx, BdMarketingEvent);
        const browser = await repository.delete({
            source: Not('server'),
            createdAt: LessThan(new Date(Date.now() - 7 * DAY)),
        });
        const server = await repository.delete({
            source: 'server',
            createdAt: LessThan(new Date(Date.now() - 90 * DAY)),
        });
        return (browser.affected ?? 0) + (server.affected ?? 0);
    }
}
