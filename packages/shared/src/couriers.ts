import { z } from 'zod';
import { type ShippingZone, SHIPPING_ZONES } from './shipping';
import { type SettingsFieldError, toSettingsFieldErrors } from './store-settings';

/**
 * Couriers (roadmap phases 19 and 25): Steadfast, Pathao and RedX through their APIs, and couriers
 * booked by hand (the store's own courier, Forces Courier). Booking a parcel, the couriers' statuses
 * in our words, matching our districts and thanas to a courier's own places, and the default courier
 * for an order. Browser-safe.
 */

/** Couriers we book through an API. */
export const COURIERS = ['steadfast', 'pathao', 'redx'] as const;
export type Courier = (typeof COURIERS)[number];

export function isCourier(value: unknown): value is Courier {
    return (COURIERS as readonly unknown[]).includes(value);
}

/**
 * Couriers with no API integration (phase 25), booked by hand: staff type the consignment or
 * reference number and move the statuses themselves. `own` is the store's own courier (its riders,
 * or a local courier, under a name the store chooses); `forces` is Forces Courier.
 */
export const MANUAL_COURIERS = ['own', 'forces'] as const;
export type ManualCourier = (typeof MANUAL_COURIERS)[number];

export function isManualCourier(value: unknown): value is ManualCourier {
    return (MANUAL_COURIERS as readonly unknown[]).includes(value);
}

/** Every courier a store can turn on, choose as a default and set charges for. */
export const ALL_COURIERS = [...COURIERS, ...MANUAL_COURIERS] as const;
export type AnyCourier = (typeof ALL_COURIERS)[number];

export function isAnyCourier(value: unknown): value is AnyCourier {
    return (ALL_COURIERS as readonly unknown[]).includes(value);
}

/** Couriers that place a parcel by their own place IDs, which we map our thanas to. */
export const PLACE_COURIERS = ['pathao', 'redx'] as const;
export type PlaceCourier = (typeof PLACE_COURIERS)[number];

export function isPlaceCourier(value: unknown): value is PlaceCourier {
    return (PLACE_COURIERS as readonly unknown[]).includes(value);
}

export const COURIER_SERVICES = ['regular', 'express'] as const;
export type CourierService = (typeof COURIER_SERVICES)[number];

export const COURIER_MODES = ['sandbox', 'live'] as const;
export type CourierMode = (typeof COURIER_MODES)[number];

/** The couriers' own addresses. Steadfast has no sandbox: its sandbox is its live API. */
export const COURIER_BASE_URLS: Record<Courier, Record<CourierMode, string>> = {
    steadfast: {
        sandbox: 'https://portal.packzy.com/api/v1',
        live: 'https://portal.packzy.com/api/v1',
    },
    pathao: {
        sandbox: 'https://courier-api-sandbox.pathao.com',
        live: 'https://api-hermes.pathao.com',
    },
    redx: {
        sandbox: 'https://sandbox.redx.com.bd/v1.0.0-beta',
        live: 'https://openapi.redx.com.bd/v1.0.0-beta',
    },
};

export const COURIER_CREDENTIAL_FIELDS: Record<Courier, readonly string[]> = {
    steadfast: ['apiKey', 'secretKey'],
    pathao: ['clientId', 'clientSecret', 'username', 'password'],
    redx: ['accessToken'],
};

/** Shown back to staff in full; the rest only as "saved". */
export const COURIER_PUBLIC_FIELDS: Record<Courier, readonly string[]> = {
    steadfast: [],
    pathao: ['clientId', 'username'],
    redx: [],
};

/** Pathao's delivery types: 48 normal, 12 on-demand (same day). Item types: 1 document, 2 parcel. */
export const PATHAO_DELIVERY_TYPES = [48, 12] as const;
export const PATHAO_ITEM_TYPES = [2, 1] as const;

export const COURIER_LIMITS = {
    /** Orders in one bulk booking. */
    bulk: 100,
    weightGrams: { min: 50, max: 30_000 },
    storeId: 20,
    /** The store's own courier's name. */
    ownName: 40,
    /** A delivery charge, in poisha (৳5,000). */
    charge: 500_000,
    /** District overrides of the default courier. */
    districtRules: 64,
} as const;

/**
 * How "Book" picks a courier when staff don't choose (phase 25): a fixed courier, the cheapest by
 * the store's configured charges, or the one with the best delivery rate for the district in this
 * store's own history. Empty: staff choose each time. Smart assignment is phase 64.
 */
