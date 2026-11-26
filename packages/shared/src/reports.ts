import { dhakaDateKey } from './time';

/**
 * Reports (roadmap phase 30). Every report reads one summary row per order (`bd_report_order`),
 * built from the order by `buildOrderFact` (or from an imported WooCommerce order by
 * `buildLegacyFact`). The same function builds a row live and in a backfill, so both give the same
 * numbers. Money is integer poisha; days are Asia/Dhaka calendar days (`YYYY-MM-DD`).
 *
 * The definitions (docs/decisions.md, phase 30):
 * - **value** is subtotal + delivery, as on the home dashboard;
 * - **COD or prepaid** comes from the payment method (`bd-cod` is COD, any other method is
 *   prepaid), else from the shopper's choice; the settled amount is not used, because a COD
 *   payment settles on delivery;
 * - an order **finishes** on the day of its first Delivered or PartiallyDelivered status, or its
 *   Returned day if it was never delivered;
 * - **kept value** (delivered revenue): a delivered order counts its value; a partially delivered
 *   order, or one returned after delivery, counts what the customer kept; anything else counts 0.
 */

export const REPORT_GROUPINGS = ['day', 'week', 'month'] as const;
export type ReportGrouping = (typeof REPORT_GROUPINGS)[number];

export type PaymentKind = 'cod' | 'prepaid';
/** How an order finished: delivered (in full), partly delivered, or returned without delivery. */
export type DeliveryOutcome = 'delivered' | 'partial' | 'returned';

/** The payment method that is cash on delivery; every other method is prepaid. */
export const COD_PAYMENT_METHOD = 'bd-cod';
/** Payments in these states took no money and say nothing about how the order is paid. */
const VOID_PAYMENT_STATES = ['Declined', 'Error', 'Cancelled'];

/** Column lengths of `bd_report_order`: longer text is cut. */
export const REPORT_FACT_LIMITS = {
    state: 64,
    source: 20,
    districtId: 16,
    courier: 60,
    cancelReason: 24,
    utm: 150,
    salesPageId: 40,
    landingPage: 200,
} as const;

/** The largest value an int column holds. */
const MAX_INT = 2_147_483_647;

export function paymentKind(
    payments: ReadonlyArray<{ method: string; state: string }>,
    choice: string | null | undefined,
): PaymentKind {
    const counted = payments.filter(payment => !VOID_PAYMENT_STATES.includes(payment.state));
    if (counted.some(payment => payment.method === COD_PAYMENT_METHOD)) return 'cod';
    if (counted.length) return 'prepaid';
    return choice === 'prepaid' ? 'prepaid' : 'cod';
}

/**
 * The courier an order went with, as reports group it: the code of a courier we book through an
 * API (`steadfast`, `pathao`, `redx`), else the name staff or the store gave a courier booked by
 * hand (the store's own, Forces Courier, any other), else its code.
 */
export function courierKey(booking: { courier: string; courierName: string | null } | null): string | null {
    if (!booking) return null;
    if (['steadfast', 'pathao', 'redx'].includes(booking.courier)) return booking.courier;
    const name = (booking.courierName ?? '').trim() || booking.courier;
    return name ? name.slice(0, REPORT_FACT_LIMITS.courier) : null;
}

export interface OrderFactLine {
    productId: number;
    productVariantId: number;
    quantity: number;
    /** Poisha, with tax and after order discounts (Vendure's prorated line price). */
    value: number;
}

