import { dhakaDateKey } from '@ecommbd/shared';
import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReportFactsService } from '../../src/plugins/bd-reports';
import { placePhoneOrder } from '../support/checkout';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * Reports at scale (roadmap phase 30): "delivered revenue by campaign, last 30 days" and every other
 * report answer in under a second on a store with 100,000 orders spread over a year (the phase
 * asks for 20,000). One real order is copied in SQL, with its line, payment, history, courier
 * bookings, payouts, customers, SMS, speed samples and imported WooCommerce orders, so this takes a
 * minute or two, not hours. The first backfill of the summary tables is timed and reported.
 */
registerInitializer('postgres', new PostgresInitializer());

const ORDERS = 100_000;
const CUSTOMERS = 20_000;
const LEGACY = 10_000;
/** The phase's promise: under a second. */
const BUDGET_MS = 1_000;

const { server, adminClient, shopClient } = createTestEnvironment(createTestConfig(3156));
let backfill = { ms: 0, orders: 0, legacy: 0 };

async function timed<T>(work: () => Promise<T>): Promise<{ result: T; ms: number }> {
    const start = performance.now();
    const result = await work();
    return { result, ms: Math.round(performance.now() - start) };
}

/** `INSERT … SELECT` copying every column of `table` from the row `where` picks, with some replaced. */
async function copy(table: string, where: string, from: string, overrides: Record<string, string>) {
    const db = server.app.get(TransactionalConnection).rawConnection;
    const columns: Array<{ column_name: string }> = await db.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND column_name <> 'id'`,
        [table],
    );
    const names = columns.map(column => `"${column.column_name}"`).join(', ');
    const values = columns
        .map(column => overrides[column.column_name] ?? `t."${column.column_name}"`)
        .join(', ');
    await db.query(
        `INSERT INTO "${table}" (${names}) SELECT ${values} FROM "${table}" t, ${from} WHERE ${where}`,
    );
}

beforeAll(async () => {
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 1,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const template = await placePhoneOrder(shopClient, { phone: '01911000001' });
    const db = server.app.get(TransactionalConnection).rawConnection;
    const templateId = Number(template.id.replace(/^T_/, ''));
    const [{ customerId }] = await db.query(`SELECT "customerId" FROM "order" WHERE id = $1`, [templateId]);
    const [{ adminId }] = await db.query(`SELECT id AS "adminId" FROM administrator ORDER BY id LIMIT 1`);

    // Customers: 20,000 phone-only shoppers.
    await copy('customer', `t.id = ${customerId}`, 'generate_series(1, 20000) n', {
        userId: 'NULL',
        emailAddress: `'load' || n || '@phone.invalid'`,
        customFieldsPhone: `'+88017' || lpad(n::text, 8, '0')`,
        phoneNumber: `'017' || lpad(n::text, 8, '0')`,
    });
    const [{ firstCustomer }] = await db.query(
        `SELECT MIN(id) AS "firstCustomer" FROM customer WHERE "emailAddress" LIKE 'load%'`,
    );

    // 100,000 orders over the last year: 60% delivered, 10% returned, 10% cancelled (half as
    // fake), 10% confirmed, 10% new; five campaigns, four districts.
    await copy('order', `t.id = ${templateId}`, `generate_series(1, ${ORDERS}) n`, {
        code: `'LOAD' || n`,
        state: `CASE WHEN n % 10 < 6 THEN 'Delivered' WHEN n % 10 = 6 THEN 'Returned' WHEN n % 10 = 7 THEN 'Cancelled'
                     WHEN n % 10 = 8 THEN 'Confirmed' ELSE 'PaymentAuthorized' END`,
        orderPlacedAt: `now() - ((n % 365) || ' days')::interval - ((n % 1440) || ' minutes')::interval`,
        customerId: `${firstCustomer} + (n % ${CUSTOMERS})`,
        customFieldsOrdernumber: `(100000 + n)::text`,
        customFieldsTrackingtoken: 'NULL',
        customFieldsCancelreason: `CASE WHEN n % 10 = 7 THEN (CASE WHEN n % 20 = 7 THEN 'fake' ELSE 'unreachable' END) END`,
        customFieldsUtmsource: `CASE WHEN n % 5 = 0 THEN NULL WHEN n % 5 < 3 THEN 'facebook' ELSE 'google' END`,
        customFieldsUtmmedium: `CASE WHEN n % 5 = 0 THEN NULL ELSE 'paid' END`,
        customFieldsUtmcampaign: `CASE WHEN n % 5 = 0 THEN NULL ELSE 'campaign-' || (n % 25) END`,
        customFieldsLandingpage: `CASE WHEN n % 3 = 0 THEN '/s/offer-' || (n % 7) || '/' END`,
        shippingAddress: `CASE n % 4 WHEN 0 THEN t."shippingAddress"
            ELSE replace(t."shippingAddress", '"districtId":"BD3026"', '"districtId":"' ||
                 (ARRAY['BD4050', 'BD1006', 'BD2003'])[n % 4] || '"') END`,
    });
    await db.query(
        `INSERT INTO "order_channels_channel" ("orderId", "channelId")
         SELECT o.id, c."channelId" FROM "order" o, "order_channels_channel" c
         WHERE o.code LIKE 'LOAD%' AND c."orderId" = $1`,
        [templateId],
    );
    await copy('order_line', `t."orderId" = ${templateId} AND o.code LIKE 'LOAD%'`, `"order" o`, {
        orderId: 'o.id',
    });
    await copy('payment', `t."orderId" = ${templateId} AND o.code LIKE 'LOAD%'`, `"order" o`, {
        orderId: 'o.id',
        customFieldsMfsreference: 'NULL',
        method: `CASE WHEN o.id % 4 = 0 THEN 'bd-bkash-online' ELSE 'bd-cod' END`,
    });

    // History: confirmed 30 minutes after placing (by staff), delivered three days later, returned
    // four days later, cancelled an hour later.
    const history = (to: string, offset: string, where: string) =>
        db.query(
            `INSERT INTO history_entry ("createdAt", "updatedAt", type, "isPublic", data, discriminator, "administratorId", "orderId")
             SELECT o."orderPlacedAt" + interval '${offset}', now(), 'ORDER_STATE_TRANSITION', false,
                    '{"from":"x","to":"${to}"}', 'OrderHistoryEntry', $1, o.id
             FROM "order" o WHERE o.code LIKE 'LOAD%' AND ${where}`,
            [adminId],
        );
    await history('Confirmed', '30 minutes', `o.state IN ('Delivered', 'Returned', 'Confirmed')`);
    await history('Delivered', '3 days', `o.state = 'Delivered'`);
    await history('Returned', '4 days', `o.state = 'Returned'`);
    await history('Cancelled', '1 hour', `o.state = 'Cancelled'`);

    // Courier bookings, and a payout for half of the delivered orders.
    await db.query(
        `INSERT INTO bd_courier_booking ("orderId", courier, "courierName", mode, status, "codAmount", outcome)
         SELECT o.id, (ARRAY['steadfast', 'pathao', 'redx'])[1 + o.id % 3], NULL, 'live', 'booked', 0,
                CASE WHEN o.state = 'Delivered' THEN 'delivered' ELSE 'returned' END
         FROM "order" o WHERE o.code LIKE 'LOAD%' AND o.state IN ('Delivered', 'Returned')`,
    );
    await db.query(
        `INSERT INTO bd_order_reconciliation ("orderId", courier, expected, collected, "deliveryFee", "codFee",
             "returnFee", "paidOut", difference, "netRevenue", status, decision)
         SELECT o.id, 'Steadfast', 131000, 131000, 6000, 1310, 0, 123690, 0, 123690, 'matched', ''
         FROM "order" o WHERE o.code LIKE 'LOAD%' AND o.state = 'Delivered' AND o.id % 2 = 0`,
    );
    // Returns recorded for the returned orders.
    await db.query(
        `INSERT INTO bd_order_return ("returnNumber", "orderId", kind, status, reason, day)
         SELECT 'RT-L' || o.id, o.id, 'returned', 'received', 'refused',
                to_char(o."orderPlacedAt" + interval '4 days' + interval '6 hours', 'YYYY-MM-DD')
         FROM "order" o WHERE o.code LIKE 'LOAD%' AND o.state = 'Returned'`,
    );

    // SMS, one per order; incomplete checkouts; a month of speed samples.
    await db.query(
        `INSERT INTO bd_sms_message ("idempotencyKey", "orderId", event, "to", body, language, segments, status, "sentAt")
         SELECT 'load-' || o.id, o.id, (ARRAY['placed', 'confirmed', 'shipped', 'delivered'])[1 + o.id % 4],
                '+8801700000000', 'x', 'bn', 1 + o.id % 2, 'sent', o."orderPlacedAt" + interval '1 minute'
         FROM "order" o WHERE o.code LIKE 'LOAD%'`,
    );
    await db.query(
        `INSERT INTO bd_incomplete_checkout (status, "createdAt", "updatedAt")
         SELECT (ARRAY['open', 'recovered', 'converted', 'dismissed', 'expired'])[1 + n % 5],
                now() - ((n % 365) || ' days')::interval, now()
         FROM generate_series(1, 20000) n WHERE n % 5 <> 0`,
    );
    await db.query(
        `INSERT INTO cache_vital_sample ("channelId", "metricId", name, value, route, day)
         SELECT 1, 'load-' || n, (ARRAY['LCP', 'INP', 'CLS'])[1 + n % 3],
                CASE n % 3 WHEN 0 THEN 1500 + n % 3000 WHEN 1 THEN 100 + n % 400 ELSE (n % 30) / 100.0 END,
                (ARRAY['home', 'product', 'category', 'checkout'])[1 + n % 4],
                (now() - ((n % 30) || ' days')::interval)::date
         FROM generate_series(1, 30000) n`,
    );

    // 10,000 orders imported from WooCommerce, a year and more back.
    await db.query(
        `INSERT INTO woo_legacy_order ("channelId", "sourceId", "sourceOrderId", number, status, currency, total,
             refunded, "placedAt", "customerId", snapshot)
         SELECT 1, 1, 'L' || n, n::text, (ARRAY['completed', 'completed', 'refunded', 'cancelled', 'processing'])[1 + n % 5],
                'BDT', 150000, 0, now() - ((n % 500) || ' days')::interval, ${firstCustomer} + (n % ${CUSTOMERS}),
                '{"payment_method":"cod"}'
         FROM generate_series(1, ${LEGACY}) n`,
    );
    for (const table of [
        'order',
        'order_line',
        'payment',
        'history_entry',
        'customer',
        'bd_courier_booking',
    ]) {
        await db.query(`ANALYZE "${table}"`);
    }

    const run = await timed(() => server.app.get(ReportFactsService).catchUp(30 * 60_000));
    backfill = { ms: run.ms, orders: run.result.orders, legacy: run.result.legacy };
    await db.query('ANALYZE bd_report_order');
    await db.query('ANALYZE bd_report_line');
    await db.query('ANALYZE bd_report_vitals');
}, 1_200_000);

afterAll(async () => {
    await server.destroy();
});

const daysAgo = (days: number) => dhakaDateKey(new Date(Date.now() - days * 24 * 3_600_000));

const REPORTS: Record<string, string> = {
    sales: 'bdReportSales(input: $input) { orders value series { from orders value } }',
    products: 'bdReportProducts(input: $input) { quantity rows { name quantity value } }',
    variants: 'bdReportProducts(input: $input, by: VARIANT) { quantity rows { name quantity } }',
    orders: 'bdReportOrders(input: $input) { placed statuses { key count } fakeRate }',
    delivery:
        'bdReportDelivery(input: $input) { finished successRate districts { name finished successRate } couriers { name successRate } returnReasons { key count } }',
    campaigns:
        'bdReportCampaigns(input: $input) { orders deliveredRevenue rows { label orders delivered deliveredRevenue } }',
    landingPages: 'bdReportCampaigns(input: $input, by: LANDING_PAGE) { rows { label orders } }',
    customers: 'bdReportCustomers(input: $input) { customers returning repeatRate recoveryRate }',
    usage: 'bdReportUsage(input: $input) { messages series { from messages } types { event messages } }',
    speed: 'bdReportSpeed(input: $input) { pages { route name p75 } days { day name p75 } }',
    finance: 'bdReportFinance(input: $input) { totals { orders netCod notReconciled } }',
};

describe('reports on a store with 100,000 orders', () => {
    it('builds the summary tables from scratch (timed, not a gate)', async () => {
        console.log(
            `Report backfill: ${backfill.orders} orders and ${backfill.legacy} imported orders in ${backfill.ms} ms`,
        );
        expect(backfill.orders).toBe(ORDERS + 1);
        // Processing and completed/refunded imported orders; cancelled ones count too (by status).
        expect(backfill.legacy).toBe(LEGACY);
        const { bdReportStatus } = await adminClient.query(gql`
            {
                bdReportStatus {
                    pending
                    hasLegacyOrders
                }
            }
        `);
        expect(bdReportStatus).toEqual({ pending: 0, hasLegacyOrders: true });
    });

    it('answers every report for 30 and 366 days in under a second', async () => {
        const timings: Record<string, number> = {};
        // One untimed call first, like an owner opening the page.
        await adminClient.query(gql`
            {
                bdReportStatus {
                    pending
                }
            }
        `);
        for (const [label, input] of [
            ['30 days', { dateFrom: daysAgo(29), dateTo: daysAgo(0) }],
            ['366 days', { dateFrom: daysAgo(365), dateTo: daysAgo(0), includeLegacy: true }],
        ] as const) {
            for (const [name, field] of Object.entries(REPORTS)) {
                const { result, ms } = await timed(() =>
                    adminClient.query(gql(`query ($input: BdReportInput!) { ${field} }`), { input }),
                );
                expect(Object.values(result)[0]).toBeTruthy();
                timings[`${name}, ${label}`] = ms;
            }
        }
        // Delivered revenue by campaign and delivery success by district have real numbers in them.
        const campaigns = await adminClient.query(
            gql(`query ($input: BdReportInput!) { ${REPORTS.campaigns} }`),
            { input: { dateFrom: daysAgo(29), dateTo: daysAgo(0) } },
        );
        expect(campaigns.bdReportCampaigns.deliveredRevenue).toBeGreaterThan(0);
        expect(campaigns.bdReportCampaigns.rows.length).toBeGreaterThan(20);
        const delivery = await adminClient.query(
            gql(`query ($input: BdReportInput!) { ${REPORTS.delivery} }`),
            {
                input: { dateFrom: daysAgo(29), dateTo: daysAgo(0) },
            },
        );
        expect(delivery.bdReportDelivery.districts).toHaveLength(4);
        console.log('Report timings with 100,000 orders (ms):', timings);
        for (const [name, ms] of Object.entries(timings)) {
            expect([name, ms < BUDGET_MS]).toEqual([name, true]);
        }
    });
});
