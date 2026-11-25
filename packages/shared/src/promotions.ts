import { percentOfWholeTaka } from './money';
import { banglaToAsciiDigits, cleanText } from './text';
import { dhakaParts, fromDhaka } from './time';

/**
 * Coupons and automatic promotions (roadmap phase 26): the discount maths, shared by the core's
 * promotion condition and actions and by the tests. Amounts are poisha; every discount is whole
 * taka. The rules are written out in docs/decisions/promotions.md.
 */

/** What a coupon or automatic promotion gives. */
export const COUPON_TYPES = ['fixed', 'percent', 'freeDelivery', 'buyX'] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

/** How a coupon shows in the admin's list. */
export const COUPON_STATUSES = ['active', 'scheduled', 'expired', 'usedUp', 'off', 'needsReview'] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];

export const COUPON_LIMITS = {
    codeMin: 3,
    codeMax: 40,
    name: 80,
    /** Products or categories one coupon can be limited to. */
    targets: 100,
    /** ৳10,00,000: no discount or minimum is larger. */
    maxAmount: 100_000_000,
    maxUses: 1_000_000,
    maxQuantity: 1000,
} as const;

/**
 * A coupon code as stored and compared: Bangla digits become ASCII, letters upper case. Letters,
 * digits, `-` and `_` only, 3 to 40 characters. Null when it isn't a code.
 */
export function normalizeCouponCode(input: string | null | undefined): string | null {
    const code = banglaToAsciiDigits(cleanText(input ?? '')).toUpperCase();
    return /^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(code) ? code : null;
}

/**
 * Splits a whole-taka amount over lines in proportion to their weights, each share a whole number
 * of taka and the shares adding up to the amount exactly. The taka left over after rounding down
 * go, one each, to the lines that lost the largest fraction (the earlier line on a tie).
 */
export function prorateWholeTaka(weights: readonly number[], amount: number): number[] {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total <= 0 || amount <= 0) return weights.map(() => 0);
    const taka = Math.round(amount / 100);
    const exact = weights.map(weight => (taka * weight) / total);
    const shares = exact.map(Math.floor);
    let left = taka - shares.reduce((sum, share) => sum + share, 0);
    const order = exact
        .map((value, index) => ({ index, lost: value - Math.floor(value) }))
        .sort((a, b) => b.lost - a.lost || a.index - b.index);
    for (const { index } of order) {
        if (left <= 0) break;
        shares[index]! += 1;
        left -= 1;
    }
    return shares.map(share => share * 100);
}

export interface PromotionLine {
    /** The line's price before any discount (unit price × quantity), in poisha. */
    price: number;
    quantity: number;
    /** False when the promotion is for other products. */
    eligible: boolean;
}

export interface PromotionRule {
    type: CouponType;
    /** fixed and buyX: poisha off. percent: the percentage. freeDelivery: unused. */
    value: number;
    /** buyX: how many of the chosen products the cart needs. */
    buyQuantity?: number | null;
    /** The items' total (before discounts) the order must reach, in poisha. */
    minimumOrder?: number | null;
}

/** Why a promotion gives nothing on this cart. */
export type PromotionMiss = 'MINIMUM_NOT_REACHED' | 'NOT_FOR_THESE_ITEMS' | 'QUANTITY_NOT_REACHED';

export interface PromotionOutcome {
    miss: PromotionMiss | null;
    /** Poisha off each line, in the order the lines were given; whole taka each. */
    shares: number[];
    /** The sum of the shares. */
    total: number;
    freeDelivery: boolean;
}

/**
 * What a promotion gives on a cart.
 * - **percent:** each line's own discount, rounded half-up to whole taka (the product standard:
 *   percentages round at line level). 15% of three ৳111 lines is ৳17 + ৳17 + ৳17.
 * - **fixed** and **buyX:** the amount, never more than the eligible lines cost, split over them in
 *   whole taka (`prorateWholeTaka`).
 * - **freeDelivery:** nothing off the lines.
 * The minimum order is the total of every line before discounts.
 */
