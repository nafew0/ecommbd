import { describe, expect, it } from 'vitest';
import {
    couponStatus,
    dateToDhakaInput,
    dhakaInputToDate,
    normalizeCouponCode,
    normalizeTags,
    type PromotionLine,
    promotionOutcome,
    prorateWholeTaka,
} from './promotions';

const taka = (amount: number) => amount * 100;
const line = (price: number, quantity = 1, eligible = true): PromotionLine => ({
    price: taka(price),
    quantity,
    eligible,
});

describe('normalizeCouponCode', () => {
    it('upper-cases, trims and reads Bangla digits', () => {
        expect(normalizeCouponCode('  eid20 ')).toBe('EID20');
        expect(normalizeCouponCode('eid২০')).toBe('EID20');
        expect(normalizeCouponCode('NEW-USER_1')).toBe('NEW-USER_1');
    });

    it('refuses what is not a code', () => {
        for (const bad of ['', null, undefined, 'ab', 'a b c', '-ABC', 'ঈদ২০', 'A'.repeat(41), "A' OR 1=1"]) {
            expect(normalizeCouponCode(bad)).toBeNull();
        }
    });
});

describe('prorateWholeTaka', () => {
    it('gives every line whole taka that add up to the amount', () => {
        expect(prorateWholeTaka([11100, 11100, 11100], taka(50))).toEqual([1700, 1700, 1600]);
        expect(prorateWholeTaka([taka(100), taka(300)], taka(50))).toEqual([1300, 3700]);
        expect(prorateWholeTaka([taka(1), taka(1), taka(1)], taka(1))).toEqual([100, 0, 0]);
    });

    it('gives the spare taka to the largest lost fraction, the earlier line on a tie', () => {
        // 10 over 3:3:1 → 4.28, 4.28, 1.43: the third line lost the most.
        expect(prorateWholeTaka([300, 300, 100], taka(10))).toEqual([400, 400, 200]);
        expect(prorateWholeTaka([100, 100], taka(1))).toEqual([100, 0]);
    });

    it('gives nothing without weights or an amount', () => {
        expect(prorateWholeTaka([0, 0], taka(10))).toEqual([0, 0]);
        expect(prorateWholeTaka([100, 100], 0)).toEqual([0, 0]);
        expect(prorateWholeTaka([], taka(10))).toEqual([]);
    });
});

describe('promotionOutcome', () => {
    it('percent: each line rounds half-up to whole taka', () => {
        // 15% of ৳111 is ৳16.65 → ৳17 a line; ৳51 on ৳333, not ৳49.95.
        const outcome = promotionOutcome({ type: 'percent', value: 15 }, [line(111), line(111), line(111)]);
        expect(outcome).toEqual({ miss: null, shares: [1700, 1700, 1700], total: 5100, freeDelivery: false });
        // 10% of ৳105 is ৳10.50 → ৳11; of ৳104 is ৳10.40 → ৳10.
        expect(promotionOutcome({ type: 'percent', value: 10 }, [line(105), line(104)]).shares).toEqual([
            1100, 1000,
        ]);
        expect(promotionOutcome({ type: 'percent', value: 7.5 }, [line(1350)]).total).toBe(10100);
    });

    it('percent: only on the chosen products, and never more than the line', () => {
        expect(
            promotionOutcome({ type: 'percent', value: 50 }, [line(100), line(200, 1, false)]).shares,
        ).toEqual([5000, 0]);
        expect(promotionOutcome({ type: 'percent', value: 100 }, [line(99)]).total).toBe(9900);
    });

    it('fixed: split over the lines in whole taka', () => {
        const outcome = promotionOutcome({ type: 'fixed', value: taka(50) }, [
            line(111),
            line(111),
            line(111),
        ]);
        expect(outcome.shares).toEqual([1700, 1700, 1600]);
        expect(outcome.total).toBe(5000);
        expect(
            promotionOutcome({ type: 'fixed', value: taka(100) }, [line(300), line(500, 2, false), line(100)])
                .shares,
        ).toEqual([7500, 0, 2500]);
    });

    it('fixed: never more than the eligible lines cost', () => {
        const outcome = promotionOutcome({ type: 'fixed', value: taka(500) }, [
            line(120),
            line(80),
            line(900, 1, false),
        ]);
        expect(outcome.shares).toEqual([12000, 8000, 0]);
        // A part of a taka in a price is never discounted: the total stays what it was past the taka.
        expect(
            promotionOutcome({ type: 'fixed', value: taka(500) }, [
                { price: 9950, quantity: 1, eligible: true },
            ]).total,
        ).toBe(9900);
    });

    it('minimum order: the total of every line before discounts', () => {
        const rule = { type: 'fixed' as const, value: taka(50), minimumOrder: taka(500) };
        expect(promotionOutcome(rule, [line(499)])).toEqual({
            miss: 'MINIMUM_NOT_REACHED',
            shares: [0],
            total: 0,
            freeDelivery: false,
        });
        expect(promotionOutcome(rule, [line(500)]).total).toBe(5000);
        // Other products count toward the minimum, though the discount isn't on them.
        expect(promotionOutcome(rule, [line(100), line(400, 1, false)]).shares).toEqual([5000, 0]);
    });

    it('needs one of the chosen products in the cart', () => {
        expect(promotionOutcome({ type: 'percent', value: 10 }, [line(100, 1, false)]).miss).toBe(
            'NOT_FOR_THESE_ITEMS',
        );
        expect(promotionOutcome({ type: 'fixed', value: taka(10) }, []).miss).toBe('NOT_FOR_THESE_ITEMS');
        expect(promotionOutcome({ type: 'fixed', value: taka(10) }, [line(100, 0)]).miss).toBe(
            'NOT_FOR_THESE_ITEMS',
        );
    });

    it('buy X: the amount off once the cart has X of the chosen products', () => {
        const rule = { type: 'buyX' as const, value: taka(100), buyQuantity: 3 };
        expect(promotionOutcome(rule, [line(400, 2), line(300, 1, false)]).miss).toBe('QUANTITY_NOT_REACHED');
        expect(promotionOutcome(rule, [line(400, 2), line(200, 1)]).shares).toEqual([6700, 3300]);
        // Once per order, however many are bought.
        expect(promotionOutcome(rule, [line(1200, 6)]).total).toBe(10000);
        expect(promotionOutcome({ type: 'buyX', value: taka(20) }, [line(100)]).total).toBe(2000);
    });

    it('free delivery: nothing off the lines', () => {
        expect(promotionOutcome({ type: 'freeDelivery', value: 0 }, [line(100)])).toEqual({
            miss: null,
            shares: [0],
            total: 0,
            freeDelivery: true,
        });
        expect(
            promotionOutcome({ type: 'freeDelivery', value: 0, minimumOrder: taka(1000) }, [line(100)])
                .freeDelivery,
        ).toBe(false);
    });
});

