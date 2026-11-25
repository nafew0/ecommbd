import { takaToMinor } from '@ecommbd/shared';
import {
    Injector,
    Promotion,
    PromotionService,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import { ModuleRef } from '@nestjs/core';
import {
    createTestEnvironment,
    PostgresInitializer,
    registerInitializer,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readRules } from '../../src/plugins/bd-coupons';
import { convertCouponsStep } from '../../src/plugins/bd-coupons/coupons-defaults';
import { CachePurgeRequest } from '../../src/plugins/cache-purge/entities';
import { WooMapping, WooSource } from '../../src/plugins/woo-import/entities';
import { WooExtra } from '../../src/plugins/woo-import/helper-entities';
import { chooseDelivery, DHAKA, MIRPUR, payAndPlace, SET_ADDRESS, SET_CUSTOMER } from '../support/checkout';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * Coupons and automatic promotions, tags, draft orders and duplicating an order (roadmap phase 26,
 * part A). The promotion matrix: each type × its conditions × whole-taka rounding × stacking and
 * priority, the limits by phone, first order only and dates; then the guessing limits, the coupon
 * in a manual order and in an order edit. The pure maths is in packages/shared (promotions.spec.ts).
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3142;
const config = createTestConfig(
    PORT,
    {},
    {
        couponRateLimits: {
            perSession: { limit: 8, windowMs: 10 * 60_000 },
            perPhone: { limit: 5, windowMs: 60 * 60_000 },
            // Every test comes from the same address.
            perIp: { limit: 100_000, windowMs: 60_000 },
        },
    },
);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const adminUrl = `http://localhost:${PORT}/admin-api`;
const tk = takaToMinor;
const PANJABI = 'T_1'; // ৳1,250
const db = () => server.app.get(TransactionalConnection).rawConnection;

/** Three soaps at ৳111 each, made in beforeAll: the odd prices of the rounding cases. */
const soap: string[] = [];
const soapProduct: string[] = [];
let collectionId: string;

const CART = `
    id code state totalWithTax subTotalWithTax shippingWithTax couponCodes
    discounts { description amountWithTax }
    lines { quantity linePriceWithTax proratedLinePriceWithTax productVariant { id } }
    bdCoupon { code discount freeDelivery }
`;
const ADD = gql`
    mutation ($variantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $variantId, quantity: $quantity) {
            ... on Order { ${CART} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const ADJUST = gql`
    mutation ($lineId: ID!, $quantity: Int!) {
        adjustOrderLine(orderLineId: $lineId, quantity: $quantity) { ... on Order { ${CART} } }
    }
`;
const ACTIVE = gql`{ activeOrder { ${CART} lines { id } } }`;
const APPLY = gql`
    mutation ($code: String!, $phone: String) {
        applyBdCoupon(code: $code, phone: $phone) {
            ... on Order { ${CART} }
            ... on BdCouponError { errorCode reason message minimumOrder quantity retryAfterSeconds }
        }
    }
`;
const REMOVE = gql`mutation { removeBdCoupon { ${CART} } }`;
const COUPON = `
    id wooId code name automatic type value buyQuantity minimumOrder productIds collectionIds
    products { id name } collections { id name }
    firstOrderOnly perPhoneLimit totalLimit used enabled startsAt endsAt startsAtDhaka endsAtDhaka
    status editable reviewNotes
`;
const SAVE = gql`
    mutation ($input: BdCouponInput!) {
        saveBdCoupon(input: $input) { coupon { ${COUPON} } errors { path code } }
    }
`;
const LIST = gql`
    query ($search: String, $kind: String) {
        bdCoupons(search: $search, kind: $kind, take: 100) { totalItems items { ${COUPON} } }
    }
`;
const MANUAL = `
    ... on Order { id state totalWithTax couponCodes bdCoupon { code discount } bd { codDue } customFields { tags } }
    ... on BdManualOrderError { reason message details }
`;
const CREATE = gql`mutation ($input: BdManualOrderInput!) { createBdManualOrder(input: $input) { ${MANUAL} } }`;
const QUOTE = gql`
    query ($input: BdManualOrderInput!) {
        bdManualOrderQuote(input: $input) {
            ... on BdManualOrderQuote {
                itemsTotal
                total
                couponCode
                promotions {
                    name
                    amount
                }
                codDue
            }
            ... on BdManualOrderError {
                reason
                message
                details
            }
        }
    }
`;

let phoneSuffix = 5000;
const newPhone = () => `01716${String(++phoneSuffix).padStart(6, '0')}`;
let codeSuffix = 0;
const newCode = (prefix = 'C') => `${prefix}${++codeSuffix}X`;

async function coupon(input: Record<string, unknown>) {
    const { saveBdCoupon } = await adminClient.query(SAVE, {
        input: { automatic: false, code: newCode(), type: 'fixed', value: tk(50), ...input },
    });
    expect(saveBdCoupon.errors).toEqual([]);
    return saveBdCoupon.coupon as { id: string; code: string; name: string; status: string; used: number };
}

const setEnabled = (id: string, enabled: boolean) =>
    adminClient.query(
        gql`
            mutation ($id: ID!, $enabled: Boolean!) {
                setBdCouponEnabled(id: $id, enabled: $enabled) {
                    id
                    enabled
                    status
                }
            }
        `,
        { id, enabled },
    );

/** A new shopper with these items in the cart. */
async function cart(lines: Array<[string, number]>) {
    await shopClient.asAnonymousUser();
    let order;
    for (const [variantId, quantity] of lines) {
        order = (await shopClient.query(ADD, { variantId, quantity })).addItemToOrder;
    }
    return order;
}
const threeSoaps = () => cart(soap.map(id => [id, 1] as [string, number]));
const apply = async (code: string, phone?: string) =>
    (await shopClient.query(APPLY, { code, phone })).applyBdCoupon;
const active = async () => (await shopClient.query(ACTIVE)).activeOrder;

/** Name, phone, address and delivery on the active cart. */
async function checkout(phone: string) {
    const customer = await shopClient.query(SET_CUSTOMER, { input: { name: 'রহিম উদ্দিন', phone } });
    expect(customer.setCustomerForOrderByPhone.reason).toBeUndefined();
    await shopClient.query(SET_ADDRESS, {
        input: { districtId: DHAKA, thanaId: MIRPUR, streetLine1: 'বাসা ১২, রোড ৫, মিরপুর ১০' },
    });
    await chooseDelivery(shopClient);
}

const manual = (patch: Record<string, unknown> = {}) => ({
    customer: { name: 'রহিমা খাতুন', phone: newPhone() },
    address: { districtId: DHAKA, thanaId: MIRPUR, streetLine1: 'বাসা ৭, রোড ২, মিরপুর ১০' },
    lines: [{ variantId: PANJABI, quantity: 2 }],
    payment: { type: 'cod' },
    source: 'messenger',
    ...patch,
});
const createManual = async (patch: Record<string, unknown> = {}) =>
    (await adminClient.query(CREATE, { input: manual(patch) })).createBdManualOrder;

const wholeTaka = (amount: number) => amount % 100 === 0;

beforeAll(async () => {
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 0,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const { taxCategories } = await adminClient.query(gql`
        {
            taxCategories {
                items {
                    id
                }
            }
        }
    `);
    for (const letter of ['A', 'B', 'C']) {
        const { createProduct } = await adminClient.query(
            gql`
                mutation ($input: CreateProductInput!) {
                    createProduct(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name: `Soap ${letter}`,
                            slug: `soap-${letter}`,
                            description: '',
                        },
                    ],
                },
            },
        );
        const { createProductVariants } = await adminClient.query(
            gql`
                mutation ($input: [CreateProductVariantInput!]!) {
                    createProductVariants(input: $input) {
                        id
                    }
                }
            `,
            {
                input: [
                    {
                        productId: createProduct.id,
                        sku: `SOAP-${letter}`,
                        price: tk(111),
                        taxCategoryId: taxCategories.items[0].id,
                        stockOnHand: 1000,
                        translations: [{ languageCode: 'en', name: `Soap ${letter}` }],
                    },
                ],
            },
        );
        soapProduct.push(createProduct.id);
        soap.push(createProductVariants[0].id);
    }
    // A category for soap A; its row is put in by the test that needs it.
    const { createCollection } = await adminClient.query(
        gql`
            mutation ($input: CreateCollectionInput!) {
                createCollection(input: $input) {
                    id
                }
            }
        `,
        {
            input: {
                filters: [],
                translations: [{ languageCode: 'en', name: 'Soaps', slug: 'soaps', description: '' }],
            },
        },
    );
    collectionId = createCollection.id;
}, 120_000);

