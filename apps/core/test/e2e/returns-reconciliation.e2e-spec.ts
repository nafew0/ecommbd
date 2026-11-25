import { defaultOrderSettings, dhakaDateKey } from '@ecommbd/shared';
import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DHAKA, MIRPUR, prepareCheckout, TRANSITION } from '../support/checkout';
import { waitFor } from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * Returns and COD reconciliation (roadmap phase 25, part B), end to end through the Admin API.
 * After each step the test reads what must agree: stock per branch, the order's profit, the
 * profit and loss report, the ledger balances and the customer's stats.
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3141;
const config = createTestConfig(PORT);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const tk = (taka: number) => taka * 100;
const raw = (id: string | number) => Number(String(id).replace(/^T_/, ''));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ecommbd-payouts-'));
const today = dhakaDateKey(new Date());
const VARIANT = 'T_1';
const COST = tk(400);
/** The store's flat courier charge (cost settings): what profit uses until a statement says otherwise. */
const COURIER_FLAT = tk(60);

const ADD_PAYMENT = gql`
    mutation ($method: String!) {
        addPaymentToOrder(input: { method: $method, metadata: {} }) {
            ... on Order {
                id
                code
                state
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
const ORDER = gql`
    query ($id: ID!) {
        order(id: $id) {
            id
            state
            totalWithTax
            shippingWithTax
            customFields {
                orderNumber
            }
            lines {
                id
                quantity
                customFields {
                    returnedQuantity
                    damagedQuantity
                }
            }
            payments {
                method
                state
                amount
                refunds {
                    state
                    total
                    reason
                }
            }
            customer {
                id
                customFields {
                    orderCount
                    deliveredCount
                    returnedCount
                    totalSpent
                }
            }
        }
    }
`;
const PROFIT = gql`
    query ($id: ID!) {
        bdOrderProfit(orderId: $id) {
            sellingPrice {
                amount
                known
            }
            productCost {
                amount
                known
            }
            courierCharge {
                amount
                known
                source
            }
            codCharge {
                amount
                known
                source
            }
            profit {
                amount
                known
            }
            lines {
                deliveredQuantity
            }
        }
    }
`;
const REPORT = gql`
    query ($day: String!) {
        bdProfitAndLoss(dateFrom: $day, dateTo: $day) {
            sales {
                known
                amount
            }
            productCost {
                known
                amount
            }
            deliveryAndCod {
                known
                amount
            }
            profit {
                known
                amount
            }
        }
    }
`;
const RETURN_FIELDS = `
    id returnNumber kind status reason returnCharge refundDue receivedBy
    order { orderId orderNumber status consignmentId courier }
    lines { orderLineId variantId name quantity restocked damaged branchId }
`;
const PARCELS = gql`query ($status: String) { bdReturnedParcels(status: $status) { ${RETURN_FIELDS} } }`;
const LOOKUP = gql`query ($code: String!) { bdReturnLookup(code: $code) { state order { orderId orderNumber status } returns { ${RETURN_FIELDS} } } }`;
const RECEIVE = gql`
    mutation ($input: BdReceiveReturnInput!) {
        receiveBdReturn(input: $input) { alreadyReceived return { ${RETURN_FIELDS} } }
    }
`;
const PARTIAL = gql`
    mutation ($input: BdPartialDeliveryInput!) {
        recordBdPartialDelivery(input: $input) {
            id
            state
        }
    }
`;
const RETURN_ITEMS = gql`
    mutation ($input: BdReturnItemsInput!) {
        returnBdOrderItems(input: $input) {
            id
            state
        }
    }
`;
const EXCHANGE = gql`
    mutation ($input: BdExchangeInput!) {
        createBdExchangeOrder(input: $input) {
            error
            details
            order {
                id
                state
                shippingWithTax
                customFields {
                    orderNumber
                }
                lines {
                    quantity
                }
            }
        }
    }
`;
const RETURN_INFO = gql`
    query ($id: ID!) {
        bdOrderReturnInfo(orderId: $id) {
            returns {
                returnNumber
                kind
                status
            }
            replacementOf {
                orderId
                orderNumber
            }
            replacements {
                orderId
                orderNumber
            }
            returnWindowDays
            returnWindowPassed
            keptTotal
        }
    }
`;
const IMPORT = gql`
    mutation ImportStatement($input: [BdStatementFileInput!]!, $format: String!, $accountId: ID) {
        importBdPayoutStatement(input: $input, format: $format, accountId: $accountId) {
            alreadyImported
            error {
                code
                line
                detail
            }
            statement {
                id
                rowCount
                matchedCount
                unknownCount
                duplicateCount
                collected
                charges
                paidOut
                postedAt
                rows {
                    id
                    line
                    consignmentId
                    match
                    orderNumber
                    paidOut
                }
            }
        }
    }
`;
const RECONCILIATION = gql`
    query ($id: ID!) {
        bdOrderReconciliation(orderId: $id) {
            expected
            collected
            deliveryFee
            codFee
            returnFee
            paidOut
            difference
            netRevenue
            status
            decision
            decisionNote
        }
    }
`;
const DISCREPANCIES = gql`
    query ($kind: String) {
        bdDiscrepancies(kind: $kind) {
            items {
                key
                kind
                orderId
                orderNumber
                consignmentId
                expected
                paidOut
                difference
                rowId
                note
            }
            counts {
                total
                missing
                short
                over
                unknown
                duplicate
                disputed
                openClaims
            }
        }
    }
