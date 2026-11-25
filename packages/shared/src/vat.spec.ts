import { describe, expect, it } from 'vitest';
import { isVatPercent, vatIncluded } from './vat';

describe('VAT rate', () => {
    it('takes 0 to 50 percent with at most two decimals', () => {
        for (const rate of [0, 5, 7.5, 10, 15, 12.25, 50]) expect(isVatPercent(rate)).toBe(true);
        for (const rate of [-1, 50.01, 7.555, Number.NaN, Number.POSITIVE_INFINITY, '15', null])
            expect(isVatPercent(rate)).toBe(false);
    });
});

describe('VAT included in a price', () => {
    it('is the price × rate / (100 + rate), in whole taka', () => {
        // ৳1,150 at 15%: ৳1,000 + ৳150 VAT, exactly.
        expect(vatIncluded(115_000, 15)).toBe(15_000);
        // ৳1,000 at 15%: ৳130.43 → ৳130.
        expect(vatIncluded(100_000, 15)).toBe(13_000);
        // ৳1,075 at 7.5%: ৳75 exactly.
        expect(vatIncluded(107_500, 7.5)).toBe(7_500);
        expect(vatIncluded(0, 15)).toBe(0);
        expect(vatIncluded(250_000, 0)).toBe(0);
    });

    it('rounds half a taka up', () => {
        // ৳3 at 20%: ৳0.50 → ৳1. ৳9 at 20%: ৳1.50 → ৳2.
        expect(vatIncluded(300, 20)).toBe(100);
        expect(vatIncluded(900, 20)).toBe(200);
        // Just under half stays down: ৳2 at 20% is ৳0.33.
        expect(vatIncluded(200, 20)).toBe(0);
    });

    it('stays exact for large amounts', () => {
        // ৳1 crore at 15%: ৳13,04,347.83 → ৳13,04,348.
        expect(vatIncluded(1_000_000_000, 15)).toBe(130_434_800);
    });

    it('refuses amounts that are not whole poisha and rates out of range', () => {
        expect(() => vatIncluded(-100, 15)).toThrow(RangeError);
        expect(() => vatIncluded(10.5, 15)).toThrow(RangeError);
        expect(() => vatIncluded(100, 60)).toThrow(RangeError);
    });
});