afterAll(async () => {
    await server.destroy();
});

describe('promotion matrix: types and rounding', () => {
    it('percent: 15% of three ৳111 lines is ৳17 a line, in whole taka', async () => {
        const { code } = await coupon({ type: 'percent', value: 15 });
        await threeSoaps();
        const order = await apply(code);
        expect(
            order.lines.map((l: { proratedLinePriceWithTax: number }) => l.proratedLinePriceWithTax),
        ).toEqual([tk(94), tk(94), tk(94)]);
        expect(order.subTotalWithTax).toBe(tk(282));
        expect(order.bdCoupon).toEqual({ code, discount: tk(51), freeDelivery: false });
        expect(order.discounts).toEqual([{ description: code, amountWithTax: -tk(51) }]);
        await checkout(newPhone());
        const placed = await payAndPlace(shopClient);
        expect(placed.totalWithTax).toBe(tk(282 + 60));
    });

    it('fixed: ৳50 over three ৳111 lines is ৳17 + ৳17 + ৳16', async () => {
        const { code } = await coupon({ type: 'fixed', value: tk(50) });
        await threeSoaps();
        const order = await apply(code);
        expect(
            order.lines.map((l: { proratedLinePriceWithTax: number }) => l.proratedLinePriceWithTax),
        ).toEqual([tk(94), tk(94), tk(95)]);
        expect(order.subTotalWithTax).toBe(tk(283));
    });

    it('fixed: never more than the items cost', async () => {
        const { code } = await coupon({ type: 'fixed', value: tk(5000) });
        await cart([[soap[0]!, 1]]);
        const order = await apply(code);
        expect(order.subTotalWithTax).toBe(0);
        expect(order.bdCoupon.discount).toBe(tk(111));
    });

    it('a 7.5% coupon keeps the total in whole taka', async () => {
        const { code } = await coupon({ type: 'percent', value: 7.5 });
        await cart([
            [soap[0]!, 3],
            [PANJABI, 1],
        ]);
        const order = await apply(code);
        // 7.5% of ৳333 is ৳24.98 → ৳25; of ৳1,250 is ৳93.75 → ৳94.
        expect(order.bdCoupon.discount).toBe(tk(25 + 94));
        expect(
            order.lines.every((l: { proratedLinePriceWithTax: number }) =>
                wholeTaka(l.proratedLinePriceWithTax),
            ),
        ).toBe(true);
    });

    it('free delivery takes the delivery charge off, and nothing else', async () => {
        const { code } = await coupon({ type: 'freeDelivery', value: 0 });
        await threeSoaps();
        await checkout(newPhone());
        expect((await active()).shippingWithTax).toBe(tk(60));
        const order = await apply(code);
        expect(order.shippingWithTax).toBe(0);
        expect(order.subTotalWithTax).toBe(tk(333));
        expect(order.bdCoupon).toEqual({ code, discount: tk(60), freeDelivery: true });
        expect((await payAndPlace(shopClient)).totalWithTax).toBe(tk(333));
    });

    it('buy X: ৳100 off once the cart has 3 of the product', async () => {
        const { code } = await coupon({
            type: 'buyX',
            value: tk(100),
            buyQuantity: 3,
            productIds: [soapProduct[0]],
        });
        await cart([
            [soap[0]!, 2],
            [soap[1]!, 5],
        ]);
        expect(await apply(code)).toMatchObject({ reason: 'QUANTITY_NOT_REACHED', quantity: 3 });
        const order = await active();
        await shopClient.query(ADJUST, { lineId: order.lines[0].id, quantity: 3 });
        const applied = await apply(code);
        expect(applied.bdCoupon.discount).toBe(tk(100));
        // All of it on the product it is for.
        expect(applied.lines[0].proratedLinePriceWithTax).toBe(tk(233));
        expect(applied.lines[1].proratedLinePriceWithTax).toBe(tk(555));
    });
});

