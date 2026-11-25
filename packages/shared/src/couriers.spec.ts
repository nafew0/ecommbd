import { describe, expect, it } from 'vitest';
import {
    BEST_RATE_MIN_PARCELS,
    chooseDefaultCourier,
    emptyCourierCharges,
    isAnyCourier,
    isManualCourier,
    isPlaceCourier,
    courierCod,
    courierOutcome,
    courierPhone,
    courierStatusKey,
    courierTrackingUrl,
    defaultCourierSettings,
    isCourier,
    LIVE_BOOKING_STATUSES,
    matchPlace,
    outcomeMovesOn,
    parseCourierSettings,
    placeKey,
} from './couriers';

describe('courier statuses', () => {
    it('maps every Steadfast status', () => {
        const cases: Array<[string, string]> = [
            ['in_review', 'booked'],
            // Steadfast's "pending" is "not delivered or cancelled yet": not a pickup.
            ['pending', 'booked'],
            ['delivered', 'delivered'],
            ['partial_delivered', 'partiallyDelivered'],
            ['cancelled', 'cancelled'],
            ['hold', 'note'],
            ['unknown', 'note'],
            ['delivered_approval_pending', 'note'],
            ['partial_delivered_approval_pending', 'note'],
            ['cancelled_approval_pending', 'note'],
            ['unknown_approval_pending', 'note'],
            ['something_new', 'note'],
        ];
        for (const [status, outcome] of cases)
            expect(courierOutcome('steadfast', status), status).toBe(outcome);
    });

    it('reads Steadfast’s "cancelled" as a cancelled booking before pickup, a return after', () => {
        expect(courierOutcome('steadfast', 'cancelled')).toBe('cancelled');
        expect(courierOutcome('steadfast', 'cancelled', true)).toBe('returned');
        // Only Steadfast's word is ambiguous: Pathao's pickup_cancelled is always before pickup.
        expect(courierOutcome('pathao', 'Pickup_Cancelled', true)).toBe('cancelled');
        expect(courierOutcome('steadfast', 'delivered', true)).toBe('delivered');
    });

    it('maps every Pathao status, as a slug or a webhook event', () => {
        const cases: Array<[string, string]> = [
            ['Pending', 'booked'],
            ['order.created', 'booked'],
            ['order.pickup-requested', 'booked'],
            ['Assigned_for_Pickup', 'booked'],
            ['order.pickup-failed', 'note'],
            ['Pickup_Cancelled', 'cancelled'],
            ['order.picked', 'pickedUp'],
            ['At_the_Sorting_HUB', 'pickedUp'],
            ['order.in-transit', 'pickedUp'],
            ['Received_at_Last_Mile_HUB', 'pickedUp'],
            ['order.assigned-for-delivery', 'pickedUp'],
            ['order.delivered', 'delivered'],
            ['Partial_Delivery', 'partiallyDelivered'],
            ['order.returned', 'returned'],
            ['Return', 'returned'],
            ['Paid_Return', 'returned'],
            ['order.delivery-failed', 'note'],
            ['On_Hold', 'note'],
            ['order.paid', 'note'],
            ['Exchange', 'note'],
        ];
        for (const [status, outcome] of cases) expect(courierOutcome('pathao', status), status).toBe(outcome);
        expect(courierStatusKey('order.at-the-sorting-hub')).toBe('at_the_sorting_hub');
    });

    it('only moves forward, and never past a final outcome', () => {
        expect(outcomeMovesOn('booked', 'pickedUp')).toBe(true);
        expect(outcomeMovesOn('pickedUp', 'delivered')).toBe(true);
        expect(outcomeMovesOn('pickedUp', 'booked')).toBe(false);
        expect(outcomeMovesOn('delivered', 'pickedUp')).toBe(false);
        expect(outcomeMovesOn('delivered', 'returned')).toBe(false);
        expect(outcomeMovesOn('partiallyDelivered', 'returned')).toBe(true);
        expect(outcomeMovesOn('booked', 'cancelled')).toBe(true);
        expect(outcomeMovesOn('pickedUp', 'cancelled')).toBe(false);
        expect(outcomeMovesOn('booked', 'note')).toBe(false);
    });
});

