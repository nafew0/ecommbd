import { defaultCourierSettings, type CourierSettings } from '@ecommbd/shared';
import { CacheService, TransactionalConnection } from '@vendure/core';
import {
    createTestEnvironment,
    PostgresInitializer,
    registerInitializer,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CourierService } from '../../src/plugins/couriers';
import { prepareCheckout, TRANSITION } from '../support/checkout';
import {
    MockCouriers,
    PATHAO_CREDENTIALS,
    REDX_CREDENTIALS,
    STEADFAST_CREDENTIALS,
} from '../support/mock-couriers';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * Couriers II, part A (roadmap phase 25): RedX against the mock (credentials, areas and mapping,
 * booking, status by polling and webhook, bulk, cancel), couriers booked by hand (the store's own
 * courier, Forces Courier), the default courier rules, and the courier score card (its cache, its
 * failure modes and who may see it).
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3138;
const mock = new MockCouriers(4079);
const config = createTestConfig(
    PORT,
    {},
    {
        courierBaseUrls: {
            steadfast: `${mock.url}/steadfast`,
            pathao: `${mock.url}/pathao`,
            redx: `${mock.url}/redx`,
        },
        // A lookup may take 700 ms; the order page waits 250 ms for it.
        courierScoreTimeoutMs: 700,
        courierScoreWaitMs: 250,
    },
);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const core = `http://localhost:${PORT}`;
const BADDA = 'BD3026M03';