describe('promotion matrix: conditions', () => {
    it('minimum order: refused below it with the amount, applied at it, and dropped when the cart shrinks', async () => {
        const { code } = await coupon({ minimumOrder: tk(444) });
        await threeSoaps();
        expect(await apply(code)).toMatchObject({ reason: 'MINIMUM_NOT_REACHED', minimumOrder: tk(444) });
        const order = await active();
        await shopClient.query(ADJUST, { lineId: order.lines[0].id, quantity: 2 });
        const applied = await apply(code);
        expect(applied.bdCoupon.discount).toBe(tk(50));
        // The minimum is the items before discounts: ৳444 − ৳50 is still an order of ৳444.
        expect(applied.subTotalWithTax).toBe(tk(394));
        const smaller = (await shopClient.query(ADJUST, { lineId: order.lines[0].id, quantity: 1 }))
            .adjustOrderLine;
        expect(smaller.bdCoupon).toBeNull();
        expect(smaller.subTotalWithTax).toBe(tk(333));
    });

    it('specific products: only their lines are discounted, and the cart needs one', async () => {
        const { code } = await coupon({ type: 'percent', value: 50, productIds: [soapProduct[0]] });
        await cart([[soap[1]!, 1]]);
        expect(await apply(code)).toMatchObject({ reason: 'NOT_FOR_THESE_ITEMS' });
        await cart([
            [soap[0]!, 1],
            [soap[1]!, 1],
        ]);
        const order = await apply(code);
        // 50% of ৳111 is ৳55.50 → ৳56.
        expect(
            order.lines.map((l: { proratedLinePriceWithTax: number }) => l.proratedLinePriceWithTax),
        ).toEqual([tk(55), tk(111)]);
    });

    it('a category: the products in it', async () => {
        // Soap A goes in the category directly: the job that applies category filters isn't what's
        // tested (and, started by createCollection, it empties a category that has no filter).
        await db().query(
            'INSERT INTO "collection_product_variants_product_variant" ("collectionId", "productVariantId") VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [Number(collectionId.replace('T_', '')), Number(soap[0]!.replace('T_', ''))],
        );
        const { code } = await coupon({ type: 'fixed', value: tk(11), collectionIds: [collectionId] });
        await cart([[soap[2]!, 1]]);
        expect(await apply(code)).toMatchObject({ reason: 'NOT_FOR_THESE_ITEMS' });
        await cart([
            [soap[2]!, 1],
            [soap[0]!, 1],
        ]);
        const order = await apply(code);
        expect(
            order.lines.map((l: { proratedLinePriceWithTax: number }) => l.proratedLinePriceWithTax),
        ).toEqual([tk(111), tk(100)]);
    });

    it('first order only, by phone', async () => {
        const { code } = await coupon({ firstOrderOnly: true });
        const phone = newPhone();
        // Before the phone is known the coupon is taken; the phone decides.
        await threeSoaps();
        expect((await apply(code)).bdCoupon.discount).toBe(tk(50));
        await checkout(phone);
        expect((await active()).bdCoupon.discount).toBe(tk(50));
        await payAndPlace(shopClient);
        // The same phone again: typed in the form, it is refused at once…
        await threeSoaps();
        expect(await apply(code, phone)).toMatchObject({ reason: 'NOT_VALID', minimumOrder: null });
        // …and without it, the coupon goes as soon as the order has its customer.
        expect((await apply(code)).bdCoupon.discount).toBe(tk(50));
        await checkout(phone);
        const order = await active();
        expect(order.bdCoupon).toBeNull();
        expect(order.subTotalWithTax).toBe(tk(333));
    });

    it('a limit per customer counts by phone, and a cancelled order gives the use back', async () => {
        const { code, id } = await coupon({ perPhoneLimit: 1 });
        const phone = newPhone();
        await threeSoaps();
        await apply(code, phone);
        await checkout(phone);
        const placed = await payAndPlace(shopClient);
        expect(placed.totalWithTax).toBe(tk(283 + 60));
        await threeSoaps();
        expect(await apply(code, phone)).toMatchObject({ reason: 'NOT_VALID' });
        // Another phone still can.
        expect((await apply(code, newPhone())).bdCoupon.discount).toBe(tk(50));
        const listed = (await adminClient.query(LIST, { search: code })).bdCoupons.items[0];
        expect(listed).toMatchObject({ id, used: 1, perPhoneLimit: 1 });
        const { cancelBdOrder } = await adminClient.query(
            gql`
                mutation ($input: BdCancelOrderInput!) {
                    cancelBdOrder(input: $input) {
                        ... on Order {
                            state
                        }
                    }
                }
            `,
            { input: { orderId: placed.id, reason: 'customerCancelled' } },
        );
        expect(cancelBdOrder.state).toBe('Cancelled');
        await threeSoaps();
        expect((await apply(code, phone)).bdCoupon.discount).toBe(tk(50));
        expect((await adminClient.query(LIST, { search: code })).bdCoupons.items[0].used).toBe(0);
    });

    it('a limit in total', async () => {
        const { code } = await coupon({ totalLimit: 1 });
        await threeSoaps();
        await apply(code);
        await checkout(newPhone());
        await payAndPlace(shopClient);
        await threeSoaps();
        expect(await apply(code)).toMatchObject({ reason: 'NOT_VALID' });
        expect((await adminClient.query(LIST, { search: code })).bdCoupons.items[0]).toMatchObject({
            used: 1,
            totalLimit: 1,
            status: 'usedUp',
        });
    });

    it('dates are typed in Dhaka time and stored in UTC', async () => {
        const later = await coupon({ startsAtDhaka: '2031-01-01T00:00', endsAtDhaka: '2031-01-31T23:59' });
        const stored = await db().getRepository(Promotion).findOneByOrFail({ couponCode: later.code });
        expect(stored.startsAt?.toISOString()).toBe('2030-12-31T18:00:00.000Z');
        expect(stored.endsAt?.toISOString()).toBe('2031-01-31T17:59:00.000Z');
        expect(later).toMatchObject({ status: 'scheduled', startsAtDhaka: '2031-01-01T00:00' });
        const over = await coupon({ endsAtDhaka: '2020-01-01T00:00' });
        expect(over.status).toBe('expired');
        await threeSoaps();
        expect(await apply(later.code)).toMatchObject({ reason: 'NOT_VALID' });
        expect(await apply(over.code)).toMatchObject({ reason: 'NOT_VALID' });
        // A start or end schedules the storefront cache purge for that moment (phase 17).
        const scheduled = await db()
            .getRepository(CachePurgeRequest)
            .find({ where: { boundary: `promotion:${later.id.replace('T_', '')}` } });
        expect(scheduled.map(row => row.dueAt.toISOString()).sort()).toEqual([
            '2030-12-31T18:00:00.000Z',
            '2031-01-31T17:59:00.000Z',
        ]);
    });
});

