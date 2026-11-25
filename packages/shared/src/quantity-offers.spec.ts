import { describe, expect, it } from 'vitest';
import {
    parseQuantityOffer,
    pickQuantityOffer,
    QUANTITY_OFFER_LIMITS,
    quantityOfferDiscount,
    type QuantityOfferOption,
    quantityOfferPrice,
} from './quantity-offers';

const tk = (taka: number) => taka * 100;
const option = (quantity: number, value: number, isDefault = false): QuantityOfferOption => ({
    quantity,
    value,
    label: { bn: '', en: '' },
    isDefault,
});
const input = (patch: Record<string, unknown> = {}) => ({
    scope: 'product',
    priceType: 'total',
    productIds: ['7'],
    collectionIds: [],
    options: [{ quantity: 2, value: tk(900) }],
    ...patch,
});
const errorsOf = (patch: Record<string, unknown>) => {
    const result = parseQuantityOffer(input(patch));
    return result.ok ? [] : result.errors;
};

describe('parseQuantityOffer', () => {
    it('returns the offer tidy: options in order, one default, clean labels', () => {
        const result = parseQuantityOffer(
            input({
                collectionIds: ['9'],
                options: [
                    { quantity: 4, value: tk(1700), label: { bn: '  সেরা   দাম ', en: 'x'.repeat(40) } },
                    { quantity: 1, value: tk(500), isDefault: true },
                    { quantity: 2, value: tk(900), isDefault: true, label: 'not an object' },
                ],
            }),
        );
        expect(result).toEqual({
            ok: true,
            rules: {
                scope: 'product',
                priceType: 'total',
                productIds: ['7'],
                // Only the IDs of the chosen scope are kept.
                collectionIds: [],
                options: [
                    { quantity: 1, value: tk(500), label: { bn: '', en: '' }, isDefault: true },
                    { quantity: 2, value: tk(900), label: { bn: '', en: '' }, isDefault: false },
                    {
                        quantity: 4,
                        value: tk(1700),
                        label: { bn: 'সেরা দাম', en: 'x'.repeat(QUANTITY_OFFER_LIMITS.label) },
                        isDefault: false,
                    },
                ],
            },
        });
    });

    it('makes the first option the default when none is marked', () => {
        const result = parseQuantityOffer(
            input({
                options: [
                    { quantity: 3, value: tk(1300) },
                    { quantity: 2, value: tk(900) },
                ],
            }),
        );
        expect(result.ok && result.rules.options.map(o => o.isDefault)).toEqual([true, false]);
    });

    it('accepts percentages for categories and for every product', () => {
        const categories = parseQuantityOffer(
            input({
                scope: 'categories',
                priceType: 'percent',
                productIds: ['7'],
                collectionIds: ['3', '3', 4, 'bad id!'],
                options: [
                    { quantity: 1, value: 0 },
                    { quantity: 2, value: 7.5 },
                ],
            }),
        );
        expect(categories.ok && categories.rules).toMatchObject({
            scope: 'categories',
            productIds: [],
            collectionIds: ['3', '4'],
        });
        const all = parseQuantityOffer(
            input({ scope: 'all', priceType: 'percent', options: [{ quantity: 2, value: 10 }] }),
        );
        expect(all.ok && all.rules).toMatchObject({ scope: 'all', productIds: [], collectionIds: [] });
    });

    it('says what is wrong, by field', () => {
        expect(parseQuantityOffer(null)).toEqual({
            ok: false,
            errors: [
                { path: 'scope', code: 'invalid' },
                { path: 'priceType', code: 'invalid' },
                { path: 'options', code: 'required' },
            ],
        });
        expect(errorsOf({ productIds: [] })).toEqual([{ path: 'productIds', code: 'chooseProduct' }]);
        expect(errorsOf({ productIds: 'x' })).toEqual([{ path: 'productIds', code: 'chooseProduct' }]);
        expect(errorsOf({ productIds: ['1', '2'] })).toEqual([{ path: 'productIds', code: 'chooseProduct' }]);
        expect(
            errorsOf({ scope: 'categories', priceType: 'percent', options: [{ quantity: 2, value: 5 }] }),
        ).toEqual([{ path: 'collectionIds', code: 'chooseCategory' }]);
        expect(errorsOf({ scope: 'all' })).toEqual([{ path: 'priceType', code: 'totalNeedsProduct' }]);
        expect(errorsOf({ scope: 'categories', collectionIds: ['1'] })).toEqual([
            { path: 'priceType', code: 'totalNeedsProduct' },
        ]);
        const many = Array.from({ length: QUANTITY_OFFER_LIMITS.targets + 1 }, (_, index) =>
            String(index + 1),
        );
        expect(
            errorsOf({
                scope: 'categories',
                priceType: 'percent',
                collectionIds: many,
                options: [{ quantity: 2, value: 5 }],
            }),
        ).toEqual([{ path: 'collectionIds', code: 'tooMany' }]);
    });

    it('checks every option', () => {
        expect(errorsOf({ options: 'none' })).toEqual([{ path: 'options', code: 'required' }]);
        const seven = Array.from({ length: 7 }, (_, index) => ({ quantity: index + 1, value: tk(100) }));
        expect(errorsOf({ options: seven })).toEqual([{ path: 'options', code: 'tooMany' }]);
        expect(
            errorsOf({
                options: [
                    { quantity: 2, value: tk(900) },
                    { quantity: 2, value: tk(800) },
                    { quantity: 0, value: tk(100) },
                    { quantity: 1.5, value: tk(100) },
                    { quantity: 100, value: tk(100) },
                    'not an option',
                ],
            }),
        ).toEqual([
            { path: 'options.1.quantity', code: 'duplicate' },
            { path: 'options.2.quantity', code: 'invalid' },
            { path: 'options.3.quantity', code: 'invalid' },
            { path: 'options.4.quantity', code: 'invalid' },
            { path: 'options.5.quantity', code: 'invalid' },
            { path: 'options.5.value', code: 'invalid' },
        ]);
        // A pack's price is whole taka, above zero, within the limit.
        for (const value of [0, -100, 950, 1.5, QUANTITY_OFFER_LIMITS.maxAmount + 100, 'x']) {
            expect(errorsOf({ options: [{ quantity: 2, value }] })).toEqual([
                { path: 'options.0.value', code: 'invalid' },
            ]);
        }
        // A percentage is from 0 to under 100, with at most two decimals.
        for (const value of [-1, 100, 12.345, Number.NaN]) {
            expect(errorsOf({ priceType: 'percent', options: [{ quantity: 2, value }] })).toEqual([
                { path: 'options.0.value', code: 'invalid' },
            ]);
        }
        expect(errorsOf({ priceType: 'percent', options: [{ quantity: 2, value: 12.25 }] })).toEqual([]);
    });
});