export function promotionOutcome(rule: PromotionRule, lines: readonly PromotionLine[]): PromotionOutcome {
    const none = (miss: PromotionMiss | null, freeDelivery = false): PromotionOutcome => ({
        miss,
        shares: lines.map(() => 0),
        total: 0,
        freeDelivery,
    });
    const itemsTotal = lines.reduce((sum, line) => sum + line.price, 0);
    if (rule.minimumOrder && itemsTotal < rule.minimumOrder) return none('MINIMUM_NOT_REACHED');
    const eligible = lines.filter(line => line.eligible && line.quantity > 0);
    if (!eligible.length) return none('NOT_FOR_THESE_ITEMS');
    if (rule.type === 'freeDelivery') return none(null, true);
    let shares: number[];
    if (rule.type === 'percent') {
        shares = lines.map(line =>
            line.eligible ? Math.min(line.price, percentOfWholeTaka(line.price, rule.value)) : 0,
        );
    } else {
        const quantity = eligible.reduce((sum, line) => sum + line.quantity, 0);
        if (rule.type === 'buyX' && quantity < (rule.buyQuantity ?? 1)) return none('QUANTITY_NOT_REACHED');
        const eligibleTotal = eligible.reduce((sum, line) => sum + line.price, 0);
        // Never more than the lines cost; a part of a taka in their total is never discounted.
        const amount = Math.min(rule.value, Math.floor(eligibleTotal / 100) * 100);
        shares = prorateWholeTaka(
            lines.map(line => (line.eligible ? line.price : 0)),
            amount,
        );
    }
    return { miss: null, shares, total: shares.reduce((sum, share) => sum + share, 0), freeDelivery: false };
}

export interface CouponState {
    enabled: boolean;
    startsAt?: Date | null;
    endsAt?: Date | null;
    used: number;
    totalLimit?: number | null;
    /** Imported with rules we can't copy: off until the merchant reviews it. */
    needsReview?: boolean;
}

/** The one status the admin's list shows. A coupon starts at `startsAt` and stops at `endsAt` exactly. */
export function couponStatus(coupon: CouponState, now: Date): CouponStatus {
    if (coupon.needsReview) return 'needsReview';
    if (!coupon.enabled) return 'off';
    if (coupon.endsAt && coupon.endsAt.getTime() <= now.getTime()) return 'expired';
    if (coupon.totalLimit && coupon.used >= coupon.totalLimit) return 'usedUp';
    if (coupon.startsAt && coupon.startsAt.getTime() > now.getTime()) return 'scheduled';
    return 'active';
}

/** `2026-11-25T23:59` typed as Dhaka time → that moment in UTC. Null when it isn't a date and time. */
export function dhakaInputToDate(input: string | null | undefined): Date | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec((input ?? '').trim());
    if (!match) return null;
    const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
        number,
        number,
        number,
        number,
        number,
    ];
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
    const date = fromDhaka(year, month, day, hour, minute);
    // 31 February rolls over into March: not what was typed.
    return dhakaParts(date).day === day ? date : null;
}

/** A stored moment as the Dhaka date and time a `datetime-local` field shows. */
export function dateToDhakaInput(date: Date | null | undefined): string {
    if (!date) return '';
    const parts = dhakaParts(date);
    const two = (value: number) => String(value).padStart(2, '0');
    return `${parts.year}-${two(parts.month)}-${two(parts.day)}T${two(parts.hour)}:${two(parts.minute)}`;
}

/** Tags staff put on customers; shown translated. Custom tags are kept as typed. */
export const CUSTOMER_TAGS = ['fraud', 'new', 'regular', 'vip'] as const;
export type CustomerTag = (typeof CUSTOMER_TAGS)[number];

export const TAG_LIMITS = { length: 30, perRecord: 10 } as const;

/**
 * Tags as stored on a customer or an order: cleaned, at most 30 characters and 10 tags, no
 * duplicates (whatever the letter case). A built-in tag is stored by its key (`vip`), however it
 * was typed. Characters that have a meaning in a search pattern or in JSON are taken out. Null
 * when a tag is too long or there are too many.
 */
export function normalizeTags(input: readonly string[] | null | undefined): string[] | null {
    const tags: string[] = [];
    for (const raw of input ?? []) {
        const cleaned = cleanText(raw.replace(/["\\%_,]/g, ' '));
        if (!cleaned) continue;
        if ([...cleaned].length > TAG_LIMITS.length) return null;
        const builtIn = CUSTOMER_TAGS.find(tag => tag === cleaned.toLowerCase());
        const tag = builtIn ?? cleaned;
        if (!tags.some(existing => existing.toLowerCase() === tag.toLowerCase())) tags.push(tag);
    }
    return tags.length > TAG_LIMITS.perRecord ? null : tags;
}