describe('promotion matrix: stacking and priority', () => {
    const automatic: string[] = [];

    afterAll(async () => {
        for (const id of automatic) await setEnabled(id, false);
    });

    it('one coupon per order: a second code replaces the first', async () => {
        const first = await coupon({ value: tk(10) });
        const second = await coupon({ value: tk(20) });
        await threeSoaps();
        await apply(first.code);
        const order = await apply(second.code);
        expect(order.couponCodes).toEqual([second.code]);
        expect(order.subTotalWithTax).toBe(tk(313));
        // A refused code leaves the one on the cart alone.
        expect(await apply('NOSUCHCODE')).toMatchObject({ reason: 'NOT_VALID' });
        expect((await active()).couponCodes).toEqual([second.code]);
        const removed = (await shopClient.query(REMOVE)).removeBdCoupon;
        expect(removed).toMatchObject({ couponCodes: [], subTotalWithTax: tk(333), bdCoupon: null });
    });

    it('of the automatic promotions that take money off, only the largest applies', async () => {
        const small = await coupon({
            automatic: true,
            code: null,
            name: 'ছোট অফার',
            type: 'fixed',
            value: tk(20),
        });
        const large = await coupon({
            automatic: true,
            code: null,
            name: 'ঈদ অফার',
            type: 'percent',
            value: 10,
        });
        automatic.push(small.id, large.id);
        const order = await threeSoaps();
        // 10% of ৳111 is ৳11.10 → ৳11 a line: ৳33, more than ৳20.
        expect(order.discounts).toEqual([{ description: 'ঈদ অফার', amountWithTax: -tk(33) }]);
        expect(order.subTotalWithTax).toBe(tk(300));
        // On one soap the fixed ৳20 is larger than 10% (৳11): it wins there.
        const one = await cart([[soap[0]!, 1]]);
        expect(one.discounts).toEqual([{ description: 'ছোট অফার', amountWithTax: -tk(20) }]);
    });

    it('equal automatic promotions: the older one applies', async () => {
        const twin = await coupon({
            automatic: true,
            code: null,
            name: 'পরের অফার',
            type: 'fixed',
            value: tk(20),
        });
        automatic.push(twin.id);
        const one = await cart([[soap[0]!, 1]]);
        expect(one.discounts).toEqual([{ description: 'ছোট অফার', amountWithTax: -tk(20) }]);
    });

    it('a coupon comes on top of the automatic promotion, both from the original prices', async () => {
        const { code } = await coupon({ type: 'percent', value: 15 });
        await threeSoaps();
        const order = await apply(code);
        expect(order.discounts).toHaveLength(2);
        // ৳333 − ৳33 (automatic 10%) − ৳51 (15% of the original prices).
        expect(order.subTotalWithTax).toBe(tk(249));
        expect(order.bdCoupon.discount).toBe(tk(51));
    });

    it('together they never take a line below zero', async () => {
        const { code } = await coupon({ type: 'percent', value: 100 });
        await threeSoaps();
        const order = await apply(code);
        expect(order.subTotalWithTax).toBe(0);
        expect(
            order.lines.every((l: { proratedLinePriceWithTax: number }) => l.proratedLinePriceWithTax === 0),
        ).toBe(true);
    });

    it('automatic free delivery applies beside the others, from its minimum order', async () => {
        const free = await coupon({
            automatic: true,
            code: null,
            name: 'ফ্রি ডেলিভারি',
            type: 'freeDelivery',
            value: 0,
            minimumOrder: tk(300),
        });
        automatic.push(free.id);
        await threeSoaps();
        await checkout(newPhone());
        const order = await active();
        expect(order.shippingWithTax).toBe(0);
        expect(order.subTotalWithTax).toBe(tk(300));
        await cart([[soap[0]!, 1]]);
        await checkout(newPhone());
        expect((await active()).shippingWithTax).toBe(tk(60));
    });

    it('nothing of ours applies to a sales page order', async () => {
        const { code } = await coupon({});
        const order = await threeSoaps();
        await db().query(`UPDATE "order" SET "customFieldsSalespageoffer" = '1' WHERE "code" = $1`, [
            order.code,
        ]);
        expect(await apply(code)).toMatchObject({ reason: 'NOT_VALID' });
        const { adjustOrderLine } = await shopClient.query(ADJUST, {
            lineId: (await active()).lines[0].id,
            quantity: 2,
        });
        expect(adjustOrderLine.discounts).toEqual([]);
    });
});

describe('guessing codes', () => {
    it('gives one answer for every code that is not valid for this shopper', async () => {
        const off = await coupon({});
        await setEnabled(off.id, false);
        const over = await coupon({ endsAtDhaka: '2020-01-01T00:00' });
        const later = await coupon({ startsAtDhaka: '2031-01-01T00:00' });
        await threeSoaps();
        const answers = [];
        for (const code of ['NOSUCHCODE', off.code, over.code, later.code, 'x', "' OR 1=1 --"]) {
            answers.push(await apply(code));
        }
        for (const answer of answers) {
            expect(answer).toEqual({
                errorCode: 'BD_COUPON_ERROR',
                reason: 'NOT_VALID',
                message: 'This code can’t be used.',
                minimumOrder: null,
                quantity: null,
                retryAfterSeconds: null,
            });
        }
    });

    it('speaks Bangla', async () => {
        await threeSoaps();
        const { applyBdCoupon } = await shopClient.query(
            APPLY,
            { code: 'NOSUCHCODE' },
            { languageCode: 'bn' },
        );
        expect(applyBdCoupon.message).toBe('এই কোডটি ব্যবহার করা যাচ্ছে না।');
    });

    it("Vendure's own applyCouponCode goes through the same door, and says only 'invalid'", async () => {
        const small = await coupon({ minimumOrder: tk(5000) });
        const good = await coupon({});
        const VENDURE = gql`
            mutation ($code: String!) {
                applyCouponCode(couponCode: $code) {
                    __typename
                    ... on Order {
                        couponCodes
                        subTotalWithTax
                    }
                    ... on ErrorResult {
                        errorCode
                    }
                }
            }
        `;
        await threeSoaps();
        for (const code of ['NOSUCHCODE', small.code]) {
            const { applyCouponCode } = await shopClient.query(VENDURE, { code });
            expect(applyCouponCode).toEqual({
                __typename: 'CouponCodeInvalidError',
                errorCode: 'COUPON_CODE_INVALID_ERROR',
            });
        }
        const first = await coupon({});
        await apply(first.code);
        const { applyCouponCode } = await shopClient.query(VENDURE, { code: good.code.toLowerCase() });
        // Still one coupon per order.
        expect(applyCouponCode.couponCodes).toEqual([good.code]);
    });

    it('the Shop API lists no coupons', async () => {
        await expect(shopClient.query(gql('{ promotions { items { couponCode } } }'))).rejects.toThrow();
        await expect(shopClient.query(gql('{ bdCoupons { totalItems } }'))).rejects.toThrow();
    });

    it('limits tries per session, right or wrong', async () => {
        const { code } = await coupon({});
        await threeSoaps();
        for (let attempt = 0; attempt < 8; attempt++) {
            expect(await apply(`WRONG${attempt}`)).toMatchObject({ reason: 'NOT_VALID' });
        }
        const limited = await apply(code);
        expect(limited.reason).toBe('RATE_LIMITED');
        expect(limited.retryAfterSeconds).toBeGreaterThan(0);
        expect((await active()).couponCodes).toEqual([]);
        // Vendure's own mutation is behind the same limit.
        const { applyCouponCode } = await shopClient.query(
            gql`
                mutation ($code: String!) {
                    applyCouponCode(couponCode: $code) {
                        __typename
                    }
                }
            `,
            { code },
        );
        expect(applyCouponCode.__typename).toBe('CouponCodeInvalidError');
    });

    it('limits tries per phone, across sessions', async () => {
        const phone = newPhone();
        for (let attempt = 0; attempt < 5; attempt++) {
            await cart([[soap[0]!, 1]]);
            expect(await apply(`GUESS${attempt}`, phone)).toMatchObject({ reason: 'NOT_VALID' });
        }
        await cart([[soap[0]!, 1]]);
        expect(await apply('GUESS9', phone)).toMatchObject({ reason: 'RATE_LIMITED' });
        // Another phone in the same new session is not held back.
        expect(await apply('GUESS9', newPhone())).toMatchObject({ reason: 'NOT_VALID' });
    });
});