export const DEFAULT_COURIER_CHOICES = ['cheapest', 'bestRate'] as const;
export type DefaultCourierRule = AnyCourier | (typeof DEFAULT_COURIER_CHOICES)[number] | '';

const courierRule = z.union([z.enum(ALL_COURIERS), z.enum(DEFAULT_COURIER_CHOICES), z.literal('')]);

const charge = z.number().int('invalid').min(0, 'invalid').max(COURIER_LIMITS.charge, 'invalid');
/** What a courier charges the store for one parcel, in poisha; 0: not set. */
const chargesByZone = z.object(
    Object.fromEntries(
        SHIPPING_ZONES.map(zone => [zone, z.object({ regular: charge, express: charge })]),
    ) as Record<ShippingZone, z.ZodObject<{ regular: typeof charge; express: typeof charge }>>,
);
export type CourierCharges = z.output<typeof chargesByZone>;

/** A branch (stock location) ID, or empty for the branch the order ships from. */
const branchId = z.string().trim().max(20, 'tooLong');

export const courierSettingsSchema = z.object({
    steadfast: z.object({ enabled: z.boolean() }),
    pathao: z.object({
        enabled: z.boolean(),
        mode: z.enum(COURIER_MODES),
        /** The merchant's Pathao store (pickup point), from Pathao's store list. */
        storeId: z.string().trim().max(COURIER_LIMITS.storeId, 'tooLong'),
        deliveryType: z.union([z.literal(48), z.literal(12)]),
        itemType: z.union([z.literal(2), z.literal(1)]),
    }),
    redx: z.object({
        enabled: z.boolean(),
        mode: z.enum(COURIER_MODES),
        /** The merchant's RedX pickup store; empty: RedX uses the account's default. */
        pickupStoreId: z.string().trim().regex(/^\d*$/, 'invalid').max(COURIER_LIMITS.storeId, 'tooLong'),
    }),
    /** The store's own courier (its riders, or a local courier): booked by hand. */
    own: z.object({
        enabled: z.boolean(),
        name: z.string().trim().max(COURIER_LIMITS.ownName, 'tooLong'),
        /** The branch parcels are collected from. */
        branchId,
    }),
    /** Forces Courier: booked by hand (no API integration). */
    forces: z.object({ enabled: z.boolean(), branchId }),
    /** What each courier charges the store, by delivery zone: the "cheapest" rule and the fee of a parcel booked by hand. */
    charges: z.object(
        Object.fromEntries(ALL_COURIERS.map(courier => [courier, chargesByZone])) as Record<
            AnyCourier,
            typeof chargesByZone
        >,
    ),
    /** How "Book" picks a courier, by delivery zone. Empty: staff choose. */
    defaultByZone: z.object(
        Object.fromEntries(SHIPPING_ZONES.map(zone => [zone, courierRule])) as Record<
            ShippingZone,
            typeof courierRule
        >,
    ),
    /** The same choice for single districts (bd-geo district ID → rule): wins over the zone's. */
    defaultByDistrict: z
        .record(z.string().trim().min(1).max(20), courierRule)
        .refine(value => Object.keys(value).length <= COURIER_LIMITS.districtRules, 'tooMany'),
    /**
     * Ask the courier how many parcels this phone took and sent back (the courier score card).
     * Off until the courier confirms the store may use it.
     */
    fraudCheck: z.object(
        Object.fromEntries(COURIERS.map(courier => [courier, z.boolean()])) as Record<Courier, z.ZodBoolean>,
    ),
    /** Used when a product has no weight (phase 07's field). */
    defaultWeightGrams: z
        .number()
        .int('invalid')
        .min(COURIER_LIMITS.weightGrams.min, 'invalid')
        .max(COURIER_LIMITS.weightGrams.max, 'invalid'),
});

export type CourierSettings = z.output<typeof courierSettingsSchema>;

export function emptyCourierCharges(): CourierCharges {
    return Object.fromEntries(
        SHIPPING_ZONES.map(zone => [zone, { regular: 0, express: 0 }]),
    ) as CourierCharges;
}