const SETUP = gql`
    query {
        bdCourierSetup {
            redxDistricts
            settings
            webhooks {
                courier
                url
                secret
            }
            credentials {
                courier
                mode
                complete
                fields {
                    name
                    saved
                    value
                }
            }
        }
    }
`;
const UPDATE = gql`
    mutation ($input: JSON!) {
        updateBdCourierSettings(input: $input) {
            errors {
                path
                code
            }
        }
    }
`;
const SAVE = gql`
    mutation ($courier: String!, $mode: String!, $input: JSON!) {
        saveBdCourierCredentials(courier: $courier, mode: $mode, input: $input) {
            credentials {
                complete
            }
        }
    }
`;
const TEST = gql`
    mutation ($courier: String!, $mode: String!) {
        testBdCourierConnection(courier: $courier, mode: $mode) {
            ok
            message
        }
    }
`;
const BOOKING_FIELDS = `
    id status courier courierName invoice consignmentId trackingCode trackingUrl codAmount deliveryFee
    outcome courierStatus errorCode errorMessage
`;
const RESULT = `
    ... on BdCourierBooking { ${BOOKING_FIELDS} }
    ... on BdCourierError { reason message detail }
`;
const BOOK = gql`
    mutation ($orderId: ID!, $courier: String) {
        bookBdCourier(orderId: $orderId, courier: $courier) { ${RESULT} }
    }
`;
const BOOK_MANY = gql`
    mutation ($orderIds: [ID!]!, $courier: String) {
        bookBdCouriers(orderIds: $orderIds, courier: $courier)
    }
`;
const BOOKING = gql`
    query ($orderId: ID!) {
        bdCourierBooking(orderId: $orderId) { ${BOOKING_FIELDS} }
    }
`;
const RESOLVE = gql`
    mutation ($orderId: ID!, $consignmentId: String) {
        resolveBdCourierBooking(orderId: $orderId, consignmentId: $consignmentId) { ${RESULT} }
    }
`;
const MANUAL = gql`
    mutation ($orderId: ID!, $courierName: String, $trackingCode: String!, $courier: String, $service: String) {
        markBdCourierBooked(
            orderId: $orderId
            courierName: $courierName
            trackingCode: $trackingCode
            courier: $courier
            service: $service
        ) { ${RESULT} }
    }
`;
const MANUAL_STATUS = gql`
    mutation ($orderId: ID!, $outcome: String!) {
        setBdCourierManualStatus(orderId: $orderId, outcome: $outcome) { ${RESULT} }
    }
`;
const CANCEL_BOOKING = gql`
    mutation ($orderId: ID!) {
        cancelBdCourierBooking(orderId: $orderId) { ${RESULT} }
    }
`;
const SYNC = gql`
    mutation ($courier: String!) {
        syncBdCourierLocations(courier: $courier) {
            cities
            zones
        }
    }
`;
const PLACES = gql`
    query ($cityId: Int!) {
        bdCourierCities(courier: "redx") {
            id
            name
        }
        bdCourierZones(courier: "redx", cityId: $cityId) {
            id
            name
        }
    }
`;
const UNMAPPED = gql`
    query {
        bdUnmappedAddresses {
            courier
            districtId
            thanaId
            orderIds
        }
    }
`;
const MAP = gql`
    mutation ($courier: String!, $districtId: String!, $thanaId: String!, $cityId: Int!, $zoneId: Int!) {
        setBdCourierMapping(
            courier: $courier
            districtId: $districtId
            thanaId: $thanaId
            cityId: $cityId
            zoneId: $zoneId
        )
    }
`;
const DEFAULT = gql`
    query ($orderId: ID!) {
        bdDefaultCourier(orderId: $orderId)
    }
`;
const SCORE = gql`
    query ($orderId: ID!) {
        bdCourierScore(orderId: $orderId) {
            own {
                total
                delivered
                returned
                cancelled
                rate
            }
            couriers {
                courier
                status
                total
                delivered
                cancelled
                rate
            }
            total
            delivered
            rate
            pending
            risk {
                score
                level
                reasons {
                    code
                    count
                }
            }
        }
    }
`;
const ORDER = gql`
    query ($id: ID!) {
        order(id: $id) {
            id
            state
            customFields {
                orderNumber
                trackingToken
            }
            fulfillments {
                method
                trackingCode
            }
            bdRisk {
                score
            }
        }
    }
`;
const action = (name: string, inputType: string) => gql`
    mutation ($input: ${inputType}!) {
        ${name}(input: $input) {
            ... on Order { id state }
            ... on BdOrderActionError { reason message }
        }
    }
`;
const CONFIRM = action('confirmBdOrder', 'BdConfirmOrderInput');
const PACK = action('packBdOrder', 'BdOrderActionInput');
const CANCEL = action('cancelBdOrder', 'BdCancelOrderInput');
const PRINT = gql`
    query ($ids: [ID!]!) {
        bdPrintData(orderIds: $ids, document: "sticker") {
            orders {
                courierConsignment
            }
        }
    }
`;
const TRACK = gql`
    query ($token: String!) {
        bdTrackOrderByToken(token: $token) {
            courierTrackingUrl
        }
    }
`;
const ADD_PAYMENT = gql`
    mutation {
        addPaymentToOrder(input: { method: "bd-cod", metadata: {} }) {
            ... on Order {
                id
                state
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;

const db = () => server.app.get(TransactionalConnection).rawConnection;
const n = (id: string) => Number(String(id).replace(/^T_/, ''));
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const orderById = async (id: string) => (await adminClient.query(ORDER, { id })).order;

let phoneSuffix = 1000;
const nextPhone = () => `0171500${++phoneSuffix}`;

/** A COD order to Mirpur (or elsewhere), placed, confirmed and packed. */
async function placedOrder(options: { thanaId?: string; districtId?: string; phone?: string } = {}) {
    await shopClient.asAnonymousUser();
    await prepareCheckout(shopClient, {
        phone: options.phone ?? nextPhone(),
        districtId: options.districtId,
        thanaId: options.thanaId,
    });
    await shopClient.query(TRANSITION, { state: 'ArrangingPayment' });
    const { addPaymentToOrder } = await shopClient.query(ADD_PAYMENT);
    expect(addPaymentToOrder.state).toBe('PaymentAuthorized');
    const id = addPaymentToOrder.id as string;
    await adminClient.query(CONFIRM, { input: { orderId: id } });
    await adminClient.query(PACK, { input: { orderId: id } });
    return id;
}

const bookingOf = async (id: string) => (await adminClient.query(BOOKING, { orderId: id })).bdCourierBooking;
const orderNumber = async (id: string) => (await orderById(id)).customFields.orderNumber as string;
const book = (orderId: string, courier?: string) =>
    adminClient.query(BOOK, { orderId, courier }).then(result => result.bookBdCourier);
const scoreOf = (orderId: string) =>
    adminClient.query(SCORE, { orderId }).then(result => result.bdCourierScore);
const manual = (variables: Record<string, unknown>) =>
    adminClient.query(MANUAL, variables).then(result => result.markBdCourierBooked);

async function until(check: () => Promise<boolean>, tries = 50) {
    for (let i = 0; i < tries; i++) {
        if (await check()) return;
        await wait(200);
    }
    throw new Error('Timed out waiting');
}

async function pollNow(id: string) {
    await db().query(
        `UPDATE bd_courier_booking SET "nextPollAt" = now() - interval '1 minute' WHERE "orderId" = $1 AND "nextPollAt" IS NOT NULL`,
        [n(id)],
    );
    return server.app.get(CourierService).poll();
}

/** The default test settings (the three API couriers on), with changes. */
async function settings(change: (draft: CourierSettings) => void = () => undefined) {
    const draft = defaultCourierSettings();
    draft.steadfast.enabled = true;
    draft.pathao = { ...draft.pathao, enabled: true, storeId: '555' };
    draft.redx.enabled = true;
    change(draft);
    const { updateBdCourierSettings } = await adminClient.query(UPDATE, { input: draft });
    expect(updateBdCourierSettings.errors).toEqual([]);
}

async function redxSecret() {
    const { bdCourierSetup } = await adminClient.query(SETUP);
    return bdCourierSetup.webhooks.find((item: { courier: string }) => item.courier === 'redx')
        .secret as string;
}

async function redxHook(body: Record<string, unknown>, options: { secret?: string; header?: string } = {}) {
    const secret = options.secret ?? (await redxSecret());
    return fetch(`${core}/bd-courier/webhook/redx/${secret}`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            ...(options.header ? { 'x-redx-webhook-secret': options.header } : {}),
        },
        body: JSON.stringify(body),
    });
}

/** A staff member whose role has exactly these permissions. */
async function staffWith(code: string, permissions: string[]) {
    await adminClient.asSuperAdmin();
    const { createRole } = await adminClient.query(
        gql`
            mutation ($input: CreateRoleInput!) {
                createRole(input: $input) {
                    id
                }
            }
        `,
        { input: { code, description: code, permissions } },
    );
    await adminClient.query(
        gql`
            mutation ($input: CreateAdministratorInput!) {
                createAdministrator(input: $input) {
                    id
                }
            }
        `,
        {
            input: {
                firstName: 'Test',
                lastName: code,
                emailAddress: `${code}@example.com`,
                password: `${code}-password`,
                roleIds: [createRole.id],
            },
        },
    );
    const staff = new SimpleGraphQLClient(config, `${core}/admin-api`);
    await staff.asUserWithCredentials(`${code}@example.com`, `${code}-password`);
    return staff;
}

beforeAll(async () => {
    await mock.start();
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 1,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    await adminClient.query(SAVE, { courier: 'steadfast', mode: 'live', input: STEADFAST_CREDENTIALS });
    await adminClient.query(SAVE, { courier: 'pathao', mode: 'sandbox', input: PATHAO_CREDENTIALS });
    await adminClient.query(SAVE, { courier: 'redx', mode: 'sandbox', input: REDX_CREDENTIALS });
    await settings();
    await adminClient.query(SYNC, { courier: 'redx' });
}, 120_000);

afterAll(async () => {
    await server.destroy();
    await mock.stop();
});

beforeEach(async () => {
    await adminClient.asSuperAdmin();
    await settings();
    mock.refusePhones.clear();
    mock.createTrouble.length = 0;
    mock.redxRefusesCancel = false;
    mock.history.clear();
    mock.historyTrouble.clear();
    mock.slowMs = 2500;
});

describe('RedX setup', () => {
    it('keeps the access token write-only, tests it, and gives RedX a webhook address', async () => {
        const { bdCourierSetup } = await adminClient.query(SETUP);
        const view = bdCourierSetup.credentials.find(
            (item: { courier: string; mode: string }) => item.courier === 'redx' && item.mode === 'sandbox',
        );
        expect(view).toEqual({
            courier: 'redx',
            mode: 'sandbox',
            complete: true,
            fields: [{ name: 'accessToken', saved: true, value: null }],
        });
        expect(JSON.stringify(bdCourierSetup)).not.toContain(REDX_CREDENTIALS.accessToken);
        const hook = bdCourierSetup.webhooks.find((item: { courier: string }) => item.courier === 'redx');
        expect(hook.url).toMatch(/^https:\/\/shop\.example\.com\/bd-courier\/webhook\/redx\/[a-f0-9]{48}$/);
        expect(
            (await adminClient.query(TEST, { courier: 'redx', mode: 'sandbox' })).testBdCourierConnection.ok,
        ).toBe(true);

        // A wrong token in the other mode is refused by RedX, and the test says so.
        await adminClient.query(SAVE, { courier: 'redx', mode: 'live', input: { accessToken: 'wrong' } });
        const live = (await adminClient.query(TEST, { courier: 'redx', mode: 'live' }))
            .testBdCourierConnection;
        expect(live.ok).toBe(false);
        expect(live.message).toMatch(/RedX refused the token/);
    });

    it('refuses settings it can’t use', async () => {
        const draft = defaultCourierSettings();
        const { updateBdCourierSettings } = await adminClient.query(UPDATE, {
            input: {
                ...draft,
                redx: { ...draft.redx, pickupStoreId: 'abc' },
                defaultByZone: { ...draft.defaultByZone, dhaka_city: 'nobody' },
                charges: {
                    ...draft.charges,
                    own: { ...draft.charges.own, dhaka_city: { regular: -5, express: 0 } },
                },
            },
        });
        expect(updateBdCourierSettings.errors.map((error: { path: string }) => error.path).sort()).toEqual([
            'charges.own.dhaka_city.regular',
            'defaultByZone.dhaka_city',
            'redx.pickupStoreId',
        ]);
    });
});

describe('RedX areas', () => {
    it('copies RedX’s areas by district (also under an older spelling) and lists them', async () => {
        // Dhaka by its name, Chattogram by its alias "Chittagong"; the other districts have none.
        expect((await adminClient.query(SYNC, { courier: 'redx' })).syncBdCourierLocations).toEqual({
            cities: 2,
            zones: 4,
        });
        expect((await adminClient.query(SETUP)).bdCourierSetup.redxDistricts).toBe(2);
        const places = await adminClient.query(PLACES, { cityId: 3026 });
        expect(places.bdCourierCities).toEqual([
            { id: 2015, name: 'Chattogram' },
            { id: 3026, name: 'Dhaka' },
        ]);
        expect(places.bdCourierZones.map((zone: { name: string }) => zone.name)).toEqual([
            'Dhanmondi',
            'Gulshan',
            'Mirpur',
        ]);
    });

    it('places a thana by name, queues the unmapped ones, and books once staff map them', async () => {
        const mirpur = await placedOrder();
        const booked = await book(mirpur, 'redx');
        expect(booked).toMatchObject({
            status: 'booked',
            courier: 'redx',
            outcome: 'booked',
            codAmount: 131000,
            consignmentId: expect.stringMatching(/^RX\d+BD$/),
            trackingUrl: expect.stringContaining('https://redx.com.bd/track-parcel/?trackingId=RX'),
        });
        const parcel = mock.byInvoice(await orderNumber(mirpur))!;
        // Only what delivery needs; COD in whole taka (a string), weight in grams.
        expect(parcel.body).toMatchObject({
            delivery_area: 'Mirpur',
            delivery_area_id: 101,
            cash_collection_amount: '1310',
            parcel_weight: 500,
            customer_phone: expect.stringMatching(/^01\d{9}$/),
            merchant_invoice_id: await orderNumber(mirpur),
        });
        expect(Object.keys(parcel.body).sort()).toEqual(
            [
                'cash_collection_amount',
                'customer_address',
                'customer_name',
                'customer_phone',
                'delivery_area',
                'delivery_area_id',
                'instruction',
                'is_closed_box',
                'merchant_invoice_id',
                'parcel_weight',
                'value',
            ].sort(),
        );

        // RedX has no "Badda": the order waits in the unmapped addresses queue, under RedX.
        const badda = await placedOrder({ thanaId: BADDA });
        expect((await book(badda, 'redx')).reason).toBe('UNMAPPED_ADDRESS');
        expect((await adminClient.query(UNMAPPED)).bdUnmappedAddresses).toEqual([
            { courier: 'redx', districtId: 'BD3026', thanaId: BADDA, orderIds: [badda] },
        ]);
        // An area of another district is refused.
        await expect(
            adminClient.query(MAP, {
                courier: 'redx',
                districtId: 'BD3026',
                thanaId: BADDA,
                cityId: 3026,
                zoneId: 201,
            }),
        ).rejects.toThrow();
        await expect(
            adminClient.query(MAP, {
                courier: 'steadfast',
                districtId: 'BD3026',
                thanaId: BADDA,
                cityId: 3026,
                zoneId: 103,
            }),
        ).rejects.toThrow();
        expect(
            (
                await adminClient.query(MAP, {
                    courier: 'redx',
                    districtId: 'BD3026',
                    thanaId: BADDA,
                    cityId: 3026,
                    zoneId: 103,
                })
            ).setBdCourierMapping,
        ).toBe(true);
        expect((await adminClient.query(UNMAPPED)).bdUnmappedAddresses).toEqual([]);
        expect((await book(badda, 'redx')).status).toBe('booked');
        expect(mock.byInvoice(await orderNumber(badda))!.body).toMatchObject({
            delivery_area: 'Gulshan',
            delivery_area_id: 103,
        });
        // Pathao's map is its own: the same thana is still unmapped there.
        const maps = await db().query(`SELECT courier, source FROM bd_courier_location_map ORDER BY id`);
        expect(maps).toEqual([
            { courier: 'redx', source: 'auto' },
            { courier: 'redx', source: 'manual' },
        ]);
    });

    it('sends the pickup store when one is set, and forgets the areas when the mode changes', async () => {
        await settings(draft => {
            draft.redx.pickupStoreId = '77';
        });
        const id = await placedOrder();
        expect((await book(id, 'redx')).status).toBe('booked');
        expect(mock.byInvoice(await orderNumber(id))!.body.pickup_store_id).toBe(77);

        await adminClient.query(SAVE, { courier: 'redx', mode: 'live', input: REDX_CREDENTIALS });
        await settings(draft => {
            draft.redx.mode = 'live';
        });
        expect((await adminClient.query(SETUP)).bdCourierSetup.redxDistricts).toBe(0);
        const maps = await db().query(`SELECT count(*)::int AS n FROM bd_courier_location_map`);
        expect(maps[0].n).toBe(0);
        // Back to the sandbox for the tests that follow.
        await settings();
        await adminClient.query(SYNC, { courier: 'redx' });
    });
});

describe('RedX bookings', () => {
    it('follows the parcel by polling, prints its ID on the sticker and links RedX’s tracking page', async () => {
        const id = await placedOrder();
        const booking = await book(id, 'redx');
        const { bdPrintData } = await adminClient.query(PRINT, { ids: [id] });
        expect(bdPrintData.orders[0].courierConsignment).toBe(booking.consignmentId);
        // A booked order can't be cancelled until its booking is (the same guard as the others).
        const cancelled = (
            await adminClient.query(CANCEL, { input: { orderId: id, reason: 'customerCancelled' } })
        ).cancelBdOrder;
        expect(cancelled.reason).toBeDefined();

        const parcel = mock.parcels.get(`redx:${booking.consignmentId}`)!;
        parcel.status = 'pickup-pending';
        await pollNow(id);
        expect((await orderById(id)).state).toBe('Packed');
        parcel.status = 'delivery-in-progress';
        await pollNow(id);
        expect(await orderById(id)).toMatchObject({
            state: 'Shipped',
            fulfillments: [{ method: 'RedX', trackingCode: booking.consignmentId }],
        });
        expect(await bookingOf(id)).toMatchObject({
            outcome: 'pickedUp',
            courierStatus: 'delivery-in-progress',
        });
        parcel.status = 'delivered';
        await pollNow(id);
        const order = await orderById(id);
        expect(order.state).toBe('Delivered');
        const tracked = (await shopClient.query(TRACK, { token: order.customFields.trackingToken }))
            .bdTrackOrderByToken;
        expect(tracked.courierTrackingUrl).toBe(
            `https://redx.com.bd/track-parcel/?trackingId=${booking.consignmentId}`,
        );
    });

    it('takes RedX’s webhook with the secret in its address, and reads a parcel on its way back as a return', async () => {
        const id = await placedOrder();
        const booking = await book(id, 'redx');
        const update = (status: string) => ({
            tracking_number: booking.consignmentId,
            status,
            timestamp: new Date().toISOString(),
            invoice_number: 'x',
        });
        expect((await redxHook(update('delivered'), { secret: 'guess' })).status).toBe(401);
        // A secret header, when RedX sends one, must match too.
        expect((await redxHook(update('delivered'), { header: 'wrong' })).status).toBe(401);
        expect((await orderById(id)).state).toBe('Packed');
        // An unknown parcel and a message without a status are answered, and nothing moves.
        expect((await redxHook({ tracking_number: 'RX0', status: 'delivered' })).status).toBe(202);
        expect((await redxHook({ tracking_number: booking.consignmentId })).status).toBe(202);

        expect((await redxHook(update('ready-for-delivery'))).status).toBe(202);
        expect((await orderById(id)).state).toBe('Shipped');
        // A hold is a note; a word we don't know is one too.
        await redxHook(update('agent-hold'));
        await redxHook(update('something-new'));
        expect(await bookingOf(id)).toMatchObject({ outcome: 'pickedUp' });
        expect((await redxHook(update('agent-returning'), { header: await redxSecret() })).status).toBe(202);
        await wait(300);
        expect((await orderById(id)).state).toBe('Returned');
        expect(await bookingOf(id)).toMatchObject({ outcome: 'returned', courierStatus: 'agent-returning' });
    });

    it('cancels the parcel at RedX before pickup, and keeps the booking when RedX says no', async () => {
        const id = await placedOrder();
        const booking = await book(id, 'redx');
        mock.redxRefusesCancel = true;
        const refused = (await adminClient.query(CANCEL_BOOKING, { orderId: id })).cancelBdCourierBooking;
        expect(refused).toMatchObject({ reason: 'COURIER_REFUSED' });
        expect(refused.detail).toMatch(/can no longer be cancelled/);
        expect(await bookingOf(id)).toMatchObject({ status: 'booked' });

        mock.redxRefusesCancel = false;
        const cancelled = (await adminClient.query(CANCEL_BOOKING, { orderId: id })).cancelBdCourierBooking;
        expect(cancelled).toMatchObject({ status: 'cancelled', outcome: 'cancelled' });
        expect(mock.parcels.get(`redx:${booking.consignmentId}`)!.status).toBe('cancelled');
        // The order is free again: it can be booked with another courier.
        expect((await book(id, 'steadfast')).status).toBe('booked');
    });

    it('books several orders in the background; a refused one says why and the rest are booked', async () => {
        const refusedPhone = nextPhone();
        mock.refusePhones.add(refusedPhone);
        const ids = [await placedOrder(), await placedOrder({ phone: refusedPhone }), await placedOrder()];
        expect((await adminClient.query(BOOK_MANY, { orderIds: ids, courier: 'redx' })).bookBdCouriers).toBe(
            3,
        );
        await until(async () => {
            const bookings = await Promise.all(ids.map(bookingOf));
            return bookings.every(booking => booking && booking.status !== 'booking');
        });
        const [first, second, third] = await Promise.all(ids.map(bookingOf));
        expect(first).toMatchObject({ status: 'booked', courier: 'redx' });
        expect(third).toMatchObject({ status: 'booked', courier: 'redx' });
        expect(second).toMatchObject({ status: 'failed', errorCode: 'COURIER_REFUSED' });
        expect(second.errorMessage).toMatch(/Invalid customer phone/);
    });

    it('never books twice after an unclear answer: staff check RedX’s panel and link the parcel', async () => {
        const id = await placedOrder();
        mock.createTrouble.push('drop');
        expect(await book(id, 'redx')).toMatchObject({ reason: 'COURIER_UNAVAILABLE' });
        expect(await bookingOf(id)).toMatchObject({ status: 'unconfirmed' });
        // RedX can't be asked by our order number: "Try again" doesn't make a second parcel.
        expect(await book(id, 'redx')).toMatchObject({ reason: 'CHECK_COURIER_PANEL' });
        const mine = mock.byInvoice(await orderNumber(id))!;
        const linked = (await adminClient.query(RESOLVE, { orderId: id, consignmentId: mine.consignmentId }))
            .resolveBdCourierBooking;
        expect(linked).toMatchObject({ status: 'booked', consignmentId: mine.consignmentId });
        const invoice = await orderNumber(id);
        expect([...mock.parcels.values()].filter(parcel => parcel.invoice === invoice)).toHaveLength(1);
    });
});