describe('quantityOfferDiscount', () => {
    const packs = [option(1, tk(500)), option(2, tk(900)), option(4, tk(1700))];

    it('charges the pack price for exactly that many', () => {
        expect(quantityOfferDiscount('total', packs, 1, tk(500))).toBe(0);
        expect(quantityOfferDiscount('total', packs, 2, tk(1000))).toBe(tk(100));
        expect(quantityOfferDiscount('total', packs, 4, tk(2000))).toBe(tk(300));
    });

    it('covers the pieces with the largest option that fits, again and again', () => {
        // 3 = a "2" and a "1"; 5 = a "4" and a "1"; 6 = a "4" and a "2"; 8 = two "4".
        expect(quantityOfferDiscount('total', packs, 3, tk(1500))).toBe(tk(100));
        expect(quantityOfferDiscount('total', packs, 5, tk(2500))).toBe(tk(300));
        expect(quantityOfferDiscount('total', packs, 6, tk(3000))).toBe(tk(400));
        expect(quantityOfferDiscount('total', packs, 8, tk(4000))).toBe(tk(600));
        // Without a "1" option, the piece left over is at the normal price.
        expect(quantityOfferDiscount('total', [option(2, tk(900))], 3, tk(1500))).toBe(tk(100));
        expect(quantityOfferDiscount('total', [option(2, tk(900))], 1, tk(500))).toBe(0);
    });

    it('prices mixed variations at their average, keeping part of a taka', () => {
        // ৳111 + ৳150: the pack of two is ৳200, so ৳61 comes off.
        expect(quantityOfferDiscount('total', [option(2, tk(200))], 2, tk(261))).toBe(tk(61));
        // ৳111 + ৳111 + ৳150 = ৳372: two average pieces are ৳248.
        expect(quantityOfferDiscount('total', [option(2, tk(200))], 3, tk(372))).toBe(tk(48));
        // ৳100 + ৳100 + ৳101: two average pieces are ৳200.67; ৳0.67 stays with the shop.
        expect(quantityOfferDiscount('total', [option(2, tk(150))], 3, tk(301))).toBe(tk(50));
    });

    it('never raises a price, and never takes more than the pieces cost', () => {
        // A pack priced above what the pieces cost gives nothing.
        expect(quantityOfferDiscount('total', [option(2, tk(1200))], 2, tk(1000))).toBe(0);
        expect(quantityOfferDiscount('percent', [option(1, 99.99)], 1, 150)).toBe(100);
        expect(quantityOfferDiscount('total', packs, 0, 0)).toBe(0);
        expect(quantityOfferDiscount('total', packs, 2, 0)).toBe(0);
        expect(quantityOfferDiscount('total', packs, -1, tk(500))).toBe(0);
    });

    it('rounds a percentage to whole taka, half up, once for the product', () => {
        const percents = [option(1, 0), option(2, 5), option(3, 12.5)];
        expect(quantityOfferDiscount('percent', percents, 1, tk(111))).toBe(0);
        // 5% of ৳222 is ৳11.10.
        expect(quantityOfferDiscount('percent', percents, 2, tk(222))).toBe(tk(11));
        // 12.5% of ৳333 is ৳41.63.
        expect(quantityOfferDiscount('percent', percents, 3, tk(333))).toBe(tk(42));
        // Five: ৳41.63 for three and ৳11.10 for two: ৳52.73.
        expect(quantityOfferDiscount('percent', percents, 5, tk(555))).toBe(tk(53));
        // 5% of ৳250 is ৳12.50: half a taka rounds up.
        expect(quantityOfferDiscount('percent', [option(2, 5)], 2, tk(250))).toBe(tk(13));
    });
});