export function defaultCourierSettings(): CourierSettings {
    return {
        steadfast: { enabled: false },
        pathao: { enabled: false, mode: 'sandbox', storeId: '', deliveryType: 48, itemType: 2 },
        redx: { enabled: false, mode: 'sandbox', pickupStoreId: '' },
        own: { enabled: false, name: '', branchId: '' },
        forces: { enabled: false, branchId: '' },
        charges: Object.fromEntries(
            ALL_COURIERS.map(courier => [courier, emptyCourierCharges()]),
        ) as CourierSettings['charges'],
        defaultByZone: { dhaka_city: '', dhaka_suburb: '', chattogram_city: '', outside_dhaka: '' },
        defaultByDistrict: {},
        fraudCheck: { steadfast: false, pathao: false, redx: false },
        defaultWeightGrams: 500,
    };
}

/** The finished parcels a courier needs in a district before its delivery rate counts. */
export const BEST_RATE_MIN_PARCELS = 20;

export interface DeliveryRecord {
    /** Parcels that reached an end: delivered or returned. */
    finished: number;
    delivered: number;
}

/**
 * The courier "Book" picks for an order when staff don't choose. `rule` is the district's, else the
 * zone's. A fixed courier is used when it's on. "Cheapest": the lowest regular charge for the zone
 * among the couriers that are on and have one. "Best rate": the highest delivered share for the
 * district among couriers with at least `BEST_RATE_MIN_PARCELS` finished parcels there; without
 * enough history it falls back to the cheapest. With no answer, a store's only courier is used.
 * Ties go to the courier listed first. Pure: the caller supplies the history.
 */
export function chooseDefaultCourier(input: {
    rule: DefaultCourierRule;
    zone: ShippingZone;
    /** The couriers that are on (and ready to use). */
    enabled: readonly AnyCourier[];
    charges: Partial<Record<AnyCourier, CourierCharges>>;
    /** Per courier, for the order's district. */
    history?: Partial<Record<AnyCourier, DeliveryRecord>>;
}): AnyCourier | null {
    const { rule, zone, enabled } = input;
    const only = enabled.length === 1 ? enabled[0]! : null;
    if (!rule) return only;
    if (rule !== 'cheapest' && rule !== 'bestRate') return enabled.includes(rule) ? rule : only;
    if (rule === 'bestRate') {
        let best: { courier: AnyCourier; rate: number } | null = null;
        for (const courier of enabled) {
            const record = input.history?.[courier];
            if (!record || record.finished < BEST_RATE_MIN_PARCELS) continue;
            const rate = record.delivered / record.finished;
            if (!best || rate > best.rate) best = { courier, rate };
        }
        if (best) return best.courier;
    }
    let cheapest: { courier: AnyCourier; charge: number } | null = null;
    for (const courier of enabled) {
        const amount = input.charges[courier]?.[zone]?.regular ?? 0;
        if (amount > 0 && (!cheapest || amount < cheapest.charge)) cheapest = { courier, charge: amount };
    }
    return cheapest?.courier ?? only;
}

export function parseCourierSettings(
    input: unknown,
): { ok: true; settings: CourierSettings } | { ok: false; errors: SettingsFieldError[] } {
    const result = courierSettingsSchema.safeParse(input);
    return result.success
        ? { ok: true, settings: result.data }
        : { ok: false, errors: toSettingsFieldErrors(result.error.issues) };
}

/** `+8801712345678` → `01712345678`, what the couriers expect. */
export function courierPhone(e164: string): string {
    return e164.startsWith('+880') ? `0${e164.slice(4)}` : e164.replace(/^880/, '0');
}

/** Poisha → whole taka for a COD amount (couriers take whole taka; our totals are whole taka). */
export function courierCod(minor: number): number {
    return Math.max(0, Math.round(minor / 100));
}

/**
 * What a courier status means for the order. Moves are one-way, ranked: an older or lower status
 * never takes an order back (only a return can follow a pickup).
 * - booked: with the courier, not picked up yet
 * - pickedUp: on its way (order → Shipped)
 * - delivered: delivered (order → Delivered, COD settled)
 * - partiallyDelivered: the customer kept some items: staff record the rest
 * - returned: coming or came back (order → Returned)
 * - cancelled: the booking was cancelled before pickup (order stays Packed)
 * - note: hold, failed attempt, approval pending… shown, nothing moves
 */
export type CourierOutcome =
    'booked' | 'pickedUp' | 'delivered' | 'partiallyDelivered' | 'returned' | 'cancelled' | 'note';

export const OUTCOME_RANK: Record<CourierOutcome, number> = {
    note: 0,
    booked: 1,
    cancelled: 2,
    pickedUp: 3,
    partiallyDelivered: 4,
    delivered: 5,
    returned: 5,
};

