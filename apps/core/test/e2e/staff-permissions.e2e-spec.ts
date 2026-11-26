import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BdReview } from '../../src/plugins/bd-reviews';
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
    'export products':                        [YES,   NO,      NO,     NO,     NO],
    'export customers':                       [YES,   NO,      NO,     NO,     NO],
    'import products':                        [YES,   YES,     NO,     NO,     NO],
    'bulk edit prices and stock':             [YES,   YES,     NO,     NO,     NO],
    'undo the last bulk edit':                [YES,   YES,     NO,     NO,     NO],
    'edit a product or its price':            [YES,   YES,     NO,     NO,     NO],
    'adjust stock':                           [YES,   YES,     NO,     NO,     NO],
    'read cost and profit':                   [YES,   YES,     NO,     NO,     NO],
    'change store settings':                  [YES,   NO,      NO,     NO,     NO],
    'change tracking settings':               [YES,   YES,     NO,     NO,     YES],
    'change TikTok, GA4, GTM and feed settings': [YES, YES,    NO,     NO,     YES],
    'save a TikTok or GA4 secret':            [YES,   YES,     NO,     NO,     YES],
    'send a TikTok or GA4 test event':        [YES,   YES,     NO,     NO,     YES],
    'see the product feed addresses':         [YES,   YES,     NO,     NO,     YES],
    'rebuild the product feeds':              [YES,   YES,     NO,     NO,     YES],
    'make a new feed token':                  [YES,   YES,     NO,     NO,     YES],
    'change custom scripts':                  [YES,   YES,     NO,     NO,     YES],
    'allow custom scripts on the checkout':   [YES,   NO,      NO,     NO,     NO],
    'change the stock alert settings':        [YES,   YES,     NO,     NO,     NO],
    'edit pages and menus':                   [YES,   YES,     NO,     NO,     YES],
    'edit the storefront design':             [YES,   YES,     NO,     NO,     YES],
    'manage coupons':                         [YES,   YES,     NO,     NO,     YES],
    'create or change a coupon':              [YES,   YES,     NO,     NO,     YES],
    'see the coupon list':                    [YES,   YES,     YES,    NO,     YES],
    'manage quantity offers':                 [YES,   YES,     NO,     NO,     YES],
    'see the quantity offers':                [YES,   YES,     YES,    NO,     YES],
    'moderate reviews':                       [YES,   YES,     NO,     NO,     YES],
    "a reviewer's phone in the review queue": [FULL,  FULL,    NO,     NO,     MASKED],
    'tag a customer':                         [YES,   YES,     YES,    NO,     NO],
    'tag an order':                           [YES,   YES,     YES,    YES,    NO],
    'save and list draft orders':             [YES,   YES,     YES,    NO,     NO],
    'duplicate an order':                     [YES,   YES,     YES,    NO,     NO],
    'manage staff':                           [YES,   NO,      NO,     NO,     NO],
    'invite staff':                           [YES,   NO,      NO,     NO,     NO],
    'read the activity log':                  [YES,   YES,     NO,     NO,     NO],
    'read the staff report':                  [YES,   YES,     NO,     NO,     NO],
    'read accounts and transactions':         [YES,   NO,      NO,     NO,     NO],
    'receive a returned parcel':              [YES,   YES,     YES,    YES,    NO],
    'see courier payouts and discrepancies':  [YES,   YES,     NO,     NO,     NO],
    'settle a payout discrepancy':            [YES,   YES,     NO,     NO,     NO],
    'post a courier payout to the accounts':  [YES,   NO,      NO,     NO,     NO],
    'see the media library':                  [YES,   YES,     YES,    YES,    YES],
    'upload a picture':                       [YES,   YES,     NO,     NO,     YES],
    "change a picture's description":         [YES,   YES,     NO,     NO,     YES],
    'delete a picture':                       [YES,   YES,     NO,     NO,     NO],
    'see reports':                            [YES,   YES,     NO,     NO,     YES],
    'see the finance report':                 [YES,   YES,     NO,     NO,     NO],
    'export a report':                        [YES,   NO,      NO,     NO,     NO],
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
    // Phase 26: ExportData on top of the screen's own permission; ImportProducts; the bulk grid.
    'export products': async role => allowedUnlessForbidden(await as(role, '{ bdProductsCsv }')),
    'export customers': async role => allowedUnlessForbidden(await as(role, '{ bdCustomersCsv }')),
    'import products': async role =>
        allowedUnlessForbidden(await as(role, '{ bdProductImport(id: "T_999999") { id } }')),
    'bulk edit prices and stock': async role =>
        allowedUnlessForbidden(
            await as(role, 'mutation { applyBdBulkEdit(changes: []) { errors { code } } }'),
        ),
    'undo the last bulk edit': async role =>
        allowedUnlessForbidden(await as(role, 'mutation { undoBdBulkEdit(id: "T_999999") { restored } }')),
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
    'change TikTok, GA4, GTM and feed settings': async role =>
        allowedUnlessForbidden(
            await as(role, 'mutation { updateBdMarketingSettings(input: {}) { errors { path code } } }'),
        ),
    'save a TikTok or GA4 secret': async role =>
        allowedUnlessForbidden(
            await as(role, 'mutation { saveBdMarketingSecret(platform: "none", secret: "x") { path code } }'),
        ),
    'send a TikTok or GA4 test event': async role =>
        allowedUnlessForbidden(
            await as(role, 'mutation { sendBdMarketingTestEvent(platform: "none") { ok code } }'),
        ),
    'see the product feed addresses': async role =>
        allowedUnlessForbidden(await as(role, '{ bdProductFeeds { enabled token } }')),
    // Feeds are off in this suite: allowed staff get "off", nothing is built.
    'rebuild the product feeds': async role =>
        allowedUnlessForbidden(await as(role, 'mutation { rebuildBdProductFeeds { outcome } }')),
    'make a new feed token': async role =>
        allowedUnlessForbidden(await as(role, 'mutation { newBdFeedToken { enabled } }')),
    'change custom scripts': async role =>
        allowedUnlessForbidden(
            await as(
                role,
                'mutation ($input: JSON!) { saveBdCustomScripts(input: $input) { errors { code } } }',
                {
                    input: { domains: ['not a domain'] },
                },
            ),
        ),
    // The owner turns it on (and off again, so the next role starts from "off" too).
    'allow custom scripts on the checkout': async role => {
        const save = (allowCheckout: boolean) =>
            as(role, 'mutation ($input: JSON!) { saveBdCustomScripts(input: $input) { errors { code } } }', {
                input: { allowCheckout, domains: [], keep: [], add: [] },
            });
        const cell = allowedUnlessForbidden(await save(true));
        if (cell === YES) await save(false);
        return cell;
    },
    'change the stock alert settings': async role =>
        allowedUnlessForbidden(
            await as(role, 'mutation { updateBdLowStockSettings(input: {}) { errors { path code } } }'),
        ),
    'edit pages and menus': async role =>
        allowedUnlessForbidden(await as(role, 'mutation { saveBdPage(input: {}) { errors { path code } } }')),
    'edit the storefront design': async role => allowedUnlessForbidden(await as(role, '{ bdThemeSettings }')),
    'manage coupons': async role =>
        allowedUnlessForbidden(await as(role, 'mutation { deletePromotion(id: "T_999999") { result } }')),
    // Phase 26. Our own coupon calls check the same Vendure promotion permissions.
    'create or change a coupon': async role => {
        const answer = await as(
            role,
            'mutation { saveBdCoupon(input: { automatic: false, code: "", type: "fixed", value: 100 }) { errors { path code } } deleteBdCoupon(id: "T_999999") setBdCouponEnabled(id: "T_999999", enabled: false) { id } }',
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.saveBdCoupon.errors[0]).toEqual({ path: 'code', code: 'required' });
        return YES;
    },
    'see the coupon list': async role =>
        allowedUnlessForbidden(await as(role, '{ bdCoupons { totalItems } }')),
    // Phase 26, part B. Quantity offers are promotions too; reviews need ManageContent.
    'manage quantity offers': async role => {
        const answer = await as(
            role,
            'mutation { saveBdQuantityOffer(input: { name: "", scope: "all", priceType: "percent", options: [] }) { errors { path code } } deleteBdQuantityOffer(id: "T_999999") setBdQuantityOfferEnabled(id: "T_999999", enabled: false) { id } }',
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.saveBdQuantityOffer.errors[0]).toEqual({ path: 'name', code: 'required' });
        return YES;
    },
    'see the quantity offers': async role =>
        allowedUnlessForbidden(await as(role, '{ bdQuantityOffers { id } }')),
    'moderate reviews': async role => {
        const answer = await as(
            role,
            'mutation { setBdReviewStatus(ids: ["T_999999"], status: "approved") createBdReview(input: { productId: "T_999999", rating: 5, name: "x" }) { errors { path code } } updateBdReviewSettings(input: { autoPublishVerified: false, blockedWords: [] }) { errors { code } } }',
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.setBdReviewStatus).toBe(0);
        expect(answer.data.createBdReview.errors).toEqual([{ path: 'productId', code: 'notFound' }]);
        return YES;
    },
    "a reviewer's phone in the review queue": async role => {
        const answer = await as(
            role,
            '{ bdReviews(take: 100) { items { phone } } bdReviewCounts { pending } }',
        );
        if (forbidden(answer)) return NO;
        const phones = (answer.data.bdReviews.items as Array<{ phone: string }>).map(item => item.phone);
        expect(phones).toHaveLength(1);
        if (phones[0] === CUSTOMER_PHONE) return FULL;
        expect(phones[0]).toBe('01******111');
        return MASKED;
    },
    'tag a customer': async role => {
        const answer = await as(
            role,
            'mutation { setBdCustomerTags(customerId: "T_999999", tags: ["vip"]) { id } }',
        );
        if (forbidden(answer)) return NO;
        expect(answer.errors?.[0]?.message).toMatch(/No Customer/);
        return YES;
    },
    'tag an order': async role => {
        const answer = await as(role, 'mutation { setBdOrderTags(orderId: "T_999999", tags: ["x"]) { id } }');
        if (forbidden(answer)) return NO;
        expect(answer.errors?.[0]?.message).toMatch(/No Order/);
        return YES;
    },
    'save and list draft orders': async role => {
        const listed = await as(role, '{ bdManualDrafts { totalItems } }');
        const saved = await as(
            role,
            'mutation { saveBdManualDraft(input: { customer: { name: "", phone: "" }, address: { districtId: "", thanaId: "", streetLine1: "" }, lines: [], payment: { type: "cod" }, source: "phone" }) { ... on BdManualOrderError { reason } } deleteBdManualDraft(id: "T_999999") }',
        );
        expect(forbidden(listed)).toBe(forbidden(saved));
        return allowedUnlessForbidden(saved);
    },
    'duplicate an order': async role =>
        allowedUnlessForbidden(await as(role, '{ bdOrderDuplicate(orderId: "T_999999") { name } }')),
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
    // Phase 29, the media library. Uploading is Vendure's own createAssets (an empty list uploads nothing).
    'see the media library': async role =>
        allowedUnlessForbidden(
            await as(
                role,
                '{ bdMediaLibrary(take: 1) { totalItems } bdMedia(id: "T_999999") { uses { kind } } }',
            ),
        ),
    'upload a picture': async role =>
        allowedUnlessForbidden(await as(role, 'mutation { createAssets(input: []) { __typename } }')),
    "change a picture's description": async role => {
        const answer = await as(
            role,
            'mutation { updateBdMediaAlt(id: "T_999999", alt: { bn: "", en: "" }) { id } }',
        );
        if (forbidden(answer)) return NO;
        expect(answer.data.updateBdMediaAlt).toBeNull();
        return YES;
    },
    'delete a picture': async role => {
        const answer = await as(role, 'mutation { deleteBdMedia(id: "T_999999", confirm: true) { error } }');
        if (forbidden(answer)) return NO;
        expect(answer.data.deleteBdMedia.error).toBe('NOT_FOUND');
        return YES;
    },
    // Phase 30. The finance report also needs ReadFinance, an export ExportData.
    'see reports': async role =>
        allowedUnlessForbidden(
            await as(
                role,
                '{ bdReportSales(input: { dateFrom: "2026-11-01", dateTo: "2026-11-30" }) { orders } bdReportStatus { pending } }',
            ),
        ),
    'see the finance report': async role =>
        allowedUnlessForbidden(
            await as(
                role,
                '{ bdReportFinance(input: { dateFrom: "2026-11-01", dateTo: "2026-11-30" }) { totals { orders } } }',
            ),
        ),
    'export a report': async role =>
        allowedUnlessForbidden(
            await as(
                role,
                '{ bdReportCsv(report: SALES, input: { dateFrom: "2026-11-01", dateTo: "2026-11-30" }) }',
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
    // A review with that customer's phone, for the review queue's cells (phase 26).
    await server.app
        .get(TransactionalConnection)
        .rawConnection.getRepository(BdReview)
        .save(
            new BdReview({
                productId: 1,
                orderId: null,
                rating: 5,
                text: 'ভালো',
                name: 'রহিম',
                phone: CUSTOMER_PHONE,
                status: 'pending',
                holdReasons: [],
                verified: true,
                source: 'sms',
                sourceKey: null,
                assetIds: [],
                reviewedAt: new Date(),
            }),
        );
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