describe('formats', () => {
    it('writes phones and COD amounts the way couriers take them', () => {
        expect(courierPhone('+8801712345678')).toBe('01712345678');
        expect(courierPhone('8801712345678')).toBe('01712345678');
        expect(courierCod(131000)).toBe(1310);
        expect(courierCod(-5)).toBe(0);
        expect(courierTrackingUrl('steadfast', { consignmentId: '1', trackingCode: 'ABC12' })).toBe(
            'https://steadfast.com.bd/t/ABC12',
        );
        expect(courierTrackingUrl('steadfast', { consignmentId: '77', trackingCode: null })).toBe(
            'https://steadfast.com.bd/t/77',
        );
        expect(courierTrackingUrl('pathao', { consignmentId: 'DL 1', trackingCode: null })).toBe(
            'https://merchant.pathao.com/tracking?consignment_id=DL%201',
        );
    });

    it('knows its couriers and which bookings are live', () => {
        expect(isCourier('steadfast')).toBe(true);
        expect(isCourier('paperfly')).toBe(false);
        expect(isCourier('manual')).toBe(false);
        expect(LIVE_BOOKING_STATUSES).toEqual(['booking', 'unconfirmed', 'booked', 'manual']);
    });

    it('validates settings', () => {
        expect(parseCourierSettings(defaultCourierSettings()).ok).toBe(true);
        const bad = {
            ...defaultCourierSettings(),
            defaultByZone: { ...defaultCourierSettings().defaultByZone, dhaka_city: 'paperfly' },
        };
        expect(parseCourierSettings(bad).ok).toBe(false);
    });
});

describe('place matching', () => {
    it('makes the usual spellings the same', () => {
        expect(placeKey('Chittagong')).toBe(placeKey('Chattogram'));
        expect(placeKey('Bogra')).toBe(placeKey('Bogura'));
        expect(placeKey('Comilla Sadar')).toBe(placeKey('Cumilla'));
        expect(placeKey("Cox's Bazar")).toBe(placeKey('Coxs Bazar'));
        expect(placeKey('Mohammadpur (Dhaka)')).toBe(placeKey('Mohammadpur'));
        // Accents (combining marks after NFKD) are dropped.
        expect(placeKey('Ba\u0301dda')).toBe('badda');
    });

    const zones = [
        { id: 1, name: 'Mirpur' },
        { id: 2, name: 'Dhanmondi' },
        { id: 3, name: 'Gulshan' },
        { id: 4, name: 'Uttara Sector 4' },
        { id: 5, name: 'Uttara Sector 7' },
        { id: 6, name: 'Badda' },
    ];

    it('matches by name or alias, exact first', () => {
        expect(matchPlace(['Mirpur', 'মিরপুর'], zones)?.id).toBe(1);
        expect(matchPlace(['Dhanmondi'], zones)?.id).toBe(2);
        expect(matchPlace(['Gulshan Thana'], zones)?.id).toBe(3);
    });

    it('never guesses between several', () => {
        expect(matchPlace(['Uttara'], zones)).toBeNull();
        expect(matchPlace(['Nowhere'], zones)).toBeNull();
        expect(matchPlace([], zones)).toBeNull();
        // Two exact matches: never a guess.
        expect(matchPlace(['Badda'], [...zones, { id: 7, name: 'Badda Thana' }])).toBeNull();
    });

    it('matches a unique prefix either way', () => {
        expect(matchPlace(['Dhanmo'], zones)?.id).toBe(2);
        expect(matchPlace(['Gulshanabad'], zones)?.id).toBe(3);
    });
});