describe('coupons in the admin', () => {
    it('checks what is typed', async () => {
        const save = async (input: Record<string, unknown>) =>
            (
                await adminClient.query(SAVE, {
                    input: { automatic: false, type: 'fixed', value: tk(50), ...input },
                })
            ).saveBdCoupon.errors;
        const existing = await coupon({});
        expect(await save({ code: '' })).toEqual([{ path: 'code', code: 'required' }]);
        expect(await save({ code: 'a b' })).toEqual([{ path: 'code', code: 'invalid' }]);
        expect(await save({ code: existing.code.toLowerCase() })).toEqual([
            { path: 'code', code: 'duplicate' },
        ]);
        expect(await save({ automatic: true })).toEqual([{ path: 'name', code: 'required' }]);
        expect(await save({ code: newCode(), type: 'percent', value: 150 })).toEqual([
            { path: 'value', code: 'invalid' },
        ]);
        expect(await save({ code: newCode(), value: 5050 })).toEqual([{ path: 'value', code: 'invalid' }]);
        expect(await save({ code: newCode(), type: 'buyX', buyQuantity: 0 })).toEqual([
            { path: 'buyQuantity', code: 'invalid' },
        ]);
        expect(await save({ code: newCode(), productIds: ['T_99999'] })).toEqual([
            { path: 'productIds', code: 'notFound' },
        ]);
        expect(
            await save({
                code: newCode(),
                startsAtDhaka: '2031-02-01T00:00',
                endsAtDhaka: '2031-01-01T00:00',
            }),
        ).toEqual([{ path: 'endsAtDhaka', code: 'beforeStart' }]);
        expect(await save({ code: newCode(), endsAtDhaka: 'tomorrow' })).toEqual([
            { path: 'endsAtDhaka', code: 'invalid' },
        ]);
    });

    it('lists coupons and automatic promotions, edits, switches off and deletes', async () => {
        const made = await coupon({
            code: 'eid২০',
            type: 'percent',
            value: 20,
            minimumOrder: tk(500),
            productIds: [soapProduct[0]],
            collectionIds: [collectionId],
        });
        expect(made).toMatchObject({
            code: 'EID20',
            name: 'EID20',
            automatic: false,
            status: 'active',
            products: [{ id: soapProduct[0], name: 'Soap A' }],
            collections: [{ id: collectionId, name: 'Soaps' }],
        });
        const { saveBdCoupon } = await adminClient.query(SAVE, {
            input: {
                id: made.id,
                automatic: false,
                code: 'EID25',
                type: 'percent',
                value: 25,
                totalLimit: 10,
            },
        });
        expect(saveBdCoupon.coupon).toMatchObject({
            id: made.id,
            code: 'EID25',
            value: 25,
            totalLimit: 10,
            productIds: [],
        });
        const coupons = (await adminClient.query(LIST, { kind: 'coupon', search: 'eid' })).bdCoupons;
        expect(coupons.items.map((c: { code: string }) => c.code)).toEqual(['EID25']);
        const automatic = (await adminClient.query(LIST, { kind: 'automatic' })).bdCoupons.items;
        expect(automatic.length).toBeGreaterThan(0);
        expect(automatic.every((c: { automatic: boolean }) => c.automatic)).toBe(true);
        // The sales page offer is another plugin's own promotion: not listed here.
        expect(automatic.some((c: { name: string }) => c.name === 'Sales page offer')).toBe(false);
        expect((await setEnabled(made.id, false)).setBdCouponEnabled).toMatchObject({
            enabled: false,
            status: 'off',
        });
        await threeSoaps();
        expect(await apply('EID25')).toMatchObject({ reason: 'NOT_VALID' });
        const { deleteBdCoupon } = await adminClient.query(
            gql`
                mutation ($id: ID!) {
                    deleteBdCoupon(id: $id)
                }
            `,
            { id: made.id },
        );
        expect(deleteBdCoupon).toBe(true);
        expect((await adminClient.query(LIST, { search: 'EID25' })).bdCoupons.totalItems).toBe(0);
    });

    it('a WooCommerce coupon whose rules could not be copied is listed for review, then saved as a coupon', async () => {
        const source = await db()
            .getRepository(WooSource)
            .save(new WooSource({ channelId: 1, url: 'https://old.example.com', settings: {} }));
        const extra = await db()
            .getRepository(WooExtra)
            .save(
                new WooExtra({
                    sourceId: Number(source.id),
                    kind: 'coupons',
                    sourceKey: '77',
                    data: {
                        id: 77,
                        code: 'oldshop15',
                        discount_type: 'percent',
                        amount: '15',
                        minimum_amount: '500.00',
                        usage_limit: 10,
                        usage_count: 4,
                        usage_limit_per_user: 1,
                        date_expires_gmt: '2031-06-30T17:59:00',
                        email_restrictions: ['a@example.com'],
                        individual_use: true,
                        product_ids: [],
                    },
                }),
            );
        const waiting = (await adminClient.query(LIST, { search: 'oldshop' })).bdCoupons.items;
        expect(waiting).toHaveLength(1);
        expect(waiting[0]).toMatchObject({
            id: null,
            code: 'OLDSHOP15',
            status: 'needsReview',
            type: 'percent',
            value: 15,
            minimumOrder: tk(500),
            totalLimit: 6,
            perPhoneLimit: 1,
            endsAtDhaka: '2031-06-30T23:59',
            reviewNotes: ['email_restrictions', 'individual_use'],
        });
        const wooId = waiting[0].wooId;
        const { bdWooCoupon } = await adminClient.query(
            gql`query ($wooId: ID!) { bdWooCoupon(wooId: $wooId) { ${COUPON} } }`,
            { wooId },
        );
        expect(bdWooCoupon.code).toBe('OLDSHOP15');
        const { saveBdCoupon } = await adminClient.query(SAVE, {
            input: {
                wooId,
                automatic: false,
                code: 'OLDSHOP15',
                type: 'percent',
                value: 15,
                minimumOrder: tk(500),
            },
        });
        expect(saveBdCoupon.errors).toEqual([]);
        const after = (await adminClient.query(LIST, { search: 'oldshop' })).bdCoupons.items;
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({ id: saveBdCoupon.coupon.id, status: 'active', wooId: null });
        const mapping = await db()
            .getRepository(WooMapping)
            .findOneByOrFail({ sourceId: Number(source.id), kind: 'coupons', sourceKey: '77' });
        expect(mapping.metadata).toMatchObject({ reviewed: true });
        expect(Number(extra.id)).toBeGreaterThan(0);
    });

    it("coupons imported with Vendure's own conditions are rewritten with ours by the store default", async () => {
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const old = await server.app.get(PromotionService).createPromotion(ctx, {
            enabled: true,
            couponCode: 'legacy10',
            usageLimit: 7,
            perCustomerUsageLimit: 2,
            conditions: [
                {
                    code: 'minimum_order_amount',
                    arguments: [
                        { name: 'amount', value: '30000' },
                        { name: 'taxInclusive', value: 'true' },
                    ],
                },
            ],
            actions: [{ code: 'order_percentage_discount', arguments: [{ name: 'discount', value: '10' }] }],
            translations: [{ languageCode: 'en' as never, name: 'legacy10', description: '' }],
        });
        const listed = (await adminClient.query(LIST, { search: 'legacy10' })).bdCoupons.items[0];
        expect(listed).toMatchObject({
            type: 'percent',
            value: 10,
            minimumOrder: tk(300),
            totalLimit: 7,
            editable: true,
        });
        const notes = await convertCouponsStep.run({
            ctx,
            injector: new Injector(server.app.get(ModuleRef)),
            options: {} as never,
            force: false,
        });
        expect(notes).toHaveLength(1);
        const converted = await db()
            .getRepository(Promotion)
            .findOneByOrFail({ id: (old as Promotion).id });
        expect(converted).toMatchObject({ usageLimit: null, perCustomerUsageLimit: null });
        expect(readRules(converted)).toMatchObject({
            type: 'percent',
            value: 10,
            minimumOrder: tk(300),
            totalLimit: 7,
            perPhoneLimit: 2,
        });
        // 10% of three ৳111 lines in whole taka now: ৳11 a line (Vendure's own gave ৳33.30).
        await threeSoaps();
        expect((await apply('LEGACY10')).bdCoupon.discount).toBe(tk(33));
    });
});