describe('couriers booked by hand', () => {
    const own = (draft: CourierSettings) => {
        draft.own = { enabled: true, name: 'রকেট রাইডার', branchId: '' };
        draft.charges.own.dhaka_city = { regular: 5000, express: 9000 };
    };

    it('books the store’s own courier with a reference number and its charge, and staff move it', async () => {
        await settings(own);
        const id = await placedOrder();
        // No API: "Book" can't do it.
        expect(await book(id, 'own')).toMatchObject({ reason: 'BOOKED_BY_HAND' });
        expect(await manual({ orderId: id, courier: 'own', trackingCode: '' })).toMatchObject({
            reason: 'INVALID_INPUT',
        });
        expect(
            await manual({ orderId: id, courier: 'own', trackingCode: 'R-1', service: 'overnight' }),
        ).toMatchObject({ reason: 'INVALID_INPUT' });
        const booking = await manual({
            orderId: id,
            courier: 'own',
            trackingCode: 'R-1',
            service: 'express',
        });
        expect(booking).toMatchObject({
            status: 'manual',
            courier: 'own',
            courierName: 'রকেট রাইডার',
            consignmentId: 'R-1',
            codAmount: 131000,
            // The express charge for Dhaka city.
            deliveryFee: 9000,
            outcome: 'booked',
        });
        // The same guards and sticker as an API courier.
        const { bdPrintData } = await adminClient.query(PRINT, { ids: [id] });
        expect(bdPrintData.orders[0].courierConsignment).toBe('R-1');
        expect(
            (await adminClient.query(CANCEL, { input: { orderId: id, reason: 'customerCancelled' } }))
                .cancelBdOrder.reason,
        ).toBeDefined();

        const move = (outcome: string) =>
            adminClient
                .query(MANUAL_STATUS, { orderId: id, outcome })
                .then(result => result.setBdCourierManualStatus);
        expect(await move('lost')).toMatchObject({ reason: 'INVALID_INPUT' });
        expect(await move('pickedUp')).toMatchObject({ outcome: 'pickedUp' });
        expect(await orderById(id)).toMatchObject({
            state: 'Shipped',
            fulfillments: [{ method: 'রকেট রাইডার', trackingCode: 'R-1' }],
        });
        // Never backwards.
        expect(await move('pickedUp')).toMatchObject({ reason: 'INVALID_INPUT' });
        expect(await move('delivered')).toMatchObject({ outcome: 'delivered' });
        expect((await orderById(id)).state).toBe('Delivered');
        expect(await move('returned')).toMatchObject({ reason: 'INVALID_INPUT' });
    });

    it('books Forces Courier the same way, only when it is on, and marks a return', async () => {
        const id = await placedOrder();
        expect(await manual({ orderId: id, courier: 'forces', trackingCode: 'F-9' })).toMatchObject({
            reason: 'COURIER_OFF',
        });
        expect(await manual({ orderId: id, courier: 'dhl', trackingCode: 'F-9' })).toMatchObject({
            reason: 'INVALID_INPUT',
        });
        await settings(draft => {
            draft.forces.enabled = true;
        });
        const booking = await manual({ orderId: id, courier: 'forces', trackingCode: 'F-9' });
        // No charge set for the zone: no fee is made up.
        expect(booking).toMatchObject({
            status: 'manual',
            courier: 'forces',
            courierName: 'Forces Courier',
            deliveryFee: null,
        });
        const moved = (await adminClient.query(MANUAL_STATUS, { orderId: id, outcome: 'returned' }))
            .setBdCourierManualStatus;
        expect(moved).toMatchObject({ outcome: 'returned' });
        expect((await orderById(id)).state).toBe('Returned');
        // An order with no booking by hand has nothing to move.
        const other = await placedOrder();
        expect(
            (await adminClient.query(MANUAL_STATUS, { orderId: other, outcome: 'delivered' }))
                .setBdCourierManualStatus,
        ).toMatchObject({ reason: 'NOT_BOOKED' });
    });

    it('still takes a booking by hand with any courier name', async () => {
        const id = await placedOrder();
        expect(
            await manual({ orderId: id, courierName: 'সুন্দরবন কুরিয়ার', trackingCode: 'SB-1' }),
        ).toMatchObject({ status: 'manual', courier: 'manual', courierName: 'সুন্দরবন কুরিয়ার' });
    });
});