describe('phase 25: RedX, couriers booked by hand and the default courier', () => {
    it('maps every RedX status, with hyphens or underscores', () => {
        const cases: Array<[string, string]> = [
            ['pickup-pending', 'booked'],
            ['pickup-requested', 'booked'],
            ['pickup-assigned', 'booked'],
            ['pickup-failed', 'note'],
            ['picked-up', 'pickedUp'],
            ['ready-for-delivery', 'pickedUp'],
            ['in-transit', 'pickedUp'],
            ['delivery-in-progress', 'pickedUp'],
            ['delivered', 'delivered'],
            ['delivery-payment-collected', 'delivered'],
            ['partial-delivered', 'partiallyDelivered'],
            ['partially_delivered', 'partiallyDelivered'],
            ['agent-hold', 'note'],
            ['agent-area-change', 'note'],
            ['hold', 'note'],
            ['agent-returning', 'returned'],
            ['returning', 'returned'],
            ['Returned', 'returned'],
            ['cancelled', 'cancelled'],
            ['canceled', 'cancelled'],
            ['rejected', 'cancelled'],
            ['deleted', 'cancelled'],
            ['something-new', 'note'],
        ];
        for (const [status, outcome] of cases) expect(courierOutcome('redx', status), status).toBe(outcome);
        // Only Steadfast's "cancelled" changes meaning after pickup.
        expect(courierOutcome('redx', 'cancelled', true)).toBe('cancelled');
    });

    it('links RedX’s tracking page', () => {
        expect(courierTrackingUrl('redx', { consignmentId: 'RX 1', trackingCode: null })).toBe(
            'https://redx.com.bd/track-parcel/?trackingId=RX%201',
        );
    });

    it('knows which couriers have an API, are booked by hand, and map places', () => {
        expect(isCourier('redx')).toBe(true);
        expect(isCourier('own')).toBe(false);
        expect(isManualCourier('own')).toBe(true);
        expect(isManualCourier('forces')).toBe(true);
        expect(isManualCourier('redx')).toBe(false);
        expect(isAnyCourier('forces')).toBe(true);
        expect(isAnyCourier('manual')).toBe(false);
        expect(isPlaceCourier('redx')).toBe(true);
        expect(isPlaceCourier('steadfast')).toBe(false);
    });

    it('checks the new settings', () => {
        const settings = defaultCourierSettings();
        expect(settings.fraudCheck).toEqual({ steadfast: false, pathao: false, redx: false });
        expect(settings.charges.own).toEqual(emptyCourierCharges());
        expect(parseCourierSettings(settings).ok).toBe(true);
        const good = parseCourierSettings({
            ...settings,
            own: { enabled: true, name: ' রকেট রাইডার ', branchId: '3' },
            defaultByZone: { ...settings.defaultByZone, dhaka_city: 'cheapest', outside_dhaka: 'forces' },
            defaultByDistrict: { BD3026: 'bestRate' },
        });
        expect(good.ok && good.settings.own.name).toBe('রকেট রাইডার');
        const bad = parseCourierSettings({
            ...settings,
            redx: { ...settings.redx, pickupStoreId: '7a' },
            defaultByDistrict: Object.fromEntries(
                Array.from({ length: 65 }, (_, index) => [`BD${index}`, 'redx']),
            ),
            charges: {
                ...settings.charges,
                redx: { ...settings.charges.redx, dhaka_city: { regular: 1.5, express: 600_000 } },
            },
        });
        expect(!bad.ok && bad.errors.map(error => error.path).sort()).toEqual([
            'charges.redx.dhaka_city.express',
            'charges.redx.dhaka_city.regular',
            'defaultByDistrict',
            'redx.pickupStoreId',
        ]);
    });

    describe('chooseDefaultCourier', () => {
        const charges = (regular: number) => ({
            ...emptyCourierCharges(),
            dhaka_city: { regular, express: 0 },
        });
        const base = {
            zone: 'dhaka_city' as const,
            enabled: ['steadfast', 'pathao', 'redx'] as const,
            charges: { steadfast: charges(7000), pathao: charges(6000), redx: charges(6000) },
        };

        it('leaves the choice to staff without a rule, unless the store has one courier', () => {
            expect(chooseDefaultCourier({ ...base, rule: '' })).toBeNull();
            expect(chooseDefaultCourier({ ...base, rule: '', enabled: ['own'] })).toBe('own');
            expect(chooseDefaultCourier({ ...base, rule: '', enabled: [] })).toBeNull();
        });

        it('uses a fixed courier when it is on', () => {
            expect(chooseDefaultCourier({ ...base, rule: 'redx' })).toBe('redx');
            expect(chooseDefaultCourier({ ...base, rule: 'forces' })).toBeNull();
            expect(chooseDefaultCourier({ ...base, rule: 'forces', enabled: ['pathao'] })).toBe('pathao');
        });

        it('picks the cheapest regular charge for the zone; a tie goes to the first', () => {
            expect(chooseDefaultCourier({ ...base, rule: 'cheapest' })).toBe('pathao');
            // A courier without a charge for the zone isn't "free".
            expect(
                chooseDefaultCourier({
                    ...base,
                    rule: 'cheapest',
                    charges: { steadfast: charges(7000), pathao: charges(0) },
                }),
            ).toBe('steadfast');
            // Another zone has no charges at all: staff choose.
            expect(chooseDefaultCourier({ ...base, rule: 'cheapest', zone: 'outside_dhaka' })).toBeNull();
            expect(chooseDefaultCourier({ ...base, rule: 'cheapest', charges: {}, enabled: ['redx'] })).toBe(
                'redx',
            );
        });

        it('picks the best delivery rate once a courier has enough parcels, else the cheapest', () => {
            const enough = BEST_RATE_MIN_PARCELS;
            expect(
                chooseDefaultCourier({
                    ...base,
                    rule: 'bestRate',
                    history: {
                        steadfast: { finished: enough, delivered: enough - 2 },
                        pathao: { finished: enough - 1, delivered: enough - 1 },
                        redx: { finished: enough * 2, delivered: enough * 2 - 3 },
                    },
                }),
            ).toBe('redx');
            // A tie goes to the courier listed first.
            expect(
                chooseDefaultCourier({
                    ...base,
                    rule: 'bestRate',
                    history: {
                        steadfast: { finished: enough, delivered: enough },
                        redx: { finished: enough, delivered: enough },
                    },
                }),
            ).toBe('steadfast');
            expect(
                chooseDefaultCourier({
                    ...base,
                    rule: 'bestRate',
                    history: { steadfast: { finished: enough - 1, delivered: enough - 1 } },
                }),
            ).toBe('pathao');
            expect(chooseDefaultCourier({ ...base, rule: 'bestRate' })).toBe('pathao');
        });
    });
});