describe('coupons in manual orders and order edits', () => {
    it('a manual order takes a coupon, checked by the customer’s phone', async () => {
        const { code } = await coupon({ value: tk(100), perPhoneLimit: 1, minimumOrder: tk(2000) });
        const phone = newPhone();
        const input = manual({ customer: { name: 'রহিমা খাতুন', phone }, couponCode: code.toLowerCase() });
        const { bdManualOrderQuote } = await adminClient.query(QUOTE, { input });
        expect(bdManualOrderQuote).toMatchObject({
            itemsTotal: tk(2500),
            couponCode: code,
            promotions: [{ name: code, amount: -tk(100) }],
            total: tk(2460),
            codDue: tk(2460),
        });
        const placed = (await adminClient.query(CREATE, { input })).createBdManualOrder;
        expect(placed).toMatchObject({
            totalWithTax: tk(2460),
            couponCodes: [code],
            bdCoupon: { code, discount: tk(100) },
            bd: { codDue: tk(2460) },
        });
        // The same phone again: refused, with the reason for staff.
        const again = (await adminClient.query(CREATE, { input })).createBdManualOrder;
        expect(again.reason).toBe('COUPON_NOT_VALID');
        expect(again.details[0]).toContain('this customer has used the coupon');
        expect((await createManual({ couponCode: 'NOSUCHCODE' })).reason).toBe('COUPON_NOT_VALID');
        const few = await createManual({ couponCode: code, lines: [{ variantId: PANJABI, quantity: 1 }] });
        expect(few).toMatchObject({ reason: 'COUPON_NOT_VALID' });
        expect(few.details[0]).toContain('below the coupon’s minimum');
    });

    const EDIT_QUOTE = gql`
        query ($input: BdEditOrderInput!) {
            bdOrderEditQuote(input: $input) {
                ... on BdOrderEditQuote {
                    previousTotal
                    total
                    couponsRemoved
                }
                ... on BdManualOrderError {
                    reason
                }
            }
        }
    `;
    const EDIT = gql`mutation ($input: BdEditOrderInput!) { editBdOrder(input: $input) { ${MANUAL} ... on Order { lines { id quantity } payments { method amount state } } } }`;
    const LINES = gql`
        query ($id: ID!) {
            order(id: $id) {
                lines {
                    id
                    quantity
                }
                history(options: { take: 50 }) {
                    items {
                        type
                        data
                    }
                }
            }
        }
    `;

    it('an edit that keeps the order above the minimum keeps the coupon', async () => {
        const { code } = await coupon({ type: 'percent', value: 10, minimumOrder: tk(2000) });
        const placed = await createManual({ couponCode: code });
        expect(placed.totalWithTax).toBe(tk(2250 + 60));
        const { order } = await adminClient.query(LINES, { id: placed.id });
        const input = { orderId: placed.id, lines: [{ orderLineId: order.lines[0].id, quantity: 3 }] };
        expect((await adminClient.query(EDIT_QUOTE, { input })).bdOrderEditQuote).toEqual({
            previousTotal: tk(2310),
            total: tk(3375 + 60),
            couponsRemoved: [],
        });
        // The quote saved nothing.
        expect((await adminClient.query(LINES, { id: placed.id })).order.lines[0].quantity).toBe(2);
        const edited = (await adminClient.query(EDIT, { input })).editBdOrder;
        expect(edited).toMatchObject({
            totalWithTax: tk(3435),
            couponCodes: [code],
            bd: { codDue: tk(3435) },
        });
    });

    it('an edit that takes the order below the minimum shows it first, then removes the coupon with a note', async () => {
        const { code } = await coupon({ value: tk(100), minimumOrder: tk(2000) });
        const placed = await createManual({ couponCode: code });
        expect(placed.totalWithTax).toBe(tk(2460));
        const { order } = await adminClient.query(LINES, { id: placed.id });
        const input = { orderId: placed.id, lines: [{ orderLineId: order.lines[0].id, quantity: 1 }] };
        expect((await adminClient.query(EDIT_QUOTE, { input })).bdOrderEditQuote).toEqual({
            previousTotal: tk(2460),
            total: tk(1310),
            couponsRemoved: [code],
        });
        const edited = (await adminClient.query(EDIT, { input })).editBdOrder;
        expect(edited).toMatchObject({
            totalWithTax: tk(1310),
            couponCodes: [],
            bdCoupon: null,
            bd: { codDue: tk(1310) },
        });
        const history = (await adminClient.query(LINES, { id: placed.id })).order.history.items;
        expect(history).toContainEqual({
            type: 'ORDER_COUPON_REMOVED',
            data: { couponCode: code, reason: 'no-longer-qualifies' },
        });
        const edit = history.find((entry: { type: string }) => entry.type === 'BD_ORDER_EDIT');
        expect(edit.data.couponsRemoved).toEqual([code]);
        // The use is given back: the coupon is no longer on a placed order.
        expect((await adminClient.query(LIST, { search: code })).bdCoupons.items[0].used).toBe(0);
    });
});

