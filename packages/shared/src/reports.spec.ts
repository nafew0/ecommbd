import { describe, expect, it } from 'vitest';
import {
    bucketDays,
    buildLegacyFact,
    buildOrderFact,
    campaignSource,
    courierKey,
    defaultGrouping,
    type LegacyFactInput,
    type OrderFactInput,
    paymentKind,
    vitalRating,
    wooOrderState,
    wooOrderStateSql,
} from './reports';
import { fromDhaka } from './time';

const at = (day: number, hour = 12, minute = 0) => fromDhaka(2026, 11, day, hour, minute);

function order(overrides: Partial<OrderFactInput> = {}): OrderFactInput {
    return {
        id: 7,
        placedAt: at(10),
        state: 'PaymentAuthorized',
        subTotalWithTax: 100_000,
        shippingWithTax: 6_000,
        keptTotal: null,
        paymentChoice: null,
        source: 'web',
        customerId: 3,
        districtId: 'BD3026',
        cancelReason: null,
        utmSource: 'facebook',
        utmMedium: 'paid',
        utmCampaign: 'eid',
        referrer: null,
        fbclid: null,
        gclid: null,
        ttclid: null,
        salesPageId: null,
        landingPage: '/s/honey/',
        payments: [{ method: 'bd-cod', state: 'Authorized' }],
        transitions: [],
        booking: null,
        lines: [
            { productId: 1, productVariantId: 11, quantity: 2, value: 80_000 },
            { productId: 2, productVariantId: 21, quantity: 1, value: 20_000 },
        ],
        ...overrides,
    };
}

const moves = (...steps: Array<[string, Date, number?]>) =>
    steps.map(([to, when, administratorId]) => ({ to, at: when, administratorId: administratorId ?? null }));

