import {
    buildLegacyFact,
    buildOrderFact,
    dhakaDateKey,
    LIVE_BOOKING_STATUSES,
    type OrderFact,
    WOO_EXCLUDED_STATUSES,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { Logger, OrderLine, TransactionalConnection } from '@vendure/core';
import type { EntityManager } from 'typeorm';
import { BATCH, CATCH_UP_MS, loggerCtx, REPORT_VERSION } from './constants';

/** Any number: one catch-up at a time, in every process (server and worker). */
const LOCK_KEY = 482_026_030;

/** The columns of `bd_report_order` a summary row sets, with their SQL types. */
const FACT_COLUMNS: ReadonlyArray<[string, string]> = [
    ['orderId', 'int'],
    ['legacyOrderId', 'int'],
    ['version', 'int'],
    ['refreshedAt', 'timestamp'],
    ['sourceUpdatedAt', 'timestamp'],
    ['placedAt', 'timestamp'],
    ['placedDay', 'date'],
    ['state', 'varchar'],
    ['value', 'int'],
    ['keptValue', 'int'],
    ['items', 'int'],
    ['payment', 'varchar'],
    ['source', 'varchar'],
    ['customerId', 'int'],
    ['districtId', 'varchar'],
    ['courier', 'varchar'],
    ['confirmedAt', 'timestamp'],
    ['confirmedBy', 'int'],
    ['cancelledAt', 'timestamp'],
    ['cancelReason', 'varchar'],
    ['deliveredAt', 'timestamp'],
    ['returnedAt', 'timestamp'],
    ['finishedDay', 'date'],
    ['outcome', 'varchar'],
    ['utmSource', 'varchar'],
    ['utmMedium', 'varchar'],
    ['utmCampaign', 'varchar'],
    ['salesPageId', 'varchar'],
    ['landingPage', 'varchar'],
];

/** One statement for a whole batch: the rows go in as one JSON parameter (no limit on parameters). */
function upsertSql(key: 'orderId' | 'legacyOrderId'): string {
    const names = FACT_COLUMNS.map(([name]) => `"${name}"`).join(', ');
    const types = FACT_COLUMNS.map(([name, type]) => `"${name}" ${type}`).join(', ');
    const updates = FACT_COLUMNS.filter(([name]) => name !== key)
        .map(([name]) => `"${name}" = EXCLUDED."${name}"`)
        .join(', ');
    return `INSERT INTO bd_report_order (${names})
            SELECT ${names} FROM jsonb_to_recordset($1::jsonb) AS x(${types})
            ON CONFLICT ("${key}") DO UPDATE SET ${updates}, "updatedAt" = now()`;
}

const UPSERT_ORDERS = upsertSql('orderId');
const UPSERT_LEGACY = upsertSql('legacyOrderId');

const INSERT_LINES = `INSERT INTO bd_report_line ("orderId", "placedDay", "productId", "productVariantId", "quantity", "value")
    SELECT "orderId", "placedDay", "productId", "productVariantId", "quantity", "value"
    FROM jsonb_to_recordset($1::jsonb)
        AS x("orderId" int, "placedDay" date, "productId" int, "productVariantId" int, "quantity" int, "value" int)`;

/** A placed order whose summary row is missing, out of date, or built by older code. */
const ORDER_PENDING = `o."orderPlacedAt" IS NOT NULL
    AND (r.id IS NULL OR r.version <> $1 OR r."sourceUpdatedAt" <> o."updatedAt")`;

/** An imported order that counts (see buildLegacyFact), and one whose row must be built again or removed. */
const LEGACY_COUNTED = `w."placedAt" IS NOT NULL AND w."liveOrderId" IS NULL AND w."status" <> ALL($2)`;
const LEGACY_PENDING = `((r.id IS NULL AND ${LEGACY_COUNTED})
    OR (r.id IS NOT NULL AND (r.version <> $1 OR r."sourceUpdatedAt" <> w."updatedAt")))`;

interface OrderRow {
    id: number;
    updatedAt: string;
    placedAt: Date;
    state: string;
    subTotalWithTax: number;
    shippingWithTax: number;
    keptTotal: number | null;
    paymentChoice: string | null;
    source: string | null;
    customerId: number | null;
    districtId: string | null;
    cancelReason: string | null;
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    referrer: string | null;
    fbclid: string | null;
    gclid: string | null;
    ttclid: string | null;
    salesPageId: string | null;
    landingPage: string | null;
}

interface LegacyRow {
    id: number;
    updatedAt: string;
    placedAt: Date | null;
    status: string;
    currency: string;
    total: string;
    refunded: string;
    customerId: number | null;
    paymentMethod: string | null;
    liveOrderId: number | null;
}

export interface ReportStatus {
    /** Orders (live and imported) whose summary row is missing or out of date. */
    pending: number;
    /** When a summary row was last built. */
    lastRefreshAt: Date | null;
    /** The store has imported WooCommerce orders that count (the switch is shown only then). */
    hasLegacyOrders: boolean;
}

export interface CatchUpResult {
    /** False when another catch-up was already running (in this or another process). */
    ran: boolean;
    orders: number;
    legacy: number;
    removed: number;
    /** Days of speed samples rolled up. */
    vitalDays: number;
    ms: number;
}

/**
 * Keeps the report tables (roadmap phase 30) in step with the orders. One mechanism does the first
 * backfill, the rebuild after a deploy that changes `REPORT_VERSION`, and late changes (an order
 * delivered a week after it was placed): any placed order whose row is missing, older than the
 * order's own `updatedAt`, or built by older code is built again, in batches of 500, by the same
 * `buildOrderFact` every time.
 */
@Injectable()
export class ReportFactsService {
    constructor(private connection: TransactionalConnection) {}

    /**
     * Brings everything up to date, for at most `budgetMs` (what is left waits for the next run):
     * rows of orders that no longer exist go, pending orders and imported orders are built, and
     * the speed samples of days before today are rolled up. One run at a time, across processes.
     */
    async catchUp(budgetMs = CATCH_UP_MS): Promise<CatchUpResult> {
        const started = Date.now();
        const deadline = started + budgetMs;
        const runner = this.connection.rawConnection.createQueryRunner();
        await runner.connect();
        try {
            const [lock] = (await runner.query('SELECT pg_try_advisory_lock($1) AS locked', [
                LOCK_KEY,
            ])) as Array<{
                locked: boolean;
            }>;
            if (!lock?.locked) {
                return {
                    ran: false,
                    orders: 0,
                    legacy: 0,
                    removed: 0,
                    vitalDays: 0,
                    ms: Date.now() - started,
                };
            }
            try {
                const removed = await this.dropOrphans();
                const orders = await this.drain(
                    deadline,
                    ids => this.pendingOrders(ids),
                    ids => this.refreshOrders(ids),
                );
                const legacy = await this.drain(
                    deadline,
                    ids => this.pendingLegacy(ids),
                    ids => this.refreshLegacy(ids),
                );
                const vitalDays = await this.rollUpVitals();
                const result = { ran: true, orders, legacy, removed, vitalDays, ms: Date.now() - started };
                if (orders || legacy || removed || vitalDays) {
                    Logger.info(
                        `Report tables updated: ${orders} orders, ${legacy} imported orders, ${removed} removed, ${vitalDays} speed days (${result.ms} ms)`,
                        loggerCtx,
                    );
                }
                return result;
            } finally {
                await runner.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
            }
        } finally {
            await runner.release();
        }
    }

    async status(): Promise<ReportStatus> {
        const [row] = (await this.connection.rawConnection.query(
            `SELECT
                (SELECT COUNT(*) FROM "order" o LEFT JOIN bd_report_order r ON r."orderId" = o.id
                  WHERE ${ORDER_PENDING})::int AS orders,
                (SELECT COUNT(*) FROM woo_legacy_order w LEFT JOIN bd_report_order r ON r."legacyOrderId" = w.id
                  WHERE ${LEGACY_PENDING})::int AS legacy,
                (SELECT MAX("refreshedAt") FROM bd_report_order) AS "lastRefreshAt",
                EXISTS (SELECT 1 FROM woo_legacy_order w WHERE ${LEGACY_COUNTED}) AS "hasLegacy"`,
            [REPORT_VERSION, WOO_EXCLUDED_STATUSES],
        )) as Array<{ orders: number; legacy: number; lastRefreshAt: Date | null; hasLegacy: boolean }>;
        return {
            pending: row!.orders + row!.legacy,
            lastRefreshAt: row!.lastRefreshAt,
            hasLegacyOrders: row!.hasLegacy,
        };
    }

    /** Builds (or removes) the summary rows of these orders, from what the database holds now. */
    async refreshOrders(ids: number[]): Promise<void> {
        if (!ids.length) return;
        const db = this.connection.rawConnection;
        const orders = (await db.query(
            `SELECT o.id, o."updatedAt"::text AS "updatedAt", o."orderPlacedAt" AS "placedAt", o.state,
                    o."subTotalWithTax", o."shippingWithTax",
                    o."customFieldsKepttotal" AS "keptTotal", o."customFieldsPaymentchoice" AS "paymentChoice",
                    o."customFieldsSource" AS source, o."customerId",
                    o."shippingAddress"::jsonb #>> '{customFields,districtId}' AS "districtId",
                    o."customFieldsCancelreason" AS "cancelReason",
                    o."customFieldsUtmsource" AS "utmSource", o."customFieldsUtmmedium" AS "utmMedium",
                    o."customFieldsUtmcampaign" AS "utmCampaign", o."customFieldsReferrer" AS referrer,
                    o."customFieldsFbclid" AS fbclid, o."customFieldsGclid" AS gclid, o."customFieldsTtclid" AS ttclid,
                    o."customFieldsSalespageid" AS "salesPageId", o."customFieldsLandingpage" AS "landingPage"
             FROM "order" o
             WHERE o.id = ANY($1) AND o."orderPlacedAt" IS NOT NULL`,
            [ids],
        )) as OrderRow[];
        const found = orders.map(order => order.id);
        const gone = ids.filter(id => !found.includes(id));
        if (!found.length) {
            await this.remove(gone);
            return;
        }
        const [lines, payments, history, bookings] = await Promise.all([
            this.linesOf(found),
            db.query(`SELECT "orderId", method, state FROM payment WHERE "orderId" = ANY($1)`, [
                found,
            ]) as Promise<Array<{ orderId: number; method: string; state: string }>>,
            db.query(
                `SELECT "orderId", "createdAt" AS at, "administratorId", data::jsonb ->> 'to' AS "to"
                 FROM history_entry
                 WHERE "orderId" = ANY($1) AND type = 'ORDER_STATE_TRANSITION'
                 ORDER BY "createdAt", id`,
                [found],
            ) as Promise<Array<{ orderId: number; at: Date; administratorId: number | null; to: string }>>,
            db.query(
                `SELECT DISTINCT ON ("orderId") "orderId", courier, "courierName"
                 FROM bd_courier_booking
                 WHERE "orderId" = ANY($1) AND status = ANY($2)
                 ORDER BY "orderId", id DESC`,
                [found, LIVE_BOOKING_STATUSES],
            ) as Promise<Array<{ orderId: number; courier: string; courierName: string | null }>>,
        ]);
        const group = <T extends { orderId: number }>(rows: T[]) => {
            const map = new Map<number, T[]>();
            for (const row of rows) map.set(row.orderId, [...(map.get(row.orderId) ?? []), row]);
            return map;
        };
        const paymentsOf = group(payments);
        const historyOf = group(history);
        const bookingOf = new Map(bookings.map(row => [row.orderId, row]));
        const refreshedAt = new Date();
        const facts = orders.map(order => ({
            fact: buildOrderFact({
                ...order,
                id: order.id,
                subTotalWithTax: Number(order.subTotalWithTax),
                shippingWithTax: Number(order.shippingWithTax),
                payments: paymentsOf.get(order.id) ?? [],
                transitions: (historyOf.get(order.id) ?? []).map(entry => ({
                    to: entry.to,
                    at: entry.at,
                    administratorId: entry.administratorId,
                })),
                booking: bookingOf.get(order.id) ?? null,
                lines: lines.get(order.id) ?? [],
            }),
            updatedAt: order.updatedAt,
        }));
        await db.transaction(async manager => {
            await this.write(manager, UPSERT_ORDERS, facts, refreshedAt);
            await manager.query(`DELETE FROM bd_report_line WHERE "orderId" = ANY($1)`, [ids]);
            const lineRows = facts.flatMap(({ fact }) =>
                fact.lines.map(line => ({ orderId: fact.orderId, placedDay: fact.placedDay, ...line })),
            );
            if (lineRows.length) await manager.query(INSERT_LINES, [JSON.stringify(lineRows)]);
            if (gone.length)
                await manager.query(`DELETE FROM bd_report_order WHERE "orderId" = ANY($1)`, [gone]);
        });
    }

    /** The same for orders imported from WooCommerce: built, or removed when they no longer count. */
    async refreshLegacy(ids: number[]): Promise<void> {
        if (!ids.length) return;
        const rows = (await this.connection.rawConnection.query(
            `SELECT w.id, w."updatedAt"::text AS "updatedAt", w."placedAt", w.status, w.currency,
                    w.total::text AS total, w.refunded::text AS refunded, w."customerId",
                    w.snapshot ->> 'payment_method' AS "paymentMethod", w."liveOrderId"
             FROM woo_legacy_order w WHERE w.id = ANY($1)`,
            [ids],
        )) as LegacyRow[];
        const refreshedAt = new Date();
        const facts = rows
            .map(row => ({ fact: buildLegacyFact(row), updatedAt: row.updatedAt }))
            .filter((item): item is { fact: OrderFact; updatedAt: string } => item.fact !== null);
        const kept = new Set(facts.map(item => item.fact.legacyOrderId));
        const gone = ids.filter(id => !kept.has(id));
        await this.connection.rawConnection.transaction(async manager => {
            await this.write(manager, UPSERT_LEGACY, facts, refreshedAt);
            if (gone.length) {
                await manager.query(`DELETE FROM bd_report_order WHERE "legacyOrderId" = ANY($1)`, [gone]);
            }
        });
    }

    /** Orders that are no longer placed (or no longer exist): their rows go. */
    private async remove(orderIds: number[]) {
        if (!orderIds.length) return;
        await this.connection.rawConnection.transaction(async manager => {
            await manager.query(`DELETE FROM bd_report_line WHERE "orderId" = ANY($1)`, [orderIds]);
            await manager.query(`DELETE FROM bd_report_order WHERE "orderId" = ANY($1)`, [orderIds]);
        });
    }

    private async write(
        manager: EntityManager,
        sql: string,
        facts: Array<{ fact: OrderFact; updatedAt: string }>,
        refreshedAt: Date,
    ) {
        if (!facts.length) return;
        const rows = facts.map(({ fact, updatedAt }) => {
            const { lines: _lines, ...columns } = fact;
            // The order's own updatedAt, as text: exact to the microsecond, so it compares equal.
            return { ...columns, version: REPORT_VERSION, refreshedAt, sourceUpdatedAt: updatedAt };
        });
        await manager.query(sql, [JSON.stringify(rows)]);
    }

    /** Each order's lines, with the price Vendure works out (with tax, after order discounts). */
    private async linesOf(orderIds: number[]): Promise<Map<number, LineOf[]>> {
        const lines = await this.connection.rawConnection
            .getRepository(OrderLine)
            .createQueryBuilder('line')
            .innerJoin('line.order', 'lineOrder')
            .addSelect('lineOrder.id')
            .where('lineOrder.id IN (:...orderIds)', { orderIds })
            .getMany();
        const variantIds = [...new Set(lines.map(line => Number(line.productVariantId)))];
        const variants = variantIds.length
            ? ((await this.connection.rawConnection.query(
                  `SELECT id, "productId" FROM product_variant WHERE id = ANY($1)`,
                  [variantIds],
              )) as Array<{ id: number; productId: number }>)
            : [];
        const productOf = new Map(variants.map(variant => [variant.id, variant.productId]));
        const byOrder = new Map<number, LineOf[]>();
        for (const line of lines) {
            const orderId = Number(line.order.id);
            const variantId = Number(line.productVariantId);
            byOrder.set(orderId, [
                ...(byOrder.get(orderId) ?? []),
                {
                    productId: productOf.get(variantId) ?? 0,
                    productVariantId: variantId,
                    quantity: line.quantity,
                    value: line.proratedLinePriceWithTax,
                },
            ]);
        }
        return byOrder;
    }

    /** Works through pending ids in id order, each once per run, until none are left or time is up. */
    private async drain(
        deadline: number,
        pending: (afterId: number) => Promise<number[]>,
        refresh: (ids: number[]) => Promise<void>,
    ): Promise<number> {
        let afterId = 0;
        let done = 0;
        while (Date.now() < deadline) {
            const ids = await pending(afterId);
            if (!ids.length) break;
            afterId = ids[ids.length - 1]!;
            try {
                await refresh(ids);
                done += ids.length;
            } catch (error) {
                // One bad batch must not stop the rest; it is tried again on the next run.
                Logger.error(
                    `Could not build report rows for ids ${ids[0]}–${afterId}: ${String(error)}`,
                    loggerCtx,
                );
            }
        }
        return done;
    }

    private async pendingOrders(afterId: number): Promise<number[]> {
        const rows = (await this.connection.rawConnection.query(
            `SELECT o.id FROM "order" o LEFT JOIN bd_report_order r ON r."orderId" = o.id
             WHERE ${ORDER_PENDING} AND o.id > $2
             ORDER BY o.id LIMIT $3`,
            [REPORT_VERSION, afterId, BATCH],
        )) as Array<{ id: number }>;
        return rows.map(row => row.id);
    }

    private async pendingLegacy(afterId: number): Promise<number[]> {
        const rows = (await this.connection.rawConnection.query(
            `SELECT w.id FROM woo_legacy_order w LEFT JOIN bd_report_order r ON r."legacyOrderId" = w.id
             WHERE ${LEGACY_PENDING} AND w.id > $3
             ORDER BY w.id LIMIT $4`,
            [REPORT_VERSION, WOO_EXCLUDED_STATUSES, afterId, BATCH],
        )) as Array<{ id: number }>;
        return rows.map(row => row.id);
    }

    /** Rows of orders that are gone (deleted, or no longer placed), and of imported orders that are gone. */
    private async dropOrphans(): Promise<number> {
        const db = this.connection.rawConnection;
        const [orders] = (await db.query(
            `DELETE FROM bd_report_order r
             WHERE r."orderId" IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM "order" o WHERE o.id = r."orderId" AND o."orderPlacedAt" IS NOT NULL)
             RETURNING r."orderId"`,
        )) as [Array<{ orderId: number }>, number];
        if (orders.length) {
            await db.query(`DELETE FROM bd_report_line WHERE "orderId" = ANY($1)`, [
                orders.map(row => row.orderId),
            ]);
        }
        const [legacy] = (await db.query(
            `DELETE FROM bd_report_order r
             WHERE r."legacyOrderId" IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM woo_legacy_order w WHERE w.id = r."legacyOrderId")
             RETURNING r.id`,
        )) as [Array<{ id: number }>, number];
        return orders.length + legacy.length;
    }

    /**
     * The speed samples of days before today (Dhaka), per day, kind of page and metric, before the
     * raw samples are deleted (after 31 days). A day is rolled up once: no sample arrives for it later.
     */
    private async rollUpVitals(): Promise<number> {
        const rows = (await this.connection.rawConnection.query(
            `INSERT INTO bd_report_vitals (day, route, name, samples, p75)
             SELECT s.day, s.route, s.name, COUNT(*)::int, percentile_cont(0.75) WITHIN GROUP (ORDER BY s.value)
             FROM cache_vital_sample s
             WHERE s.day < $1 AND NOT EXISTS (SELECT 1 FROM bd_report_vitals v WHERE v.day = s.day)
             GROUP BY s.day, s.route, s.name
             ON CONFLICT (day, route, name) DO NOTHING
             RETURNING day::text AS day`,
            [dhakaDateKey(new Date())],
        )) as Array<{ day: string }>;
        return new Set(rows.map(row => row.day)).size;
    }
}

interface LineOf {
    productId: number;
    productVariantId: number;
    quantity: number;
    value: number;
}