`;

let phone = 1711094000;
let parcel = 0;
let courierAccount: string;
let bankAccount: string;
let mainBranch: string;
let secondBranch: string;

beforeAll(async () => {
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 0,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const cost = await adminClient.query(
        gql`
            mutation ($input: JSON!) {
                updateBdCostSettings(input: $input) {
                    errors {
                        path
                        code
                    }
                }
            }
        `,
        {
            input: {
                courierFlat: COURIER_FLAT,
                codCharge: { type: 'flat', flat: 0, percent: null },
                gatewayFeePercent: 0,
            },
        },
    );
    expect(cost.updateBdCostSettings.errors).toEqual([]);
    await adminClient.query(
        gql`
            mutation ($id: ID!, $cost: Int) {
                updateProductVariants(input: [{ id: $id, customFields: { unitCost: $cost } }]) {
                    id
                }
            }
        `,
        { id: VARIANT, cost: COST },
    );
    courierAccount = await account('কুরিয়ার ব্যালেন্স', 'courier');
    bankAccount = await account('ব্যাংক', 'bank');
    const settings = await adminClient.query(
        gql`
            mutation ($input: JSON!) {
                updateBdAccountSettings(input: $input) {
                    errors {
                        path
                        code
                    }
                }
            }
        `,
        {
            input: {
                codAccountId: courierAccount,
                gatewayAccountId: null,
                bkashAccountId: null,
                nagadAccountId: null,
                rocketAccountId: null,
            },
        },
    );
    expect(settings.updateBdAccountSettings.errors).toEqual([]);
    const { bdBranches } = await adminClient.query(gql`
        {
            bdBranches {
                id
            }
        }
    `);
    mainBranch = bdBranches[0].id;
    const saved = await adminClient.query(
        gql`
            mutation ($input: JSON!) {
                saveBdBranch(input: $input) {
                    errors {
                        path
                        code
                    }
                    branch {
                        id
                    }
                }
            }
        `,
        {
            input: {
                name: 'উত্তরা শাখা',
                phone: '01711100099',
                districtId: DHAKA,
                thanaId: MIRPUR,
                addressLine: 'বাসা ৫',
                note: '',
                sellsOnline: false,
            },
        },
    );
    expect(saved.saveBdBranch.errors).toEqual([]);
    secondBranch = saved.saveBdBranch.branch.id;
}, 180_000);

afterAll(async () => {
    await server.destroy();
    fs.rmSync(tmp, { recursive: true, force: true });
});

function sql(text: string, params: unknown[] = []) {
    return server.app.get(TransactionalConnection).rawConnection.query(text, params) as Promise<
        Array<Record<string, unknown>>
    >;
}

async function account(name: string, kind: string): Promise<string> {
    const saved = await adminClient.query(
        gql`
            mutation ($input: JSON!) {
                saveBdAccount(input: $input) {
                    errors {
                        path
                        code
                    }
                    account {
                        id
                    }
                }
            }
        `,
        { input: { name, kind, openingBalance: 0 } },
    );
    expect(saved.saveBdAccount.errors).toEqual([]);
    return saved.saveBdAccount.account.id;
}

async function balance(id: string): Promise<number> {
    const { bdAccount } = await adminClient.query(
        gql`
            query ($id: ID!) {
                bdAccount(id: $id) {
                    balance
                }
            }
        `,
        { id },
    );
    return bdAccount.balance;
}

async function stockAt(branch: string): Promise<number> {
    const rows = await sql(
        `SELECT "stockOnHand" FROM stock_level WHERE "productVariantId" = $1 AND "stockLocationId" = $2`,
        [raw(VARIANT), raw(branch)],
    );
    return Number(rows[0]?.stockOnHand ?? 0);
}

async function orderOf(id: string) {
    return (await adminClient.query(ORDER, { id })).order;
}

async function profitOf(id: string) {
    return (await adminClient.query(PROFIT, { id })).bdOrderProfit;
}

async function report() {
    return (await adminClient.query(REPORT, { day: today })).bdProfitAndLoss as Record<
        'sales' | 'productCost' | 'deliveryAndCod' | 'profit',
        { known: boolean; amount: number }
    >;
}

async function step(id: string, name: string) {
    const result = await adminClient.query(
        gql`
            mutation ($id: ID!) {
                ${name}(input: { orderId: $id }) {
                    ... on Order { state }
                    ... on BdOrderActionError { reason message }
                }
            }
        `,
        { id },
    );
    if (result[name].reason) throw new Error(`${name}: ${result[name].reason}`);
}

/** A cash-on-delivery order from the storefront, shipped with a parcel booked by hand. */
async function shipped(quantity: number) {
    await shopClient.asAnonymousUser();
    await prepareCheckout(shopClient, { phone: `+880${phone++}`, quantity });
    await shopClient.query(TRANSITION, { state: 'ArrangingPayment' });
    const { addPaymentToOrder: placed } = await shopClient.query(ADD_PAYMENT, { method: 'bd-cod' });
    if (placed.errorCode) throw new Error(placed.message);
    const consignment = `SB-${++parcel}00${parcel}`;
    await step(placed.id, 'confirmBdOrder');
    await step(placed.id, 'packBdOrder');
    const booked = await adminClient.query(
        gql`
            mutation ($id: ID!, $code: String!) {
                markBdCourierBooked(orderId: $id, courierName: "সুন্দরবন কুরিয়ার", trackingCode: $code) {
                    ... on BdCourierBooking {
                        id
                        consignmentId
                    }
                    ... on ErrorResult {
                        message
                    }
                }
            }
        `,
        { id: placed.id, code: consignment },
    );
    expect(booked.markBdCourierBooked.consignmentId).toBe(consignment);
    await step(placed.id, 'markBdOrderShipped');
    const line = placed.lines[0] as { id: string; proratedLinePriceWithTax: number };
    return {
        id: placed.id as string,
        total: placed.totalWithTax as number,
        delivery: placed.shippingWithTax as number,
        lineId: line.id,
        unit: line.proratedLinePriceWithTax / quantity,
        consignment,
    };
}

async function awaitingFor(orderId: string) {
    const { bdReturnedParcels } = await adminClient.query(PARCELS, { status: 'awaiting' });
    return (
        bdReturnedParcels as Array<{
            id: string;
            kind: string;
            order: { orderId: string };
            lines: Array<{ quantity: number }>;
        }>
    ).filter(row => row.order.orderId === orderId);
}

function csvFile(name: string, lines: string[]): string {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    return file;
}

async function importFile(file: string, format = 'generic', accountId: string | null = null) {
    const { importBdPayoutStatement } = await adminClient.fileUploadMutation({
        mutation: IMPORT,
        filePaths: [file],
        // The test client treats every null variable as a file: leave an empty account out.
        mapVariables: () => ({ input: [{ file: null }], format, ...(accountId ? { accountId } : {}) }),
    });
    return importBdPayoutStatement;
}

const GENERIC =
    'consignment_id,invoice,cod_collected,delivery_charge,cod_charge,return_charge,paid_out,payout_date,payout_ref';

async function setReturns(patch: Record<string, unknown>) {
    const defaults = defaultOrderSettings();
    const saved = await adminClient.query(
        gql`
            mutation ($input: JSON!) {
                updateBdOrderSettings(input: $input) {
                    errors {
                        path
                        code
                    }
                }
            }
        `,
        { input: { ...defaults, returns: { ...defaults.returns, ...patch } } },
    );
    expect(saved.updateBdOrderSettings.errors).toEqual([]);
}

describe('a parcel that comes back undelivered', () => {
    let order: Awaited<ReturnType<typeof shipped>>;
    let returnId: string;
    let before: { stock: number; courier: number; report: Awaited<ReturnType<typeof report>> };

    it('waits to be received: marking it returned moves no stock', async () => {
        const start = await stockAt(mainBranch);
        order = await shipped(3);
        expect(await stockAt(mainBranch)).toBe(start - 3);
        before = { stock: start, courier: await balance(courierAccount), report: await report() };
        await step(order.id, 'markBdOrderReturned');
        // Phase 54 used to put the units back here. Now they wait for inspection.
        expect(await stockAt(mainBranch)).toBe(start - 3);
        const awaiting = await awaitingFor(order.id);
        expect(awaiting).toHaveLength(1);
        expect(awaiting[0]).toMatchObject({ kind: 'returned', lines: [{ quantity: 3 }] });
        returnId = awaiting[0]!.id;
    });

    it('is found by scanning the consignment ID, the order number or the return number', async () => {
        const byParcel = (await adminClient.query(LOOKUP, { code: order.consignment.toLowerCase() }))
            .bdReturnLookup;
        expect(byParcel.state).toBe('awaiting');
        expect(byParcel.returns[0].returnNumber).toMatch(/^RT-\d+$/);
        const number = byParcel.order.orderNumber as string;
        expect((await adminClient.query(LOOKUP, { code: `#${number}` })).bdReturnLookup.returns[0].id).toBe(
            returnId,
        );
        const byReturn = (await adminClient.query(LOOKUP, { code: byParcel.returns[0].returnNumber }))
            .bdReturnLookup;
        expect(byReturn.order.orderId).toBe(order.id);
        expect((await adminClient.query(LOOKUP, { code: 'NO-SUCH-PARCEL' })).bdReturnLookup.state).toBe(
            'unknown',
        );
    });

    it('keeps its number when the return prefix changes (phase 27: numbers are stored)', async () => {
        const before = (await adminClient.query(LOOKUP, { code: order.consignment })).bdReturnLookup;
        const number = before.returns[0].returnNumber as string;
        await setReturns({ returnNumberPrefix: 'RX' });
        const after = (await adminClient.query(LOOKUP, { code: number })).bdReturnLookup;
        expect(after.returns[0]).toMatchObject({ id: returnId, returnNumber: number });
        expect(number).toMatch(/^RT-\d+$/);
        await setReturns({});
    });

    it('refuses a split that does not add up, a missing reason and a charge with poisha', async () => {
        const line = { orderLineId: order.lineId, restock: 1, damaged: 1 };
        const refused = async (input: Record<string, unknown>) =>
            adminClient
                .query(RECEIVE, { input: { returnId, lines: [line], reason: 'refused', ...input } })
                .then(
                    () => 'accepted',
                    (error: Error) => error.message,
                );
        expect(await refused({})).toMatch(/restocked plus damaged/);
        expect(await refused({ lines: [{ ...line, restock: 2 }], reason: 'bored' })).toMatch(
            /why it came back/,
        );
        expect(await refused({ lines: [{ ...line, restock: 2 }], returnCharge: 3050 })).toMatch(/whole taka/);
        expect(await stockAt(mainBranch)).toBe(before.stock - 3);
    });

    it('is received: two restocked where they left, one damaged, the return charge recorded', async () => {
        const input = {
            returnId,
            lines: [{ orderLineId: order.lineId, restock: 2, damaged: 1 }],
            reason: 'refused',
            returnCharge: tk(30),
            note: 'বাক্স ছেঁড়া',
        };
        const { receiveBdReturn } = await adminClient.query(RECEIVE, { input });
        expect(receiveBdReturn.alreadyReceived).toBe(false);
        expect(receiveBdReturn.return).toMatchObject({
            status: 'received',
            reason: 'refused',
            returnCharge: tk(30),
            lines: [{ quantity: 3, restocked: 2, damaged: 1 }],
        });
        // Stock per branch: two of the three are saleable again at the branch the sale left.
        expect(await stockAt(mainBranch)).toBe(before.stock - 1);
        expect(await stockAt(secondBranch)).toBe(0);
        const adjustments = await sql(
            `SELECT reason, change FROM bd_stock_adjustment WHERE note LIKE $1 ORDER BY id`,
            [`${receiveBdReturn.return.returnNumber}%`],
        );
        expect(adjustments).toEqual([
            { reason: 'returned', change: 2 },
            { reason: 'returned', change: 1 },
            { reason: 'damaged', change: -1 },
        ]);

        // Profit: nothing sold; the damaged unit's cost and both courier charges are lost.
        const profit = await profitOf(order.id);
        expect(profit.sellingPrice).toEqual({ amount: 0, known: true });
        expect(profit.productCost).toEqual({ amount: COST, known: true });
        expect(profit.courierCharge.amount).toBe(COURIER_FLAT + tk(30));
        expect(profit.profit).toEqual({ amount: -(COST + COURIER_FLAT + tk(30)), known: true });

        // Profit and loss, today: the same loss, the damaged unit counted once.
        const now = await report();
        expect(now.sales.amount - before.report.sales.amount).toBe(0);
        expect(now.productCost.amount - before.report.productCost.amount).toBe(COST);
        expect(now.deliveryAndCod.amount - before.report.deliveryAndCod.amount).toBe(COURIER_FLAT + tk(30));
        expect(now.profit.amount - before.report.profit.amount).toBe(-(COST + COURIER_FLAT + tk(30)));

        // Ledger: the return charge left the courier's balance; no cash on delivery ever came in.
        expect(await balance(courierAccount)).toBe(before.courier - tk(30));

        const placed = await orderOf(order.id);
        expect(placed.state).toBe('Returned');
        expect(placed.lines[0].customFields).toEqual({ returnedQuantity: 3, damagedQuantity: 1 });
        expect(placed.payments[0]).toMatchObject({ method: 'bd-cod', state: 'Authorized' });
        const stats = await waitFor(
            async () => (await orderOf(order.id)).customer.customFields,
            fields => fields.returnedCount === 1,
        );
        expect(stats).toMatchObject({ orderCount: 1, deliveredCount: 0, returnedCount: 1, totalSpent: 0 });
    });

    it('changes nothing when the same parcel is received again', async () => {
        const state = {
            stock: await stockAt(mainBranch),
            courier: await balance(courierAccount),
            report: await report(),
        };
        const again = await adminClient.query(RECEIVE, {
            input: {
                returnId,
                lines: [{ orderLineId: order.lineId, restock: 3, damaged: 0 }],
                reason: 'other',
                returnCharge: tk(99),
            },
        });
        expect(again.receiveBdReturn.alreadyReceived).toBe(true);
        expect(again.receiveBdReturn.return).toMatchObject({ reason: 'refused', returnCharge: tk(30) });
        expect(await stockAt(mainBranch)).toBe(state.stock);
        expect(await balance(courierAccount)).toBe(state.courier);
        expect(await report()).toEqual(state.report);
        expect((await adminClient.query(LOOKUP, { code: order.consignment })).bdReturnLookup.state).toBe(
            'received',
        );
        expect(await awaitingFor(order.id)).toHaveLength(0);
    });

    it('is in the activity log', async () => {
        const rows = await waitFor(
            () => sql(`SELECT action FROM bd_activity_log WHERE action = 'return.received'`),
            list => list.length > 0,
        );
        expect(rows.length).toBe(1);
    });
});