describe('buildOrderFact', () => {
    it('describes a new order: value, items, payment and where it came from', () => {
        const fact = buildOrderFact(order());
        expect(fact).toMatchObject({
            orderId: 7,
            legacyOrderId: null,
            placedDay: '2026-11-10',
            state: 'PaymentAuthorized',
            value: 106_000,
            keptValue: 0,
            items: 3,
            payment: 'cod',
            source: 'web',
            districtId: 'BD3026',
            courier: null,
            confirmedAt: null,
            finishedDay: null,
            outcome: null,
            utmCampaign: 'eid',
            landingPage: '/s/honey/',
        });
        expect(fact.lines).toHaveLength(2);
    });

    it('counts an order at 23:30 Dhaka time on that Dhaka day, not the UTC one', () => {
        const late = at(10, 23, 30);
        expect(late.toISOString()).toBe('2026-11-10T17:30:00.000Z');
        const fact = buildOrderFact(
            order({ placedAt: late, state: 'Delivered', transitions: moves(['Delivered', at(11, 0, 10)]) }),
        );
        expect(fact.placedDay).toBe('2026-11-10');
        expect(fact.finishedDay).toBe('2026-11-11');
    });

    it('finishes a delivered order on its first delivery, whoever confirmed it', () => {
        const fact = buildOrderFact(
            order({
                state: 'Delivered',
                transitions: moves(
                    ['Delivered', at(14)],
                    ['Confirmed', at(11), 5],
                    ['Packed', at(12)],
                    ['Shipped', at(13)],
                ),
                booking: { courier: 'steadfast', courierName: null },
            }),
        );
        expect(fact).toMatchObject({
            confirmedAt: at(11),
            confirmedBy: 5,
            deliveredAt: at(14),
            returnedAt: null,
            finishedDay: '2026-11-14',
            outcome: 'delivered',
            keptValue: 106_000,
            courier: 'steadfast',
        });
    });

    it('counts what the customer kept after a partial delivery', () => {
        const fact = buildOrderFact(
            order({
                state: 'PartiallyDelivered',
                keptTotal: 86_000,
                transitions: moves(['PartiallyDelivered', at(13)]),
            }),
        );
        expect(fact).toMatchObject({ outcome: 'partial', keptValue: 86_000, finishedDay: '2026-11-13' });
    });

    it('keeps the delivery day of an order returned after delivery, and only what was kept', () => {
        const fact = buildOrderFact(
            order({
                state: 'Returned',
                keptTotal: 0,
                transitions: moves(['Delivered', at(13)], ['Returned', at(18)]),
            }),
        );
        expect(fact).toMatchObject({
            outcome: 'delivered',
            finishedDay: '2026-11-13',
            returnedAt: at(18),
            keptValue: 0,
        });
        // Returned after delivery with nothing recorded as kept: nothing kept.
        const unknown = buildOrderFact(
            order({ state: 'Returned', transitions: moves(['Delivered', at(13)], ['Returned', at(18)]) }),
        );
        expect(unknown.keptValue).toBe(0);
    });

    it('finishes a parcel that came back undelivered on its return day, with nothing kept', () => {
        const fact = buildOrderFact(
            order({
                state: 'Returned',
                keptTotal: 0,
                transitions: moves(['Shipped', at(12)], ['Returned', at(15)]),
            }),
        );
        expect(fact).toMatchObject({
            outcome: 'returned',
            finishedDay: '2026-11-15',
            deliveredAt: null,
            keptValue: 0,
        });
    });

    it('keeps the cancel reason and time, and no lines, for a cancelled order', () => {
        const fact = buildOrderFact(
            order({
                state: 'Cancelled',
                cancelReason: 'fake',
                transitions: moves(['Cancelled', at(10, 13)], ['Cancelled', at(10, 14)]),
            }),
        );
        expect(fact).toMatchObject({
            cancelledAt: at(10, 14),
            cancelReason: 'fake',
            lines: [],
            items: 0,
            outcome: null,
        });
        // A cancel reason on an order that is not cancelled is not counted.
        expect(buildOrderFact(order({ cancelReason: 'fake' })).cancelReason).toBeNull();
    });

    it('counts a state reached without a history entry from the day the order was placed', () => {
        expect(buildOrderFact(order({ state: 'Delivered' }))).toMatchObject({
            deliveredAt: at(10),
            outcome: 'delivered',
            finishedDay: '2026-11-10',
        });
        expect(buildOrderFact(order({ state: 'PartiallyDelivered' })).outcome).toBe('partial');
        expect(buildOrderFact(order({ state: 'Returned' }))).toMatchObject({
            returnedAt: at(10),
            outcome: 'returned',
        });
        expect(buildOrderFact(order({ state: 'Cancelled' })).cancelledAt).toEqual(at(10));
    });

    it('leaves out empty lines, cuts long text and fills missing values', () => {
        const fact = buildOrderFact(
            order({
                source: null,
                districtId: '  ',
                utmSource: 'x'.repeat(400),
                landingPage: '/'.padEnd(500, 'a'),
                subTotalWithTax: 5_000_000_000,
                lines: [
                    { productId: 1, productVariantId: 11, quantity: 0, value: 0 },
                    { productId: 2, productVariantId: 21, quantity: 1, value: -5 },
                ],
            }),
        );
        expect(fact.source).toBe('web');
        expect(fact.districtId).toBeNull();
        expect(fact.utmSource).toHaveLength(150);
        expect(fact.landingPage).toHaveLength(200);
        expect(fact.value).toBe(2_147_483_647);
        expect(fact.lines).toEqual([{ productId: 2, productVariantId: 21, quantity: 1, value: 0 }]);
        expect(fact.items).toBe(1);
    });
});

describe('campaignSource', () => {
    it('is utm_source, else the referring site, else the network of a click ID', () => {
        const none = { utmSource: null, referrer: null, fbclid: null, gclid: null, ttclid: null };
        expect(campaignSource({ ...none, utmSource: 'facebook', referrer: 'www.google.com' })).toBe(
            'facebook',
        );
        expect(campaignSource({ ...none, referrer: 'm.facebook.com', gclid: 'x' })).toBe('m.facebook.com');
        expect(campaignSource({ ...none, fbclid: 'IwAR', gclid: 'x' })).toBe('facebook');
        expect(campaignSource({ ...none, gclid: 'x' })).toBe('google');
        expect(campaignSource({ ...none, ttclid: 'x' })).toBe('tiktok');
        expect(campaignSource(none)).toBeNull();
        expect(buildOrderFact(order({ utmSource: null, referrer: 'l.facebook.com' })).utmSource).toBe(
            'l.facebook.com',
        );
    });
});

