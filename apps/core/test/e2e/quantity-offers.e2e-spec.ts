import { takaToMinor } from '@ecommbd/shared';
import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CachePurgeRequest } from '../../src/plugins/cache-purge/entities';
import { chooseDelivery, DHAKA, MIRPUR, payAndPlace, SET_ADDRESS, SET_CUSTOMER } from '../support/checkout';
import { createStaff, forbidden, roleIds, staffApi } from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * Quantity offers on the product page (roadmap phase 26, part B): the pricing matrix (pack prices
 * and percentages, quantities between and above the options, variations, whole taka), who an offer
 * is for (one product, categories, every product), dates, how it sits beside a coupon and an
 * automatic promotion, an order placed at the offer price, a manual order, and who may manage
 * offers. The pure maths is in packages/shared (quantity-offers.spec.ts).
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3146;
const config = createTestConfig(PORT);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const tk = takaToMinor;
const PANJABI = 'T_1'; // ৳1,250, product T_1
const SAREE = 'T_2'; // ৳4,500, product T_2
const db = () => server.app.get(TransactionalConnection).rawConnection;

/** A product with two variations at ৳111 and ৳150, and a plain soap at ৳111, made in beforeAll. */
let shirt: { productId: string; small: string; large: string };
let soap: { productId: string; variantId: string };
let collectionId: string;

const OFFER = `
    id name scope priceType productIds collectionIds targets { id name }
    options { quantity value labelBn labelEn isDefault }
    enabled startsAtDhaka endsAtDhaka status
`;
const SAVE = gql`
    mutation ($input: BdQuantityOfferInput!) {
        saveBdQuantityOffer(input: $input) { offer { ${OFFER} } errors { path code } }
    }
`;
const LIST = gql`{ bdQuantityOffers { ${OFFER} } }`;
const ENABLE = gql`
    mutation ($id: ID!, $enabled: Boolean!) {
        setBdQuantityOfferEnabled(id: $id, enabled: $enabled) {
            id
            enabled
            status
        }
    }
`;
const PRODUCT_OFFER = gql`
    query ($id: ID!) {
        product(id: $id) {
            bdQuantityOffer {
                priceType
                options {
                    quantity
                    value
                    label
                    isDefault
                }
            }
        }
    }
`;
const CART = `
    id totalWithTax subTotalWithTax
    discounts { description amountWithTax }
    lines { quantity linePriceWithTax proratedLinePriceWithTax productVariant { id } }
`;
const ADD = gql`
    mutation ($variantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $variantId, quantity: $quantity) {
            ... on Order { ${CART} }
            ... on ErrorResult { errorCode message }
        }
    }
`;
const SAVE_COUPON = gql`
    mutation ($input: BdCouponInput!) {
        saveBdCoupon(input: $input) {
            coupon {
                id
                code
            }
            errors {
                path
                code
            }
        }
    }
`;
const APPLY = gql`
    mutation ($code: String!) {
        applyBdCoupon(code: $code) {
            ... on Order { ${CART} }
            ... on BdCouponError { reason }
        }
    }
`;

interface Offer {
    id: string;
    name: string;
    status: string;
    enabled: boolean;
    options: Array<{ quantity: number; value: number; isDefault: boolean; labelBn: string; labelEn: string }>;
    targets: Array<{ id: string; name: string }>;
}

const packs = (list: Array<[quantity: number, taka: number]>) =>
    list.map(([quantity, taka]) => ({ quantity, value: tk(taka) }));
const percents = (list: Array<[quantity: number, percent: number]>) =>
    list.map(([quantity, value]) => ({ quantity, value }));

const made: string[] = [];
async function offer(input: Record<string, unknown>): Promise<Offer> {
    const { saveBdQuantityOffer } = await adminClient.query(SAVE, {
        input: { name: 'বেশি কিনুন, কম দামে', scope: 'product', priceType: 'total', ...input },
    });
    expect(saveBdQuantityOffer.errors).toEqual([]);
    made.push(saveBdQuantityOffer.offer.id);
    return saveBdQuantityOffer.offer;
}
const errorsOf = async (input: Record<string, unknown>) =>
    (
        await adminClient.query(SAVE, {
            input: { name: 'Offer', scope: 'product', priceType: 'total', ...input },
        })
    ).saveBdQuantityOffer.errors as Array<{ path: string; code: string }>;
