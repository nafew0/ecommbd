import { getThanas } from '@ecommbd/bd-geo';
import { dhakaDateKey, fromDhaka } from '@ecommbd/shared';
import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReportFactsService } from '../../src/plugins/bd-reports';
import { DHAKA, KUSHTIA, MIRPUR, prepareCheckout, TRANSITION } from '../support/checkout';
import {
    createStaff,
    DEFAULT_ROLES,
    type DefaultRole,
    forbidden,
    roleIds,
    staffApi,
    waitFor,
} from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * Reports (roadmap phase 30) against a fixture store with known answers. Orders go through the real
 * checkout and the real order actions, then their history is moved back to October 2026 by SQL
 * (across Dhaka midnight), the summary tables are built, and every report must equal what the
 * fixture says by hand. Then: a late change, a backfill from empty tables, the WooCommerce switch,
 * the permissions, the CSV export, "Update now" and the staff report's time to confirm.
 */
registerInitializer('postgres', new PostgresInitializer());

const PORT = 3155;
const { server, adminClient, shopClient } = createTestEnvironment(createTestConfig(PORT));
const api = staffApi(PORT);
const tokens = {} as Record<DefaultRole, string>;
const KUSHTIA_THANA = getThanas(KUSHTIA)[0]!.id;

const OCTOBER = { dateFrom: '2026-10-01', dateTo: '2026-10-31' };
const at = (day: number, hour = 12, minute = 0, month = 10) => fromDhaka(2026, month, day, hour, minute);
const raw = (id: string) => Number(String(id).replace(/^T_/, ''));

interface Placed {
    id: string;
    total: number;
    lineId: string;
    lineValue: number;
    unit: number;
    delivery: number;
    customerId: number;
}

const PAY = gql`
    mutation ($method: String!) {
        addPaymentToOrder(input: { method: $method, metadata: {} }) {
            ... on Order {
                id
                totalWithTax
                shippingWithTax
                lines {
                    id
                    quantity
                    proratedLinePriceWithTax
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;
const SET_ATTRIBUTION = gql`
    mutation ($input: BdAttributionInput!) {
        setBdOrderAttribution(input: $input)
    }