describe('couponStatus', () => {
    const now = new Date('2026-11-25T12:00:00Z');
    const base = { enabled: true, used: 0 };

    it('follows the switch, the dates and the limit', () => {
        expect(couponStatus(base, now)).toBe('active');
        expect(couponStatus({ ...base, enabled: false }, now)).toBe('off');
        expect(couponStatus({ ...base, needsReview: true, enabled: false }, now)).toBe('needsReview');
        expect(couponStatus({ ...base, used: 5, totalLimit: 5 }, now)).toBe('usedUp');
        expect(couponStatus({ ...base, used: 4, totalLimit: 5 }, now)).toBe('active');
    });

    it('starts and ends on the minute, in Dhaka time', () => {
        // Ends at midnight on the 26th in Dhaka: 18:00 UTC on the 25th.
        const endsAt = dhakaInputToDate('2026-11-26T00:00')!;
        expect(endsAt.toISOString()).toBe('2026-11-25T18:00:00.000Z');
        expect(couponStatus({ ...base, endsAt }, new Date('2026-11-25T17:59:59Z'))).toBe('active');
        expect(couponStatus({ ...base, endsAt }, new Date('2026-11-25T18:00:00Z'))).toBe('expired');
        const startsAt = dhakaInputToDate('2026-11-26T00:00')!;
        expect(couponStatus({ ...base, startsAt }, new Date('2026-11-25T17:59:59Z'))).toBe('scheduled');
        expect(couponStatus({ ...base, startsAt }, new Date('2026-11-25T18:00:00Z'))).toBe('active');
    });
});

describe('Dhaka date fields', () => {
    it('reads a date and time as Dhaka time', () => {
        expect(dhakaInputToDate('2026-11-25T23:59')?.toISOString()).toBe('2026-11-25T17:59:00.000Z');
        expect(dhakaInputToDate(' 2026-01-01T00:00 ')?.toISOString()).toBe('2025-12-31T18:00:00.000Z');
    });

    it('refuses what is not a date and time', () => {
        for (const bad of [
            '',
            null,
            undefined,
            '2026-11-25',
            '2026-13-01T00:00',
            '2026-02-31T10:00',
            '2026-11-25T24:00',
            '2026-11-25T10:60',
            '2026-00-10T10:00',
            '2026-11-00T10:00',
            '2026-11-32T10:00',
        ]) {
            expect(dhakaInputToDate(bad)).toBeNull();
        }
    });

    it('shows a stored moment in Dhaka time', () => {
        expect(dateToDhakaInput(new Date('2026-11-25T17:59:00Z'))).toBe('2026-11-25T23:59');
        expect(dateToDhakaInput(new Date('2025-12-31T18:05:00Z'))).toBe('2026-01-01T00:05');
        expect(dateToDhakaInput(null)).toBe('');
    });
});

describe('normalizeTags', () => {
    it('cleans, removes duplicates and stores built-in tags by key', () => {
        expect(normalizeTags([' VIP ', 'vip', 'Wholesale', 'wholesale', '', 'পাইকারি'])).toEqual([
            'vip',
            'Wholesale',
            'পাইকারি',
        ]);
        expect(normalizeTags(null)).toEqual([]);
        expect(normalizeTags(undefined)).toEqual([]);
    });

    it('takes out characters with a meaning in a search or in JSON', () => {
        expect(normalizeTags(['50%_off"\\,x'])).toEqual(['50 off x']);
    });

    it('refuses a tag that is too long, or too many tags', () => {
        expect(normalizeTags(['x'.repeat(31)])).toBeNull();
        expect(normalizeTags(['ক'.repeat(30)])).toHaveLength(1);
        expect(normalizeTags(Array.from({ length: 11 }, (_, index) => `tag ${index}`))).toBeNull();
        expect(normalizeTags(Array.from({ length: 10 }, (_, index) => `tag ${index}`))).toHaveLength(10);
    });
});
