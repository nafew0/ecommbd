/**
 * Returns, exchanges and lost-parcel claims (roadmap phase 25). Shared by the server and the
 * merchant admin. Money is integer poisha.
 */

/** Why a parcel or an item came back. */
export const RETURN_REASONS = [
    'refused',
    'unreachable',
    'wrongItem',
    'damaged',
    'sizeIssue',
    'changedMind',
    'other',
] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

export function isReturnReason(value: unknown): value is ReturnReason {
    return (RETURN_REASONS as readonly unknown[]).includes(value);
}

/**
 * What a return record is:
 * - `returned`: the whole parcel came back undelivered;
 * - `partial`: the customer kept some items, the rest came back;
 * - `afterDelivery`: items came back after the order was delivered.
 */
export const RETURN_KINDS = ['returned', 'partial', 'afterDelivery'] as const;
export type ReturnKind = (typeof RETURN_KINDS)[number];

export const RETURN_STATUSES = ['awaiting', 'received'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

/** The delivery charge of an exchange order: none, the usual delivery rules, or one fixed amount. */
export const EXCHANGE_DELIVERY_RULES = ['free', 'normal', 'fixed'] as const;
export type ExchangeDeliveryRule = (typeof EXCHANGE_DELIVERY_RULES)[number];

/** When a cash-on-delivery payment counts as received: at delivery, or when the courier pays out. */
export const COD_SETTLE_RULES = ['delivery', 'payout'] as const;
export type CodSettleRule = (typeof COD_SETTLE_RULES)[number];

export const CLAIM_STATUSES = ['open', 'claimed', 'paid', 'rejected'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export function isClaimStatus(value: unknown): value is ClaimStatus {
    return (CLAIM_STATUSES as readonly unknown[]).includes(value);
}

/** `lateReason`: why staff accept a return after the return window (phase 27). */
export const RETURN_LIMITS = {
    note: 500,
    maxCharge: 1_000_000_00,
    windowDays: 365,
    lateReason: 200,
} as const;

/**
 * The charge to put on an exchange order. `null` means "use the delivery rules" (nothing is
 * overridden).
 */
export function exchangeDeliveryCharge(rule: ExchangeDeliveryRule, fixed: number): number | null {
    if (rule === 'free') return 0;
    if (rule === 'fixed') return Math.max(0, fixed);
    return null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** True when a return comes later than the store's return window. 0 days means no limit. */
export function returnWindowPassed(
    deliveredAt: Date | null,
    windowDays: number,
    now: Date = new Date(),
): boolean {
    if (!deliveredAt || windowDays <= 0) return false;
    return now.getTime() - deliveredAt.getTime() > windowDays * DAY_MS;
}

export interface ReturnLineSplit {
    quantity: number;
    restock: number;
    damaged: number;
}

/** Each unit that came back is put on the shelf or written off: nothing more, nothing less. */
export function validReturnSplit(line: ReturnLineSplit): boolean {
    return (
        Number.isSafeInteger(line.restock) &&
        Number.isSafeInteger(line.damaged) &&
        line.restock >= 0 &&
        line.damaged >= 0 &&
        line.restock + line.damaged === line.quantity
    );
}

export interface PartialLine {
    quantity: number;
    proratedLinePriceWithTax: number;
    delivered: number;
}

/**
 * On a partial delivery: the price of what the customer kept (discounts included), whole taka.
 * The delivery charge and COD fee are added by the caller: the customer pays them once they keep
 * anything.
 */
export function keptGoodsValue(lines: PartialLine[]): number {
    let total = 0;
    for (const line of lines) {
        if (line.quantity <= 0 || line.delivered <= 0) continue;
        const kept = Math.min(line.delivered, line.quantity);
        total +=
            kept === line.quantity
                ? line.proratedLinePriceWithTax
                : Math.round((line.proratedLinePriceWithTax * kept) / line.quantity / 100) * 100;
    }
    return total;
}