describe('a partial delivery', () => {
    let order: Awaited<ReturnType<typeof shipped>>;
    let before: { stock: number; courier: number; report: Awaited<ReturnType<typeof report>> };
    let collected: number;

    it('refuses nothing kept, everything kept and a quantity that was never sent', async () => {
        const start = await stockAt(mainBranch);
        order = await shipped(3);
        before = { stock: start, courier: await balance(courierAccount), report: await report() };
        const refused = (delivered: number, amount = tk(100)) =>
            adminClient
                .query(PARTIAL, {
                    input: {
                        orderId: order.id,
                        lines: [{ orderLineId: order.lineId, delivered }],
                        collected: amount,
                    },
                })
                .then(
                    () => 'accepted',
                    (error: Error) => error.message,
                );
        expect(await refused(0)).toMatch(/kept nothing/);
        expect(await refused(3)).toMatch(/kept everything/);
        expect(await refused(4)).toMatch(/quantities/);
        expect(await refused(2, order.total + tk(100))).toMatch(/more than the order total/);
        expect(await refused(2, 150)).toMatch(/whole taka/);
        expect((await orderOf(order.id)).state).toBe('Shipped');
    });

    it('records what the customer kept and the amount collected', async () => {
        collected = order.unit * 2 + order.delivery;
        const { recordBdPartialDelivery } = await adminClient.query(PARTIAL, {
            input: { orderId: order.id, lines: [{ orderLineId: order.lineId, delivered: 2 }], collected },
        });
        expect(recordBdPartialDelivery.state).toBe('PartiallyDelivered');
        const placed = await waitFor(
            () => orderOf(order.id),
            current => current.customer.customFields.deliveredCount === 1,
        );
        expect(placed.lines[0].customFields.returnedQuantity).toBe(1);
        // The COD payment is what was really collected, settled (the store settles on delivery).
        expect(placed.payments).toMatchObject([{ method: 'bd-cod', state: 'Settled', amount: collected }]);
        // The customer's stats count it as delivered, for what they kept.
        expect(placed.customer.customFields).toMatchObject({
            deliveredCount: 1,
            returnedCount: 0,
            totalSpent: collected,
        });

        const profit = await profitOf(order.id);
        expect(profit.lines[0].deliveredQuantity).toBe(2);
        expect(profit.sellingPrice.amount).toBe(order.unit * 2);
        expect(profit.productCost.amount).toBe(COST * 2);
        expect(profit.profit.amount).toBe(order.unit * 2 + order.delivery - COST * 2 - COURIER_FLAT);

        const now = await report();
        expect(now.sales.amount - before.report.sales.amount).toBe(collected);
        expect(now.productCost.amount - before.report.productCost.amount).toBe(COST * 2);
        expect(now.profit.amount - before.report.profit.amount).toBe(profit.profit.amount);

        // Ledger: the cash the courier holds for us.
        await waitFor(
            () => balance(courierAccount),
            value => value === before.courier + collected,
        );
        // Stock: the unit coming back is not on the shelf yet.
        expect(await stockAt(mainBranch)).toBe(before.stock - 3);
        expect((await adminClient.query(RETURN_INFO, { id: order.id })).bdOrderReturnInfo).toMatchObject({
            keptTotal: collected,
            returns: [{ kind: 'partial', status: 'awaiting' }],
        });
    });

    it('receives the rest by scan, restocked at a branch staff choose', async () => {
        const found = (await adminClient.query(LOOKUP, { code: order.consignment })).bdReturnLookup;
        expect(found.state).toBe('awaiting');
        expect(found.returns[0].lines).toMatchObject([{ quantity: 1 }]);
        const { receiveBdReturn } = await adminClient.query(RECEIVE, {
            input: {
                returnId: found.returns[0].id,
                lines: [{ orderLineId: order.lineId, restock: 1, damaged: 0, branchId: secondBranch }],
                reason: 'sizeIssue',
            },
        });
        expect(receiveBdReturn.return.lines[0]).toMatchObject({
            restocked: 1,
            damaged: 0,
            branchId: secondBranch,
        });
        expect(await stockAt(secondBranch)).toBe(1);
        expect(await stockAt(mainBranch)).toBe(before.stock - 3);
        // The order stays partly delivered: the customer kept and paid for two.
        const placed = await orderOf(order.id);
        expect(placed.state).toBe('PartiallyDelivered');
        expect((await profitOf(order.id)).profit.amount).toBe(
            order.unit * 2 + order.delivery - COST * 2 - COURIER_FLAT,
        );
        expect(await balance(courierAccount)).toBe(before.courier + collected);
        // Back to the main branch for the tests that follow.
        await adminClient.query(
            gql`
                mutation ($input: BdAdjustStockInput!) {
                    adjustBdStock(input: $input) {
                        id
                    }
                }
            `,
            { input: { variantId: VARIANT, change: -1, reason: 'recount', stockLocationId: secondBranch } },
        );
    });
});

