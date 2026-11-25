/**
 * VAT (roadmap phase 27). Prices include VAT, as is usual in Bangladesh, so nothing is added at
 * checkout: invoices only show how much of what was paid is VAT.
 *
 * - **Rate:** a store setting from 0 (off) to 50 percent, with at most two decimals (7.5, 15).
 * - **Base:** what the customer pays for the products after discounts; the delivery charge is not
 *   part of it (see docs/decisions.md, phase 27).
 * - **Rounding:** the VAT part is `base × rate / (100 + rate)`, rounded to whole taka, half up,
 *   worked out in integers so no floating-point error can creep in.
 */

export const VAT_LIMITS = { maxPercent: 50 } as const;

/** 0 to 50, with at most two decimals. */
export function isVatPercent(value: unknown): value is number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (value < 0 || value > VAT_LIMITS.maxPercent) return false;
    const hundredths = value * 100;
    return Math.abs(Math.round(hundredths) - hundredths) < 1e-9;
}

/**
 * The VAT inside an amount that includes it, in poisha, always whole taka: 15% inside ৳1,150 is
 * ৳150; 15% inside ৳1,000 is ৳130 (130.43 rounded).
 */
export function vatIncluded(minor: number, percent: number): number {
    if (!Number.isSafeInteger(minor) || minor < 0) {
        throw new RangeError(`VAT needs a whole, non-negative amount of poisha, got ${minor}`);
    }
    if (!isVatPercent(percent)) {
        throw new RangeError(`Invalid VAT rate: ${percent}`);
    }
    // In basis points (15% → 1500), so every step is an integer.
    const rate = BigInt(Math.round(percent * 100));
    const numerator = BigInt(minor) * rate;
    // ÷ (10,000 + rate) for the VAT part, ÷ 100 for taka.
    const denominator = (10_000n + rate) * 100n;
    // Half up: ⌊(2n + d) / 2d⌋.
    const taka = (2n * numerator + denominator) / (2n * denominator);
    return Number(taka) * 100;
}