/**
 * Steadfast's documented delivery statuses (API v1, "delivery_status"):
 * - in_review: placed, waiting for Steadfast's review
 * - pending: "not delivered or cancelled yet". Steadfast has no "picked up" status, so pending says
 *   nothing about pickup: the order stays Packed (it moves to Shipped when staff mark it shipped, or
 *   is filled in on delivery), and the booking can still be cancelled.
 * - cancelled: see `courierOutcome`: before pickup the booking is cancelled, after it a return.
 * - *_approval_pending: waiting for Steadfast's own approval: final only once approved.
 */
const STEADFAST: Record<string, CourierOutcome> = {
    in_review: 'booked',
    pending: 'booked',
    delivered: 'delivered',
    partial_delivered: 'partiallyDelivered',
    cancelled: 'cancelled',
    hold: 'note',
    unknown: 'note',
    delivered_approval_pending: 'note',
    partial_delivered_approval_pending: 'note',
    cancelled_approval_pending: 'note',
    unknown_approval_pending: 'note',
};

/** Pathao's order_status_slug, or a webhook event (`order.picked` → `picked`), lower-cased. */
const PATHAO: Record<string, CourierOutcome> = {
    pending: 'booked',
    created: 'booked',
    pickup_requested: 'booked',
    assigned_for_pickup: 'booked',
    pickup_failed: 'note',
    pickup_cancelled: 'cancelled',
    picked: 'pickedUp',
    at_the_sorting_hub: 'pickedUp',
    in_transit: 'pickedUp',
    received_at_last_mile_hub: 'pickedUp',
    assigned_for_delivery: 'pickedUp',
    delivered: 'delivered',
    partial_delivery: 'partiallyDelivered',
    return: 'returned',
    returned: 'returned',
    paid_return: 'returned',
    delivery_failed: 'note',
    on_hold: 'note',
    paid: 'note',
    payment_invoice: 'note',
    exchange: 'note',
    exchanged: 'note',
};

/**
 * RedX's parcel statuses (its webhook and `parcel/info`), with hyphens as underscores. Taken from
 * RedX's developer page and community clients; unknown words are notes, so nothing moves on a
 * status we haven't seen. "agent-returning" is already a return (the parcel is on its way back).
 */
const REDX: Record<string, CourierOutcome> = {
    pickup_pending: 'booked',
    pickup_requested: 'booked',
    pickup_assigned: 'booked',
    pickup_failed: 'note',
    picked_up: 'pickedUp',
    ready_for_delivery: 'pickedUp',
    in_transit: 'pickedUp',
    delivery_in_progress: 'pickedUp',
    delivered: 'delivered',
    delivery_payment_collected: 'delivered',
    partial_delivered: 'partiallyDelivered',
    partially_delivered: 'partiallyDelivered',
    agent_hold: 'note',
    agent_area_change: 'note',
    hold: 'note',
    agent_returning: 'returned',
    returning: 'returned',
    returned: 'returned',
    cancelled: 'cancelled',
    canceled: 'cancelled',
    rejected: 'cancelled',
    deleted: 'cancelled',
};

const STATUS_TABLES: Record<Courier, Record<string, CourierOutcome>> = {
    steadfast: STEADFAST,
    pathao: PATHAO,
    redx: REDX,
};

/** Normalizes `order.at-the-sorting-hub`, `At_the_Sorting_HUB`, `In Transit` to `at_the_sorting_hub`. */
export function courierStatusKey(status: string): string {
    return status
        .trim()
        .toLowerCase()
        .replace(/^order\./, '')
        .replace(/[\s-]+/g, '_');
}

/**
 * Our reading of a courier status. `pickedUp`: whether the parcel already left (the booking was
 * picked up, or staff marked the order shipped). It only matters for Steadfast's "cancelled", which
 * means two things: a booking cancelled before pickup (the order stays Packed), or a parcel that
 * didn't reach the customer and comes back (a return).
 */
export function courierOutcome(courier: Courier, status: string, pickedUp = false): CourierOutcome {
    const key = courierStatusKey(status);
    const outcome = STATUS_TABLES[courier][key] ?? 'note';
    return courier === 'steadfast' && outcome === 'cancelled' && pickedUp ? 'returned' : outcome;
}

/**
 * Whether a new status may move a booking on: never to a lower rank (an old "in transit" after
 * "delivered"), never anything after a final outcome except a return after a partial delivery.
 */