const setEnabled = (id: string, enabled: boolean) => adminClient.query(ENABLE, { id, enabled });
/** Every offer made so far is switched off, so each test starts from none. */
async function clearOffers() {
    for (const id of made.splice(0)) await setEnabled(id, false);
}

/** A new shopper with these items in the cart. */
async function cart(lines: Array<[string, number]>) {
    await shopClient.asAnonymousUser();
    let order;
    for (const [variantId, quantity] of lines) {
        order = (await shopClient.query(ADD, { variantId, quantity })).addItemToOrder;
    }
    return order as {
        subTotalWithTax: number;
        totalWithTax: number;
        discounts: Array<{ description: string; amountWithTax: number }>;
        lines: Array<{ quantity: number; linePriceWithTax: number; proratedLinePriceWithTax: number }>;
    };
}
const subtotal = async (lines: Array<[string, number]>) => (await cart(lines)).subTotalWithTax;
const shopOffer = async (productId: string) =>
    (await shopClient.query(PRODUCT_OFFER, { id: productId })).product.bdQuantityOffer;

let phoneSuffix = 7000;
const newPhone = () => `01719${String(++phoneSuffix).padStart(6, '0')}`;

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
    const taxCategoryId = taxCategories.items[0].id;
    const product = async (name: string, slug: string) =>
        (
            await adminClient.query(
                gql`
                    mutation ($input: CreateProductInput!) {
                        createProduct(input: $input) {
                            id
                        }
                    }
                `,
                { input: { translations: [{ languageCode: 'en', name, slug, description: '' }] } },
            )
        ).createProduct.id as string;
    const variants = async (input: unknown[]) =>
        (
            await adminClient.query(
                gql`
                    mutation ($input: [CreateProductVariantInput!]!) {
                        createProductVariants(input: $input) {
                            id
                        }
                    }
                `,
                { input },
            )
        ).createProductVariants.map((variant: { id: string }) => variant.id) as string[];

    const soapId = await product('Soap', 'soap');
    const [soapVariant] = await variants([
        {
            productId: soapId,
            sku: 'SOAP-1',
            price: tk(111),
            taxCategoryId,
            stockOnHand: 1000,
            translations: [{ languageCode: 'en', name: 'Soap' }],
        },
    ]);
    soap = { productId: soapId, variantId: soapVariant! };

    const shirtId = await product('Shirt', 'shirt');
    const { createProductOptionGroup } = await adminClient.query(
        gql`
            mutation ($input: CreateProductOptionGroupInput!) {
                createProductOptionGroup(input: $input) {
                    id
                    options {
                        id
                    }
                }
            }
        `,
        {
            input: {
                code: 'shirt-size',
                translations: [{ languageCode: 'en', name: 'Size' }],
                options: [
                    { code: 'small', translations: [{ languageCode: 'en', name: 'Small' }] },
                    { code: 'large', translations: [{ languageCode: 'en', name: 'Large' }] },
                ],
            },
        },
    );
    await adminClient.query(
        gql`
            mutation ($productId: ID!, $optionGroupId: ID!) {
                addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) {
                    id
                }
            }
        `,
        { productId: shirtId, optionGroupId: createProductOptionGroup.id },
    );
    const [small, large] = await variants(
        (
            [
                ['SHIRT-S', 111, 0],
                ['SHIRT-L', 150, 1],
            ] as const
        ).map(([sku, price, option]) => ({
            productId: shirtId,
            sku,
            price: tk(price),
            taxCategoryId,
            stockOnHand: 1000,
            optionIds: [createProductOptionGroup.options[option].id],
            translations: [{ languageCode: 'en', name: `Shirt ${sku}` }],
        })),
    );
    shirt = { productId: shirtId, small: small!, large: large! };

    // A category holding the soap (a collection with no filters holds nothing by itself).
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

