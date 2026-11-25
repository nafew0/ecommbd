import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADD_ITEM, DHAKA, MIRPUR, placePhoneOrder } from '../support/checkout';
import {
    type Answer,
    createStaff,
    DEFAULT_ROLES,
    type DefaultRole,
    forbidden,
    roleIds,
    staffApi,
} from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * The permission matrix (roadmap phase 24): one staff member per default role, and for each key
 * action whether the server lets that role do it. Every cell is one real call to the Admin API as
 * that staff member; nothing here trusts what the admin's screens hide.
 *
 * The table below is the expectation, written out; docs/decisions/staff-permissions.md mirrors it.
 * Change one and change the other.
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3132;
const config = createTestConfig(PORT);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const api = staffApi(PORT);

const YES = 'allowed';
const NO = 'denied';
const FULL = 'full';
const MASKED = 'masked';
type Cell = typeof YES | typeof NO | typeof FULL | typeof MASKED;

/** Rows: actions. Columns: owner, manager, order staff, packer, marketing. */
// prettier-ignore
const MATRIX: Record<string, [Cell, Cell, Cell, Cell, Cell]> = {
    //                                         owner  manager  order   packer  marketing
    'confirm an order':                       [YES,   YES,     YES,    NO,     NO],
    'cancel an order':                        [YES,   YES,     YES,    NO,     NO],
    'pack an order':                          [YES,   YES,     NO,     YES,    NO],
    'mark an order shipped':                  [YES,   YES,     YES,    YES,    NO],
    'print slips and stickers':               [YES,   YES,     YES,    YES,    NO],
    'book a courier':                         [YES,   YES,     YES,    YES,    NO],
    'pick orders to call':                    [YES,   YES,     YES,    NO,     NO],
    'see sales totals':                       [YES,   YES,     NO,     NO,     YES],
    "a customer's phone on an order":         [FULL,  FULL,    FULL,   MASKED, MASKED],
    'list customers':                         [YES,   YES,     YES,    NO,     NO],
    'export the activity log':                [YES,   NO,      NO,     NO,     NO],
    'export transactions':                    [YES,   NO,      NO,     NO,     NO],
    'edit a product or its price':            [YES,   YES,     NO,     NO,     NO],
    'adjust stock':                           [YES,   YES,     NO,     NO,     NO],
    'read cost and profit':                   [YES,   YES,     NO,     NO,     NO],
    'change store settings':                  [YES,   NO,      NO,     NO,     NO],
    'change tracking settings':               [YES,   YES,     NO,     NO,     YES],
    'edit pages and menus':                   [YES,   YES,     NO,     NO,     YES],
    'edit the storefront design':             [YES,   YES,     NO,     NO,     YES],
    'manage coupons':                         [YES,   YES,     NO,     NO,     YES],
    'manage staff':                           [YES,   NO,      NO,     NO,     NO],
    'invite staff':                           [YES,   NO,      NO,     NO,     NO],
    'read the activity log':                  [YES,   YES,     NO,     NO,     NO],
    'read the staff report':                  [YES,   YES,     NO,     NO,     NO],
    'read accounts and transactions':         [YES,   NO,      NO,     NO,     NO],
    'receive a returned parcel':              [YES,   YES,     YES,    YES,    NO],
    'see courier payouts and discrepancies':  [YES,   YES,     NO,     NO,     NO],
    'settle a payout discrepancy':            [YES,   YES,     NO,     NO,     NO],
    'post a courier payout to the accounts':  [YES,   NO,      NO,     NO,     NO],
    "create staff with Vendure's own call":   [NO,    NO,      NO,     NO,     NO],
};

const CUSTOMER_PHONE = '+8801755000111';
const tokens = {} as Record<DefaultRole, string>;
/** One order per role for each action that changes an order. */
const orders: Record<'confirm' | 'cancel' | 'pack', Record<string, string>> = {
    confirm: {},
    cancel: {},
    pack: {},
};
let sharedOrderId: string;
let anyRoleId: string;

const ACTION = '... on Order { id state } ... on BdOrderActionError { reason }';
const allowedUnlessForbidden = (answer: Answer): Cell => (forbidden(answer) ? NO : YES);