describe('default courier', () => {
    const defaultFor = async (orderId: string) =>
        (await adminClient.query(DEFAULT, { orderId })).bdDefaultCourier as string | null;

    it('uses the zone’s courier, a district’s own rule, and the cheapest configured charge', async () => {
        const id = await placedOrder();
        // Three couriers on and no rule: staff choose.
        expect(await defaultFor(id)).toBeNull();
        expect(await book(id)).toMatchObject({ reason: 'NO_COURIER' });

        await settings(draft => {
            draft.defaultByZone.dhaka_city = 'redx';
        });
        expect(await defaultFor(id)).toBe('redx');
        await settings(draft => {
            draft.defaultByZone.dhaka_city = 'redx';
            draft.defaultByDistrict = { BD3026: 'pathao' };
        });
        expect(await defaultFor(id)).toBe('pathao');

        await settings(draft => {
            draft.defaultByZone.dhaka_city = 'cheapest';
            draft.charges.steadfast.dhaka_city.regular = 7000;
            draft.charges.redx.dhaka_city.regular = 6000;
            draft.charges.pathao.dhaka_city.regular = 6500;
        });
        expect(await defaultFor(id)).toBe('redx');
        // "Book" with no courier chosen uses it.
        expect(await book(id)).toMatchObject({ status: 'booked', courier: 'redx' });
    });

    it('picks the best delivery rate for the district once there is enough history, else the cheapest', async () => {
        const rule = (draft: CourierSettings) => {
            draft.defaultByZone.dhaka_city = 'bestRate';
            draft.charges.steadfast.dhaka_city.regular = 5000;
            draft.charges.redx.dhaka_city.regular = 6000;
        };
        await settings(rule);
        const id = await placedOrder();
        // No courier has 20 finished parcels to Dhaka yet: the cheapest.
        expect(await defaultFor(id)).toBe('steadfast');

        // 20 parcels RedX delivered in Dhaka (one real delivered order, its booking 20 times over).
        const delivered = await placedOrder();
        const booking = await book(delivered, 'redx');
        mock.parcels.get(`redx:${booking.consignmentId}`)!.status = 'delivered';
        await pollNow(delivered);
        expect((await orderById(delivered)).state).toBe('Delivered');
        await db().query(
            `INSERT INTO bd_courier_booking ("orderId", "activeKey", courier, mode, status, "codAmount", outcome, events)
             SELECT "orderId", NULL, courier, mode, status, "codAmount", outcome, '[]'::jsonb
             FROM bd_courier_booking, generate_series(1, 19) WHERE id = $1`,
            [n(booking.id)],
        );
        expect(await defaultFor(id)).toBe('redx');
        // A manual courier as the default can't be booked by "Book" or in bulk: staff are told.
        await settings(draft => {
            draft.forces.enabled = true;
            draft.defaultByZone.dhaka_city = 'forces';
        });
        expect(await defaultFor(id)).toBe('forces');
        expect(await book(id)).toMatchObject({ reason: 'BOOKED_BY_HAND' });
        await db().query(`DELETE FROM bd_courier_booking WHERE "orderId" = $1 AND "activeKey" IS NULL`, [
            n(delivered),
        ]);
    });
});

