import { findDistrict, nameOf } from '@ecommbd/bd-geo';
import {
    BD_ORDER_STATUSES,
    bdStatusOf,
    bucketDays,
    defaultGrouping,
    dhakaDayKeys,
    endOfDhakaDay,
    fromDhaka,
    type ReportGrouping,
    vitalRating,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { type RequestContext, TransactionalConnection, UserInputError } from '@vendure/core';
import { type CampaignsBy, MAX_DAYS, MAX_ROWS, type ProductsBy } from './constants';
import { COURIER_WORDS, NONE_WORDS, type ReportLanguage, word } from './labels';

export interface ReportInput {
    /** Dhaka days, `YYYY-MM-DD`, both inclusive. */
    dateFrom: string;
    dateTo: string;
    includeLegacy?: boolean | null;
    groupBy?: 'DAY' | 'WEEK' | 'MONTH' | null;
}

interface Range {
    from: string;
    to: string;
    days: string[];
    /** 00:00 Dhaka on the first day, and 00:00 Dhaka after the last day (UTC instants). */
    start: Date;
    end: Date;
    legacy: boolean;
    grouping: ReportGrouping;
}

/** Imported WooCommerce orders only when the switch is on. `$n` is the switch's parameter. */
const legacyClause = (n: number, alias = '') =>
    `($${n}::boolean OR ${alias ? `${alias}.` : ''}"legacyOrderId" IS NULL)`;

const num = (value: unknown) => Number(value ?? 0);
const rate = (part: number, whole: number) => (whole > 0 ? part / whole : null);

export interface Point {
    from: string;
    to: string;
}

/**
 * The reports (roadmap phase 30). Each is one GROUP BY over the summary tables
 * (`bd_report_order`, `bd_report_line`, `bd_report_vitals`), filtered on their `date` columns
 * with `YYYY-MM-DD` parameters, so it stays fast on a store with 100,000 orders. The definitions
 * are in packages/shared/src/reports.ts and docs/decisions.md (phase 30).
 */
@Injectable()
export class ReportService {
    constructor(private connection: TransactionalConnection) {}

    private query<T>(sql: string, parameters: unknown[]): Promise<T[]> {
        return this.connection.rawConnection.query(sql, parameters) as Promise<T[]>;
    }

    /** Orders placed in the range, not cancelled: count, items, value, COD or prepaid, by period. */
    async sales(ctx: RequestContext, input: ReportInput) {
        const range = rangeOf(input);
        const rows = await this.query<{
            day: string;
            orders: number;
            items: string;
            value: string;
            codOrders: number;
            codValue: string;
        }>(
            `SELECT "placedDay"::text AS day, COUNT(*)::int AS orders, SUM(items)::bigint AS items,
                    SUM(value)::bigint AS value,
                    COUNT(*) FILTER (WHERE payment = 'cod')::int AS "codOrders",
                    COALESCE(SUM(value) FILTER (WHERE payment = 'cod'), 0)::bigint AS "codValue"
             FROM bd_report_order
             WHERE "placedDay" BETWEEN $1 AND $2 AND state <> 'Cancelled' AND ${legacyClause(3)}
             GROUP BY "placedDay"`,
            [range.from, range.to, range.legacy],
        );
        const byDay = new Map(rows.map(row => [row.day, row]));
        const series = bucketDays(range.days, range.grouping).map(bucket => {
            const point = { from: bucket.from, to: bucket.to, orders: 0, items: 0, value: 0 };
            for (const day of bucket.days) {
                const row = byDay.get(day);
                point.orders += num(row?.orders);
                point.items += num(row?.items);
                point.value += num(row?.value);
            }
            return point;
        });
        const sum = (pick: (row: (typeof rows)[number]) => unknown) =>
            rows.reduce((total, row) => total + num(pick(row)), 0);
        const orders = sum(row => row.orders);
        const value = sum(row => row.value);
        const codOrders = sum(row => row.codOrders);
        const codValue = sum(row => row.codValue);
        return {
            dateFrom: range.from,
            dateTo: range.to,
            groupBy: range.grouping.toUpperCase(),
            orders,
            items: sum(row => row.items),
            value,
            // Whole taka, like every average on the dashboard (money is kept in poisha).
            averageOrder: orders > 0 ? Math.round(value / orders / 100) * 100 : null,
            cod: { orders: codOrders, value: codValue },
            prepaid: { orders: orders - codOrders, value: value - codValue },
            series,
        };
    }

    /** Products, variations or collections of the orders placed in the range (not cancelled). */
    async products(ctx: RequestContext, input: ReportInput, by: ProductsBy = 'PRODUCT') {
        const range = rangeOf(input);
        const language = languageOf(ctx);
        const parameters = [range.from, range.to, MAX_ROWS];
        const [totals] = await this.query<{ quantity: string | null; value: string | null }>(
            `SELECT SUM(quantity)::bigint AS quantity, SUM(value)::bigint AS value
             FROM bd_report_line WHERE "placedDay" BETWEEN $1 AND $2`,
            [range.from, range.to],
        );
        type Row = { id: number; productId: number | null; quantity: string; value: string; orders: number };
        let rows: Row[];
        if (by === 'COLLECTION') {
            rows = await this.query<Row>(
                `SELECT cv."collectionId" AS id, NULL AS "productId", SUM(l.quantity)::bigint AS quantity,
                        SUM(l.value)::bigint AS value, COUNT(DISTINCT l."orderId")::int AS orders
                 FROM bd_report_line l
                 JOIN collection_product_variants_product_variant cv ON cv."productVariantId" = l."productVariantId"
                 JOIN collection c ON c.id = cv."collectionId" AND NOT c."isRoot"
                 WHERE l."placedDay" BETWEEN $1 AND $2
                 GROUP BY cv."collectionId" ORDER BY value DESC, id LIMIT $3`,
                parameters,
            );
        } else {
            const key = by === 'VARIANT' ? '"productVariantId"' : '"productId"';
            rows = await this.query<Row>(
                `SELECT ${key} AS id, MIN("productId") AS "productId", SUM(quantity)::bigint AS quantity,
                        SUM(value)::bigint AS value, COUNT(DISTINCT "orderId")::int AS orders
                 FROM bd_report_line
                 WHERE "placedDay" BETWEEN $1 AND $2
                 GROUP BY ${key} ORDER BY value DESC, id LIMIT $3`,
                parameters,
            );
        }
        const ids = rows.map(row => row.id);
        const names =
            by === 'COLLECTION'
                ? await this.names('collection_translation', ids, language)
                : await this.names(
                      'product_translation',
                      rows.map(row => num(row.productId)),
                      language,
                  );
        const variants =
            by === 'VARIANT'
                ? await this.variantNames(ids, language)
                : new Map<number, { name: string; sku: string }>();
        return {
            by,
            quantity: num(totals?.quantity),
            value: num(totals?.value),
            rows: rows.map(row => {
                const variant = variants.get(row.id);
                const name = by === 'COLLECTION' ? names.get(row.id) : names.get(num(row.productId));
                return {
                    id: row.id,
                    productId: row.productId,
                    name: name ?? word(NONE_WORDS, language, 'product'),
                    variantName: variant && variant.name !== name ? variant.name : null,
                    sku: variant?.sku ?? null,
                    quantity: num(row.quantity),
                    orders: row.orders,
                    value: num(row.value),
                };
            }),
        };
    }

    /**
     * Orders placed in the range, by their status now; cancellations by reason and the fake-order
     * rate (cancelled as fake ÷ placed) for live orders (imported ones have no reason).
     */
    async orders(ctx: RequestContext, input: ReportInput) {
        const range = rangeOf(input);
        const rows = await this.query<{ state: string; reason: string | null; live: boolean; count: number }>(
            `SELECT state, "cancelReason" AS reason, ("legacyOrderId" IS NULL) AS live, COUNT(*)::int AS count
             FROM bd_report_order
             WHERE "placedDay" BETWEEN $1 AND $2 AND ${legacyClause(3)}
             GROUP BY 1, 2, 3`,
            [range.from, range.to, range.legacy],
        );
        const statuses = new Map<string, number>(BD_ORDER_STATUSES.map(status => [status, 0]));
        const reasons = new Map<string, number>();
        let placed = 0;
        let livePlaced = 0;
        let cancelled = 0;
        for (const row of rows) {
            placed += row.count;
            const status = bdStatusOf(row.state) ?? 'other';
            statuses.set(status, (statuses.get(status) ?? 0) + row.count);
            if (status === 'cancelled') cancelled += row.count;
            if (!row.live) continue;
            livePlaced += row.count;
            if (status === 'cancelled') {
                const reason = row.reason ?? 'other';
                reasons.set(reason, (reasons.get(reason) ?? 0) + row.count);
            }
        }
        const fake = reasons.get('fake') ?? 0;
        return {
            placed,
            statuses: [...statuses].map(([key, count]) => ({ key, count })),
            cancelled,
            cancelReasons: [...reasons]
                .map(([key, count]) => ({ key, count }))
                .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
            fake,
            fakeRate: rate(fake, livePlaced),
        };
    }

    /**
     * Orders that finished in the range (first delivery, or the return of one never delivered):
     * success = delivered (partly too) ÷ finished, overall, by district and by courier (live
     * orders: imported ones have neither); and the parcels recorded as returns in the range, by reason.
     */
    async delivery(ctx: RequestContext, input: ReportInput) {
        const range = rangeOf(input);
        const language = languageOf(ctx);
        type Row = { key: string | null; outcome: string; count: number };
        const grouped = (column: string, liveOnly: boolean) =>
            this.query<Row>(
                `SELECT ${column} AS key, outcome, COUNT(*)::int AS count
                 FROM bd_report_order
                 WHERE "finishedDay" BETWEEN $1 AND $2 AND outcome IS NOT NULL
                   AND ${liveOnly ? '"legacyOrderId" IS NULL' : legacyClause(3)}
                 GROUP BY 1, 2`,
                liveOnly ? [range.from, range.to] : [range.from, range.to, range.legacy],
            );
        const [days, districts, couriers, reasons] = await Promise.all([
            grouped('"finishedDay"::text', false),
            grouped('"districtId"', true),
            grouped('courier', true),
            this.query<{ key: string; count: number }>(
                `SELECT COALESCE(reason, 'notReceived') AS key, COUNT(*)::int AS count
                 FROM bd_order_return WHERE day BETWEEN $1 AND $2
                 GROUP BY 1 ORDER BY 2 DESC, 1`,
                [range.from, range.to],
            ),
        ]);
        const tally = (rows: Row[]) => {
            const result = { finished: 0, delivered: 0, partial: 0, returned: 0 };
            for (const row of rows) {
                result.finished += row.count;
                if (row.outcome === 'returned') result.returned += row.count;
                else result.delivered += row.count;
                if (row.outcome === 'partial') result.partial += row.count;
            }
            return { ...result, successRate: rate(result.delivered, result.finished) };
        };
        const byKey = (rows: Row[], name: (key: string | null) => string) => {
            const groups = new Map<string | null, Row[]>();
            for (const row of rows) groups.set(row.key, [...(groups.get(row.key) ?? []), row]);
            return [...groups]
                .map(([key, group]) => ({ key, name: name(key), ...tally(group) }))
                .sort((a, b) => b.finished - a.finished || a.name.localeCompare(b.name));
        };
        const overall = tally(days);
        const byDay = new Map<string, Row[]>();
        for (const row of days) byDay.set(row.key!, [...(byDay.get(row.key!) ?? []), row]);
        return {
            ...overall,
            returnRate: rate(overall.returned, overall.finished),
            series: bucketDays(range.days, range.grouping).map(bucket => {
                const counts = tally(bucket.days.flatMap(day => byDay.get(day) ?? []));
                return {
                    from: bucket.from,
                    to: bucket.to,
                    finished: counts.finished,
                    delivered: counts.delivered,
                    returned: counts.returned,
                };
            }),
            districts: byKey(districts, key => districtName(key, language)),
            couriers: byKey(couriers, key => courierName(key, language)),
            returnReasons: reasons,
        };
    }

    /**
     * Orders placed in the range (live: imported orders have no campaign), by source / medium /
     * campaign, sales page or landing page: orders, cancelled, finished, delivered, delivery rate
     * (delivered ÷ finished), order value (not cancelled) and delivered revenue (what customers kept).
     */
    async campaigns(ctx: RequestContext, input: ReportInput, by: CampaignsBy = 'CAMPAIGN') {
        const range = rangeOf(input);
        const language = languageOf(ctx);
        const columns =
            by === 'CAMPAIGN'
                ? ['"utmSource"', '"utmMedium"', '"utmCampaign"']
                : by === 'SALES_PAGE'
                  ? ['"salesPageId"']
                  : // A visit recorded before landing pages were: the sales page it came through, if any.
                    ['"landingPage"', 'CASE WHEN "landingPage" IS NULL THEN "salesPageId" END'];
        const select = (
            by === 'CAMPAIGN'
                ? ['"utmSource" AS source', '"utmMedium" AS medium', '"utmCampaign" AS campaign']
                : by === 'SALES_PAGE'
                  ? ['"salesPageId" AS "salesPageId"']
                  : ['"landingPage" AS "landingPage"', `${columns[1]} AS "salesPageId"`]
        ).join(', ');
        const measures = `COUNT(*)::int AS orders,
            COUNT(*) FILTER (WHERE state = 'Cancelled')::int AS cancelled,
            COUNT(*) FILTER (WHERE outcome IS NOT NULL)::int AS finished,
            COUNT(*) FILTER (WHERE outcome IN ('delivered', 'partial'))::int AS delivered,
            COALESCE(SUM(value) FILTER (WHERE state <> 'Cancelled'), 0)::bigint AS value,
            COALESCE(SUM("keptValue"), 0)::bigint AS revenue`;
        const where = `"placedDay" BETWEEN $1 AND $2 AND "legacyOrderId" IS NULL`;
        type Measures = {
            orders: number;
            cancelled: number;
            finished: number;
            delivered: number;
            value: string;
            revenue: string;
        };
        const [rows, [totals]] = await Promise.all([
            this.query<
                Measures & {
                    source?: string | null;
                    medium?: string | null;
                    campaign?: string | null;
                    salesPageId?: string | null;
                    landingPage?: string | null;
                }
            >(
                `SELECT ${select}, ${measures} FROM bd_report_order WHERE ${where}
                 GROUP BY ${columns.join(', ')} ORDER BY revenue DESC, orders DESC LIMIT $3`,
                [range.from, range.to, MAX_ROWS],
            ),
            this.query<Measures>(`SELECT ${measures} FROM bd_report_order WHERE ${where}`, [
                range.from,
                range.to,
            ]),
        ]);
        const pageIds = [
            ...new Set(
                rows.map(row => row.salesPageId).filter((id): id is string => !!id && /^\d+$/.test(id)),
            ),
        ];
        const pages = pageIds.length
            ? await this.query<{ id: number; title: string; slug: string }>(
                  `SELECT id, title, slug FROM bd_sales_page WHERE id = ANY($1)`,
                  [pageIds.map(Number)],
              )
            : [];
        const pageById = new Map(pages.map(page => [String(page.id), page]));
        const measuresOf = (row: Measures) => ({
            orders: row.orders,
            cancelled: row.cancelled,
            finished: row.finished,
            delivered: row.delivered,
            deliveryRate: rate(row.delivered, row.finished),
            value: num(row.value),
            deliveredRevenue: num(row.revenue),
        });
        return {
            by,
            orders: num(totals?.orders),
            delivered: num(totals?.delivered),
            deliveredRevenue: num(totals?.revenue),
            rows: rows.map(row => {
                const page = row.salesPageId ? pageById.get(row.salesPageId) : undefined;
                const label =
                    by === 'CAMPAIGN'
                        ? [row.source, row.medium, row.campaign].filter(Boolean).join(' / ') ||
                          word(NONE_WORDS, language, 'campaign')
                        : by === 'SALES_PAGE'
                          ? (page?.title ??
                            word(NONE_WORDS, language, row.salesPageId ? 'deletedSalesPage' : 'salesPage'))
                          : (row.landingPage ??
                            page?.title ??
                            word(NONE_WORDS, language, row.salesPageId ? 'deletedSalesPage' : 'landingPage'));
                return {
                    label,
                    source: row.source ?? null,
                    medium: row.medium ?? null,
                    campaign: row.campaign ?? null,
                    salesPageId: row.salesPageId ?? null,
                    salesPageTitle: page?.title ?? null,
                    landingPage: row.landingPage ?? null,
                    ...measuresOf(row),
                };
            }),
        };
    }

    /**
     * Among customers who ordered in the range (not cancelled), how many had ordered before; and
     * the incomplete checkouts started in the range, recovered by the shopper or converted by staff.
     */
    async customers(ctx: RequestContext, input: ReportInput) {
        const range = rangeOf(input);
        const [[buyers], [incomplete]] = await Promise.all([
            this.query<{ customers: number; returning: number }>(
                `WITH buyers AS (
                    SELECT DISTINCT "customerId" AS id FROM bd_report_order
                    WHERE "placedDay" BETWEEN $1 AND $2 AND state <> 'Cancelled' AND "customerId" IS NOT NULL
                      AND ${legacyClause(4)}
                 )
                 SELECT COUNT(*)::int AS customers,
                        COUNT(*) FILTER (WHERE EXISTS (
                            SELECT 1 FROM bd_report_order p
                            WHERE p."customerId" = b.id AND p."placedAt" < $3 AND p.state <> 'Cancelled'
                              AND ${legacyClause(4, 'p')}
                        ))::int AS returning
                 FROM buyers b`,
                [range.from, range.to, range.start, range.legacy],
            ),
            this.query<{ started: number; recovered: number; converted: number; open: number }>(
                `SELECT COUNT(*)::int AS started,
                        COUNT(*) FILTER (WHERE status = 'recovered')::int AS recovered,
                        COUNT(*) FILTER (WHERE status = 'converted')::int AS converted,
                        COUNT(*) FILTER (WHERE status = 'open')::int AS open
                 FROM bd_incomplete_checkout WHERE "createdAt" >= $1 AND "createdAt" < $2`,
                [range.start, range.end],
            ),
        ]);
        const customers = num(buyers?.customers);
        const returning = num(buyers?.returning);
        const started = num(incomplete?.started);
        const recovered = num(incomplete?.recovered);
        const converted = num(incomplete?.converted);
        return {
            customers,
            returning,
            new: customers - returning,
            repeatRate: rate(returning, customers),
            incompleteStarted: started,
            incompleteRecovered: recovered,
            incompleteConverted: converted,
            incompleteOpen: num(incomplete?.open),
            recoveryRate: rate(recovered + converted, started),
        };
    }

    /** SMS sent in the range (by when they were sent), per period and per type: messages and segments. */
    async usage(ctx: RequestContext, input: ReportInput) {
        const range = rangeOf(input);
        const rows = await this.query<{ day: string; event: string; messages: number; segments: number }>(
            `SELECT to_char(s."sentAt" + interval '6 hours', 'YYYY-MM-DD') AS day, s.event,
                    COUNT(*)::int AS messages, COALESCE(SUM(s.segments), 0)::int AS segments
             FROM bd_sms_message s
             WHERE s."sentAt" >= $1 AND s."sentAt" < $2
             GROUP BY 1, 2`,
            [range.start, range.end],
        );
        const types = new Map<string, { event: string; messages: number; segments: number }>();
        const byDay = new Map<string, { messages: number; segments: number }>();
        for (const row of rows) {
            const type = types.get(row.event) ?? { event: row.event, messages: 0, segments: 0 };
            type.messages += row.messages;
            type.segments += row.segments;
            types.set(row.event, type);
            const day = byDay.get(row.day) ?? { messages: 0, segments: 0 };
            day.messages += row.messages;
            day.segments += row.segments;
            byDay.set(row.day, day);
        }
        const list = [...types.values()].sort(
            (a, b) => b.messages - a.messages || a.event.localeCompare(b.event),
        );
        return {
            messages: list.reduce((sum, type) => sum + type.messages, 0),
            segments: list.reduce((sum, type) => sum + type.segments, 0),
            series: bucketDays(range.days, range.grouping).map(bucket => ({
                from: bucket.from,
                to: bucket.to,
                messages: bucket.days.reduce((sum, day) => sum + (byDay.get(day)?.messages ?? 0), 0),
                segments: bucket.days.reduce((sum, day) => sum + (byDay.get(day)?.segments ?? 0), 0),
            })),
            types: list,
        };
    }

    /**
     * Real shoppers' p75 LCP, INP and CLS per kind of page, rated good / needs work / poor. Days are
     * the nightly roll-up (`bd_report_vitals`), and the raw samples of days not rolled up yet
     * (today). A range's p75 is its days' p75, weighted by their number of samples.
     */
    async speed(ctx: RequestContext, input: ReportInput) {
        const range = rangeOf(input);
        const rows = await this.query<{
            day: string;
            route: string;
            name: string;
            samples: number;
            p75: number;
        }>(
            `SELECT day::text AS day, route, name, samples, p75 FROM bd_report_vitals WHERE day BETWEEN $1 AND $2
             UNION ALL
             SELECT s.day::text, s.route, s.name, COUNT(*)::int,
                    percentile_cont(0.75) WITHIN GROUP (ORDER BY s.value)
             FROM cache_vital_sample s
             WHERE s.day BETWEEN $1 AND $2 AND NOT EXISTS (SELECT 1 FROM bd_report_vitals v WHERE v.day = s.day)
             GROUP BY s.day, s.route, s.name`,
            [range.from, range.to],
        );
        const combine = (key: (row: (typeof rows)[number]) => string) => {
            const groups = new Map<
                string,
                { samples: number; weighted: number; row: (typeof rows)[number] }
            >();
            for (const row of rows) {
                const group = groups.get(key(row)) ?? { samples: 0, weighted: 0, row };
                group.samples += num(row.samples);
                group.weighted += num(row.p75) * num(row.samples);
                groups.set(key(row), group);
            }
            return [...groups.values()].map(({ samples, weighted, row }) => {
                const p75 = round(row.name, samples > 0 ? weighted / samples : 0);
                return { row, samples, p75, rating: vitalRating(row.name, p75) ?? 'good' };
            });
        };
        return {
            pages: combine(row => `${row.route}|${row.name}`)
                .map(({ row, samples, p75, rating }) => ({
                    route: row.route,
                    name: row.name,
                    samples,
                    p75,
                    rating,
                }))
                .sort((a, b) => a.route.localeCompare(b.route) || a.name.localeCompare(b.name)),
            days: combine(row => `${row.day}|${row.name}`)
                .map(({ row, samples, p75, rating }) => ({
                    day: row.day,
                    name: row.name,
                    samples,
                    p75,
                    rating,
                }))
                .sort((a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name)),
        };
    }

    /**
     * Orders sent with a courier that finished in the range: COD collected, delivery, COD and
     * return charges and net COD from the courier payouts (phase 25), and how many have no payout
     * matched yet. Live orders only.
     */
    async finance(ctx: RequestContext, input: ReportInput) {
        const range = rangeOf(input);
        const language = languageOf(ctx);
        const rows = await this.query<{
            courier: string;
            orders: number;
            reconciled: number;
            collected: string;
            deliveryFee: string;
            codFee: string;
            returnFee: string;
            net: string;
        }>(
            `SELECT r.courier, COUNT(*)::int AS orders,
                    COUNT(*) FILTER (WHERE c.id IS NOT NULL AND (c.status <> 'unpaid' OR c.decision <> ''))::int AS reconciled,
                    COALESCE(SUM(c.collected), 0)::bigint AS collected,
                    COALESCE(SUM(c."deliveryFee"), 0)::bigint AS "deliveryFee",
                    COALESCE(SUM(c."codFee"), 0)::bigint AS "codFee",
                    COALESCE(SUM(c."returnFee"), 0)::bigint AS "returnFee",
                    COALESCE(SUM(c."netRevenue"), 0)::bigint AS net
             FROM bd_report_order r
             LEFT JOIN bd_order_reconciliation c ON c."orderId" = r."orderId"
             WHERE r."finishedDay" BETWEEN $1 AND $2 AND r."legacyOrderId" IS NULL AND r.courier IS NOT NULL
             GROUP BY r.courier ORDER BY orders DESC, r.courier`,
            [range.from, range.to],
        );
        const couriers = rows.map(row => ({
            courier: row.courier as string | null,
            name: courierName(row.courier, language),
            orders: row.orders,
            reconciled: row.reconciled,
            notReconciled: row.orders - row.reconciled,
            codCollected: num(row.collected),
            deliveryCharges: num(row.deliveryFee),
            codCharges: num(row.codFee),
            returnCharges: num(row.returnFee),
            netCod: num(row.net),
        }));
        const total = (key: keyof (typeof couriers)[number]) =>
            couriers.reduce((sum, row) => sum + num(row[key]), 0);
        return {
            totals: {
                courier: null,
                name: language === 'bn' ? 'মোট' : 'Total',
                orders: total('orders'),
                reconciled: total('reconciled'),
                notReconciled: total('notReconciled'),
                codCollected: total('codCollected'),
                deliveryCharges: total('deliveryCharges'),
                codCharges: total('codCharges'),
                returnCharges: total('returnCharges'),
                netCod: total('netCod'),
            },
            couriers,
        };
    }

    /** Names in the request's language (else Bangla, else any), by the translated entity's ID. */
    private async names(
        table: string,
        ids: number[],
        language: ReportLanguage,
    ): Promise<Map<number, string>> {
        if (!ids.length) return new Map();
        const rows = await this.query<{ id: number; name: string }>(
            `SELECT DISTINCT ON (t."baseId") t."baseId" AS id, t.name FROM ${table} t
             WHERE t."baseId" = ANY($1)
             ORDER BY t."baseId", (t."languageCode" = $2) DESC, (t."languageCode" = 'bn') DESC, t.id`,
            [ids, language],
        );
        return new Map(rows.map(row => [row.id, row.name]));
    }

    private async variantNames(ids: number[], language: ReportLanguage) {
        const [names, skus] = await Promise.all([
            this.names('product_variant_translation', ids, language),
            ids.length
                ? this.query<{ id: number; sku: string }>(
                      `SELECT id, sku FROM product_variant WHERE id = ANY($1)`,
                      [ids],
                  )
                : Promise.resolve([]),
        ]);
        const skuOf = new Map(skus.map(row => [row.id, row.sku]));
        return new Map(ids.map(id => [id, { name: names.get(id) ?? '', sku: skuOf.get(id) ?? '' }]));
    }
}

export function languageOf(ctx: RequestContext): ReportLanguage {
    return ctx.languageCode === 'bn' ? 'bn' : 'en';
}

/** Checks the range (real days, the end not before the start, at most 366 days). */
export function rangeOf(input: ReportInput): Range {
    const days = dhakaDayKeys(input.dateFrom, input.dateTo);
    if (!days || days.length > MAX_DAYS) throw new UserInputError('error.bd-reports.invalid-range');
    const [fromYear, fromMonth, fromDay] = input.dateFrom.split('-').map(Number) as [number, number, number];
    const [toYear, toMonth, toDay] = input.dateTo.split('-').map(Number) as [number, number, number];
    return {
        from: input.dateFrom,
        to: input.dateTo,
        days,
        start: fromDhaka(fromYear, fromMonth, fromDay),
        end: endOfDhakaDay(fromDhaka(toYear, toMonth, toDay)),
        legacy: input.includeLegacy === true,
        grouping: input.groupBy
            ? (input.groupBy.toLowerCase() as ReportGrouping)
            : defaultGrouping(days.length),
    };
}

function districtName(id: string | null, language: ReportLanguage): string {
    const district = id ? findDistrict(id) : undefined;
    if (district) return nameOf(district, language);
    return id ?? word(NONE_WORDS, language, 'district');
}

export function courierName(key: string | null, language: ReportLanguage): string {
    if (!key) return word(NONE_WORDS, language, 'courier');
    return word(COURIER_WORDS, language, key);
}

/** Whole milliseconds; a layout-shift score to three decimals. */
function round(name: string, value: number): number {
    return name === 'CLS' ? Math.round(value * 1000) / 1000 : Math.round(value);
}