export interface OrderFactInput {
    id: number;
    placedAt: Date;
    /** Vendure's order state now. */
    state: string;
    subTotalWithTax: number;
    shippingWithTax: number;
    /** What the customer kept after a partial delivery or a return (phase 25); null when nothing came back. */
    keptTotal: number | null;
    paymentChoice: string | null;
    source: string | null;
    customerId: number | null;
    districtId: string | null;
    cancelReason: string | null;
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    /** The site that linked here (host name), and the ad networks' click IDs (phase 16). */
    referrer: string | null;
    fbclid: string | null;
    gclid: string | null;
    ttclid: string | null;
    salesPageId: string | null;
    landingPage: string | null;
    payments: ReadonlyArray<{ method: string; state: string }>;
    /** The order's state changes (ORDER_STATE_TRANSITION history entries), in the order they happened. */
    transitions: ReadonlyArray<{ to: string; at: Date; administratorId: number | null }>;
    /** The order's live courier booking, if any. */
    booking: { courier: string; courierName: string | null } | null;
    lines: readonly OrderFactLine[];
}

/** One summary row (`bd_report_order`), and the order's lines (`bd_report_line`). */
export interface OrderFact {
    orderId: number | null;
    legacyOrderId: number | null;
    placedAt: Date;
    placedDay: string;
    state: string;
    value: number;
    keptValue: number;
    items: number;
    payment: PaymentKind;
    source: string;
    customerId: number | null;
    districtId: string | null;
    courier: string | null;
    confirmedAt: Date | null;
    /** The administrator who confirmed it. */
    confirmedBy: number | null;
    cancelledAt: Date | null;
    cancelReason: string | null;
    deliveredAt: Date | null;
    returnedAt: Date | null;
    finishedDay: string | null;
    outcome: DeliveryOutcome | null;
    /** utm_source, else the site that linked here, else the network of an ad click ID (see campaignSource). */
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    salesPageId: string | null;
    landingPage: string | null;
    /** Kept for orders that are not cancelled, and only lines with something in them. */
    lines: OrderFactLine[];
}

const cut = (value: string | null | undefined, max: number): string | null => {
    const text = value?.trim();
    return text ? text.slice(0, max) : null;
};
const money = (value: number) => Math.min(Math.max(0, Math.round(value)), MAX_INT);

/**
 * The source an order counts under in "orders by campaign": utm_source; without one, the site that
 * linked here (`m.facebook.com`); without that, the network whose click ID the link carried (an
 * in-app browser often sends no referrer). Only an order with none of these is "Direct or unknown".
 */
export function campaignSource(input: {
    utmSource: string | null;
    referrer: string | null;
    fbclid: string | null;
    gclid: string | null;
    ttclid: string | null;
}): string | null {
    const named = cut(input.utmSource, REPORT_FACT_LIMITS.utm) ?? cut(input.referrer, REPORT_FACT_LIMITS.utm);
    if (named) return named;
    if (input.fbclid) return 'facebook';
    if (input.gclid) return 'google';
    return input.ttclid ? 'tiktok' : null;
}

/**
 * The summary row of a placed order. A state reached without a history entry (never expected:
 * Vendure writes both in one transaction) counts from the day the order was placed.
 */