export function outcomeMovesOn(current: CourierOutcome, next: CourierOutcome): boolean {
    if (next === 'note') return false;
    if (current === 'delivered' || current === 'returned' || current === 'cancelled') return false;
    return OUTCOME_RANK[next] > OUTCOME_RANK[current];
}

/** The courier's public tracking page for a parcel. */
export function courierTrackingUrl(
    courier: Courier,
    refs: { consignmentId: string; trackingCode: string | null },
) {
    if (courier === 'steadfast') {
        return `https://steadfast.com.bd/t/${encodeURIComponent(refs.trackingCode ?? refs.consignmentId)}`;
    }
    if (courier === 'redx') {
        return `https://redx.com.bd/track-parcel/?trackingId=${encodeURIComponent(refs.consignmentId)}`;
    }
    return `https://merchant.pathao.com/tracking?consignment_id=${encodeURIComponent(refs.consignmentId)}`;
}

/**
 * A place name for matching: lower-case Latin letters only (spaces, dots, hyphens and brackets go),
 * with the common spellings made the same (Chittagong / Chattogram, Bogra / Bogura, Comilla /
 * Cumilla, Jessore / Jashore, Barisal / Barishal…). "Sadar" and "Thana" are dropped.
 */
export function placeKey(name: string): string {
    let key = name
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\(.*?\)/g, ' ')
        .replace(/\b(sadar|thana|upazila|city|corporation|metro|model)\b/g, ' ')
        .replace(/[^a-z]/g, '');
    for (const [from, to] of SPELLINGS) key = key.replace(from, to);
    return key;
}

const SPELLINGS: Array<[RegExp, string]> = [
    [/chittagong|chattagram/g, 'chattogram'],
    [/bogra/g, 'bogura'],
    [/comilla/g, 'cumilla'],
    [/jessore/g, 'jashore'],
    [/barisal/g, 'barishal'],
    [/coxsbazar|coxbazar/g, 'coxsbazar'],
    [/jhalakati|jhalokathi/g, 'jhalokati'],
    [/netrakona/g, 'netrokona'],
    [/maulvibazar|moulvibazaar/g, 'moulvibazar'],
    [/chapainababganj/g, 'chapainawabganj'],
    [/mymensing$/g, 'mymensingh'],
    [/narshingdi/g, 'narsingdi'],
    [/lakshmipur|laxmipur/g, 'lakshmipur'],
    [/kishorganj/g, 'kishoreganj'],
    [/sirajgonj/g, 'sirajganj'],
    [/gonj/g, 'ganj'],
];

export interface PlaceCandidate {
    id: number;
    name: string;
}

/**
 * The candidate whose name matches one of ours (name or alias), or null. Exact key first, then a
 * unique prefix match either way ("Mirpur" ↔ "Mirpur 10" is not unique, so it isn't guessed).
 */
export function matchPlace(
    names: readonly string[],
    candidates: readonly PlaceCandidate[],
): PlaceCandidate | null {
    const keys = [...new Set(names.map(placeKey).filter(key => key.length >= 3))];
    if (!keys.length) return null;
    const exact = candidates.filter(candidate => keys.includes(placeKey(candidate.name)));
    if (exact.length === 1) return exact[0]!;
    if (exact.length > 1) return null;
    const prefix = candidates.filter(candidate => {
        const key = placeKey(candidate.name);
        return key.length >= 4 && keys.some(ours => ours.startsWith(key) || key.startsWith(ours));
    });
    return prefix.length === 1 ? prefix[0]! : null;
}

/**
 * Booking states:
 * - booking: we are asking the courier now
 * - unconfirmed: the courier gave no clear answer (timeout, dropped connection, 5xx, 429). The
 *   booking stays live, so the order can't be booked twice: it is retried (Steadfast: looked up by
 *   invoice first) or, when the courier can't be asked (Pathao), staff check its panel and say.
 * - booked, manual (booked outside, by hand): live
 * - failed, cancelled: not live; the order can be booked again
 */
export const BOOKING_STATUSES = [
    'booking',
    'unconfirmed',
    'booked',
    'failed',
    'cancelled',
    'manual',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** The statuses that hold the order's one live booking (editing and cancelling the order wait). */
export const LIVE_BOOKING_STATUSES: readonly BookingStatus[] = ['booking', 'unconfirmed', 'booked', 'manual'];

/** The `courier` of a booking made outside our integrations ("booked by hand"); its name is kept apart. */
export const MANUAL_COURIER = 'manual';