describe('quantityOfferPrice', () => {
    it('is what the order is charged when every piece costs the same', () => {
        expect(quantityOfferPrice('total', option(2, tk(900)), tk(500))).toBe(tk(900));
        // Never shown above the normal price.
        expect(quantityOfferPrice('total', option(2, tk(1200)), tk(500))).toBe(tk(1000));
        expect(quantityOfferPrice('percent', option(2, 5), tk(111))).toBe(tk(211));
        expect(quantityOfferPrice('percent', option(1, 0), tk(111))).toBe(tk(111));
        for (const [type, opt, unit] of [
            ['total', option(4, tk(1700)), tk(500)],
            ['percent', option(3, 12.5), tk(111)],
        ] as const) {
            const normal = unit * opt.quantity;
            expect(quantityOfferPrice(type, opt, unit)).toBe(
                normal - quantityOfferDiscount(type, [opt], opt.quantity, normal),
            );
        }
    });
});

describe('pickQuantityOffer', () => {
    const offers = [
        { id: 1, scope: 'all' as const, productIds: [], collectionIds: [] },
        { id: 2, scope: 'categories' as const, productIds: [], collectionIds: ['10', '11'] },
        { id: 3, scope: 'product' as const, productIds: ['7'], collectionIds: [] },
        { id: 4, scope: 'categories' as const, productIds: [], collectionIds: ['11'] },
        { id: '5', scope: 'product' as const, productIds: ['7'], collectionIds: [] },
    ];

    it('prefers the product’s own offer, then a category’s, then the general one; the newest of a kind', () => {
        expect(pickQuantityOffer(offers, '7', ['11'])?.id).toBe('5');
        expect(pickQuantityOffer(offers, '8', ['11'])?.id).toBe(4);
        expect(pickQuantityOffer(offers, '8', ['10'])?.id).toBe(2);
        expect(pickQuantityOffer(offers, '8', [])?.id).toBe(1);
    });

    it('gives null when nothing fits', () => {
        expect(pickQuantityOffer(offers.slice(1), '8', ['99'])).toBeNull();
        expect(pickQuantityOffer([], '7', [])).toBeNull();
    });
});