describe('customer tags and order tags', () => {
    const TAG_CUSTOMER = gql`
        mutation ($customerId: ID!, $tags: [String!]!) {
            setBdCustomerTags(customerId: $customerId, tags: $tags) {
                id
                customFields {
                    tags
                }
            }
        }
    `;
    const TAG_ORDER = gql`
        mutation ($orderId: ID!, $tags: [String!]!) {
            setBdOrderTags(orderId: $orderId, tags: $tags) {
                id
                customFields {
                    tags
                }
            }
        }
    `;
    const ORDERS = gql`
        query ($tag: String, $customerTag: String) {
            bdOrders(tag: $tag, customerTag: $customerTag, take: 100) {
                totalItems
                items {
                    id
                    customFields {
                        tags
                    }
                    customer {
                        customFields {
                            tags
                        }
                    }
                }
            }
            bdOrderCounts(tag: $tag, customerTag: $customerTag) {
                status
                count
            }
        }
    `;
    const CUSTOMERS = gql`
        query ($tag: String, $search: String) {
            bdCustomers(tag: $tag, search: $search, take: 100) {
                totalItems
                items {
                    id
                    customFields {
                        tags
                    }
                }
            }
        }
    `;

    it('tags a customer, shows the tags on their orders and filters both lists', async () => {
        const phone = newPhone();
        const first = await createManual({ customer: { name: 'ভিআইপি কাস্টমার', phone } });
        await createManual({ customer: { name: 'ভিআইপি কাস্টমার', phone } });
        const other = await createManual();
        const found = (await adminClient.query(CUSTOMERS, { search: phone })).bdCustomers.items[0];
        const { setBdCustomerTags } = await adminClient.query(TAG_CUSTOMER, {
            customerId: found.id,
            tags: [' VIP ', 'vip', 'পাইকারি', ''],
        });
        expect(setBdCustomerTags.customFields.tags).toEqual(['vip', 'পাইকারি']);
        for (const tag of ['vip', 'পাইকারি']) {
            const customers = (await adminClient.query(CUSTOMERS, { tag })).bdCustomers;
            expect(customers.items.map((c: { id: string }) => c.id)).toEqual([found.id]);
            const orders = await adminClient.query(ORDERS, { customerTag: tag });
            expect(orders.bdOrders.totalItems).toBe(2);
            expect(orders.bdOrders.items[0].customer.customFields.tags).toEqual(['vip', 'পাইকারি']);
            expect(
                orders.bdOrderCounts.reduce((sum: number, row: { count: number }) => sum + row.count, 0),
            ).toBe(2);
        }
        // "vi" is not the tag "vip": tags match whole.
        expect((await adminClient.query(CUSTOMERS, { tag: 'vi' })).bdCustomers.totalItems).toBe(0);
        expect((await adminClient.query(ORDERS, { customerTag: 'fraud' })).bdOrders.totalItems).toBe(0);

        const { setBdOrderTags } = await adminClient.query(TAG_ORDER, {
            orderId: first.id,
            tags: ['উপহার', 'Urgent'],
        });
        expect(setBdOrderTags.customFields.tags).toEqual(['উপহার', 'Urgent']);
        await adminClient.query(TAG_ORDER, { orderId: other.id, tags: ['Urgent'] });
        expect((await adminClient.query(ORDERS, { tag: 'Urgent' })).bdOrders.totalItems).toBe(2);
        const gifts = (await adminClient.query(ORDERS, { tag: 'উপহার' })).bdOrders;
        expect(gifts.items.map((o: { id: string }) => o.id)).toEqual([first.id]);
        expect(
            (await adminClient.query(ORDERS, { tag: 'Urgent', customerTag: 'vip' })).bdOrders.totalItems,
        ).toBe(1);
        const { bdTags } = await adminClient.query(gql`
            {
                bdTags {
                    customer
                    order
                }
            }
        `);
        expect(bdTags.customer).toEqual(expect.arrayContaining(['vip', 'পাইকারি']));
        expect(bdTags.order).toEqual(expect.arrayContaining(['Urgent', 'উপহার']));
        // Removing them all.
        await adminClient.query(TAG_ORDER, { orderId: other.id, tags: [] });
        expect((await adminClient.query(ORDERS, { tag: 'Urgent' })).bdOrders.totalItems).toBe(1);
    });

    it('refuses a tag that is too long, and never shows tags to shoppers', async () => {
        const placed = await createManual();
        await expect(
            adminClient.query(TAG_ORDER, { orderId: placed.id, tags: ['x'.repeat(31)] }),
        ).rejects.toThrow(/30 characters/);
        await expect(shopClient.query(gql('{ activeOrder { customFields { tags } } }'))).rejects.toThrow();
        await expect(shopClient.query(gql('{ activeCustomer { customFields { tags } } }'))).rejects.toThrow();
    });
});