describe('saving an offer', () => {
    it('refuses what makes no sense, by field', async () => {
        const options = packs([[2, 2300]]);
        expect(await errorsOf({ name: ' ', productIds: [PANJABI], options })).toEqual([
            { path: 'name', code: 'required' },
        ]);
        expect(await errorsOf({ productIds: [], options })).toEqual([
            { path: 'productIds', code: 'chooseProduct' },
        ]);
        expect(await errorsOf({ productIds: ['T_99999'], options })).toEqual([
            { path: 'productIds', code: 'notFound' },
        ]);
        // A pack price needs one product: a price can't fit every product of a category.
        expect(await errorsOf({ scope: 'all', options })).toEqual([
            { path: 'priceType', code: 'totalNeedsProduct' },
        ]);
        expect(
            await errorsOf({ scope: 'categories', priceType: 'percent', options: percents([[2, 5]]) }),
        ).toEqual([{ path: 'collectionIds', code: 'chooseCategory' }]);
        expect(await errorsOf({ productIds: [PANJABI], options: [] })).toEqual([
            { path: 'options', code: 'required' },
        ]);
        expect(
            await errorsOf({
                productIds: [PANJABI],
                options: [...packs([[2, 2300]]), ...packs([[2, 2200]]), { quantity: 0, value: tk(10) }],
            }),
        ).toEqual([
            { path: 'options.1.quantity', code: 'duplicate' },
            { path: 'options.2.quantity', code: 'invalid' },
        ]);
        // Whole taka only, and a percentage below 100.
        expect(await errorsOf({ productIds: [PANJABI], options: [{ quantity: 2, value: 230050 }] })).toEqual([
            { path: 'options.0.value', code: 'invalid' },
        ]);
        expect(await errorsOf({ scope: 'all', priceType: 'percent', options: percents([[2, 100]]) })).toEqual(
            [{ path: 'options.0.value', code: 'invalid' }],
        );
        expect(
            await errorsOf({
                productIds: [PANJABI],
                options,
                startsAtDhaka: '2030-01-02T00:00',
                endsAtDhaka: '2030-01-01T00:00',
            }),
        ).toEqual([{ path: 'endsAtDhaka', code: 'beforeStart' }]);
        expect((await adminClient.query(LIST)).bdQuantityOffers).toEqual([]);
    });

    it('keeps the options in order with one default, and lists the offer with its product', async () => {
        const saved = await offer({
            productIds: [PANJABI],
            options: [
                { quantity: 4, value: tk(4400), labelBn: 'সেরা দাম', labelEn: 'Best value' },
                { quantity: 1, value: tk(1250) },
                { quantity: 2, value: tk(2300), isDefault: true, labelBn: 'জনপ্রিয়' },
            ],
        });
        expect(saved.status).toBe('active');
        expect(saved.options).toEqual([
            { quantity: 1, value: tk(1250), labelBn: '', labelEn: '', isDefault: false },
            { quantity: 2, value: tk(2300), labelBn: 'জনপ্রিয়', labelEn: '', isDefault: true },
            { quantity: 4, value: tk(4400), labelBn: 'সেরা দাম', labelEn: 'Best value', isDefault: false },
        ]);
        expect(saved.targets).toEqual([{ id: PANJABI, name: 'Cotton Panjabi' }]);
        const { bdQuantityOffers } = await adminClient.query(LIST);
        expect(bdQuantityOffers.map((row: Offer) => row.id)).toEqual([saved.id]);
        // Coupons and automatic promotions keep their own screen: the offer isn't listed there.
        const { bdCoupons } = await adminClient.query(gql`
            {
                bdCoupons(take: 100) {
                    totalItems
                }
            }
        `);
        expect(bdCoupons.totalItems).toBe(0);
        // Editing keeps the same offer.
        const { saveBdQuantityOffer } = await adminClient.query(SAVE, {
            input: {
                id: saved.id,
                name: 'Eid offer',
                scope: 'product',
                priceType: 'total',
                productIds: [PANJABI],
                options: packs([[2, 2300]]),
            },
        });
        expect(saveBdQuantityOffer.offer).toMatchObject({ id: saved.id, name: 'Eid offer' });
        expect(saveBdQuantityOffer.offer.options).toHaveLength(1);
        await clearOffers();
    });
});