describe('courier score card', () => {
    const lookups = (draft: CourierSettings) => {
        draft.fraudCheck = { steadfast: true, pathao: true, redx: true };
    };

    it('shows the phone’s history here and at each courier, with one combined risk score', async () => {
        await settings(lookups);
        const phone = nextPhone();
        mock.history.set(phone, { total: 10, delivered: 4, cancelled: 6 });
        // Two earlier orders here: one delivered, one returned.
        for (const outcome of ['delivered', 'returned']) {
            const earlier = await placedOrder({ phone });
            await manual({ orderId: earlier, courierName: 'Rider', trackingCode: `H-${outcome}` });
            await adminClient.query(MANUAL_STATUS, { orderId: earlier, outcome });
        }
        const id = await placedOrder({ phone });
        const score = await scoreOf(id);
        expect(score.own).toEqual({ total: 2, delivered: 1, returned: 1, cancelled: 0, rate: 50 });
        expect(score.couriers).toEqual(
            ['steadfast', 'pathao', 'redx'].map(courier => ({
                courier,
                status: 'ok',
                total: 10,
                delivered: 4,
                // Pathao and RedX only say how many were delivered: the rest came back.
                cancelled: 6,
                rate: 40,
            })),
        );
        // 2 finished here + 30 at the couriers, 1 + 12 delivered.
        expect(score).toMatchObject({ total: 32, delivered: 13, rate: 41, pending: false });
        // The own-store score kept on the order, plus 30 for a courier delivery rate under 50%.
        const own = (await orderById(id)).bdRisk.score as number;
        expect(score.risk.score).toBe(Math.min(100, own + 30));
        expect(score.risk.reasons).toContainEqual({ code: 'courierReturns', count: 40 });
    });

    it('asks each courier once per phone, and never keeps the phone number in a cache key', async () => {
        await settings(lookups);
        const phone = nextPhone();
        mock.history.set(phone, { total: 20, delivered: 19, cancelled: 1 });
        const keys: string[] = [];
        const cache = server.app.get(CacheService);
        const set = cache.set.bind(cache);
        const spy = vi.spyOn(cache, 'set').mockImplementation((key, value, options) => {
            keys.push(key);
            return set(key, value, options);
        });
        const before = { ...mock.historyCalls };
        const first = await placedOrder({ phone });
        const second = await placedOrder({ phone });
        expect((await scoreOf(first)).rate).toBe(95);
        // The second order of the same phone, and looking again, come from the cache.
        expect((await scoreOf(second)).couriers.map((row: { status: string }) => row.status)).toEqual([
            'ok',
            'ok',
            'ok',
        ]);
        await scoreOf(first);
        spy.mockRestore();
        expect(mock.historyCalls).toEqual({
            steadfast: before.steadfast + 1,
            pathao: before.pathao + 1,
            redx: before.redx + 1,
        });
        const scoreKeys = keys.filter(key => key.startsWith('bd-courier-score:'));
        expect(scoreKeys).toHaveLength(3);
        for (const key of scoreKeys) {
            expect(key).toMatch(/^bd-courier-score:(steadfast|pathao|redx):(live|sandbox):[a-f0-9]{40}$/);
            expect(key).not.toContain(phone.slice(1));
        }
        // A good courier record takes points off (90% or more over 5 parcels), never below 0.
        const score = await scoreOf(first);
        expect(score.risk.reasons).toContainEqual({ code: 'courierDelivered', count: 95 });
    });

    it('says "no history" for a phone the couriers don’t know, and leaves the risk score alone', async () => {
        await settings(lookups);
        const id = await placedOrder();
        const score = await scoreOf(id);
        expect(score.couriers.map((row: { status: string }) => row.status)).toEqual([
            'notFound',
            'notFound',
            'notFound',
        ]);
        expect(score).toMatchObject({ total: 0, delivered: 0, rate: null, pending: false });
        expect(score.risk.score).toBe((await orderById(id)).bdRisk.score);
    });

    it('asks only the couriers whose lookup is on', async () => {
        const phone = nextPhone();
        mock.history.set(phone, { total: 9, delivered: 9, cancelled: 0 });
        const id = await placedOrder({ phone });
        const before = { ...mock.historyCalls };
        // Off by default.
        expect((await scoreOf(id)).couriers).toEqual([]);
        await settings(draft => {
            draft.fraudCheck.redx = true;
        });
        expect((await scoreOf(id)).couriers).toMatchObject([{ courier: 'redx', status: 'ok', total: 9 }]);
        expect(mock.historyCalls).toEqual({ ...before, redx: before.redx + 1 });
        // A courier that is off isn't asked, whatever its lookup says.
        await settings(draft => {
            draft.fraudCheck = { steadfast: true, pathao: true, redx: true };
            draft.steadfast.enabled = false;
            draft.pathao.enabled = false;
        });
        expect((await scoreOf(id)).couriers.map((item: { courier: string }) => item.courier)).toEqual([
            'redx',
        ]);
        expect(await scoreOf('999999')).toBeNull();
    });

    it('answers at once when a courier is slow, fails or limits us, and never stops a booking', async () => {
        // One courier's lookup, so the failures here stay under the lookups' own pause (5 in a row).
        await settings(draft => {
            draft.fraudCheck.redx = true;
        });
        const statusOf = async (orderId: string) => (await scoreOf(orderId)).couriers[0];

        // Slower than the page waits (250 ms) but answering in time (400 ms): "checking", then the numbers.
        const slow = nextPhone();
        mock.history.set(slow, { total: 4, delivered: 4, cancelled: 0 });
        mock.historyTrouble.set(slow, 'timeout');
        mock.slowMs = 400;
        const slowOrder = await placedOrder({ phone: slow });
        const started = Date.now();
        const waiting = await scoreOf(slowOrder);
        expect(Date.now() - started).toBeLessThan(2000);
        expect(waiting.pending).toBe(true);
        expect(waiting.couriers[0]).toMatchObject({ courier: 'redx', status: 'pending', total: 0 });
        await until(async () => !(await scoreOf(slowOrder)).pending);
        expect(await statusOf(slowOrder)).toMatchObject({ status: 'ok', total: 4, rate: 100 });

        // Slower than a lookup may take (700 ms): "checking", then "couldn't check".
        const stuck = nextPhone();
        mock.history.set(stuck, { total: 4, delivered: 4, cancelled: 0 });
        mock.historyTrouble.set(stuck, 'timeout');
        mock.slowMs = 1500;
        const stuckOrder = await placedOrder({ phone: stuck });
        expect((await scoreOf(stuckOrder)).pending).toBe(true);
        await until(async () => !(await scoreOf(stuckOrder)).pending);
        expect(await statusOf(stuckOrder)).toMatchObject({ status: 'error' });

        const limited = nextPhone();
        mock.historyTrouble.set(limited, 'rateLimited');
        const limitedOrder = await placedOrder({ phone: limited });
        expect(await statusOf(limitedOrder)).toMatchObject({ status: 'rateLimited', total: 0, rate: null });

        const failing = nextPhone();
        mock.historyTrouble.set(failing, 'error');
        const failed = await placedOrder({ phone: failing });
        const score = await scoreOf(failed);
        expect(score.couriers[0]).toMatchObject({ status: 'error' });
        expect(score).toMatchObject({ pending: false, rate: null });
        // A failure changes nothing about the risk score, and is asked again only after a while.
        expect(score.risk.score).toBe((await orderById(failed)).bdRisk.score);
        const calls = mock.historyCalls.redx;
        await scoreOf(failed);
        expect(mock.historyCalls.redx).toBe(calls);

        // Bookings go through whatever the lookups did.
        expect(await book(failed, 'redx')).toMatchObject({ status: 'booked' });
        expect(await book(limitedOrder, 'steadfast')).toMatchObject({ status: 'booked' });
    });

    it('is for staff with ReadRisk only, and never in the Shop API', async () => {
        const id = await placedOrder();
        // The Shop API has no such query, signed in or not.
        await expect(shopClient.query(SCORE, { orderId: id })).rejects.toThrow(/bdCourierScore/);
        await adminClient.asAnonymousUser();
        await expect(adminClient.query(SCORE, { orderId: id })).rejects.toThrow();

        // Order staff without ReadRisk (a packer, say): the order, but not the score.
        const packer = await staffWith('no-risk', ['ReadOrder', 'UpdateOrder', 'BookCourier']);
        await expect(packer.query(SCORE, { orderId: id })).rejects.toThrow(/permission|authorized/i);
        expect((await packer.query(DEFAULT, { orderId: id })).bdDefaultCourier).toBeNull();
        expect((await packer.query(ORDER, { id })).order.bdRisk).toBeNull();
        const reader = await staffWith('with-risk', ['ReadOrder', 'ReadRisk']);
        expect((await reader.query(SCORE, { orderId: id })).bdCourierScore.own.total).toBe(0);
    });

    it('keeps bookings by hand, their statuses and courier settings behind their permissions', async () => {
        const id = await placedOrder();
        const reader = await staffWith('reader', ['ReadOrder', 'ReadSettings']);
        await expect(
            reader.query(MANUAL, { orderId: id, courier: 'own', trackingCode: 'X' }),
        ).rejects.toThrow(/permission|authorized/i);
        await expect(reader.query(MANUAL_STATUS, { orderId: id, outcome: 'delivered' })).rejects.toThrow(
            /permission|authorized/i,
        );
        await expect(reader.query(SYNC, { courier: 'redx' })).rejects.toThrow(/permission|authorized/i);
        await expect(
            reader.query(MAP, {
                courier: 'redx',
                districtId: 'BD3026',
                thanaId: BADDA,
                cityId: 3026,
                zoneId: 103,
            }),
        ).rejects.toThrow(/permission|authorized/i);
        await expect(reader.query(UPDATE, { input: defaultCourierSettings() })).rejects.toThrow(
            /permission|authorized/i,
        );
        await expect(
            reader.query(SAVE, { courier: 'redx', mode: 'sandbox', input: { accessToken: 'x' } }),
        ).rejects.toThrow(/permission|authorized/i);
        // Reading the setup never shows a webhook secret to staff who can't change settings.
        const { bdCourierSetup } = await reader.query(SETUP);
        expect(bdCourierSetup.webhooks.every((hook: { secret: string | null }) => hook.secret === null)).toBe(
            true,
        );
    });
});