describe('draft orders and duplicating an order', () => {
    const DRAFT = `
        id itemCount subTotal updatedAt expiresAt rest
        prefill { name phone alternatePhone districtId thanaId area streetLine1 landmark lines { variantId name quantity unitPrice } }
    `;
    const SAVE_DRAFT = gql`
        mutation ($input: BdManualOrderInput!, $draftId: ID) {
            saveBdManualDraft(input: $input, draftId: $draftId) {
                ... on BdManualDraft { ${DRAFT} }
                ... on BdManualOrderError { reason }
            }
        }
    `;
    const DRAFTS = gql`{ bdManualDrafts { totalItems items { ${DRAFT} } } }`;
    const ALL_ORDERS = gql`
        {
            bdOrders(take: 1) {
                totalItems
            }
        }
    `;

    it('saves an unfinished phone order, lists it, changes it and places it', async () => {
        const before = (await adminClient.query(ALL_ORDERS)).bdOrders.totalItems;
        const phone = newPhone();
        // No address yet: a draft is not checked.
        const unfinished = {
            customer: { name: 'করিম', phone },
            address: { districtId: '', thanaId: '', streetLine1: '' },
            lines: [{ variantId: PANJABI, quantity: 2 }],
            payment: { type: 'cod' },
            source: 'phone',
            note: 'কাল আবার ফোন করবেন',
        };
        const saved = (await adminClient.query(SAVE_DRAFT, { input: unfinished })).saveBdManualDraft;
        expect(saved).toMatchObject({
            itemCount: 2,
            subTotal: tk(2500),
            prefill: {
                name: 'করিম',
                phone,
                districtId: null,
                lines: [{ variantId: PANJABI, name: 'Cotton Panjabi', quantity: 2, unitPrice: null }],
            },
            rest: { source: 'phone', note: 'কাল আবার ফোন করবেন', payment: { type: 'cod' } },
        });
        expect(new Date(saved.expiresAt).getTime() - new Date(saved.updatedAt).getTime()).toBe(
            7 * 86_400_000,
        );
        let drafts = (await adminClient.query(DRAFTS)).bdManualDrafts;
        expect(drafts.items.map((d: { id: string }) => d.id)).toContain(saved.id);
        // A draft is not an order yet.
        expect((await adminClient.query(ALL_ORDERS)).bdOrders.totalItems).toBe(before);

        const finished = {
            ...unfinished,
            address: { districtId: DHAKA, thanaId: MIRPUR, streetLine1: 'বাসা ৩, রোড ১, মিরপুর ২' },
            lines: [{ variantId: PANJABI, quantity: 3 }],
        };
        const changed = (await adminClient.query(SAVE_DRAFT, { input: finished, draftId: saved.id }))
            .saveBdManualDraft;
        expect(changed).toMatchObject({ itemCount: 3, prefill: { districtId: DHAKA, thanaId: MIRPUR } });
        drafts = (await adminClient.query(DRAFTS)).bdManualDrafts;
        expect(
            drafts.items.filter((d: { prefill: { phone: string } }) => d.prefill.phone === phone),
        ).toHaveLength(1);
        expect(
            (await adminClient.query(SAVE_DRAFT, { input: finished, draftId: saved.id })).saveBdManualDraft
                .reason,
        ).toBe('DRAFT_NOT_FOUND');

        const placed = (await adminClient.query(CREATE, { input: { ...finished, draftId: changed.id } }))
            .createBdManualOrder;
        expect(placed).toMatchObject({ state: 'PaymentAuthorized', totalWithTax: tk(3750 + 60) });
        drafts = (await adminClient.query(DRAFTS)).bdManualDrafts;
        expect(drafts.items.some((d: { id: string }) => d.id === changed.id)).toBe(false);
        expect((await adminClient.query(ALL_ORDERS)).bdOrders.totalItems).toBe(before + 1);
    });

    it('refuses an empty draft, and deletes one', async () => {
        const empty = {
            customer: { name: '', phone: '' },
            address: { districtId: '', thanaId: '', streetLine1: '' },
            lines: [],
            payment: { type: 'cod' },
            source: 'phone',
        };
        expect((await adminClient.query(SAVE_DRAFT, { input: empty })).saveBdManualDraft.reason).toBe(
            'NO_ITEMS',
        );
        const saved = (
            await adminClient.query(SAVE_DRAFT, {
                input: { ...empty, customer: { name: 'শুধু নাম', phone: '' } },
            })
        ).saveBdManualDraft;
        expect(saved.itemCount).toBe(0);
        const remove = gql`
            mutation ($id: ID!) {
                deleteBdManualDraft(id: $id)
            }
        `;
        expect((await adminClient.query(remove, { id: saved.id })).deleteBdManualDraft).toBe(true);
        expect((await adminClient.query(remove, { id: saved.id })).deleteBdManualDraft).toBe(false);
        // A placed order is never a draft to delete.
        const placed = await createManual();
        expect((await adminClient.query(remove, { id: placed.id })).deleteBdManualDraft).toBe(false);
    });

    it('duplicates an order: the same customer, address and items for a new phone order', async () => {
        const phone = newPhone();
        const placed = await createManual({
            customer: { name: 'সালমা বেগম', phone },
            address: {
                districtId: DHAKA,
                thanaId: MIRPUR,
                streetLine1: 'বাসা ৯, রোড ৪',
                landmark: 'মসজিদের পাশে',
            },
            lines: [
                { variantId: PANJABI, quantity: 2, unitPrice: tk(1000) },
                { variantId: soap[0], quantity: 3 },
            ],
        });
        const DUPLICATE = gql`
            query ($orderId: ID!) {
                bdOrderDuplicate(orderId: $orderId) {
                    name
                    phone
                    districtId
                    thanaId
                    streetLine1
                    landmark
                    lines {
                        variantId
                        name
                        quantity
                        unitPrice
                    }
                }
            }
        `;
        const { bdOrderDuplicate } = await adminClient.query(DUPLICATE, { orderId: placed.id });
        expect(bdOrderDuplicate).toEqual({
            name: 'সালমা বেগম',
            phone: `+88${phone}`,
            districtId: DHAKA,
            thanaId: MIRPUR,
            streetLine1: 'বাসা ৯, রোড ৪',
            landmark: 'মসজিদের পাশে',
            // Today's prices: the staff price of the old order is not carried over.
            lines: [
                { variantId: PANJABI, name: 'Cotton Panjabi', quantity: 2, unitPrice: null },
                { variantId: soap[0], name: 'Soap A', quantity: 3, unitPrice: null },
            ],
        });
        expect((await adminClient.query(DUPLICATE, { orderId: 'T_999999' })).bdOrderDuplicate).toBeNull();
        // The prefill makes a new order like any other.
        const again = await createManual({
            customer: { name: bdOrderDuplicate.name, phone: bdOrderDuplicate.phone },
            lines: bdOrderDuplicate.lines.map((l: { variantId: string; quantity: number }) => ({
                variantId: l.variantId,
                quantity: l.quantity,
            })),
        });
        expect(again.totalWithTax).toBe(tk(2500 + 333 + 60));
        expect(again.id).not.toBe(placed.id);
    });

    it('needs the permission to create manual orders', async () => {
        const packer = new SimpleGraphQLClient(config, adminUrl);
        const { roles } = await adminClient.query(gql`
            {
                roles(options: { filter: { code: { eq: "packer" } } }) {
                    items {
                        id
                    }
                }
            }
        `);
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
                    firstName: 'Packer',
                    lastName: 'Staff',
                    emailAddress: 'packer-coupons@example.com',
                    password: 'staff-password-123',
                    roleIds: [roles.items[0].id],
                },
            },
        );
        await packer.asUserWithCredentials('packer-coupons@example.com', 'staff-password-123');
        await expect(packer.query(DRAFTS)).rejects.toThrow(/not currently authorized|FORBIDDEN/i);
        await expect(packer.query(LIST, {})).rejects.toThrow(/not currently authorized|FORBIDDEN/i);
    });
});