describe('paymentKind', () => {
    it('is COD with a COD payment, prepaid with any other, else the shopper’s choice', () => {
        expect(paymentKind([{ method: 'bd-cod', state: 'Authorized' }], 'prepaid')).toBe('cod');
        // An online advance and COD for the rest is still COD.
        expect(
            paymentKind(
                [
                    { method: 'bd-bkash-online', state: 'Settled' },
                    { method: 'bd-cod', state: 'Authorized' },
                ],
                null,
            ),
        ).toBe('cod');
        expect(paymentKind([{ method: 'bd-sslcommerz', state: 'Settled' }], 'cod')).toBe('prepaid');
        // A declined payment took nothing.
        expect(paymentKind([{ method: 'bd-bkash', state: 'Declined' }], 'cod')).toBe('cod');
        expect(paymentKind([], 'prepaid')).toBe('prepaid');
        expect(paymentKind([], null)).toBe('cod');
    });
});

describe('courierKey', () => {
    it('names API couriers by code and couriers booked by hand by their name', () => {
        expect(courierKey(null)).toBeNull();
        expect(courierKey({ courier: 'pathao', courierName: 'ignored' })).toBe('pathao');
        expect(courierKey({ courier: 'own', courierName: ' আমাদের রাইডার ' })).toBe('আমাদের রাইডার');
        expect(courierKey({ courier: 'forces', courierName: null })).toBe('forces');
        expect(courierKey({ courier: 'manual', courierName: 'x'.repeat(80) })).toHaveLength(60);
        expect(courierKey({ courier: '', courierName: '' })).toBeNull();
    });
});

describe('buildLegacyFact', () => {
    const legacy = (overrides: Partial<LegacyFactInput> = {}): LegacyFactInput => ({
        id: 4,
        placedAt: at(2, 22, 30),
        status: 'completed',
        currency: 'BDT',
        total: '150000',
        refunded: '20000',
        customerId: 9,
        paymentMethod: 'cod',
        liveOrderId: null,
        ...overrides,
    });

    it('counts a completed order as delivered on the day it was placed, minus refunds', () => {
        expect(buildLegacyFact(legacy())).toMatchObject({
            orderId: null,
            legacyOrderId: 4,
            placedDay: '2026-11-02',
            state: 'Delivered',
            value: 150_000,
            keptValue: 130_000,
            payment: 'cod',
            source: 'woo',
            outcome: 'delivered',
            finishedDay: '2026-11-02',
            deliveredAt: at(2, 22, 30),
            lines: [],
        });
    });

    it('maps refunded, cancelled and open statuses, and other currencies count nothing', () => {
        expect(buildLegacyFact(legacy({ status: 'refunded' }))).toMatchObject({
            state: 'Returned',
            outcome: 'returned',
            returnedAt: at(2, 22, 30),
            keptValue: 0,
        });
        expect(buildLegacyFact(legacy({ status: 'failed', paymentMethod: 'bkash' }))).toMatchObject({
            state: 'Cancelled',
            cancelledAt: at(2, 22, 30),
            outcome: null,
            finishedDay: null,
            payment: 'prepaid',
        });
        expect(buildLegacyFact(legacy({ status: 'processing' }))?.state).toBe('processing');
        expect(buildLegacyFact(legacy({ paymentMethod: null }))?.payment).toBe('cod');
        expect(buildLegacyFact(legacy({ paymentMethod: '' }))?.payment).toBe('cod');
        expect(buildLegacyFact(legacy({ currency: 'USD' }))).toMatchObject({ value: 0, keptValue: 0 });
    });

    it('leaves out drafts, trash, undated orders and those turned into live orders', () => {
        expect(buildLegacyFact(legacy({ status: 'checkout-draft' }))).toBeNull();
        expect(buildLegacyFact(legacy({ status: 'trash' }))).toBeNull();
        expect(buildLegacyFact(legacy({ placedAt: null }))).toBeNull();
        expect(buildLegacyFact(legacy({ liveOrderId: 12 }))).toBeNull();
    });
});

