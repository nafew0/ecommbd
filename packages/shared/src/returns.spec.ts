import { describe, expect, it } from 'vitest';
import { takaToMinor } from './money';
import {
    exchangeDeliveryCharge,
    isClaimStatus,
    isReturnReason,
    keptGoodsValue,
    returnWindowPassed,
    validReturnSplit,
} from './returns';

const tk = takaToMinor;
const DAY = 24 * 60 * 60 * 1000;

describe('returns', () => {
    it('knows its reasons and claim statuses', () => {
        expect(isReturnReason('refused')).toBe(true);
        expect(isReturnReason('bored')).toBe(false);
        expect(isClaimStatus('paid')).toBe(true);
        expect(isClaimStatus('lost')).toBe(false);
    });

    it('sets the delivery charge of an exchange by the store rule', () => {
        expect(exchangeDeliveryCharge('free', tk(80))).toBe(0);
        expect(exchangeDeliveryCharge('fixed', tk(80))).toBe(tk(80));
        expect(exchangeDeliveryCharge('fixed', -5)).toBe(0);
        expect(exchangeDeliveryCharge('normal', tk(80))).toBeNull();
    });

    it('warns after the return window, and never with no limit', () => {
        const now = new Date('2026-11-25T06:00:00Z');
        expect(returnWindowPassed(new Date(now.getTime() - 6 * DAY), 7, now)).toBe(false);
        expect(returnWindowPassed(new Date(now.getTime() - 8 * DAY), 7, now)).toBe(true);
        expect(returnWindowPassed(new Date(now.getTime() - 800 * DAY), 0, now)).toBe(false);
        expect(returnWindowPassed(null, 7, now)).toBe(false);
    });

    it('accepts a split only when every unit is restocked or damaged', () => {
        expect(validReturnSplit({ quantity: 3, restock: 2, damaged: 1 })).toBe(true);
        expect(validReturnSplit({ quantity: 3, restock: 3, damaged: 0 })).toBe(true);
        expect(validReturnSplit({ quantity: 3, restock: 1, damaged: 1 })).toBe(false);
        expect(validReturnSplit({ quantity: 3, restock: 4, damaged: -1 })).toBe(false);
        expect(validReturnSplit({ quantity: 3, restock: 1.5, damaged: 1.5 })).toBe(false);
    });

    it('prices what the customer kept, discounts included', () => {
        expect(
            keptGoodsValue([
                { quantity: 2, proratedLinePriceWithTax: tk(1800), delivered: 1 },
                { quantity: 1, proratedLinePriceWithTax: tk(500), delivered: 1 },
                { quantity: 3, proratedLinePriceWithTax: tk(1000), delivered: 0 },
                { quantity: 3, proratedLinePriceWithTax: tk(1000), delivered: 2 },
                { quantity: 0, proratedLinePriceWithTax: 0, delivered: 0 },
            ]),
        ).toBe(tk(900) + tk(500) + tk(667));
        expect(keptGoodsValue([{ quantity: 1, proratedLinePriceWithTax: tk(500), delivered: 5 }])).toBe(
            tk(500),
        );
    });
});