describe('goods returned after delivery', () => {
    it('reverses a delivered order with staff confirmation, and records the refund as due', async () => {
        const start = await stockAt(mainBranch);
        const order = await shipped(1);
        const courier = await balance(courierAccount);
        const before = await report();
        await step(order.id, 'markBdOrderDelivered');
        await waitFor(
            () => balance(courierAccount),
            value => value === courier + order.total,
        );
        const sold = await report();
        expect(sold.sales.amount - before.sales.amount).toBe(order.total);

        const input = {
            orderId: order.id,
            lines: [{ orderLineId: order.lineId, quantity: 1 }],
            refundAmount: order.total,
            reason: 'wrongItem',
            confirm: false,
        };
        await expect(adminClient.query(RETURN_ITEMS, { input })).rejects.toThrow(
            /Confirm that the goods came back/,
        );
        await expect(
            adminClient.query(RETURN_ITEMS, {
                input: { ...input, confirm: true, refundAmount: order.total + tk(100) },
            }),
        ).rejects.toThrow(/more than the customer paid/);
        const { returnBdOrderItems } = await adminClient.query(RETURN_ITEMS, {
            input: { ...input, confirm: true },
        });
        expect(returnBdOrderItems.state).toBe('Returned');

        const placed = await orderOf(order.id);
        // Phase 08's rule: the settled payment stays; the money owed is a pending refund staff complete.
        expect(placed.payments[0]).toMatchObject({ state: 'Settled', amount: order.total });
        expect(placed.payments[0].refunds).toMatchObject([{ state: 'Pending', total: order.total }]);
        // Profit and loss: the sale and its cost are taken back today; the courier charge stays.
        const after = await report();
        expect(after.sales.amount).toBe(before.sales.amount);
        expect(after.productCost.amount).toBe(before.productCost.amount);
        expect(after.deliveryAndCod.amount - before.deliveryAndCod.amount).toBe(COURIER_FLAT);
        expect((await profitOf(order.id)).profit.amount).toBe(-COURIER_FLAT);

        // Stock comes back only when the parcel is received.
        expect(await stockAt(mainBranch)).toBe(start - 1);
        const [awaiting] = await awaitingFor(order.id);
        expect(awaiting).toMatchObject({ kind: 'afterDelivery' });
        await adminClient.query(RECEIVE, {
            input: {
                returnId: awaiting!.id,
                lines: [{ orderLineId: order.lineId, restock: 1, damaged: 0 }],
                reason: 'wrongItem',
            },
        });
        expect(await stockAt(mainBranch)).toBe(start);
        const stats = await waitFor(
            async () => (await orderOf(order.id)).customer.customFields,
            fields => fields.returnedCount === 1,
        );
        expect(stats).toMatchObject({ deliveredCount: 0, returnedCount: 1, totalSpent: 0 });
        // The ledger still holds the cash on delivery: paying the customer back is recorded by staff.
        expect(await balance(courierAccount)).toBe(courier + order.total);
    });

    it('takes back some items, warns after the return window, and keeps the order delivered', async () => {
        await setReturns({ returnWindowDays: 2 });
        const start = await stockAt(mainBranch);
        const order = await shipped(2);
        await step(order.id, 'markBdOrderDelivered');
        await waitFor(
            () => orderOf(order.id),
            placed => placed.payments[0].state === 'Settled',
        );
        // Delivered five days ago: the sale belongs to that day, not today.
        await sql(
            `UPDATE history_entry SET "createdAt" = now() - interval '5 days'
             WHERE "orderId" = $1 AND type = 'ORDER_STATE_TRANSITION' AND (data::jsonb->>'to') = 'Delivered'`,
            [raw(order.id)],
        );
        const before = await report();
        expect((await adminClient.query(RETURN_INFO, { id: order.id })).bdOrderReturnInfo).toMatchObject({
            returnWindowDays: 2,
            returnWindowPassed: true,
        });
        const input = {
            orderId: order.id,
            lines: [{ orderLineId: order.lineId, quantity: 1 }],
            refundAmount: order.unit,
            reason: 'changedMind',
            confirm: true,
        };
        await expect(adminClient.query(RETURN_ITEMS, { input })).rejects.toThrow(/return window has passed/);
        // Phase 27: past the window, staff say why they accept it; the reason goes in the timeline.
        await expect(
            adminClient.query(RETURN_ITEMS, { input: { ...input, confirmLate: true, lateReason: '   ' } }),
        ).rejects.toThrow(/write why you are accepting/);
        await expect(
            adminClient.query(RETURN_ITEMS, {
                input: { ...input, confirmLate: true, lateReason: 'ক'.repeat(201) },
            }),
        ).rejects.toThrow(/reason for a late return is too long/);
        const { returnBdOrderItems } = await adminClient.query(RETURN_ITEMS, {
            input: { ...input, confirmLate: true, lateReason: ' Regular customer,  size was wrong ' },
        });
        expect(returnBdOrderItems.state).toBe('Delivered');
        const notes = await sql(
            `SELECT data::jsonb->>'note' AS note FROM history_entry WHERE "orderId" = $1 AND type = 'ORDER_NOTE'`,
            [raw(order.id)],
        );
        expect(notes.map(row => row.note)).toContainEqual(
            expect.stringContaining(
                'Accepted after the 2-day return window: Regular customer, size was wrong',
            ),
        );

        const placed = await waitFor(
            () => orderOf(order.id),
            current => current.customer.customFields.totalSpent === order.total - order.unit,
        );
        expect(placed.lines[0].customFields.returnedQuantity).toBe(1);
        expect(placed.payments[0].refunds).toMatchObject([{ state: 'Pending', total: order.unit }]);
        expect(placed.customer.customFields).toMatchObject({ deliveredCount: 1, returnedCount: 0 });
        const profit = await profitOf(order.id);
        expect(profit.lines[0].deliveredQuantity).toBe(1);
        expect(profit.productCost.amount).toBe(COST);
        // Today's report takes that one unit's sale and cost back; the old day is left as it was.
        const after = await report();
        expect(after.sales.amount - before.sales.amount).toBe(-order.unit);
        expect(after.productCost.amount - before.productCost.amount).toBe(-COST);

        const [awaiting] = await awaitingFor(order.id);
        await adminClient.query(RECEIVE, {
            input: {
                returnId: awaiting!.id,
                lines: [{ orderLineId: order.lineId, restock: 0, damaged: 1 }],
                reason: 'damaged',
            },
        });
        // Damaged: not back on the shelf, and its cost is a loss again.
        expect(await stockAt(mainBranch)).toBe(start - 2);
        expect((await profitOf(order.id)).productCost.amount).toBe(COST * 2);
        expect((await report()).productCost.amount - after.productCost.amount).toBe(COST);
        await setReturns({});
    });
});