describe('the WooCommerce status mapping', () => {
    it('is the same in code and in SQL', () => {
        expect(wooOrderState('completed')).toBe('Delivered');
        expect(wooOrderState('returned')).toBe('Returned');
        expect(wooOrderState('on-hold')).toBe('on-hold');
        expect(wooOrderStateSql('w."status"')).toBe(
            `CASE WHEN w."status" IN ('completed') THEN 'Delivered' WHEN w."status" IN ('refunded', 'returned') THEN 'Returned' WHEN w."status" IN ('cancelled', 'failed') THEN 'Cancelled' ELSE w."status" END`,
        );
    });
});

describe('bucketDays', () => {
    const days = (from: number, count: number, month = 11) =>
        Array.from({ length: count }, (_, index) =>
            new Date(Date.UTC(2026, month - 1, from + index)).toISOString().slice(0, 10),
        );

    it('keeps every day, with or without orders', () => {
        const buckets = bucketDays(days(1, 3), 'day');
        expect(buckets.map(bucket => [bucket.key, bucket.from, bucket.to])).toEqual([
            ['2026-11-01', '2026-11-01', '2026-11-01'],
            ['2026-11-02', '2026-11-02', '2026-11-02'],
            ['2026-11-03', '2026-11-03', '2026-11-03'],
        ]);
    });

    it('starts weeks on Saturday, cut to the range', () => {
        // 2026-11-04 is a Wednesday; 2026-11-07 a Saturday; 2026-11-14 the next.
        const buckets = bucketDays(days(4, 12), 'week');
        expect(buckets.map(bucket => [bucket.key, bucket.from, bucket.to, bucket.days.length])).toEqual([
            ['2026-10-31', '2026-11-04', '2026-11-06', 3],
            ['2026-11-07', '2026-11-07', '2026-11-13', 7],
            ['2026-11-14', '2026-11-14', '2026-11-15', 2],
        ]);
    });

    it('groups calendar months', () => {
        const buckets = bucketDays([...days(30, 1, 10), ...days(1, 30)], 'month');
        expect(buckets.map(bucket => [bucket.key, bucket.from, bucket.to, bucket.days.length])).toEqual([
            ['2026-10-01', '2026-10-30', '2026-10-30', 1],
            ['2026-11-01', '2026-11-01', '2026-11-30', 30],
        ]);
        expect(bucketDays([], 'month')).toEqual([]);
    });

    it('chooses days, weeks or months by the length of the range', () => {
        expect(defaultGrouping(1)).toBe('day');
        expect(defaultGrouping(31)).toBe('day');
        expect(defaultGrouping(32)).toBe('week');
        expect(defaultGrouping(120)).toBe('week');
        expect(defaultGrouping(121)).toBe('month');
    });
});

describe('vitalRating', () => {
    it('rates the 75th percentile against Google’s limits', () => {
        expect(vitalRating('LCP', 2500)).toBe('good');
        expect(vitalRating('LCP', 2501)).toBe('needsWork');
        expect(vitalRating('LCP', 4001)).toBe('poor');
        expect(vitalRating('INP', 200)).toBe('good');
        expect(vitalRating('INP', 500)).toBe('needsWork');
        expect(vitalRating('INP', 501)).toBe('poor');
        expect(vitalRating('CLS', 0.1)).toBe('good');
        expect(vitalRating('CLS', 0.2)).toBe('needsWork');
        expect(vitalRating('CLS', 0.3)).toBe('poor');
        expect(vitalRating('FID', 10)).toBeNull();
    });
});