/** What each row does, as the given role. */
const ACTIONS: Record<string, (role: DefaultRole) => Promise<Cell>> = {
    'confirm an order': async role => {
        const answer = await as(
            role,
            `mutation ($id: ID!) { confirmBdOrder(input: { orderId: $id, ignoreStockWarning: true }) { ${ACTION} } }`,
            { id: orders.confirm[role] },
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.confirmBdOrder.state).toBe('Confirmed');
        return YES;
    },
    'cancel an order': async role => {
        const answer = await as(
            role,
            `mutation ($id: ID!) { cancelBdOrder(input: { orderId: $id, reason: "fake" }) { ${ACTION} } }`,
            { id: orders.cancel[role] },
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.cancelBdOrder.state).toBe('Cancelled');
        return YES;
    },
    'pack an order': async role => {
        const answer = await as(
            role,
            `mutation ($id: ID!) { packBdOrder(input: { orderId: $id }) { ${ACTION} } }`,
            { id: orders.pack[role] },
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.packBdOrder.state).toBe('Packed');
        return YES;
    },
    'mark an order shipped': async role => {
        const answer = await as(
            role,
            `mutation { markBdOrderShipped(input: { orderId: "T_999999" }) { ${ACTION} } }`,
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.markBdOrderShipped.reason).toBe('ORDER_NOT_FOUND');
        return YES;
    },
    'print slips and stickers': async role => {
        const answer = await as(
            role,
            'query ($ids: [ID!]!) { bdPrintData(orderIds: $ids, document: "slip") { orders { id phone } } }',
            { ids: [sharedOrderId] },
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.bdPrintData.orders).toHaveLength(1);
        return YES;
    },
    'book a courier': async role =>
        allowedUnlessForbidden(
            await as(role, 'mutation ($id: ID!) { bookBdCourier(orderId: $id) { __typename } }', {
                id: sharedOrderId,
            }),
        ),
    'pick orders to call': async role =>
        allowedUnlessForbidden(await as(role, '{ bdMyTasks { pickLimit unpicked { totalItems } } }')),
    'see sales totals': async role => {
        const answer = await as(
            role,
            '{ bdOrderStats { todayOrders todayOrderValue } bdDashboard(dateFrom: "2026-01-01", dateTo: "2026-01-02") { sales } }',
        );
        if (forbidden(answer)) return NO;
        // The counts are for everyone who sees orders; the money is not.
        const { todayOrderValue } = answer.data.bdOrderStats;
        expect(answer.data.bdDashboard.sales === null).toBe(todayOrderValue === null);
        return todayOrderValue === null ? NO : YES;
    },
    "a customer's phone on an order": async role => {
        const answer = await as(
            role,
            `query ($id: ID!) {
                order(id: $id) {
                    shippingAddress { phoneNumber }
                    customer { phoneNumber emailAddress customFields { phone } user { identifier } }
                }
            }`,
            { id: sharedOrderId },
        );
        expect(answer.errors).toBeUndefined();
        // The sticker's own phone field, for those who may print at all.
        const sticker = await as(
            role,
            'query ($id: ID!) { bdPrintData(orderIds: [$id], document: "sticker") { orders { phone alternatePhone } } }',
            { id: sharedOrderId },
        );
        const everything = JSON.stringify([answer.data, sticker.data]);
        const digits = CUSTOMER_PHONE.slice(4);
        if (answer.data.order.shippingAddress.phoneNumber === CUSTOMER_PHONE) {
            expect(answer.data.order.customer.customFields.phone).toBe(CUSTOMER_PHONE);
            return FULL;
        }
        // Not in any field: not the order's address, the customer, their sign-in name or the sticker.
        expect(everything).not.toContain(digits);
        expect(answer.data.order.shippingAddress.phoneNumber).toMatch(/^01\*+\d{3}$/);
        return MASKED;
    },
    'list customers': async role =>
        allowedUnlessForbidden(await as(role, '{ customers(options: { take: 1 }) { totalItems } }')),
    'export the activity log': async role => allowedUnlessForbidden(await as(role, '{ bdActivityLogCsv }')),
    'export transactions': async role => allowedUnlessForbidden(await as(role, '{ bdTransactionsCsv }')),
    'edit a product or its price': async role =>
        allowedUnlessForbidden(
            await as(role, 'mutation { saveBdProduct(input: {}) { errors { path code } } }'),
        ),
    'adjust stock': async role =>
        allowedUnlessForbidden(
            await as(
                role,
                'mutation { adjustBdStock(input: { variantId: "T_1", change: 1, reason: "recount" }) { id } }',
            ),
        ),
    'read cost and profit': async role => allowedUnlessForbidden(await as(role, '{ bdCostSettings }')),
    'change store settings': async role =>
        allowedUnlessForbidden(
            await as(role, 'mutation { updateBdStoreSettings(input: {}) { errors { path code } } }'),
        ),
    'change tracking settings': async role =>
        allowedUnlessForbidden(
            await as(role, 'mutation { updateBdMetaSettings(input: {}) { errors { path code } } }'),
        ),
    'edit pages and menus': async role =>
        allowedUnlessForbidden(await as(role, 'mutation { saveBdPage(input: {}) { errors { path code } } }')),
    'edit the storefront design': async role => allowedUnlessForbidden(await as(role, '{ bdThemeSettings }')),
    'manage coupons': async role =>
        allowedUnlessForbidden(await as(role, 'mutation { deletePromotion(id: "T_999999") { result } }')),
    'manage staff': async role => allowedUnlessForbidden(await as(role, '{ bdStaff { administratorId } }')),
    'invite staff': async role => {
        const answer = await as(
            role,
            'mutation ($roleId: ID!) { inviteBdStaff(contact: "not a contact", roleId: $roleId) { error } }',
            { roleId: anyRoleId },
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.inviteBdStaff.error).toBe('INVALID_CONTACT');
        return YES;
    },
    'read the activity log': async role =>
        allowedUnlessForbidden(await as(role, '{ bdActivityLog(take: 1) { totalItems } }')),
    'read the staff report': async role =>
        allowedUnlessForbidden(
            await as(role, '{ bdStaffReport(dateFrom: "2026-11-01", dateTo: "2026-11-30") { name } }'),
        ),
    'read accounts and transactions': async role =>
        allowedUnlessForbidden(await as(role, '{ bdAccounts { totalItems } bdTransactions { totalItems } }')),
    // Phase 25. Each call names something that doesn't exist: a role that may act gets "not found".
    'receive a returned parcel': async role => {
        const answer = await as(
            role,
            'mutation { receiveBdReturn(input: { returnId: "T_999999", lines: [], reason: "refused" }) { alreadyReceived } }',
        );
        if (forbidden(answer)) return NO;
        expect(answer.errors?.[0]?.message).toMatch(/not found/);
        return YES;
    },
    'see courier payouts and discrepancies': async role =>
        allowedUnlessForbidden(
            await as(
                role,
                '{ bdDiscrepancies { counts { total } } bdPayoutStatements { totalItems } bdCourierClaims { id } }',
            ),
        ),
    'settle a payout discrepancy': async role => {
        const answer = await as(
            role,
            'mutation { setBdReconciliationDecision(input: { orderId: "T_999999", decision: "resolved", note: "x" }) { decision } }',
        );
        if (forbidden(answer)) return NO;
        expect(answer.errors?.[0]?.message).toMatch(/not found/);
        return YES;
    },
    // The manager may upload and dispute, but the books are the owner's (phase 53).
    'post a courier payout to the accounts': async role =>
        allowedUnlessForbidden(
            await as(
                role,
                'mutation { postBdPayoutStatement(id: "T_999999", accountId: "T_999999") { id } }',
            ),
        ),
    "create staff with Vendure's own call": async role => {
        const answer = await as(
            role,
            `mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }`,
            {
                input: {
                    firstName: 'Back',
                    lastName: 'Door',
                    emailAddress: `backdoor-${role}@staff.example.com`,
                    password: 'backdoor-password-1',
                    roleIds: [anyRoleId],
                },
            },
        );
        return answer.errors?.length ? NO : YES;
    },
};