describe('pricing matrix', () => {
    it('pack prices: 1, 2 and 4 pieces, and the quantities between and above them', async () => {
        const saved = await offer({
            productIds: [PANJABI],
            options: [
                { quantity: 1, value: tk(1250) },
                { quantity: 2, value: tk(2300), isDefault: true, labelBn: 'জনপ্রিয়', labelEn: 'Popular' },
                { quantity: 4, value: tk(4400), labelBn: 'সেরা দাম' },
            ],
        });
        // The product page gets the options, with the label in the shopper's language.
        expect(await shopOffer(PANJABI)).toEqual({
            priceType: 'total',
            options: [
                { quantity: 1, value: tk(1250), label: '', isDefault: false },
                { quantity: 2, value: tk(2300), label: 'জনপ্রিয়', isDefault: true },
                { quantity: 4, value: tk(4400), label: 'সেরা দাম', isDefault: false },
            ],
        });
        expect(await shopOffer(SAREE)).toBeNull();
        expect(await subtotal([[PANJABI, 1]])).toBe(tk(1250));
        const two = await cart([[PANJABI, 2]]);
        expect(two.subTotalWithTax).toBe(tk(2300));
        // The line keeps its own price; the offer is a discount under it, by the offer's name.
        expect(two.lines[0]).toMatchObject({
            linePriceWithTax: tk(2500),
            proratedLinePriceWithTax: tk(2300),
        });
        expect(two.discounts).toEqual([{ description: saved.name, amountWithTax: -tk(200) }]);
        // Three: a "2" and one at the normal price. Five: a "4" and one. Six: a "4" and a "2".
        expect(await subtotal([[PANJABI, 3]])).toBe(tk(2300 + 1250));
        expect(await subtotal([[PANJABI, 4]])).toBe(tk(4400));
        expect(await subtotal([[PANJABI, 5]])).toBe(tk(4400 + 1250));
        expect(await subtotal([[PANJABI, 6]])).toBe(tk(4400 + 2300));
        // Another product in the same cart is charged as always.
        const mixed = await cart([
            [PANJABI, 2],
            [SAREE, 1],
        ]);
        expect(mixed.subTotalWithTax).toBe(tk(2300 + 4500));
        expect(mixed.lines[1]!.proratedLinePriceWithTax).toBe(tk(4500));
        await clearOffers();
    });

    it('variations: the pieces count together, whichever variations they are, in whole taka', async () => {
        await offer({ productIds: [shirt.productId], options: packs([[2, 200]]) });
        // One small (৳111) and one large (৳150): ৳261 becomes the pack's ৳200.
        const order = await cart([
            [shirt.small, 1],
            [shirt.large, 1],
        ]);
        expect(order.subTotalWithTax).toBe(tk(200));
        // ৳61 off, split over the two lines in whole taka.
        expect(order.lines.map(line => line.proratedLinePriceWithTax)).toEqual([tk(85), tk(115)]);
        expect(await subtotal([[shirt.small, 2]])).toBe(tk(200));
        // Three: the pack for two of them (at the average price), one at the normal price.
        // ৳111 + ৳111 + ৳150 = ৳372; two average pieces are ৳248, so ৳48 comes off.
        const three = await cart([
            [shirt.small, 2],
            [shirt.large, 1],
        ]);
        expect(three.subTotalWithTax).toBe(tk(372 - 48));
        expect(three.lines.every(line => line.proratedLinePriceWithTax % 100 === 0)).toBe(true);
        await clearOffers();
    });

    it('percentages: rounded to whole taka, for every piece an option covers', async () => {
        await offer({
            scope: 'product',
            priceType: 'percent',
            productIds: [soap.productId],
            options: percents([
                [1, 0],
                [2, 5],
                [3, 12.5],
            ]),
        });
        expect(await subtotal([[soap.variantId, 1]])).toBe(tk(111));
        // 5% of ৳222 is ৳11.10: ৳11 off.
        expect(await subtotal([[soap.variantId, 2]])).toBe(tk(222 - 11));
        // 12.5% of ৳333 is ৳41.63: ৳42 off.
        expect(await subtotal([[soap.variantId, 3]])).toBe(tk(333 - 42));
        // Five: a "3" (৳41.63) and a "2" (৳11.10), rounded once: ৳53 off.
        expect(await subtotal([[soap.variantId, 5]])).toBe(tk(555 - 53));
        await clearOffers();
    });
});