describe('an exchange', () => {
    it('creates a linked replacement order with the delivery rule and the replacement prefix', async () => {
        const original = await shipped(1);
        await step(original.id, 'markBdOrderDelivered');
        const stock = await stockAt(mainBranch);

        await setReturns({ exchangeDelivery: 'free' });
        const free = (
            await adminClient.query(EXCHANGE, {
                input: { orderId: original.id, lines: [{ variantId: VARIANT, quantity: 1 }] },
            })
        ).createBdExchangeOrder;
        expect(free.error).toBeNull();
        expect(free.order.customFields.orderNumber).toMatch(/^RP-\d+$/);
        expect(free.order).toMatchObject({
            state: 'Confirmed',
            shippingWithTax: 0,
            lines: [{ quantity: 1 }],
        });

        await setReturns({
            exchangeDelivery: 'fixed',
            exchangeDeliveryFixed: tk(40),
            replacementNumberPrefix: 'EX',
        });
        const fixed = (
            await adminClient.query(EXCHANGE, {
                input: { orderId: original.id, lines: [{ variantId: VARIANT, quantity: 1 }] },
            })
        ).createBdExchangeOrder;
        expect(fixed.order.customFields.orderNumber).toMatch(/^EX-\d+$/);
        // Phase 27: the earlier replacement keeps the number it was given (numbers are stored).
        expect((await orderOf(free.order.id)).customFields.orderNumber).toBe(
            free.order.customFields.orderNumber,
        );
        expect(fixed.order.shippingWithTax).toBe(tk(40));

        await setReturns({});
        const normal = (
            await adminClient.query(EXCHANGE, {
                input: { orderId: original.id, lines: [{ variantId: VARIANT, quantity: 1 }] },
            })
        ).createBdExchangeOrder;
        expect(normal.order.shippingWithTax).toBe(original.delivery);

        // Linked both ways.
        const originalNumber = (await orderOf(original.id)).customFields.orderNumber;
        const fromOriginal = (await adminClient.query(RETURN_INFO, { id: original.id })).bdOrderReturnInfo;
        expect(fromOriginal.replacements.map((row: { orderId: string }) => row.orderId)).toEqual([
            free.order.id,
            fixed.order.id,
            normal.order.id,
        ]);
        const fromNew = (await adminClient.query(RETURN_INFO, { id: free.order.id })).bdOrderReturnInfo;
        expect(fromNew.replacementOf).toEqual({ orderId: original.id, orderNumber: originalNumber });
        const linked = await sql(`SELECT "customFieldsReplacedbyid" AS "by" FROM "order" WHERE id = $1`, [
            raw(original.id),
        ]);
        expect(linked[0]!.by).toBe(raw(normal.order.id));

        // The replacement is an order of its own: its stock is promised, its profit is its own.
        expect(await stockAt(mainBranch)).toBe(stock);
        const profit = await profitOf(free.order.id);
        expect(profit.productCost).toEqual({ amount: COST, known: true });
        // The original keeps its own profit until its goods are returned.
        expect((await profitOf(original.id)).profit.amount).toBe(original.total - COST - COURIER_FLAT);

        // A shipped order can't be exchanged yet, and a stock problem comes back as the manual order's refusal.
        const out = await shipped(1);
        await expect(
            adminClient.query(EXCHANGE, {
                input: { orderId: out.id, lines: [{ variantId: VARIANT, quantity: 1 }] },
            }),
        ).rejects.toThrow(/delivered or returned/);
        const tooMany = (
            await adminClient.query(EXCHANGE, {
                input: { orderId: original.id, lines: [{ variantId: VARIANT, quantity: 100000 }] },
            })
        ).createBdExchangeOrder;
        expect(tooMany.order).toBeNull();
        expect(tooMany.error).toBeTruthy();
    });
});