`;

const SALES = `query ($input: BdReportInput!) { bdReportSales(input: $input) {
    dateFrom dateTo groupBy orders items value averageOrder
    cod { orders value } prepaid { orders value }
    series { from to orders items value } } }`;
const PRODUCTS = `query ($input: BdReportInput!, $by: BdReportProductsBy) { bdReportProducts(input: $input, by: $by) {
    by quantity value rows { id productId name variantName sku quantity orders value } } }`;
const ORDERS = `query ($input: BdReportInput!) { bdReportOrders(input: $input) {
    placed statuses { key count } cancelled cancelReasons { key count } fake fakeRate } }`;
const DELIVERY = `query ($input: BdReportInput!) { bdReportDelivery(input: $input) {
    finished delivered partial returned successRate returnRate
    series { from to finished delivered returned }
    districts { key name finished delivered partial returned successRate }
    couriers { key name finished delivered partial returned successRate }
    returnReasons { key count } } }`;
const CAMPAIGNS = `query ($input: BdReportInput!, $by: BdReportCampaignsBy) { bdReportCampaigns(input: $input, by: $by) {
    by orders delivered deliveredRevenue
    rows { label source medium campaign salesPageId salesPageTitle landingPage orders cancelled finished delivered deliveryRate value deliveredRevenue } } }`;
const CUSTOMERS = `query ($input: BdReportInput!) { bdReportCustomers(input: $input) {
    customers returning new repeatRate incompleteStarted incompleteRecovered incompleteConverted incompleteOpen recoveryRate } }`;
const USAGE = `query ($input: BdReportInput!) { bdReportUsage(input: $input) {
    messages segments series { from to messages segments } types { event messages segments } } }`;
const SPEED = `query ($input: BdReportInput!) { bdReportSpeed(input: $input) {
    pages { route name samples p75 rating } days { day name samples p75 rating } } }`;
const FINANCE = `query ($input: BdReportInput!) { bdReportFinance(input: $input) {
    totals { courier name orders reconciled notReconciled codCollected deliveryCharges codCharges returnCharges netCod }
    couriers { courier name orders reconciled notReconciled codCollected deliveryCharges codCharges returnCharges netCod } } }`;
const STATUS = '{ bdReportStatus { pending lastRefreshAt hasLegacyOrders } }';
const CSV = `query ($report: BdReportKind!, $input: BdReportInput!, $campaignsBy: BdReportCampaignsBy) {
    bdReportCsv(report: $report, input: $input, campaignsBy: $campaignsBy) }`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in tests.
type Json = any;

/** A report, as the owner (in English unless asked). */
async function report(
    query: string,
    variables: Record<string, unknown>,
    language?: 'bn' | 'en',
): Promise<Json> {
    const answer = await api.call(query, variables, tokens.owner, language ?? 'en');
    if (answer.errors) throw new Error(JSON.stringify(answer.errors));
    return Object.values(answer.data as Record<string, unknown>)[0];
}

async function sql(text: string, parameters: unknown[] = []) {
    return server.app.get(TransactionalConnection).rawConnection.query(text, parameters) as Promise<
        Array<Record<string, unknown>>
    >;
}

const catchUp = () => server.app.get(ReportFactsService).catchUp();

let phone = 1712300000;
const nextPhone = () => `+880${phone++}`;

/** A shopper's order through the storefront's checkout, paid COD or with the test method (prepaid). */
async function placeOrder(input: {
    phone?: string;
    district?: 'dhaka' | 'kushtia';
    payment?: 'cod' | 'prepaid';
    attribution?: Record<string, unknown>;
    variantId?: string;
    quantity?: number;
}): Promise<Placed> {
    await shopClient.asAnonymousUser();
    await prepareCheckout(shopClient, {
        phone: input.phone ?? nextPhone(),
        variantId: input.variantId,
        quantity: input.quantity,
        ...(input.district === 'kushtia'
            ? { districtId: KUSHTIA, thanaId: KUSHTIA_THANA }
            : { districtId: DHAKA, thanaId: MIRPUR }),
    });
    if (input.attribution) {
        const { setBdOrderAttribution } = await shopClient.query(SET_ATTRIBUTION, {
            input: { ...input.attribution, at: Date.now() },
        });
        expect(setBdOrderAttribution).toBe(true);
    }
    await shopClient.query(TRANSITION, { state: 'ArrangingPayment' });
    const { addPaymentToOrder: placed } = await shopClient.query(PAY, {
        method: input.payment === 'prepaid' ? 'test-payment' : 'bd-cod',
    });
    if (placed.errorCode) throw new Error(placed.message);
    const line = placed.lines[0];
    const [order] = await sql(`SELECT "customerId" FROM "order" WHERE id = $1`, [raw(placed.id)]);
    return {
        id: placed.id,
        total: placed.totalWithTax,
        lineId: line.id,
        lineValue: line.proratedLinePriceWithTax,
        unit: line.proratedLinePriceWithTax / line.quantity,
        delivery: placed.shippingWithTax,
        customerId: Number(order!.customerId),
    };
}

/** An order action as the superadmin (support), or as a staff member. */
async function step(id: string, name: string, extra = '', as?: DefaultRole) {
    const query = `mutation ($id: ID!) { ${name}(input: { orderId: $id ${extra} }) {
        ... on Order { state } ... on BdOrderActionError { reason message } } }`;
    const payload = as
        ? (await api.call(query, { id }, tokens[as])).data[name]
        : (await adminClient.query(gql(query), { id }))[name];
    if (payload.reason) throw new Error(`${name}: ${payload.reason} ${payload.message}`);
}

const confirm = (id: string, as?: DefaultRole) =>
    step(id, 'confirmBdOrder', ', ignoreStockWarning: true', as);

async function book(id: string, courierName: string) {
    const { markBdCourierBooked } = await adminClient.query(
        gql`
            mutation ($id: ID!, $name: String!, $code: String!) {
                markBdCourierBooked(orderId: $id, courierName: $name, trackingCode: $code) {
                    ... on BdCourierBooking {
                        id
                    }
                    ... on ErrorResult {
                        message
                    }
                }
            }
        `,
        { id, name: courierName, code: `CN-${raw(id)}` },
    );
    if (markBdCourierBooked.message) throw new Error(markBdCourierBooked.message);
}

/** Confirmed (by `confirmer`, else support), packed, booked and shipped. */
async function ship(id: string, courierName: string, confirmer?: DefaultRole) {
    await confirm(id, confirmer);
    await step(id, 'packBdOrder');
    await book(id, courierName);
    await step(id, 'markBdOrderShipped');
}

/**
 * Moves an order's dates back: placed at `placed`, every history entry then, and the given state
 * changes at their own times. The order's updatedAt moves on, as a real change would.
 */
async function backdate(id: string, placed: Date, moves: Record<string, Date> = {}) {
    await sql(`UPDATE "order" SET "orderPlacedAt" = $1, "updatedAt" = now() WHERE id = $2`, [
        placed,
        raw(id),
    ]);
    await sql(`UPDATE history_entry SET "createdAt" = $1, "updatedAt" = $1 WHERE "orderId" = $2`, [
        placed,
        raw(id),
    ]);
    for (const [to, when] of Object.entries(moves)) {
        await sql(
            `UPDATE history_entry SET "createdAt" = $1, "updatedAt" = $1
             WHERE "orderId" = $2 AND type = 'ORDER_STATE_TRANSITION' AND (data::jsonb ->> 'to') = $3`,
            [when, raw(id), to],
        );
    }
}

const o = {} as Record<string, Placed>;
let kept5 = 0;
let pageId = '';
let legacyIds: Record<string, number> = {};

beforeAll(async () => {
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 1,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const ids = await roleIds(adminClient);
    for (const role of DEFAULT_ROLES) {
        await createStaff(adminClient, {
            name: role,
            email: `${role}@reports.example.com`,
            roleId: ids[role]!,
        });
        tokens[role] = (await api.signIn(`${role}@reports.example.com`))!;
        expect(tokens[role]).toBeTruthy();
    }
    const { createBdSalesPage } = await adminClient.query(
        gql`
            mutation ($input: BdSalesPageInput!) {
                createBdSalesPage(input: $input) {
                    page {
                        id
                    }
                    errors {
                        field
                        code
                    }
                }
            }
        `,
        { input: { title: 'Saree offer', template: 'fashion-single', productId: 'T_2' } },
    );
    expect(createBdSalesPage.errors).toEqual([]);
    pageId = createBdSalesPage.page.id;

    const eid = { source: 'facebook', medium: 'paid', campaign: 'eid' };
    o.o1 = await placeOrder({ attribution: { ...eid, landing: '/s/honey/' } });
    o.o2 = await placeOrder({ attribution: { ...eid, landing: '/p/cotton-panjabi/' } });
    o.o3 = await placeOrder({
        district: 'kushtia',
        payment: 'prepaid',
        variantId: 'T_2',
        attribution: { source: 'google', medium: 'cpc', campaign: 'brand', salesPage: pageId },
    });
    o.o4 = await placeOrder({ district: 'kushtia' });
    o.o5 = await placeOrder({ attribution: eid, quantity: 3 });
    o.o6 = await placeOrder({ attribution: eid });
    o.o7 = await placeOrder({});
    o.o8 = await placeOrder({ district: 'kushtia', attribution: eid });
    o.o9 = await placeOrder({ payment: 'prepaid' });
    // A campaign name a spreadsheet would run as a formula.
    o.o10 = await placeOrder({ attribution: { source: 'tiktok', medium: 'paid', campaign: '=SUM(A1)' } });
    o.o11 = await placeOrder({ attribution: { referrer: 'm.facebook.com' } });
    o.o12 = await placeOrder({ attribution: { fbclid: 'IwAR123' } });
    const returning = nextPhone();
    o.o13a = await placeOrder({ phone: returning });
    o.o13b = await placeOrder({ phone: returning });

    // What happened to each, now; the dates are moved back below.
    await ship(o.o1.id, 'Steadfast', 'owner');
    await step(o.o1.id, 'markBdOrderDelivered');
    await ship(o.o2.id, 'Steadfast', 'owner');
    await step(o.o2.id, 'markBdOrderDelivered');
    await ship(o.o3.id, 'সুন্দরবন কুরিয়ার', 'owner');
    await step(o.o3.id, 'markBdOrderDelivered');
    await ship(o.o4.id, 'সুন্দরবন কুরিয়ার');
    await step(o.o4.id, 'markBdOrderReturned');
    const { bdOrderReturnInfo: info4 } = await adminClient.query(
        gql`
            query ($id: ID!) {
                bdOrderReturnInfo(orderId: $id) {
                    returns {
                        id
                    }
                }
            }
        `,
        { id: o.o4.id },
    );
    await adminClient.query(
        gql`
            mutation ($input: BdReceiveReturnInput!) {
                receiveBdReturn(input: $input) {
                    alreadyReceived
                }
            }
        `,
        {
            input: {
                returnId: info4.returns[0].id,
                lines: [{ orderLineId: o.o4.lineId, restock: 1, damaged: 0 }],
                reason: 'refused',
            },
        },
    );
    await ship(o.o5.id, 'Steadfast');
    const partial = await adminClient.query(
        gql`
            mutation ($input: BdPartialDeliveryInput!) {
                recordBdPartialDelivery(input: $input) {
                    state
                }
            }
        `,
        {
            input: {
                orderId: o.o5.id,
                lines: [{ orderLineId: o.o5.lineId, delivered: 2 }],
                collected: o.o5.unit * 2 + o.o5.delivery,
            },
        },
    );
    expect(partial.recordBdPartialDelivery.state).toBe('PartiallyDelivered');
    const { bdOrderReturnInfo: info5 } = await adminClient.query(
        gql`
            query ($id: ID!) {
                bdOrderReturnInfo(orderId: $id) {
                    keptTotal
                }
            }
        `,
        { id: o.o5.id },
    );
    kept5 = info5.keptTotal;
    expect(kept5).toBe(o.o5.total - o.o5.unit);
    await ship(o.o6.id, 'Steadfast');
    await step(o.o6.id, 'markBdOrderDelivered');
    const returned = await adminClient.query(
        gql`
            mutation ($input: BdReturnItemsInput!) {
                returnBdOrderItems(input: $input) {
                    state
                }
            }
        `,
        {
            input: {
                orderId: o.o6.id,
                lines: [{ orderLineId: o.o6.lineId, quantity: 1 }],
                refundAmount: 0,
                reason: 'changedMind',
                confirm: true,
            },
        },
    );
    expect(returned.returnBdOrderItems.state).toBe('Returned');
    await step(o.o7.id, 'cancelBdOrder', ', reason: "fake"');
    await step(o.o8.id, 'cancelBdOrder', ', reason: "fake"');
    await step(o.o9.id, 'cancelBdOrder', ', reason: "customerCancelled"');
    await confirm(o.o10.id, 'owner');

    // October 2026, Dhaka time. o2 is placed at 23:30 (17:30 UTC) and delivered at 00:10 the next
    // Dhaka day, still the 11th in UTC: both count on their Dhaka days.
    await backdate(o.o1.id, at(10, 10), { Confirmed: at(10, 10, 30), Delivered: at(12, 15) });
    await backdate(o.o2.id, at(10, 23, 30), { Confirmed: at(11, 0, 30), Delivered: at(12, 0, 10) });
    await backdate(o.o3.id, at(11, 9), { Confirmed: at(11, 10, 30), Delivered: at(13) });
    await backdate(o.o4.id, at(11, 12), { Confirmed: at(11, 13), Returned: at(14) });
    await backdate(o.o5.id, at(12, 11), { Confirmed: at(12, 12), PartiallyDelivered: at(15) });
    await backdate(o.o6.id, at(12, 13), { Confirmed: at(12, 14), Delivered: at(16), Returned: at(20) });
    await backdate(o.o7.id, at(13, 10), { Cancelled: at(13, 11) });
    await backdate(o.o8.id, at(13, 12), { Cancelled: at(13, 13) });
    await backdate(o.o9.id, at(14, 10), { Cancelled: at(14, 11) });
    await backdate(o.o10.id, at(14, 11), { Confirmed: at(14, 13) });
    await backdate(o.o11.id, at(15, 9));
    await backdate(o.o12.id, at(15, 10));
    await backdate(o.o13a.id, at(20, 10, 0, 9));
    await backdate(o.o13b.id, at(16, 10));
    const returns = await sql(`SELECT id, "orderId", kind FROM bd_order_return ORDER BY id`);
    const returnDays: Record<number, string> = {
        [raw(o.o4.id)]: '2026-10-14',
        [raw(o.o5.id)]: '2026-10-15',
        [raw(o.o6.id)]: '2026-10-20',
    };
    expect(returns).toHaveLength(3);
    for (const row of returns) {
        await sql(`UPDATE bd_order_return SET day = $1 WHERE id = $2`, [
            returnDays[row.orderId as number],
            row.id,
        ]);
    }

    // Payouts (phase 25): o1 paid out, o4's return charged; o2 has a record but no payout yet.
    const payout = (order: Placed, values: Record<string, number | string>) =>
        sql(
            `INSERT INTO bd_order_reconciliation ("orderId", courier, expected, collected, "deliveryFee", "codFee",
                 "returnFee", "paidOut", difference, "netRevenue", status, decision)
             VALUES ($1, 'x', $2, $3, $4, $5, $6, 0, 0, $7, $8, '')`,
            [
                raw(order.id),
                order.total,
                values.collected,
                values.deliveryFee,
                values.codFee,
                values.returnFee,
                values.net,
                values.status,
            ],
        );
    await payout(o.o1, {
        collected: o.o1.total,
        deliveryFee: 6000,
        codFee: 1000,
        returnFee: 0,
        net: o.o1.total - 7000,
        status: 'matched',
    });
    await payout(o.o4, {
        collected: 0,
        deliveryFee: 6000,
        codFee: 0,
        returnFee: 3000,
        net: -9000,
        status: 'short',
    });
    await payout(o.o2, { collected: 0, deliveryFee: 0, codFee: 0, returnFee: 0, net: 0, status: 'unpaid' });

    // Incomplete checkouts: four started in October (two recovered, one converted, one open), one in September.
    for (const [status, day] of [
        ['recovered', 3],
        ['recovered', 4],
        ['converted', 5],
        ['open', 6],
        ['expired', 7],
    ] as const) {
        await sql(
            `INSERT INTO bd_incomplete_checkout (status, phone, "createdAt", "updatedAt") VALUES ($1, $2, $3, $3)`,
            [status, nextPhone(), at(day)],
        );
    }
    await sql(
        `INSERT INTO bd_incomplete_checkout (status, phone, "createdAt", "updatedAt") VALUES ('recovered', $1, $2, $2)`,
        [nextPhone(), at(28, 12, 0, 9)],
    );

    // SMS sent in October (the test store's own SMS were sent today).
    let sms = 0;
    for (const [event, segments, sentAt] of [
        ['placed', 1, at(10, 10)],
        ['placed', 1, at(11, 9)],
        ['placed', 2, at(11, 23, 50)],
        ['otp', 1, at(12, 8)],
        ['placed', 1, null],
    ] as const) {
        await sql(
            `INSERT INTO bd_sms_message ("idempotencyKey", event, "to", body, language, segments, status, "sentAt")
             VALUES ($1, $2, '+8801700000000', 'x', 'bn', $3, $4, $5)`,
            [`report-test-${++sms}`, event, segments, sentAt ? 'sent' : 'queued', sentAt],
        );
    }

    // Real shoppers' speed: 10 October product LCP 1000-4000 ms (p75 3250), home CLS 0.05 and 0.25
    // (p75 0.2); 11 October product LCP 2000 twice.
    let metric = 0;
    for (const [day, route, name, value] of [
        ['2026-10-10', 'product', 'LCP', 1000],
        ['2026-10-10', 'product', 'LCP', 2000],
        ['2026-10-10', 'product', 'LCP', 3000],
        ['2026-10-10', 'product', 'LCP', 4000],
        ['2026-10-10', 'home', 'CLS', 0.05],
        ['2026-10-10', 'home', 'CLS', 0.25],
        ['2026-10-11', 'product', 'LCP', 2000],
        ['2026-10-11', 'product', 'LCP', 2000],
    ] as const) {
        await sql(
            `INSERT INTO cache_vital_sample ("channelId", "metricId", name, value, route, day) VALUES (1, $1, $2, $3, $4, $5)`,
            [`m${++metric}`, name, value, route, day],
        );
    }

    // Orders imported from WooCommerce.
    const legacy = async (
        key: string,
        values: {
            status: string;
            total: number;
            placed: Date;
            customerId?: number;
            method?: string;
            liveOrderId?: number;
        },
    ) => {
        const [row] = await sql(
            `INSERT INTO woo_legacy_order ("channelId", "sourceId", "sourceOrderId", number, status, currency, total,
                 refunded, "placedAt", "customerId", snapshot, "liveOrderId")
             VALUES (1, 1, $1, $1, $2, 'BDT', $3, 0, $4, $5, $6, $7) RETURNING id`,
            [
                key,
                values.status,
                values.total,
                values.placed,
                values.customerId ?? null,
                JSON.stringify({ payment_method: values.method ?? 'cod' }),
                values.liveOrderId ?? null,
            ],
        );
        legacyIds[key] = row!.id as number;
    };
    legacyIds = {};
    // Before October: makes o11's customer a returning one (with the switch on).
    await legacy('L1', {
        status: 'completed',
        total: 200000,
        placed: at(1, 12, 0, 9),
        customerId: o.o11.customerId,
    });
    await legacy('L2', { status: 'refunded', total: 50000, placed: at(6) });
    await legacy('L3', { status: 'completed', total: 30000, placed: at(7), liveOrderId: raw(o.o1.id) });
    await legacy('L4', { status: 'cancelled', total: 20000, placed: at(7) });
    await legacy('L5', { status: 'processing', total: 40000, placed: at(8), method: 'bkash' });
    await legacy('L6', { status: 'checkout-draft', total: 10000, placed: at(8) });
    await legacy('L7', { status: 'completed', total: 70000, placed: at(9) });

    const result = await catchUp();
    expect(result).toMatchObject({ ran: true, legacy: 5 });
    expect(result.orders).toBeGreaterThanOrEqual(14);
    expect(result.vitalDays).toBe(2);
}, 300_000);

afterAll(async () => {
    await server.destroy();
});

const sum = (...values: number[]) => values.reduce((total, value) => total + value, 0);
const LIVE_SALES = () => [o.o1, o.o2, o.o3, o.o4, o.o5, o.o6, o.o10, o.o11, o.o12, o.o13b];

describe('the summary tables', () => {
    it('have one row per placed order and imported order that counts, and the order lines', async () => {
        const facts = await sql(
            `SELECT COUNT(*) FILTER (WHERE "orderId" IS NOT NULL)::int AS live,
                    COUNT(*) FILTER (WHERE "legacyOrderId" IS NOT NULL)::int AS legacy
             FROM bd_report_order`,
        );
        expect(facts[0]).toEqual({ live: 14, legacy: 5 });
        // L3 became a live order (o1) and L6 is a draft: neither counts.
        const legacyRows = await sql(
            `SELECT "legacyOrderId" FROM bd_report_order WHERE "legacyOrderId" = ANY($1)`,
            [[legacyIds.L3, legacyIds.L6]],
        );
        expect(legacyRows).toEqual([]);
        // Cancelled orders keep no lines.
        const lines = await sql(`SELECT "orderId" FROM bd_report_line WHERE "orderId" = ANY($1)`, [
            [raw(o.o7.id), raw(o.o8.id), raw(o.o9.id)],
        ]);
        expect(lines).toEqual([]);
        expect(await report(STATUS, {})).toMatchObject({ pending: 0, hasLegacyOrders: true });
    });

    it('records the landing page on the order', async () => {
        const [row] = await sql(`SELECT "customFieldsLandingpage" AS landing FROM "order" WHERE id = $1`, [
            raw(o.o1.id),
        ]);
        expect(row!.landing).toBe('/s/honey/');
        const [fact] = await sql(
            `SELECT "landingPage", "placedDay"::text AS day, "finishedDay"::text AS finished
            FROM bd_report_order WHERE "orderId" = $1`,
            [raw(o.o2.id)],
        );
        expect(fact).toEqual({
            landingPage: '/p/cotton-panjabi/',
            day: '2026-10-10',
            finished: '2026-10-12',
        });
    });
});

describe('known answers for October 2026', () => {
    it('sales: placed and not cancelled, by Dhaka day, COD or prepaid', async () => {
        const sales = await report(SALES, { input: OCTOBER });
        const value = sum(...LIVE_SALES().map(order => order.total));
        expect(sales).toMatchObject({
            dateFrom: '2026-10-01',
            dateTo: '2026-10-31',
            groupBy: 'DAY',
            orders: 10,
            items: 12,
            value,
            averageOrder: Math.round(value / 10 / 100) * 100,
            cod: { orders: 9, value: value - o.o3.total },
            prepaid: { orders: 1, value: o.o3.total },
        });
        expect(sales.series).toHaveLength(31);
        const day = (date: string) => sales.series.find((point: Json) => point.from === date);
        // o2 at 23:30 Dhaka on the 10th is the 10th's.
        expect(day('2026-10-10')).toEqual({
            from: '2026-10-10',
            to: '2026-10-10',
            orders: 2,
            items: 2,
            value: o.o1.total + o.o2.total,
        });
        expect(day('2026-10-12')).toMatchObject({ orders: 2, items: 4 });
        // Cancelled orders don't count; the day is still there.
        expect(day('2026-10-13')).toMatchObject({ orders: 0, value: 0 });

        const weeks = await report(SALES, { input: { ...OCTOBER, groupBy: 'WEEK' } });
        expect(weeks.series.map((point: Json) => [point.from, point.to])).toEqual([
            ['2026-10-01', '2026-10-02'],
            ['2026-10-03', '2026-10-09'],
            ['2026-10-10', '2026-10-16'],
            ['2026-10-17', '2026-10-23'],
            ['2026-10-24', '2026-10-30'],
            ['2026-10-31', '2026-10-31'],
        ]);
        expect(weeks.series[2]).toMatchObject({ orders: 10, value });
        const months = await report(SALES, { input: { dateFrom: '2026-09-01', dateTo: '2026-10-31' } });
        expect(months.groupBy).toBe('WEEK');
        const byMonth = await report(SALES, {
            input: { dateFrom: '2026-09-01', dateTo: '2026-10-31', groupBy: 'MONTH' },
        });
        expect(byMonth.series).toEqual([
            { from: '2026-09-01', to: '2026-09-30', orders: 1, items: 1, value: o.o13a.total },
            { from: '2026-10-01', to: '2026-10-31', orders: 10, items: 12, value },
        ]);
    });

    it('products: the lines of orders not cancelled', async () => {
        const products = await report(PRODUCTS, { input: OCTOBER });
        const panjabi = [o.o1, o.o2, o.o4, o.o5, o.o6, o.o10, o.o11, o.o12, o.o13b];
        expect(products.by).toBe('PRODUCT');
        expect(products.quantity).toBe(12);
        expect(products.rows).toEqual([
            {
                id: 'T_1',
                productId: 'T_1',
                name: 'Cotton Panjabi',
                variantName: null,
                sku: null,
                quantity: 11,
                orders: 9,
                value: sum(...panjabi.map(order => order.lineValue)),
            },
            {
                id: 'T_2',
                productId: 'T_2',
                name: 'Silk Saree',
                variantName: null,
                sku: null,
                quantity: 1,
                orders: 1,
                value: o.o3.lineValue,
            },
        ]);
        const variants = await report(PRODUCTS, { input: OCTOBER, by: 'VARIANT' });
        expect(variants.rows.map((row: Json) => [row.id, row.sku, row.quantity])).toEqual([
            ['T_1', 'PANJABI-1', 11],
            ['T_2', 'SAREE-1', 1],
        ]);
        // The test store has no collections.
        expect((await report(PRODUCTS, { input: OCTOBER, by: 'COLLECTION' })).rows).toEqual([]);
    });

    it('orders: by status now, cancellations by reason, the fake-order rate', async () => {
        const orders = await report(ORDERS, { input: OCTOBER });
        expect(orders).toMatchObject({ placed: 13, cancelled: 3, fake: 2, fakeRate: 2 / 13 });
        expect(Object.fromEntries(orders.statuses.map((row: Json) => [row.key, row.count]))).toEqual({
            awaitingPayment: 0,
            new: 3,
            confirmed: 1,
            packed: 0,
            shipped: 0,
            partiallyDelivered: 1,
            delivered: 3,
            returned: 2,
            cancelled: 3,
        });
        expect(orders.cancelReasons).toEqual([
            { key: 'fake', count: 2 },
            { key: 'customerCancelled', count: 1 },
        ]);
    });

    it('delivery: orders that finished in the range, overall, by district and by courier; return reasons', async () => {
        const delivery = await report(DELIVERY, { input: OCTOBER });
        expect(delivery).toMatchObject({
            finished: 6,
            delivered: 5,
            partial: 1,
            returned: 1,
            successRate: 5 / 6,
            returnRate: 1 / 6,
        });
        const day = (date: string) => delivery.series.find((point: Json) => point.from === date);
        // o2 delivered at 00:10 Dhaka on the 12th (18:10 UTC on the 11th).
        expect(day('2026-10-11')).toMatchObject({ finished: 0 });
        expect(day('2026-10-12')).toMatchObject({ finished: 2, delivered: 2, returned: 0 });
        expect(day('2026-10-14')).toMatchObject({ finished: 1, delivered: 0, returned: 1 });
        expect(delivery.districts).toEqual([
            {
                key: 'BD3026',
                name: 'Dhaka',
                finished: 4,
                delivered: 4,
                partial: 1,
                returned: 0,
                successRate: 1,
            },
            {
                key: KUSHTIA,
                name: 'Kushtia',
                finished: 2,
                delivered: 1,
                partial: 0,
                returned: 1,
                successRate: 0.5,
            },
        ]);
        expect(delivery.couriers).toEqual([
            {
                key: 'steadfast',
                name: 'Steadfast',
                finished: 4,
                delivered: 4,
                partial: 1,
                returned: 0,
                successRate: 1,
            },
            {
                key: 'সুন্দরবন কুরিয়ার',
                name: 'সুন্দরবন কুরিয়ার',
                finished: 2,
                delivered: 1,
                partial: 0,
                returned: 1,
                successRate: 0.5,
            },
        ]);
        expect(delivery.returnReasons).toEqual([
            { key: 'changedMind', count: 1 },
            { key: 'notReceived', count: 1 },
            { key: 'refused', count: 1 },
        ]);
        // District names in Bangla for a Bangla request.
        const bangla = await report(DELIVERY, { input: OCTOBER }, 'bn');
        expect(bangla.districts[0].name).toBe('ঢাকা');
    });

    it('campaigns: delivered revenue by source / medium / campaign, sales page and landing page', async () => {
        const campaigns = await report(CAMPAIGNS, { input: OCTOBER });
        expect(campaigns).toMatchObject({
            by: 'CAMPAIGN',
            orders: 13,
            delivered: 5,
            deliveredRevenue: o.o1.total + o.o2.total + o.o3.total + kept5,
        });
        const row = (label: string) => campaigns.rows.find((item: Json) => item.label === label);
        // A partial delivery counts what the customer kept; a return after delivery counts nothing.
        expect(row('facebook / paid / eid')).toEqual({
            label: 'facebook / paid / eid',
            source: 'facebook',
            medium: 'paid',
            campaign: 'eid',
            salesPageId: null,
            salesPageTitle: null,
            landingPage: null,
            orders: 5,
            cancelled: 1,
            finished: 4,
            delivered: 4,
            deliveryRate: 1,
            value: o.o1.total + o.o2.total + o.o5.total + o.o6.total,
            deliveredRevenue: o.o1.total + o.o2.total + kept5,
        });
        expect(row('google / cpc / brand')).toMatchObject({
            orders: 1,
            delivered: 1,
            deliveredRevenue: o.o3.total,
        });
        expect(row('tiktok / paid / =SUM(A1)')).toMatchObject({
            orders: 1,
            finished: 0,
            deliveryRate: null,
            deliveredRevenue: 0,
        });
        // No utm_source: the site that linked here, else the network of the click ID.
        expect(row('m.facebook.com')).toMatchObject({ source: 'm.facebook.com', medium: null, orders: 1 });
        expect(row('facebook')).toMatchObject({ source: 'facebook', campaign: null, orders: 1 });
        expect(row('Direct or unknown')).toMatchObject({
            source: null,
            orders: 4,
            cancelled: 2,
            finished: 1,
            delivered: 0,
            deliveryRate: 0,
            deliveredRevenue: 0,
        });
        expect(campaigns.rows[0].label).toBe('facebook / paid / eid');
        expect(
            (await report(CAMPAIGNS, { input: OCTOBER }, 'bn')).rows.map((item: Json) => item.label),
        ).toContain('সরাসরি বা অজানা');

        const pages = await report(CAMPAIGNS, { input: OCTOBER, by: 'SALES_PAGE' });
        expect(pages.rows.find((item: Json) => item.salesPageId === pageId)).toMatchObject({
            label: 'Saree offer',
            salesPageTitle: 'Saree offer',
            orders: 1,
            deliveredRevenue: o.o3.total,
        });
        expect(pages.rows.find((item: Json) => item.salesPageId === null)).toMatchObject({
            label: 'No sales page',
            orders: 12,
        });

        const landing = await report(CAMPAIGNS, { input: OCTOBER, by: 'LANDING_PAGE' });
        const labels = Object.fromEntries(landing.rows.map((item: Json) => [item.label, item.orders]));
        // Recorded paths; a visit through a sales page without one shows the sales page; older orders "Not recorded".
        expect(labels).toEqual({
            '/s/honey/': 1,
            '/p/cotton-panjabi/': 1,
            'Saree offer': 1,
            'Not recorded': 10,
        });
    });

    it('customers: who had ordered before, and incomplete checkouts recovered', async () => {
        expect(await report(CUSTOMERS, { input: OCTOBER })).toEqual({
            customers: 10,
            returning: 1,
            new: 9,
            repeatRate: 0.1,
            incompleteStarted: 5,
            incompleteRecovered: 2,
            incompleteConverted: 1,
            incompleteOpen: 1,
            recoveryRate: 3 / 5,
        });
    });

    it('usage: SMS sent per Dhaka day and type', async () => {
        const usage = await report(USAGE, { input: OCTOBER });
        expect(usage).toMatchObject({
            messages: 4,
            segments: 5,
            types: [
                { event: 'placed', messages: 3, segments: 4 },
                { event: 'otp', messages: 1, segments: 1 },
            ],
        });
        // 23:50 Dhaka on the 11th is the 11th's.
        const day = (date: string) => usage.series.find((point: Json) => point.from === date);
        expect(day('2026-10-11')).toMatchObject({ messages: 2, segments: 3 });
    });

    it('speed: p75 per kind of page from the nightly roll-up, rated', async () => {
        const speed = await report(SPEED, { input: OCTOBER });
        expect(speed.pages).toEqual([
            { route: 'home', name: 'CLS', samples: 2, p75: 0.2, rating: 'needsWork' },
            // (3250 × 4 + 2000 × 2) ÷ 6
            { route: 'product', name: 'LCP', samples: 6, p75: 2833, rating: 'needsWork' },
        ]);
        expect(speed.days).toEqual([
            { day: '2026-10-10', name: 'CLS', samples: 2, p75: 0.2, rating: 'needsWork' },
            { day: '2026-10-10', name: 'LCP', samples: 4, p75: 3250, rating: 'needsWork' },
            { day: '2026-10-11', name: 'LCP', samples: 2, p75: 2000, rating: 'good' },
        ]);
        // Kept after the raw samples are deleted.
        expect(await sql(`SELECT COUNT(*)::int AS count FROM bd_report_vitals`)).toEqual([{ count: 3 }]);
        // Today's samples are read raw (not rolled up yet).
        const today = dhakaDateKey(new Date());
        await sql(
            `INSERT INTO cache_vital_sample ("channelId", "metricId", name, value, route, day) VALUES (1, 'today-1', 'INP', 600, 'checkout', $1)`,
            [today],
        );
        expect((await report(SPEED, { input: { dateFrom: today, dateTo: today } })).pages).toEqual([
            { route: 'checkout', name: 'INP', samples: 1, p75: 600, rating: 'poor' },
        ]);
    });

    it('finance: courier payouts of orders that finished in the range', async () => {
        const finance = await report(FINANCE, { input: OCTOBER });
        expect(finance.totals).toEqual({
            courier: null,
            name: 'Total',
            orders: 6,
            reconciled: 2,
            notReconciled: 4,
            codCollected: o.o1.total,
            deliveryCharges: 12000,
            codCharges: 1000,
            returnCharges: 3000,
            netCod: o.o1.total - 16000,
        });
        expect(
            finance.couriers.map((row: Json) => [row.courier, row.orders, row.reconciled, row.netCod]),
        ).toEqual([
            ['steadfast', 4, 1, o.o1.total - 7000],
            ['সুন্দরবন কুরিয়ার', 2, 1, -9000],
        ]);
    });

    it('refuses a range longer than 366 days or upside down', async () => {
        for (const input of [
            { dateFrom: '2026-01-01', dateTo: '2027-01-02' },
            { dateFrom: '2026-10-31', dateTo: '2026-10-01' },
            { dateFrom: '2026-02-30', dateTo: '2026-03-01' },
        ]) {
            const answer = await api.call(SALES, { input }, tokens.owner, 'en');
            expect(answer.errors?.[0]?.message).toMatch(/366 days/);
        }
        // 366 days, by month: January 2026 to 1 January 2027.
        expect(
            (await report(SALES, { input: { dateFrom: '2026-01-01', dateTo: '2027-01-01' } })).series,
        ).toHaveLength(13);
    });
});

describe('imported WooCommerce orders', () => {
    const LEGACY = { ...OCTOBER, includeLegacy: true };

    it('count in sales, orders by status, overall delivery and returning customers when switched on', async () => {
        const value = sum(...LIVE_SALES().map(order => order.total));
        // L2 (refunded), L5 (processing) and L7 (completed); L4 is cancelled, L3 counts as o1.
        expect(await report(SALES, { input: LEGACY })).toMatchObject({
            orders: 13,
            items: 12,
            value: value + 50000 + 40000 + 70000,
            cod: { orders: 11 },
            prepaid: { orders: 2 },
        });
        const orders = await report(ORDERS, { input: LEGACY });
        expect(orders).toMatchObject({ placed: 17, cancelled: 4, fake: 2, fakeRate: 2 / 13 });
        expect(orders.statuses.find((row: Json) => row.key === 'other')).toEqual({ key: 'other', count: 1 });
        expect(orders.cancelReasons).toEqual([
            { key: 'fake', count: 2 },
            { key: 'customerCancelled', count: 1 },
        ]);
        const delivery = await report(DELIVERY, { input: LEGACY });
        expect(delivery).toMatchObject({ finished: 8, delivered: 6, returned: 2 });
        // They have no district or courier.
        expect(delivery.districts.reduce((total: number, row: Json) => total + row.finished, 0)).toBe(6);
        expect(await report(CUSTOMERS, { input: LEGACY })).toMatchObject({ customers: 10, returning: 2 });
        // No products, campaigns or payouts to add.
        expect((await report(PRODUCTS, { input: LEGACY })).quantity).toBe(12);
        expect((await report(CAMPAIGNS, { input: LEGACY })).orders).toBe(13);
    });

    it('counts an imported order turned into a live one once, as the live order', async () => {
        await sql(`UPDATE woo_legacy_order SET "liveOrderId" = $1, "updatedAt" = now() WHERE id = $2`, [
            raw(o.o10.id),
            legacyIds.L5,
        ]);
        expect((await report(STATUS, {})).pending).toBe(1);
        await catchUp();
        expect((await report(SALES, { input: LEGACY })).orders).toBe(12);
        expect(
            await sql(`SELECT id FROM bd_report_order WHERE "legacyOrderId" = $1`, [legacyIds.L5]),
        ).toEqual([]);
    });
});

describe('backfill', () => {
    it('gives the same numbers from empty tables as the rows built one by one', async () => {
        const everything = async () => {
            const result: Record<string, unknown> = {};
            for (const input of [
                OCTOBER,
                { ...OCTOBER, includeLegacy: true },
                { dateFrom: '2026-09-01', dateTo: '2026-10-31' },
            ]) {
                const key = JSON.stringify(input);
                result[`sales${key}`] = await report(SALES, { input });
                result[`products${key}`] = await report(PRODUCTS, { input });
                result[`orders${key}`] = await report(ORDERS, { input });
                result[`delivery${key}`] = await report(DELIVERY, { input });
                for (const by of ['CAMPAIGN', 'SALES_PAGE', 'LANDING_PAGE']) {
                    result[`campaigns${by}${key}`] = await report(CAMPAIGNS, { input, by });
                }
                result[`customers${key}`] = await report(CUSTOMERS, { input });
                result[`usage${key}`] = await report(USAGE, { input });
                result[`speed${key}`] = await report(SPEED, { input });
                result[`finance${key}`] = await report(FINANCE, { input });
            }
            return result;
        };
        const before = await everything();
        await sql(`TRUNCATE bd_report_order, bd_report_line, bd_report_vitals`);
        expect((await report(STATUS, {})).pending).toBeGreaterThan(0);
        await catchUp();
        expect(await everything()).toEqual(before);
        expect((await report(STATUS, {})).pending).toBe(0);
    });
});

describe('a late change', () => {
    it('keeps the day the order was placed and counts its delivery today', async () => {
        const placed = await placeOrder({});
        const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3_600_000);
        const day = dhakaDateKey(eightDaysAgo);
        const today = dhakaDateKey(new Date());
        await backdate(placed.id, eightDaysAgo);
        await catchUp();
        const salesBefore = await report(SALES, { input: { dateFrom: day, dateTo: day } });
        const deliveryBefore = await report(DELIVERY, { input: { dateFrom: today, dateTo: today } });
        expect(salesBefore.orders).toBe(1);

        await ship(placed.id, 'Steadfast');
        await step(placed.id, 'markBdOrderDelivered');
        expect((await report(STATUS, {})).pending).toBe(1);
        await catchUp();

        expect(await report(SALES, { input: { dateFrom: day, dateTo: day } })).toEqual(salesBefore);
        const deliveryAfter = await report(DELIVERY, { input: { dateFrom: today, dateTo: today } });
        expect(deliveryAfter.finished).toBe(deliveryBefore.finished + 1);
        expect(deliveryAfter.delivered).toBe(deliveryBefore.delivered + 1);
        // Nothing moved on the day it was placed.
        expect((await report(DELIVERY, { input: { dateFrom: day, dateTo: day } })).finished).toBe(0);
    });

    it('is picked up by "Update now"', async () => {
        await placeOrder({});
        expect((await report(STATUS, {})).pending).toBe(1);
        const answer = await api.call(
            'mutation { refreshBdReports { pending lastRefreshAt } }',
            {},
            tokens.owner,
        );
        expect(answer.data.refreshBdReports.pending).toBe(0);
        expect(answer.data.refreshBdReports.lastRefreshAt).toBeTruthy();
    });
});

describe('permissions and the CSV export', () => {
    it('lets the owner, manager and marketing read the reports, not order staff or packers', async () => {
        for (const role of DEFAULT_ROLES) {
            const answer = await api.call(SALES, { input: OCTOBER }, tokens[role]);
            expect([role, forbidden(answer)]).toEqual([role, ['order-staff', 'packer'].includes(role)]);
        }
        // The finance report also needs ReadFinance: marketing has the reports but not that.
        expect(forbidden(await api.call(FINANCE, { input: OCTOBER }, tokens.marketing))).toBe(true);
        expect(forbidden(await api.call(FINANCE, { input: OCTOBER }, tokens.manager))).toBe(false);
        expect(
            forbidden(await api.call('mutation { refreshBdReports { pending } }', {}, tokens.packer)),
        ).toBe(true);
    });

    it('exports a CSV only with ExportData, in Bangla, safe from formulas, and records the export', async () => {
        const variables = { report: 'CAMPAIGNS', input: OCTOBER };
        expect(forbidden(await api.call(CSV, variables, tokens.manager))).toBe(true);
        expect(forbidden(await api.call(CSV, variables, tokens.marketing))).toBe(true);
        const answer = await api.call(CSV, variables, tokens.owner, 'bn');
        expect(answer.errors).toBeUndefined();
        const csv = answer.data.bdReportCsv as string;
        expect(csv.startsWith('﻿উৎস,মাধ্যম,ক্যাম্পেইন,')).toBe(true);
        expect(csv).toContain(`tiktok,paid,"'=SUM(A1)",`);
        expect(csv).toContain('সরাসরি বা অজানা');
        // Money in taka.
        expect(csv).toContain(String((o.o1.total + o.o2.total + kept5) / 100));
        const english = (await api.call(CSV, { report: 'SALES', input: OCTOBER }, tokens.owner, 'en')).data
            .bdReportCsv;
        expect(english.split('\n')[0]).toBe('﻿From (Dhaka),To (Dhaka),Orders,Items,Sales (taka)');
        for (const kind of ['PRODUCTS', 'ORDERS', 'DELIVERY', 'CUSTOMERS', 'USAGE', 'SPEED', 'FINANCE']) {
            const file = await api.call(CSV, { report: kind, input: OCTOBER }, tokens.owner, 'bn');
            expect([kind, file.errors]).toEqual([kind, undefined]);
            expect(file.data.bdReportCsv.split('\n').length).toBeGreaterThan(2);
        }
        // Written once the request has finished.
        const entries = await waitFor(
            async () =>
                (
                    await api.call(
                        '{ bdActivityLog(filter: { action: "export.report" }, take: 20) { items { action entityType after } } }',
                        {},
                        tokens.owner,
                    )
                ).data.bdActivityLog.items as Json[],
            items => items.length >= 9,
        );
        expect(entries).toHaveLength(9);
        expect(entries.find((entry: Json) => entry.after.report === 'CAMPAIGNS')).toMatchObject({
            action: 'export.report',
            entityType: 'Export',
            after: {
                report: 'CAMPAIGNS',
                dateFrom: '2026-10-01',
                dateTo: '2026-10-31',
                includeLegacy: false,
            },
        });
    });
});

describe('the staff report', () => {
    it('adds the median time from a shopper’s order to its first confirmation', async () => {
        const answer = await api.call(
            '{ bdStaffReport(dateFrom: "2026-10-01", dateTo: "2026-10-31") { name confirmed medianConfirmMinutes } }',
            {},
            tokens.owner,
        );
        const rows = answer.data.bdStaffReport as Json[];
        // The owner confirmed o1, o2, o3 and o10: 30, 60, 90 and 120 minutes after they were placed.
        expect(rows.find(row => row.name === 'owner Test')).toEqual({
            name: 'owner Test',
            confirmed: 4,
            medianConfirmMinutes: 75,
        });
        expect(rows.find(row => row.name === 'manager Test')).toMatchObject({
            confirmed: 0,
            medianConfirmMinutes: null,
        });
    });
});