export function buildOrderFact(input: OrderFactInput): OrderFact {
    const transitions = [...input.transitions].sort((a, b) => a.at.getTime() - b.at.getTime());
    const first = (states: readonly string[]) => transitions.find(item => states.includes(item.to));
    const confirmed = first(['Confirmed']);
    const finish = first(['Delivered', 'PartiallyDelivered']);
    const returned = first(['Returned']);
    const cancelled = [...transitions].reverse().find(item => item.to === 'Cancelled');
    const isCancelled = input.state === 'Cancelled';

    const deliveredAt =
        finish?.at ?? (['Delivered', 'PartiallyDelivered'].includes(input.state) ? input.placedAt : null);
    const returnedAt = returned?.at ?? (input.state === 'Returned' ? input.placedAt : null);
    const outcome: DeliveryOutcome | null = deliveredAt
        ? (finish?.to ?? input.state) === 'PartiallyDelivered'
            ? 'partial'
            : 'delivered'
        : returnedAt
          ? 'returned'
          : null;
    const finishedAt = deliveredAt ?? returnedAt;

    const value = money(input.subTotalWithTax + input.shippingWithTax);
    const keptValue = !deliveredAt
        ? 0
        : input.state === 'Returned'
          ? money(input.keptTotal ?? 0)
          : money(input.keptTotal ?? value);
    const lines = isCancelled
        ? []
        : input.lines.filter(line => line.quantity > 0).map(line => ({ ...line, value: money(line.value) }));

    return {
        orderId: input.id,
        legacyOrderId: null,
        placedAt: input.placedAt,
        placedDay: dhakaDateKey(input.placedAt),
        state: input.state.slice(0, REPORT_FACT_LIMITS.state),
        value,
        keptValue,
        items: lines.reduce((sum, line) => sum + line.quantity, 0),
        payment: paymentKind(input.payments, input.paymentChoice),
        source: cut(input.source, REPORT_FACT_LIMITS.source) ?? 'web',
        customerId: input.customerId,
        districtId: cut(input.districtId, REPORT_FACT_LIMITS.districtId),
        courier: courierKey(input.booking),
        confirmedAt: confirmed?.at ?? null,
        confirmedBy: confirmed?.administratorId ?? null,
        cancelledAt: isCancelled ? (cancelled?.at ?? input.placedAt) : null,
        cancelReason: isCancelled ? cut(input.cancelReason, REPORT_FACT_LIMITS.cancelReason) : null,
        deliveredAt,
        returnedAt,
        finishedDay: finishedAt ? dhakaDateKey(finishedAt) : null,
        outcome,
        utmSource: campaignSource(input),
        utmMedium: cut(input.utmMedium, REPORT_FACT_LIMITS.utm),
        utmCampaign: cut(input.utmCampaign, REPORT_FACT_LIMITS.utm),
        salesPageId: cut(input.salesPageId, REPORT_FACT_LIMITS.salesPageId),
        landingPage: cut(input.landingPage, REPORT_FACT_LIMITS.landingPage),
        lines,
    };
}

// ---- Orders imported from WooCommerce (woo_legacy_order) ----

/** Statuses of WooCommerce records that were never orders: never counted. */
export const WOO_EXCLUDED_STATUSES: readonly string[] = ['checkout-draft', 'trash'];

/** WooCommerce statuses that mean one of our states; any other keeps its own name (`processing`…). */
const WOO_STATES: Readonly<Record<string, string>> = {
    completed: 'Delivered',
    refunded: 'Returned',
    returned: 'Returned',
    cancelled: 'Cancelled',
    failed: 'Cancelled',
};

/** The order state an imported WooCommerce order counts as (customer stats and reports). */
export function wooOrderState(status: string): string {
    return WOO_STATES[status] ?? status;
}

/** `wooOrderState` as SQL, for a column holding the WooCommerce status. */
export function wooOrderStateSql(column: string): string {
    const byState = new Map<string, string[]>();
    for (const [status, state] of Object.entries(WOO_STATES)) {
        byState.set(state, [...(byState.get(state) ?? []), status]);
    }
    const cases = [...byState].map(
        ([state, statuses]) =>
            `WHEN ${column} IN (${statuses.map(status => `'${status}'`).join(', ')}) THEN '${state}'`,
    );
    return `CASE ${cases.join(' ')} ELSE ${column} END`;
}

export interface LegacyFactInput {
    id: number;
    placedAt: Date | null;
    status: string;
    currency: string;
    /** Poisha (bigint as text). */
    total: string | number;
    refunded: string | number;
    customerId: number | null;
    /** WooCommerce's payment method ID (`cod`, `bkash`…). */
    paymentMethod: string | null;
    /** Set once the imported order was turned into a live one: then only the live order counts. */
    liveOrderId: number | null;
}

/**
 * The summary row of an imported WooCommerce order, or null when it doesn't count (a draft or
 * trash, no date, or turned into a live order). It has no products, district, courier, campaign
 * or staff, and everything about it happened on the day it was placed. Other currencies count 0.
 */