describe('COD reconciliation', () => {
    let matched: Awaited<ReturnType<typeof shipped>>;
    let short: Awaited<ReturnType<typeof shipped>>;
    let twice: Awaited<ReturnType<typeof shipped>>;
    let statementId: string;
    let firstFile: string;
    let start: { courier: number; bank: number };

    it('refuses files that fail the checks, and saves nothing', async () => {
        const cases: Array<[string, string[], string, string?]> = [
            ['payout.xlsx', [GENERIC, 'A1,1,500,60,0,0,440,2026-11-20,P1'], 'NOT_CSV'],
            [
                'formula.csv',
                [GENERIC, 'A1,=HYPERLINK("http://evil"),500,60,0,0,440,2026-11-20,P1'],
                'FORMULA',
            ],
            ['columns.csv', ['invoice,cod_collected', '1,500'], 'MISSING_COLUMNS'],
            ['number.csv', [GENERIC, 'A1,1,500.50,60,0,0,440,2026-11-20,P1'], 'BAD_NUMBER'],
            ['empty.csv', [GENERIC], 'EMPTY'],
            ['good.csv', [GENERIC, 'A1,1,500,60,0,0,440,2026-11-20,P1'], 'UNKNOWN_FORMAT', 'paperfly'],
        ];
        for (const [name, lines, code, format] of cases) {
            const result = await importFile(csvFile(name, lines), format ?? 'generic');
            expect(result.statement).toBeNull();
            expect(result.error.code).toBe(code);
        }
        const big = path.join(tmp, 'big.csv');
        fs.writeFileSync(big, `${GENERIC}\n${'A1,1,500,60,0,0,440,2026-11-20,P1\n'.repeat(70_000)}`);
        expect((await importFile(big)).error.code).toBe('TOO_LARGE');
        const latin = path.join(tmp, 'latin.csv');
        fs.writeFileSync(
            latin,
            Buffer.concat([
                Buffer.from(`${GENERIC}\nA1,caf`),
                Buffer.from([0xe9]),
                Buffer.from(',500,60,0,0,440,,\n'),
            ]),
        );
        expect((await importFile(latin)).error.code).toBe('BAD_ENCODING');
        expect(await sql('SELECT id FROM bd_payout_statement')).toEqual([]);
    });

    it('matches a statement to orders: paid in full, short, partial, unknown and duplicate', async () => {
        matched = await shipped(1);
        short = await shipped(1);
        twice = await shipped(1);
        start = { courier: await balance(courierAccount), bank: await balance(bankAccount) };
        for (const order of [matched, short, twice]) await step(order.id, 'markBdOrderDelivered');
        await waitFor(
            () => balance(courierAccount),
            value => value === start.courier + matched.total * 3,
        );
        const taka = (minor: number) => String(minor / 100);
        const paid = matched.total - tk(72);
        firstFile = csvFile('november-1.csv', [
            GENERIC,
            // Paid in full: 60 delivery + 12 COD charge taken off. Ten poisha of rounding is fine.
            `${matched.consignment},,${taka(matched.total)},60,11.90,0,${taka(paid)},2026-11-20,PAY-1`,
            // Short by 200.
            `${short.consignment},,${taka(short.total)},60,0,0,${taka(short.total - tk(260))},2026-11-20,PAY-1`,
            // Half now, the rest in the next statement.
            `${twice.consignment},,${taka(twice.total)},60,0,0,300,2026-11-20,PAY-1`,
            'XX-404,,500,60,0,0,440,2026-11-20,PAY-1',
            `${matched.consignment},,${taka(matched.total)},60,11.90,0,${taka(paid)},2026-11-20,PAY-1`,
        ]);
        const result = await importFile(firstFile);
        expect(result.error).toBeNull();
        expect(result.alreadyImported).toBe(false);
        expect(result.statement).toMatchObject({
            rowCount: 5,
            matchedCount: 3,
            unknownCount: 1,
            duplicateCount: 1,
            postedAt: null,
        });
        expect(result.statement.rows.map((row: { match: string }) => row.match)).toEqual([
            'matched',
            'matched',
            'matched',
            'unknown',
            'duplicate',
        ]);
        statementId = result.statement.id;

        const full = (await adminClient.query(RECONCILIATION, { id: matched.id })).bdOrderReconciliation;
        expect(full).toMatchObject({
            expected: matched.total,
            collected: matched.total,
            deliveryFee: tk(60),
            codFee: 1190,
            paidOut: paid,
            difference: -10,
            netRevenue: matched.total - tk(60) - 1190,
            status: 'matched',
        });
        expect(
            (await adminClient.query(RECONCILIATION, { id: short.id })).bdOrderReconciliation,
        ).toMatchObject({
            status: 'short',
            difference: -tk(200),
        });
        expect((await adminClient.query(RECONCILIATION, { id: twice.id })).bdOrderReconciliation.status).toBe(
            'short',
        );

        // The courier's real charges now drive the order's profit (phase 51).
        const profit = await profitOf(matched.id);
        expect(profit.courierCharge).toMatchObject({ amount: tk(60), source: 'courier' });
        expect(profit.codCharge).toMatchObject({ amount: tk(12), source: 'courier' });
    });

    it('lists the discrepancies, by kind', async () => {
        const { bdDiscrepancies } = await adminClient.query(DISCREPANCIES);
        expect(bdDiscrepancies.counts).toMatchObject({
            short: 2,
            unknown: 1,
            duplicate: 1,
            over: 0,
            disputed: 0,
        });
        const unknown = (await adminClient.query(DISCREPANCIES, { kind: 'unknown' })).bdDiscrepancies.items;
        expect(unknown).toMatchObject([
            { kind: 'unknown', consignmentId: 'XX-404', orderId: null, paidOut: tk(440) },
        ]);
        const shorts = (await adminClient.query(DISCREPANCIES, { kind: 'short' })).bdDiscrepancies.items;
        expect(shorts.map((item: { orderId: string }) => item.orderId).sort()).toEqual(
            [short.id, twice.id].sort(),
        );
    });

    it('counts nothing twice: the same file again, and a line already seen in another file', async () => {
        const again = await importFile(firstFile);
        expect(again.alreadyImported).toBe(true);
        expect(again.statement.id).toBe(statementId);
        expect(await sql('SELECT id FROM bd_payout_statement')).toHaveLength(1);

        // The second payout for the same order arrives, in a file that repeats an old line.
        const second = await importFile(
            csvFile('november-2.csv', [
                GENERIC,
                `${twice.consignment},,0,0,0,0,${String((twice.total - tk(60) - tk(300)) / 100)},2026-11-22,PAY-2`,
                'XX-404,,500,60,0,0,440,2026-11-20,PAY-1',
            ]),
        );
        expect(second.statement).toMatchObject({ matchedCount: 1, duplicateCount: 1, unknownCount: 0 });
        expect(
            (await adminClient.query(RECONCILIATION, { id: twice.id })).bdOrderReconciliation,
        ).toMatchObject({
            status: 'matched',
            paidOut: twice.total - tk(60),
            difference: 0,
        });
        expect((await adminClient.query(DISCREPANCIES)).bdDiscrepancies.counts).toMatchObject({
            short: 1,
            duplicate: 2,
        });
    });

    it('disputes, resolves and writes off with a note, and dismisses a stray line', async () => {
        const decide = (decision: string, note?: string) =>
            adminClient.query(
                gql`
                    mutation ($input: BdReconciliationDecisionInput!) {
                        setBdReconciliationDecision(input: $input) {
                            decision
                            decisionNote
                            status
                        }
                    }
                `,
                { input: { orderId: short.id, decision, note } },
            );
        await expect(decide('disputed')).rejects.toThrow(/Write a note/);
        await expect(decide('ignored', 'x')).rejects.toThrow(/disputed, resolved or written off/);
        expect(
            (await decide('disputed', 'কুরিয়ারকে জানানো হয়েছে')).setBdReconciliationDecision,
        ).toMatchObject({
            decision: 'disputed',
            status: 'short',
        });
        let counts = (await adminClient.query(DISCREPANCIES)).bdDiscrepancies.counts;
        expect(counts).toMatchObject({ short: 0, disputed: 1 });
        await decide('writtenOff', '২০০ টাকা বাদ');
        counts = (await adminClient.query(DISCREPANCIES)).bdDiscrepancies.counts;
        expect(counts).toMatchObject({ short: 0, disputed: 0 });

        const [stray] = (await adminClient.query(DISCREPANCIES, { kind: 'unknown' })).bdDiscrepancies.items;
        await adminClient.query(
            gql`
                mutation ($rowId: ID!) {
                    dismissBdPayoutRow(rowId: $rowId, note: "অন্য দোকানের পার্সেল")
                }
            `,
            {
                rowId: stray.rowId,
            },
        );
        expect((await adminClient.query(DISCREPANCIES)).bdDiscrepancies.counts.unknown).toBe(0);
        const logged = await waitFor(
            () => sql(`SELECT action FROM bd_activity_log WHERE action LIKE 'reconciliation.%' ORDER BY id`),
            rows => rows.length >= 5,
        );
        expect(logged.map(row => row.action)).toEqual(
            expect.arrayContaining([
                'reconciliation.imported',
                'reconciliation.disputed',
                'reconciliation.writtenOff',
                'reconciliation.rowDismissed',
            ]),
        );
    });

    it('posts a statement to the accounts once: payout to the bank, charges off the courier balance', async () => {
        const post = () =>
            adminClient.query(
                gql`
                    mutation ($id: ID!, $accountId: ID!) {
                        postBdPayoutStatement(id: $id, accountId: $accountId) {
                            postedAt
                            postedAccountId
                        }
                    }
                `,
                { id: statementId, accountId: bankAccount },
            );
        await expect(
            adminClient.query(
                gql`
                    mutation ($id: ID!, $accountId: ID!) {
                        postBdPayoutStatement(id: $id, accountId: $accountId) {
                            postedAt
                        }
                    }
                `,
                { id: statementId, accountId: courierAccount },
            ),
        ).rejects.toThrow(/not the cash on delivery account/);
        const posted = await post();
        expect(posted.postBdPayoutStatement.postedAt).toBeTruthy();
        const paidOut = matched.total - tk(72) + (short.total - tk(260)) + tk(300);
        expect(await balance(bankAccount)).toBe(start.bank + paidOut);
        // Courier balance: three orders' cash came in at delivery; the payout and each order's
        // charges left. (`twice` has both its payouts' charges: 60.)
        const charges = tk(60) + 1190 + tk(60) + tk(60);
        expect(await balance(courierAccount)).toBe(start.courier + matched.total * 3 - paidOut - charges);
        await expect(post()).rejects.toThrow(/already posted/);
        expect(await balance(bankAccount)).toBe(start.bank + paidOut);
        // Charges are ledger movements, not expenses: the report already has them per order.
        expect(await sql('SELECT id FROM bd_expense')).toEqual([]);
    });

    it('lists a delivered parcel with no payout after the waiting days', async () => {
        const late = await shipped(1);
        await step(late.id, 'markBdOrderDelivered');
        expect((await adminClient.query(DISCREPANCIES, { kind: 'missing' })).bdDiscrepancies.items).toEqual(
            [],
        );
        await sql(`UPDATE "order" SET "updatedAt" = now() - interval '10 days' WHERE id = $1`, [
            raw(late.id),
        ]);
        await sql(
            `UPDATE bd_courier_booking SET "outcomeAt" = now() - interval '10 days' WHERE "orderId" = $1`,
            [raw(late.id)],
        );
        const { items } = (await adminClient.query(DISCREPANCIES, { kind: 'missing' })).bdDiscrepancies;
        expect(items).toMatchObject([
            { kind: 'missing', orderId: late.id, consignmentId: late.consignment, expected: late.total },
        ]);
        // Resolved by hand (the courier paid in cash): it leaves the queue.
        await adminClient.query(
            gql`
                mutation ($input: BdReconciliationDecisionInput!) {
                    setBdReconciliationDecision(input: $input) {
                        decision
                    }
                }
            `,
            { input: { orderId: late.id, decision: 'resolved', note: 'নগদ পেয়েছি' } },
        );
        expect((await adminClient.query(DISCREPANCIES, { kind: 'missing' })).bdDiscrepancies.items).toEqual(
            [],
        );
    });

    it('with "settle when the payout is received", the COD payment waits for the statement', async () => {
        await setReturns({ codSettle: 'payout' });
        const order = await shipped(1);
        const courier = await balance(courierAccount);
        await step(order.id, 'markBdOrderDelivered');
        // Give a wrong settlement time to show itself.
        await new Promise(resolve => setTimeout(resolve, 500));
        expect((await orderOf(order.id)).payments[0]).toMatchObject({ state: 'Authorized' });
        expect(await balance(courierAccount)).toBe(courier);
        const result = await importFile(
            csvFile('payout-rule.csv', [
                GENERIC,
                `${order.consignment},,${String(order.total / 100)},60,0,0,${String((order.total - tk(60)) / 100)},2026-11-23,PAY-3`,
            ]),
            'generic',
            bankAccount,
        );
        expect(result.statement.postedAt).toBeTruthy();
        const placed = await waitFor(
            () => orderOf(order.id),
            current => current.payments[0].state === 'Settled',
        );
        expect(placed.payments[0].amount).toBe(order.total);
        // In at settlement, out as payout and charge: the courier holds nothing for this order.
        await waitFor(
            () => balance(courierAccount),
            value => value === courier,
        );
        await setReturns({});
    });

    it('reads a courier layout by its own column titles', async () => {
        const order = await shipped(1);
        await step(order.id, 'markBdOrderDelivered');
        const result = await importFile(
            csvFile('steadfast.csv', [
                'Consignment ID,Invoice,COD Amount,Delivery Charge,COD Charge,Payable,Date,Payment ID',
                `${order.consignment},,"${(order.total / 100).toLocaleString('en-IN')}",60,0,${String((order.total - tk(60)) / 100)},22/11/2026,SF-9`,
            ]),
            'steadfast',
        );
        expect(result.error).toBeNull();
        expect(result.statement).toMatchObject({ matchedCount: 1, collected: order.total });
        expect((await adminClient.query(RECONCILIATION, { id: order.id })).bdOrderReconciliation.status).toBe(
            'matched',
        );
    });

    it('keeps lost-parcel claims with a status', async () => {
        const lost = await shipped(1);
        const save = (input: Record<string, unknown>) =>
            adminClient.query(
                gql`
                    mutation ($input: BdCourierClaimInput!) {
                        saveBdCourierClaim(input: $input) {
                            id
                            status
                            amount
                            notes
                            consignmentId
                            orderNumber
                            orderId
                        }
                    }
                `,
                { input },
            );
        await expect(save({ code: 'NOPE-1', status: 'open', amount: tk(500) })).rejects.toThrow(
            /No courier parcel/,
        );
        await expect(save({ code: lost.consignment, status: 'lost', amount: tk(500) })).rejects.toThrow(
            /claim status/,
        );
        const opened = (
            await save({
                code: lost.consignment,
                status: 'open',
                amount: lost.total,
                notes: 'হাবে হারিয়েছে',
            })
        ).saveBdCourierClaim;
        expect(opened).toMatchObject({
            status: 'open',
            amount: lost.total,
            consignmentId: lost.consignment,
            orderId: lost.id,
        });
        expect((await adminClient.query(DISCREPANCIES)).bdDiscrepancies.counts.openClaims).toBe(1);
        const paid = (
            await save({ id: opened.id, status: 'paid', amount: tk(800), notes: 'কুরিয়ার ৮০০ দিয়েছে' })
        ).saveBdCourierClaim;
        expect(paid).toMatchObject({ id: opened.id, status: 'paid', amount: tk(800) });
        const { bdCourierClaims } = await adminClient.query(gql`
            {
                bdCourierClaims(status: "paid") {
                    id
                    status
                }
            }
        `);
        expect(bdCourierClaims).toEqual([{ id: opened.id, status: 'paid' }]);
        expect((await adminClient.query(DISCREPANCIES)).bdDiscrepancies.counts.openClaims).toBe(0);
    });
});