function as(role: DefaultRole, query: string, variables: Record<string, unknown> = {}) {
    return api.call(query, variables, tokens[role]);
}

beforeAll(async () => {
    await server.init({ initialData: testInitialData, productsCsvPath: testProductsCsvPath });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const ids = await roleIds(adminClient);
    anyRoleId = ids.packer!;
    for (const role of DEFAULT_ROLES) {
        await createStaff(adminClient, {
            name: role,
            email: `${role}@staff.example.com`,
            roleId: ids[role]!,
        });
        tokens[role] = (await api.signIn(`${role}@staff.example.com`))!;
        expect(tokens[role]).toBeTruthy();
    }
    let phone = 0;
    const place = async (customerPhone?: string) =>
        (
            await placePhoneOrder(shopClient, {
                phone: customerPhone ?? `0181${String(++phone).padStart(7, '0')}`,
            })
        ).id as string;
    sharedOrderId = await place(CUSTOMER_PHONE);
    for (const role of DEFAULT_ROLES) {
        orders.confirm[role] = await place();
        orders.cancel[role] = await place();
        orders.pack[role] = await place();
        await adminClient.query(
            gql`
                mutation ($id: ID!) {
                    confirmBdOrder(input: { orderId: $id, ignoreStockWarning: true }) {
                        ... on Order {
                            id
                        }
                    }
                }
            `,
            { id: orders.pack[role] },
        );
    }
}, 240_000);