export function buildLegacyFact(input: LegacyFactInput): OrderFact | null {
    if (!input.placedAt || input.liveOrderId != null || WOO_EXCLUDED_STATUSES.includes(input.status)) {
        return null;
    }
    const state = wooOrderState(input.status).slice(0, REPORT_FACT_LIMITS.state);
    const taka = input.currency === 'BDT';
    const value = taka ? money(Number(input.total)) : 0;
    const outcome: DeliveryOutcome | null =
        state === 'Delivered' ? 'delivered' : state === 'Returned' ? 'returned' : null;
    const placedDay = dhakaDateKey(input.placedAt);
    return {
        orderId: null,
        legacyOrderId: input.id,
        placedAt: input.placedAt,
        placedDay,
        state,
        value,
        keptValue: outcome === 'delivered' && taka ? money(Number(input.total) - Number(input.refunded)) : 0,
        items: 0,
        // No method recorded counts as COD, like a live order with no payment and no choice.
        payment: input.paymentMethod && input.paymentMethod !== 'cod' ? 'prepaid' : 'cod',
        source: 'woo',
        customerId: input.customerId,
        districtId: null,
        courier: null,
        confirmedAt: null,
        confirmedBy: null,
        cancelledAt: state === 'Cancelled' ? input.placedAt : null,
        cancelReason: null,
        deliveredAt: outcome === 'delivered' ? input.placedAt : null,
        returnedAt: outcome === 'returned' ? input.placedAt : null,
        finishedDay: outcome ? placedDay : null,
        outcome,
        utmSource: null,
        utmMedium: null,
        utmCampaign: null,
        salesPageId: null,
        landingPage: null,
        lines: [],
    };
}

// ---- Days, weeks and months ----

export interface ReportBucket {
    /** The day, the Saturday that starts the week, or the first of the month. */
    key: string;
    /** The first and last day of the bucket inside the range. */
    from: string;
    to: string;
    days: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function bucketKey(day: string, grouping: ReportGrouping): string {
    if (grouping === 'day') return day;
    if (grouping === 'month') return `${day.slice(0, 7)}-01`;
    const utc = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
    // The Bangladesh work week starts on Saturday (6).
    const sinceSaturday = (new Date(utc).getUTCDay() + 1) % 7;
    return new Date(utc - sinceSaturday * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Consecutive Dhaka days (`dhakaDayKeys`) put into days, weeks starting on Saturday, or calendar
 * months. Every day is in a bucket, with orders or not, so a chart has no gaps.
 */
export function bucketDays(days: readonly string[], grouping: ReportGrouping): ReportBucket[] {
    const buckets: ReportBucket[] = [];
    for (const day of days) {
        const key = bucketKey(day, grouping);
        const last = buckets[buckets.length - 1];
        if (last?.key === key) {
            last.to = day;
            last.days.push(day);
        } else {
            buckets.push({ key, from: day, to: day, days: [day] });
        }
    }
    return buckets;
}

/** By day up to 31 days, by week up to 120 days, by month beyond. */
export function defaultGrouping(dayCount: number): ReportGrouping {
    if (dayCount <= 31) return 'day';
    return dayCount <= 120 ? 'week' : 'month';
}

// ---- Speed ----

export type VitalRating = 'good' | 'needsWork' | 'poor';

/** Google's limits for the 75th percentile: good up to the first, poor above the second. */
export const VITAL_LIMITS: Readonly<Record<string, readonly [number, number]>> = {
    LCP: [2500, 4000],
    INP: [200, 500],
    CLS: [0.1, 0.25],
};

/** Good, needs work or poor; null for a metric we don't rate. */
export function vitalRating(name: string, p75: number): VitalRating | null {
    const limits = VITAL_LIMITS[name];
    if (!limits) return null;
    if (p75 <= limits[0]) return 'good';
    return p75 <= limits[1] ? 'needsWork' : 'poor';
}