describe('who an offer is for, and when', () => {
    it('one product, some categories or every product; the most specific offer wins', async () => {
        const everything = await offer({
            name: 'All products',
            scope: 'all',
            priceType: 'percent',
            options: percents([[2, 10]]),
        });
        // Every product has it.
        expect((await shopOffer(SAREE)).options).toEqual([
            { quantity: 2, value: 10, label: '', isDefault: true },
        ]);
        expect(await subtotal([[SAREE, 2]])).toBe(tk(9000 - 900));
        expect(await subtotal([[soap.variantId, 2]])).toBe(tk(222 - 22));

        // Put in here, not in beforeAll: the job that fills a new collection empties it again.
        await db().query(
            `INSERT INTO collection_product_variants_product_variant ("collectionId", "productVariantId")
             VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [Number(collectionId.replace('T_', '')), Number(soap.variantId.replace('T_', ''))],
        );
        const category = await offer({
            name: 'Soaps',
            scope: 'categories',
            priceType: 'percent',
            collectionIds: [collectionId],
            options: percents([[2, 20]]),
        });
        expect(category.targets).toEqual([{ id: collectionId, name: 'Soaps' }]);
        // The soap is in the category: its offer replaces the general one. Others keep the general one.
        expect((await shopOffer(soap.productId)).options[0].value).toBe(20);
        expect(await subtotal([[soap.variantId, 2]])).toBe(tk(222 - 44));
        expect(await subtotal([[PANJABI, 2]])).toBe(tk(2500 - 250));

        await offer({
            name: 'This soap',
            scope: 'product',
            priceType: 'total',
            productIds: [soap.productId],
            options: packs([[2, 150]]),
        });
        // Its own offer beats the category's.
        expect((await shopOffer(soap.productId)).priceType).toBe('total');
        expect(await subtotal([[soap.variantId, 2]])).toBe(tk(150));
        // Each product gets its own offer in one cart; each shows as its own discount.
        const both = await cart([
            [soap.variantId, 2],
            [PANJABI, 2],
        ]);
        expect(both.subTotalWithTax).toBe(tk(150 + 2250));
        expect(both.discounts.map(discount => discount.description).sort()).toEqual([
            'All products',
            'This soap',
        ]);

        // Switched off: the next most specific takes over at once.
        await setEnabled(made[2]!, false);
        expect(await subtotal([[soap.variantId, 2]])).toBe(tk(222 - 44));
        await setEnabled(category.id, false);
        expect(await subtotal([[soap.variantId, 2]])).toBe(tk(222 - 22));
        await setEnabled(everything.id, false);
        expect(await shopOffer(soap.productId)).toBeNull();
        expect(await subtotal([[soap.variantId, 2]])).toBe(tk(222));
        await clearOffers();
    });

    it('dates are Dhaka time: not before the start, not after the end', async () => {
        const later = await offer({
            productIds: [PANJABI],
            options: packs([[2, 2300]]),
            startsAtDhaka: '2031-01-01T00:00',
            endsAtDhaka: '2031-01-31T23:59',
        });
        expect(later.status).toBe('scheduled');
        const over = await offer({
            productIds: [PANJABI],
            options: packs([[2, 2000]]),
            endsAtDhaka: '2020-01-01T00:00',
        });
        expect(over.status).toBe('expired');
        expect(await shopOffer(PANJABI)).toBeNull();
        expect(await subtotal([[PANJABI, 2]])).toBe(tk(2500));
        // The start and the end refresh the storefront's cached pages at those moments (phase 17).
        const scheduled = await db()
            .getRepository(CachePurgeRequest)
            .find({ where: { boundary: `promotion:${later.id.replace('T_', '')}` } });
        expect(scheduled.map(row => row.dueAt.toISOString()).sort()).toEqual([
            '2030-12-31T18:00:00.000Z',
            '2031-01-31T17:59:00.000Z',
        ]);
        await clearOffers();
    });

    it('saving an offer refreshes the pages that show prices', async () => {
        const before = await db().getRepository(CachePurgeRequest).count();
        await offer({ productIds: [PANJABI], options: packs([[2, 2300]]) });
        const rows = await db()
            .getRepository(CachePurgeRequest)
            .find({ order: { id: 'DESC' }, take: 5 });
        expect(await db().getRepository(CachePurgeRequest).count()).toBeGreaterThan(before);
        expect(rows.some(row => row.tags.includes('products'))).toBe(true);
        await clearOffers();
    });
});

describe('beside coupons and automatic promotions', () => {
    const coupon = async (input: Record<string, unknown>) => {
        const { saveBdCoupon } = await adminClient.query(SAVE_COUPON, { input });
        expect(saveBdCoupon.errors).toEqual([]);
        return saveBdCoupon.coupon as { id: string; code: string };
    };
    const disable = (id: string) =>
        adminClient.query(
            gql`
                mutation ($id: ID!) {
                    setBdCouponEnabled(id: $id, enabled: false) {
                        id
                    }
                }
            `,
            { id },
        );

    it('a coupon comes on top of the offer, worked out from the original prices', async () => {
        await offer({ name: 'Two for less', productIds: [PANJABI], options: packs([[2, 2300]]) });
        const { code } = await coupon({ automatic: false, code: 'TEN10', type: 'percent', value: 10 });
        await cart([[PANJABI, 2]]);
        const { applyBdCoupon } = await shopClient.query(APPLY, { code });
        // ৳2,500: ৳200 off for the offer, ৳250 (10% of ৳2,500) for the coupon.
        expect(applyBdCoupon.subTotalWithTax).toBe(tk(2500 - 200 - 250));
        expect(
            applyBdCoupon.discounts
                .map((d: { amountWithTax: number }) => d.amountWithTax)
                .sort((a: number, b: number) => a - b),
        ).toEqual([-tk(250), -tk(200)]);
        await clearOffers();
    });

    it('an automatic promotion and the offer do not add up: the larger one applies, the offer on a tie', async () => {
        await offer({ name: 'Two for less', productIds: [PANJABI], options: packs([[2, 2300]]) });
        // Smaller than the offer's ৳200: the offer stays.
        const small = await coupon({ automatic: true, name: 'Auto 150', type: 'fixed', value: tk(150) });
        let order = await cart([[PANJABI, 2]]);
        expect(order.subTotalWithTax).toBe(tk(2300));
        expect(order.discounts.map(discount => discount.description)).toEqual(['Two for less']);
        await disable(small.id);
        // The same ৳200: the offer's price is what the product page showed, so it stays.
        const equal = await coupon({ automatic: true, name: 'Auto 200', type: 'fixed', value: tk(200) });
        order = await cart([[PANJABI, 2]]);
        expect(order.subTotalWithTax).toBe(tk(2300));
        expect(order.discounts.map(discount => discount.description)).toEqual(['Two for less']);
        await disable(equal.id);
        // Larger: the shopper gets the automatic promotion instead, never both.
        const large = await coupon({ automatic: true, name: 'Auto 300', type: 'fixed', value: tk(300) });
        order = await cart([[PANJABI, 2]]);
        expect(order.subTotalWithTax).toBe(tk(2200));
        expect(order.discounts.map(discount => discount.description)).toEqual(['Auto 300']);
        // Where the offer gives nothing (one piece), the automatic promotion applies as always.
        expect(await subtotal([[PANJABI, 1]])).toBe(tk(1250 - 300));
        await disable(large.id);
        await clearOffers();
    });
});

describe('orders', () => {
    it('an order is placed at the offer price, and a manual order is charged the same', async () => {
        await offer({ name: 'Two for less', productIds: [PANJABI], options: packs([[2, 2300]]) });
        await cart([[PANJABI, 2]]);
        const customer = await shopClient.query(SET_CUSTOMER, {
            input: { name: 'রহিম উদ্দিন', phone: newPhone() },
        });
        expect(customer.setCustomerForOrderByPhone.reason).toBeUndefined();
        await shopClient.query(SET_ADDRESS, {
            input: { districtId: DHAKA, thanaId: MIRPUR, streetLine1: 'বাসা ১২, রোড ৫, মিরপুর ১০' },
        });
        await chooseDelivery(shopClient);
        const placed = await payAndPlace(shopClient);
        const { order } = await adminClient.query(
            gql`
                query ($id: ID!) {
                    order(id: $id) {
                        state
                        subTotalWithTax
                        shippingWithTax
                        totalWithTax
                        discounts {
                            description
                            amountWithTax
                        }
                    }
                }
            `,
            { id: placed.id },
        );
        expect(order.subTotalWithTax).toBe(tk(2300));
        expect(order.totalWithTax).toBe(tk(2300) + order.shippingWithTax);
        expect(order.totalWithTax % 100).toBe(0);
        expect(order.discounts).toEqual([{ description: 'Two for less', amountWithTax: -tk(200) }]);

        const { bdManualOrderQuote } = await adminClient.query(
            gql`
                query ($input: BdManualOrderInput!) {
                    bdManualOrderQuote(input: $input) {
                        ... on BdManualOrderQuote {
                            itemsTotal
                            promotions {
                                name
                                amount
                            }
                        }
                        ... on BdManualOrderError {
                            reason
                        }
                    }
                }
            `,
            {
                input: {
                    customer: { name: 'রহিমা খাতুন', phone: newPhone() },
                    address: { districtId: DHAKA, thanaId: MIRPUR, streetLine1: 'বাসা ৭, রোড ২, মিরপুর ১০' },
                    lines: [{ variantId: PANJABI, quantity: 2 }],
                    payment: { type: 'cod' },
                    source: 'messenger',
                },
            },
        );
        expect(bdManualOrderQuote.promotions).toEqual([{ name: 'Two for less', amount: -tk(200) }]);
        await clearOffers();
    });
});

describe('who may manage offers', () => {
    it('marketing manages them, order staff only read, a packer sees nothing', async () => {
        const api = staffApi(PORT);
        const roles = await roleIds(adminClient);
        const tokens: Record<string, string | null> = {};
        for (const role of ['marketing', 'order-staff', 'packer'] as const) {
            const email = `${role}-offers@example.com`;
            await createStaff(adminClient, { name: role, email, roleId: roles[role]! });
            tokens[role] = await api.signIn(email);
        }
        const list = '{ bdQuantityOffers { id } }';
        const save = `mutation ($input: BdQuantityOfferInput!) { saveBdQuantityOffer(input: $input) { offer { id } errors { code } } }`;
        const input = {
            name: 'Staff offer',
            scope: 'all',
            priceType: 'percent',
            options: [{ quantity: 2, value: 5 }],
            enabled: false,
        };
        expect(forbidden(await api.call(list, {}, tokens.marketing))).toBe(false);
        const saved = await api.call(save, { input }, tokens.marketing);
        expect(saved.data.saveBdQuantityOffer.offer.id).toBeTruthy();
        expect(forbidden(await api.call(list, {}, tokens['order-staff']))).toBe(false);
        expect(forbidden(await api.call(save, { input }, tokens['order-staff']))).toBe(true);
        expect(forbidden(await api.call(list, {}, tokens.packer))).toBe(true);
        expect(forbidden(await api.call(save, { input }, tokens.packer))).toBe(true);
        // The Shop API has no list of offers: only a product's own.
        const shop = await fetch(`http://localhost:${PORT}/shop-api`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: list }),
        });
        expect(JSON.stringify(await shop.json())).toContain('Cannot query field');
    });
});