afterAll(async () => {
    await server.destroy();
});

describe('the staff permission matrix', () => {
    it('has an action for every row, and a row for every action', () => {
        expect(Object.keys(ACTIONS).sort()).toEqual(Object.keys(MATRIX).sort());
        expect(Object.keys(MATRIX).length * DEFAULT_ROLES.length).toBeGreaterThanOrEqual(60);
    });

    for (const [action, expected] of Object.entries(MATRIX)) {
        DEFAULT_ROLES.forEach((role, column) => {
            it(`${action}: ${role} is ${expected[column]}`, async () => {
                expect(await ACTIONS[action]!(role)).toBe(expected[column]);
            });
        });
    }
});

describe('what the roles hold', () => {
    it('the default roles got the phase 24 permissions, and marketing lost the customer list', async () => {
        const { roles } = await adminClient.query(gql`
            {
                roles(options: { take: 100 }) {
                    items {
                        code
                        permissions
                    }
                }
            }
        `);
        const of = (code: string) =>
            roles.items.find((role: { code: string }) => role.code === code).permissions as string[];
        expect(of('owner')).toEqual(
            expect.arrayContaining([
                'ManageStaff',
                'ExportData',
                'ReadCustomerContact',
                'ReadActivityLog',
                'ReadStaffReport',
            ]),
        );
        expect(of('manager')).toEqual(
            expect.arrayContaining(['ReadCustomerContact', 'ReadActivityLog', 'ReadStaffReport']),
        );
        for (const role of ['manager', 'order-staff', 'packer', 'marketing']) {
            expect(of(role)).not.toContain('ExportData');
            expect(of(role)).not.toContain('ManageStaff');
        }
        expect(of('order-staff')).toContain('ReadCustomerContact');
        expect(of('order-staff')).not.toContain('ReadSalesFigures');
        expect(of('packer')).not.toContain('ReadCustomerContact');
        expect(of('marketing')).not.toContain('ReadCustomerContact');
        expect(of('marketing')).not.toContain('ReadCustomer');
        expect(of('marketing')).toContain('ManageTracking');
    });

    it("a packer cannot confirm or cancel through Vendure's own order calls either", async () => {
        const answer = await as(
            'packer',
            `mutation ($id: ID!) {
                transitionOrderToState(id: $id, state: "Confirmed") {
                    ... on Order { state }
                    ... on OrderStateTransitionError { transitionError }
                }
            }`,
            { id: orders.confirm.packer },
        );
        expect(answer.data.transitionOrderToState.state).toBeUndefined();
        expect(answer.data.transitionOrderToState.transitionError).toBeTruthy();
    });

    it('a shopper who left the checkout: their number is masked too, and not searchable', async () => {
        const phone = '01766000222';
        await shopClient.asAnonymousUser();
        await shopClient.query(ADD_ITEM, { variantId: 'T_1', quantity: 1 });
        await shopClient.query(
            gql`
                mutation ($input: BdCheckoutProgressInput!) {
                    saveCheckoutProgress(input: $input)
                }
            `,
            { input: { phone, name: 'Karim Mia', districtId: DHAKA, thanaId: MIRPUR } },
        );
        const LIST =
            'query ($search: String) { bdIncompleteCheckouts(search: $search) { items { phone name } } }';
        const seenBy = async (role: DefaultRole, search?: string) =>
            (await as(role, LIST, { search })).data.bdIncompleteCheckouts.items as Array<{ phone: string }>;
        expect((await seenBy('order-staff', '6000222')).map(item => item.phone)).toEqual(['+8801766000222']);
        for (const role of ['packer', 'marketing'] as const) {
            const items = await seenBy(role);
            expect(items.length).toBeGreaterThan(0);
            expect(JSON.stringify(items)).not.toContain('766000222');
            // A search by digits is ignored, so it can't confirm a guess.
            expect(await seenBy(role, '0000000')).toEqual(items);
        }
    });

    it('search by phone digits finds nothing for staff who see masked numbers', async () => {
        const digits = CUSTOMER_PHONE.slice(5);
        const search = 'query ($search: String) { bdOrders(search: $search) { totalItems } }';
        expect((await as('order-staff', search, { search: digits })).data.bdOrders.totalItems).toBe(1);
        expect((await as('packer', search, { search: digits })).data.bdOrders.totalItems).toBe(0);
        expect((await as('marketing', search, { search: digits })).data.bdOrders.totalItems).toBe(0);
    });
});
