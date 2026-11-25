import { defaultSmsSettings } from '@ecommbd/shared';
import { Asset, RequestContextService, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BdReview, BdReviewRequest, ReviewService } from '../../src/plugins/bd-reviews';
import { CachePurgeRequest } from '../../src/plugins/cache-purge/entities';
import { LogSmsDriver } from '../../src/plugins/notifications';
import { WooMapping, WooSource } from '../../src/plugins/woo-import/entities';
import { WooExtra } from '../../src/plugins/woo-import/helper-entities';
import { placePhoneOrder } from '../support/checkout';
import { gpsJpeg } from '../support/images';
import { createStaff, forbidden, roleIds, staffApi } from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * Product reviews (roadmap phase 26, part B): from the SMS link after delivery, through the review
 * form and the moderation queue, to what the product page gets. The link (single use, expiry, only
 * its hash kept, rate limit), "verified" only for a delivered order's products, the automatic
 * holds in Bangla and English, text kept as plain text, photos through the image pipeline, the
 * phone (never in the Shop API, masked for marketing), WooCommerce reviews with their dates, and
 * the cache purge when a review starts or stops showing.
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3145;
const BASE = `http://localhost:${PORT}`;
const driver = new LogSmsDriver();
const config = createTestConfig(
    PORT,
    {},
    {
        smsDriver: driver,
        reviewRateLimits: {
            lookupPerIp: { limit: 60, windowMs: 10 * 60_000 },
            // Every test comes from the same address.
            submitPerIp: { limit: 100_000, windowMs: 60_000 },
        },
    },
);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const db = () => server.app.get(TransactionalConnection).rawConnection;
const PANJABI_PRODUCT = 'T_1';
const SAREE_PRODUCT = 'T_2';

const REQUEST = gql`
    query ($token: String!) {
        bdReviewRequest(token: $token) {
            status
            name
            products {
                id
                name
            }
        }
    }
`;
const SUBMIT = `
    mutation ($token: String!, $name: String, $reviews: [BdReviewInput!]!) {
        submitBdReviews(token: $token, name: $name, reviews: $reviews) { error saved published }
    }
`;
const PRODUCT_REVIEWS = gql`
    query ($id: ID!, $skip: Int, $take: Int) {
        product(id: $id) {
            bdReviewSummary {
                count
                average
                realCount
                realAverage
            }
            bdReviews(skip: $skip, take: $take) {
                totalItems
                items {
                    id
                    rating
                    text
                    name
                    verified
                    real
                    reviewedAt
                    photos {
                        id
                        mimeType
                        width
                        height
                    }
                }
            }
        }
    }
`;
const QUEUE = gql`
    query ($status: String, $productId: ID) {
        bdReviews(status: $status, productId: $productId, take: 100) {
            totalItems
            items {
                id
                productId
                productName
                orderNumber
                rating
                text
                name
                phone
                verified
                status
                holdReasons
                source
            }
        }
        bdReviewCounts {
            pending
            approved
            rejected
            spam
        }
    }
`;
const SET_STATUS = gql`
    mutation ($ids: [ID!]!, $status: String!) {
        setBdReviewStatus(ids: $ids, status: $status)
    }
`;
const SAVE_SETTINGS = gql`
    mutation ($input: BdReviewSettingsInput!) {
        updateBdReviewSettings(input: $input) {
            settings {
                autoPublishVerified
                blockedWords
                builtInWords
            }
            errors {
                path
                code
            }
        }
    }
`;

let phoneSuffix = 8000;
const newPhone = () => `01718${String(++phoneSuffix).padStart(6, '0')}`;
const e164 = (phone: string) => `+880${phone.slice(1)}`;

async function step(id: string, name: string) {
    const result = await adminClient.query(
        gql`
            mutation ($id: ID!) {
                ${name}(input: { orderId: $id }) {
                    ... on Order { id }
                    ... on BdOrderActionError { reason message }
                }
            }
        `,
        { id },
    );
    if (result[name].reason) throw new Error(`${name}: ${result[name].reason} ${result[name].message}`);
}

async function deliver(id: string) {
    await step(id, 'confirmBdOrder');
    await step(id, 'packBdOrder');
    await step(id, 'markBdOrderShipped');
    await step(id, 'markBdOrderDelivered');
}

/** The review link in the SMS sent to this phone, once the job has sent it. */
async function linkSentTo(phone: string): Promise<string | null> {
    for (let i = 0; i < 40; i += 1) {
        const sms = driver.sent.find(message => message.to === e164(phone) && message.text.includes('/r/'));
        if (sms) return /https:\/\/shop\.example\.com\/r\/([A-Za-z0-9_-]+)/.exec(sms.text)![1]!;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
}

/** A delivered order of one panjabi, and the token of its review link. */
async function deliveredOrder(input: { name?: string; variantId?: string } = {}) {
    const phone = newPhone();
    const order = await placePhoneOrder(shopClient, { phone, name: input.name, variantId: input.variantId });
    await deliver(order.id);
    const token = await linkSentTo(phone);
    if (!token) throw new Error('No review SMS was sent');
    return { orderId: order.id as string, phone, token };
}

type Photo = { data: Buffer; fileName: string; type?: string };

/** The review form, as the storefront sends it: a GraphQL multipart request when there are photos. */
async function submit(
    token: string,
    reviews: Array<{ productId: string; rating: number; text?: string; photos?: Photo[] }>,
    name?: string,
): Promise<{ error: string | null; saved: number; published: number }> {
    const variables = {
        token,
        name: name ?? null,
        reviews: reviews.map(review => ({
            productId: review.productId,
            rating: review.rating,
            text: review.text ?? '',
            photos: (review.photos ?? []).map(() => null),
        })),
    };
    const form = new FormData();
    form.append('operations', JSON.stringify({ query: SUBMIT, variables }));
    const map: Record<string, string[]> = {};
    const files: Photo[] = [];
    reviews.forEach((review, r) =>
        (review.photos ?? []).forEach((photo, p) => {
            map[String(files.length)] = [`variables.reviews.${r}.photos.${p}`];
            files.push(photo);
        }),
    );
    form.append('map', JSON.stringify(map));
    files.forEach((photo, index) =>
        form.append(
            String(index),
            new Blob([new Uint8Array(photo.data)], { type: photo.type ?? 'image/jpeg' }),
            photo.fileName,
        ),
    );
    const response = await fetch(`${BASE}/shop-api`, {
        method: 'POST',
        body: form,
        headers: { 'apollo-require-preflight': 'true' },
    });
    const json = (await response.json()) as {
        data?: { submitBdReviews: { error: string | null; saved: number; published: number } };
        errors?: unknown;
    };
    if (!json.data) throw new Error(JSON.stringify(json.errors));
    return json.data.submitBdReviews;
}

const shown = async (productId: string, options: { skip?: number; take?: number } = {}) =>
    (await shopClient.query(PRODUCT_REVIEWS, { id: productId, ...options })).product as {
        bdReviewSummary: { count: number; average: number; realCount: number; realAverage: number };
        bdReviews: {
            totalItems: number;
            items: Array<{
                id: string;
                rating: number;
                text: string;
                name: string;
                verified: boolean;
                real: boolean;
                reviewedAt: string;
                photos: Array<{ id: string; mimeType: string; width: number; height: number }>;
            }>;
        };
    };
const queue = async (status?: string) =>
    (await adminClient.query(QUEUE, { status })) as {
        bdReviews: {
            totalItems: number;
            items: Array<{
                id: string;
                text: string;
                name: string;
                phone: string | null;
                status: string;
                verified: boolean;
                holdReasons: string[];
                source: string;
                productName: string;
                orderNumber: string | null;
                rating: number;
            }>;
        };
        bdReviewCounts: { pending: number; approved: number; rejected: number; spam: number };
    };
const setStatus = async (ids: string[], status: string) =>
    (await adminClient.query(SET_STATUS, { ids, status })).setBdReviewStatus as number;
const settings = async (input: { autoPublishVerified: boolean; blockedWords?: string[] }) => {
    const { updateBdReviewSettings } = await adminClient.query(SAVE_SETTINGS, {
        input: { blockedWords: [], ...input },
    });
    expect(updateBdReviewSettings.errors).toEqual([]);
    return updateBdReviewSettings.settings;
};
const purgesFor = async (productId: string) =>
    (await db().getRepository(CachePurgeRequest).find()).filter(row =>
        row.tags.includes(`product:${productId.replace('T_', '')}`),
    ).length;
const reviewSms = async (enabled: boolean) => {
    const sms = defaultSmsSettings();
    const { updateBdSmsSettings } = await adminClient.query(
        gql`
            mutation ($input: JSON!) {
                updateBdSmsSettings(input: $input) {
                    errors {
                        path
                        code
                    }
                }
            }
        `,
        {
            input: {
                ...sms,
                // Tests run at any hour.
                quietHours: { ...sms.quietHours, enabled: false },
                events: { ...sms.events, review: { ...sms.events.review, enabled } },
            },
        },
    );
    expect(updateBdSmsSettings.errors).toEqual([]);
};

beforeAll(async () => {
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 0,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
}, 120_000);

afterAll(async () => {
    await server.destroy();
});

describe('the review link', () => {
    it('is not sent unless the merchant turns the review SMS on', async () => {
        expect(defaultSmsSettings().events.review).toMatchObject({ enabled: false, required: false });
        const phone = newPhone();
        const order = await placePhoneOrder(shopClient, { phone });
        await deliver(order.id);
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(driver.sent.some(message => message.text.includes('/r/'))).toBe(false);
        expect(await db().getRepository(BdReviewRequest).count()).toBe(0);
    });

    it('goes out after delivery, once per order, and only its hash is kept', async () => {
        await reviewSms(true);
        const phone = newPhone();
        const order = await placePhoneOrder(shopClient, { phone, name: 'রহিম উদ্দিন' });
        await step(order.id, 'confirmBdOrder');
        await step(order.id, 'packBdOrder');
        await step(order.id, 'markBdOrderShipped');
        // Nothing before delivery.
        expect(await db().getRepository(BdReviewRequest).count()).toBe(0);
        await step(order.id, 'markBdOrderDelivered');
        const token = (await linkSentTo(phone))!;
        expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
        const sms = driver.sent.find(message => message.text.includes(token))!;
        // The Bangla template, with the customer's and the store's names.
        expect(sms.text).toContain('রহিম উদ্দিন');
        expect(sms.text).toContain('রিভিউ দিন');
        const requests = await db().getRepository(BdReviewRequest).find();
        expect(requests).toHaveLength(1);
        expect(requests[0]!.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
        expect(JSON.stringify(requests)).not.toContain(token);
        const days = (requests[0]!.expiresAt.getTime() - Date.now()) / 86_400_000;
        expect(days).toBeGreaterThan(29.9);
        expect(days).toBeLessThan(30.1);
        // The same order again (a repeated event): no second link, no second SMS.
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        await server.app.get(ReviewService).requestFor(ctx, order.id.replace('T_', ''));
        expect(await db().getRepository(BdReviewRequest).count()).toBe(1);

        // The form's data: the order's products and the name to suggest. No phone, no address.
        const { bdReviewRequest } = await shopClient.query(REQUEST, { token });
        expect(bdReviewRequest).toEqual({
            status: 'ok',
            name: 'রহিম উদ্দিন',
            products: [{ id: PANJABI_PRODUCT, name: 'Cotton Panjabi' }],
        });
        // Any other link looks the same as no link.
        expect((await shopClient.query(REQUEST, { token: 'A'.repeat(22) })).bdReviewRequest).toBeNull();
        expect((await shopClient.query(REQUEST, { token: '<script>' })).bdReviewRequest).toBeNull();
    });

    it('is not made for a customer who turned SMS off', async () => {
        const phone = newPhone();
        const order = await placePhoneOrder(shopClient, { phone });
        await db().query(
            `UPDATE customer SET "customFieldsSmsoptout" = true WHERE "customFieldsPhone" = $1`,
            [e164(phone)],
        );
        const before = await db().getRepository(BdReviewRequest).count();
        await deliver(order.id);
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(await db().getRepository(BdReviewRequest).count()).toBe(before);
        expect(driver.sent.some(m => m.to === e164(phone) && m.text.includes('/r/'))).toBe(false);
    });
});

describe('from the form to the product page', () => {
    let first: { orderId: string; phone: string; token: string };
    const attack = '<script>alert(1)</script> <img src=x onerror=alert(2)> <b>দারুণ</b> পাঞ্জাবি\nকাপড় ভালো';

    it('a review waits for staff by default; its text is kept as plain text', async () => {
        first = await deliveredOrder({ name: 'করিম মিয়া' });
        const purges = await purgesFor(PANJABI_PRODUCT);
        // No rating: nothing to save, and the link is still good.
        expect(await submit(first.token, [{ productId: PANJABI_PRODUCT, rating: 0 }])).toMatchObject({
            error: 'rating',
        });
        // A product that isn't in the order is ignored.
        expect(await submit(first.token, [{ productId: SAREE_PRODUCT, rating: 5 }])).toMatchObject({
            error: 'rating',
        });
        expect(await submit(first.token, [{ productId: PANJABI_PRODUCT, rating: 5, text: attack }])).toEqual({
            error: null,
            saved: 1,
            published: 0,
        });
        // Not on the product page yet, and nothing to purge.
        const page = await shown(PANJABI_PRODUCT);
        expect(page.bdReviewSummary).toEqual({ count: 0, average: 0, realCount: 0, realAverage: 0 });
        expect(page.bdReviews.items).toEqual([]);
        expect(await purgesFor(PANJABI_PRODUCT)).toBe(purges);

        const { bdReviews, bdReviewCounts } = await queue('pending');
        expect(bdReviewCounts.pending).toBe(1);
        expect(bdReviews.items).toHaveLength(1);
        expect(bdReviews.items[0]).toMatchObject({
            // Exactly what was typed (NFC, line break kept): stored as text, never as HTML.
            text: attack.normalize('NFC'),
            name: 'করিম মিয়া',
            phone: e164(first.phone),
            rating: 5,
            status: 'pending',
            verified: true,
            holdReasons: [],
            source: 'sms',
            productName: 'Cotton Panjabi',
        });
        expect(bdReviews.items[0]!.orderNumber).toBeTruthy();
    });

    it('the link works once', async () => {
        expect(await submit(first.token, [{ productId: PANJABI_PRODUCT, rating: 1, text: 'again' }])).toEqual(
            {
                error: 'used',
                saved: 0,
                published: 0,
            },
        );
        expect((await shopClient.query(REQUEST, { token: first.token })).bdReviewRequest).toEqual({
            status: 'used',
            name: 'করিম মিয়া',
            products: [],
        });
        expect((await queue()).bdReviews.totalItems).toBe(1);
        // Two forms at the same moment: one of them takes the link.
        const twice = await deliveredOrder();
        const results = await Promise.all([
            submit(twice.token, [{ productId: PANJABI_PRODUCT, rating: 4 }]),
            submit(twice.token, [{ productId: PANJABI_PRODUCT, rating: 4 }]),
        ]);
        expect(results.map(result => result.error).sort()).toEqual([null, 'used']);
        const { bdReviews } = await queue('pending');
        await setStatus(
            bdReviews.items.filter(item => item.rating === 4).map(item => item.id),
            'rejected',
        );
    });

    it('approving shows it on the product page, verified, and refreshes that product’s pages', async () => {
        const purges = await purgesFor(PANJABI_PRODUCT);
        const { bdReviews } = await queue('pending');
        expect(await setStatus([bdReviews.items[0]!.id], 'approved')).toBe(1);
        expect(await purgesFor(PANJABI_PRODUCT)).toBe(purges + 1);
        const page = await shown(PANJABI_PRODUCT);
        expect(page.bdReviewSummary).toEqual({ count: 1, average: 5, realCount: 1, realAverage: 5 });
        expect(page.bdReviews.items).toHaveLength(1);
        expect(page.bdReviews.items[0]).toMatchObject({
            rating: 5,
            text: attack.normalize('NFC'),
            name: 'করিম মিয়া',
            verified: true,
            real: true,
            photos: [],
        });
        // The same status again changes nothing and purges nothing.
        expect(await setStatus([bdReviews.items[0]!.id], 'approved')).toBe(0);
        expect(await purgesFor(PANJABI_PRODUCT)).toBe(purges + 1);
        // Taking it down purges again; so does putting it back.
        expect(await setStatus([bdReviews.items[0]!.id], 'spam')).toBe(1);
        expect((await shown(PANJABI_PRODUCT)).bdReviewSummary.count).toBe(0);
        expect(await purgesFor(PANJABI_PRODUCT)).toBe(purges + 2);
        await setStatus([bdReviews.items[0]!.id], 'approved');
        expect((await queue()).bdReviewCounts).toMatchObject({ approved: 1, spam: 0 });
    });

    it('the Shop API has no phone, status or order on a review', async () => {
        const type = async (name: string) =>
            (
                await shopClient.query(
                    gql`
                        query ($name: String!) {
                            __type(name: $name) {
                                fields {
                                    name
                                }
                            }
                        }
                    `,
                    { name },
                )
            ).__type.fields.map((field: { name: string }) => field.name) as string[];
        expect((await type('BdReview')).sort()).toEqual(
            ['id', 'name', 'photos', 'rating', 'real', 'reviewedAt', 'text', 'verified'].sort(),
        );
        expect((await type('BdReviewRequest')).sort()).toEqual(['name', 'products', 'status']);
        // And no list of reviews to moderate.
        const response = await fetch(`${BASE}/shop-api`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: '{ bdReviewCounts { pending } }' }),
        });
        expect(JSON.stringify(await response.json())).toContain('Cannot query field');
        const raw = JSON.stringify(await shown(PANJABI_PRODUCT));
        expect(raw).not.toContain(first.phone.slice(1));
    });

    it('an expired link, and the link of an order that is no longer delivered, save nothing', async () => {
        const late = await deliveredOrder();
        await db()
            .getRepository(BdReviewRequest)
            .update(
                { orderId: Number(late.orderId.replace('T_', '')) },
                { expiresAt: new Date(Date.now() - 1000) },
            );
        expect((await shopClient.query(REQUEST, { token: late.token })).bdReviewRequest).toMatchObject({
            status: 'expired',
            products: [],
        });
        expect(await submit(late.token, [{ productId: PANJABI_PRODUCT, rating: 5 }])).toMatchObject({
            error: 'expired',
        });
        const back = await deliveredOrder();
        await db().query(`UPDATE "order" SET state = 'Returned' WHERE id = $1`, [
            Number(back.orderId.replace('T_', '')),
        ]);
        expect((await shopClient.query(REQUEST, { token: back.token })).bdReviewRequest).toBeNull();
        expect(await submit(back.token, [{ productId: PANJABI_PRODUCT, rating: 5 }])).toMatchObject({
            error: 'invalid',
        });
    });
});

describe('moderation', () => {
    it('"publish verified reviews automatically" shows a clean review at once', async () => {
        const saved = await settings({ autoPublishVerified: true, blockedWords: ['  নকল ', 'Fake', 'fake'] });
        expect(saved).toMatchObject({ autoPublishVerified: true, blockedWords: ['নকল', 'fake'] });
        expect(saved.builtInWords.length).toBeGreaterThan(10);
        const purges = await purgesFor(PANJABI_PRODUCT);
        const order = await deliveredOrder({ name: 'সালমা' });
        expect(
            await submit(order.token, [
                { productId: PANJABI_PRODUCT, rating: 4, text: 'ভালো পণ্য, সময়মতো পেয়েছি।' },
            ]),
        ).toEqual({ error: null, saved: 1, published: 1 });
        const page = await shown(PANJABI_PRODUCT);
        expect(page.bdReviewSummary).toMatchObject({ count: 2, average: 4.5 });
        expect(page.bdReviews.items[0]).toMatchObject({ name: 'সালমা', rating: 4, verified: true });
        expect(await purgesFor(PANJABI_PRODUCT)).toBe(purges + 1);
    });

    it('holds links, phone numbers and blocked words, in Bangla and English, even then', async () => {
        const cases: Array<[text: string, reasons: string[], name?: string]> = [
            ['Visit www.cheap-shop.com for more', ['link']],
            ['আরও দেখুন https://t.me/offer', ['link']],
            ['bestdeal.xyz থেকে কিনুন', ['link']],
            ['কল করুন ০১৭১২-৩৪৫ ৬৭৮', ['phone']],
            ['Call me on +880 1712 345678', ['phone']],
            ['এই দোকানদার একটা হারামি', ['profanity']],
            ['This shop is SHIT', ['profanity']],
            // The store's own words.
            ['পণ্যটা নকল', ['profanity']],
            ['Totally fake.', ['profanity']],
            // The name is checked too.
            ['ভালো', ['link'], 'shop.com'],
            ['visit www.x.com call 01712345678 shala', ['link', 'phone', 'profanity']],
        ];
        for (const [text, reasons, name] of cases) {
            const order = await deliveredOrder();
            expect(
                await submit(order.token, [{ productId: PANJABI_PRODUCT, rating: 5, text }], name),
            ).toEqual({
                error: null,
                saved: 1,
                published: 0,
            });
            const { bdReviews } = await queue('pending');
            const held = bdReviews.items.find(item => item.text === text.normalize('NFC'))!;
            expect(held, text).toBeTruthy();
            expect(held.holdReasons, text).toEqual(reasons);
            expect(held.verified).toBe(true);
        }
        // Words that only look like a blocked one, an order number and a price are not held.
        const fine = await deliveredOrder();
        expect(
            await submit(fine.token, [
                {
                    productId: PANJABI_PRODUCT,
                    rating: 5,
                    text: 'বালিশের কভার ভালো। অর্ডার ১০২৪, দাম ১,২৫০ টাকা। Shitake mushrooms!',
                },
            ]),
        ).toMatchObject({ published: 1 });
        // None of the held ones show.
        expect((await shown(PANJABI_PRODUCT)).bdReviewSummary.count).toBe(3);
        const { bdReviews } = await queue('pending');
        expect(
            await setStatus(
                bdReviews.items.map(item => item.id),
                'spam',
            ),
        ).toBe(cases.length);
        expect((await queue()).bdReviewCounts).toMatchObject({ pending: 0, spam: cases.length });
        await settings({ autoPublishVerified: false });
    });

    it('a review staff type in shows at once but is never verified, and stays out of structured data', async () => {
        const create = gql`
            mutation ($input: BdStaffReviewInput!) {
                createBdReview(input: $input) {
                    review {
                        id
                        status
                        verified
                        source
                        phone
                    }
                    errors {
                        path
                        code
                    }
                }
            }
        `;
        const bad = await adminClient.query(create, {
            input: { productId: 'T_99999', rating: 9, name: ' ', reviewedAtDhaka: 'yesterday' },
        });
        expect(bad.createBdReview.errors).toEqual([
            { path: 'rating', code: 'invalid' },
            { path: 'name', code: 'required' },
            { path: 'productId', code: 'notFound' },
            { path: 'reviewedAtDhaka', code: 'invalid' },
        ]);
        const purges = await purgesFor(SAREE_PRODUCT);
        const { createBdReview } = await adminClient.query(create, {
            input: {
                productId: SAREE_PRODUCT,
                rating: 5,
                name: 'নাসরিন',
                text: 'মেসেঞ্জারে পাওয়া রিভিউ',
                reviewedAtDhaka: '2026-10-01T15:30',
            },
        });
        expect(createBdReview.review).toMatchObject({
            status: 'approved',
            verified: false,
            source: 'staff',
            phone: null,
        });
        expect(await purgesFor(SAREE_PRODUCT)).toBe(purges + 1);
        const page = await shown(SAREE_PRODUCT);
        // Shown and counted on the page, but not "real": AggregateRating is built from realCount only.
        expect(page.bdReviewSummary).toEqual({ count: 1, average: 5, realCount: 0, realAverage: 0 });
        expect(page.bdReviews.items[0]).toMatchObject({
            verified: false,
            real: false,
            name: 'নাসরিন',
            // 15:30 in Dhaka.
            reviewedAt: '2026-10-01T09:30:00.000Z',
        });
    });

    it('marketing moderates with masked phones; order staff and packers are refused', async () => {
        const api = staffApi(PORT);
        const roles = await roleIds(adminClient);
        const tokens: Record<string, string | null> = {};
        for (const role of ['manager', 'marketing', 'order-staff', 'packer'] as const) {
            const email = `${role}-reviews@example.com`;
            await createStaff(adminClient, { name: role, email, roleId: roles[role]! });
            tokens[role] = await api.signIn(email);
        }
        const list = '{ bdReviews(status: "approved", take: 100) { items { id phone source } } }';
        const phones = async (role: string) => {
            const answer = await api.call(list, {}, tokens[role]);
            expect(forbidden(answer), role).toBe(false);
            return (answer.data.bdReviews.items as Array<{ phone: string | null; source: string }>)
                .filter(item => item.source === 'sms')
                .map(item => item.phone!);
        };
        const full = await phones('manager');
        expect(full.length).toBeGreaterThan(0);
        expect(full.every(phone => /^\+8801\d{9}$/.test(phone))).toBe(true);
        const masked = await phones('marketing');
        expect(masked).toHaveLength(full.length);
        expect(masked.every(phone => /^01\*{6}\d{3}$/.test(phone))).toBe(true);
        // Marketing can still approve and reject.
        const id = (await queue('approved')).bdReviews.items[0]!.id;
        const change =
            'mutation ($ids: [ID!]!, $status: String!) { setBdReviewStatus(ids: $ids, status: $status) }';
        expect((await api.call(change, { ids: [id], status: 'rejected' }, tokens.marketing)).data).toEqual({
            setBdReviewStatus: 1,
        });
        await setStatus([id], 'approved');
        for (const role of ['order-staff', 'packer']) {
            expect(forbidden(await api.call(list, {}, tokens[role])), role).toBe(true);
            expect(forbidden(await api.call(change, { ids: [id], status: 'spam' }, tokens[role])), role).toBe(
                true,
            );
            expect(
                forbidden(await api.call('{ bdReviewSettings { autoPublishVerified } }', {}, tokens[role])),
                role,
            ).toBe(true);
        }
    });
});

describe('photos', () => {
    it('go through the image pipeline: checked, location removed, as assets on the review', async () => {
        await settings({ autoPublishVerified: true });
        const order = await deliveredOrder({ name: 'ফাতেমা' });
        const photo = await gpsJpeg(600, 400);
        expect((await sharp(photo).metadata()).exif).toBeTruthy();
        expect(
            await submit(order.token, [
                {
                    productId: PANJABI_PRODUCT,
                    rating: 5,
                    text: 'ছবিসহ রিভিউ',
                    photos: [
                        { data: photo, fileName: 'IMG_0001.jpg' },
                        {
                            data: await sharp(photo).png().toBuffer(),
                            fileName: 'second.png',
                            type: 'image/png',
                        },
                    ],
                },
            ]),
        ).toEqual({ error: null, saved: 1, published: 1 });
        const review = (await shown(PANJABI_PRODUCT)).bdReviews.items.find(item => item.name === 'ফাতেমা')!;
        expect(review.photos).toHaveLength(2);
        expect(review.photos.map(asset => asset.mimeType)).toEqual(['image/jpeg', 'image/png']);
        // The stored file is the cleaned copy (phase 09): rotated upright, no EXIF, no GPS.
        const asset = await db()
            .getRepository(Asset)
            .findOneOrFail({ where: { id: Number(review.photos[0]!.id.replace('T_', '')) } });
        const stored = await config.assetOptions.assetStorageStrategy!.readFileToBuffer(asset.source);
        const metadata = await sharp(stored).metadata();
        expect(metadata.exif).toBeUndefined();
        expect([metadata.width, metadata.height]).toEqual([400, 600]);
        await settings({ autoPublishVerified: false });
    });

    it('too many, too large or not an image: nothing is saved and the link still works', async () => {
        const order = await deliveredOrder();
        const photo = await gpsJpeg(200, 200);
        const count = (await queue()).bdReviews.totalItems;
        const four = Array.from({ length: 4 }, (_, index) => ({ data: photo, fileName: `p${index}.jpg` }));
        expect(
            await submit(order.token, [{ productId: PANJABI_PRODUCT, rating: 5, photos: four }]),
        ).toMatchObject({ error: 'photo' });
        const big = Buffer.concat([photo, Buffer.alloc(5 * 1024 * 1024)]);
        expect(
            await submit(order.token, [
                { productId: PANJABI_PRODUCT, rating: 5, photos: [{ data: big, fileName: 'big.jpg' }] },
            ]),
        ).toMatchObject({ error: 'photo' });
        // A script named like a photo.
        expect(
            await submit(order.token, [
                {
                    productId: PANJABI_PRODUCT,
                    rating: 5,
                    photos: [{ data: Buffer.from('<svg onload="alert(1)"></svg>'), fileName: 'x.jpg' }],
                },
            ]),
        ).toMatchObject({ error: 'photo' });
        expect((await queue()).bdReviews.totalItems).toBe(count);
        expect((await shopClient.query(REQUEST, { token: order.token })).bdReviewRequest.status).toBe('ok');
        expect(await submit(order.token, [{ productId: PANJABI_PRODUCT, rating: 3 }])).toMatchObject({
            error: null,
            saved: 1,
        });
    });
});

describe('WooCommerce reviews', () => {
    it('come in approved with their original date, never verified, and only once', async () => {
        const source = await db()
            .getRepository(WooSource)
            .save(new WooSource({ channelId: 1, url: 'https://old.example.com', settings: {} }));
        const sourceId = Number(source.id);
        await db()
            .getRepository(WooMapping)
            .save(
                new WooMapping({
                    sourceId,
                    kind: 'products',
                    sourceKey: '501',
                    targetId: SAREE_PRODUCT.replace('T_', ''),
                    digest: 'x',
                    metadata: {},
                }),
            );
        const extra = (id: number, data: Record<string, unknown>) =>
            new WooExtra({ sourceId, kind: 'reviews', sourceKey: String(id), data: { id, ...data } });
        await db()
            .getRepository(WooExtra)
            .save([
                extra(9001, {
                    product_id: 501,
                    rating: 4,
                    review: '<p>শাড়িটা <strong>খুব সুন্দর</strong>।</p><script>alert(1)</script>',
                    reviewer: 'Old Customer',
                    date_created_gmt: '2024-03-05T10:20:30',
                }),
                // A product that wasn't imported, and a review without a rating: both left out.
                extra(9002, {
                    product_id: 999,
                    rating: 5,
                    review: 'x',
                    reviewer: 'y',
                    date_created_gmt: '2024-01-01T00:00:00',
                }),
                extra(9003, {
                    product_id: 501,
                    rating: 0,
                    review: 'x',
                    reviewer: 'y',
                    date_created_gmt: '2024-01-01T00:00:00',
                }),
            ]);
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const reviews = server.app.get(ReviewService);
        expect(await reviews.importAllWoo(ctx)).toBe(1);
        // Again (the step, or a second import): nothing new.
        expect(await reviews.importAllWoo(ctx)).toBe(0);
        const page = await shown(SAREE_PRODUCT);
        const imported = page.bdReviews.items.find(item => item.name === 'Old Customer')!;
        expect(imported).toMatchObject({
            rating: 4,
            verified: false,
            real: true,
            reviewedAt: '2024-03-05T10:20:30.000Z',
        });
        expect(imported.text).toBe('শাড়িটা খুব সুন্দর।');
        // Older than the staff review of 2026: it comes after it. It counts as a real review.
        expect(page.bdReviews.items.map(item => item.name)).toEqual(['নাসরিন', 'Old Customer']);
        expect(page.bdReviewSummary).toEqual({ count: 2, average: 4.5, realCount: 1, realAverage: 4 });
        const row = await db()
            .getRepository(BdReview)
            .findOneOrFail({ where: { sourceKey: `woo:${sourceId}:9001` } });
        expect(row).toMatchObject({ source: 'import', status: 'approved', phone: null, orderId: null });
        // Rejected by staff, then imported again: it stays rejected.
        await setStatus([`T_${row.id}`], 'rejected');
        await reviews.importAllWoo(ctx);
        expect((await shown(SAREE_PRODUCT)).bdReviewSummary.count).toBe(1);
        // Paging.
        expect((await shown(PANJABI_PRODUCT, { take: 2 })).bdReviews.items).toHaveLength(2);
        expect((await shown(PANJABI_PRODUCT, { skip: 2, take: 2 })).bdReviews.totalItems).toBeGreaterThan(2);
    });
});

describe('rate limit', () => {
    it('stops an address that opens review links without end', async () => {
        let limited = false;
        for (let i = 0; i < 70 && !limited; i += 1) {
            const response = await fetch(`${BASE}/shop-api`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    query: 'query ($token: String!) { bdReviewRequest(token: $token) { status } }',
                    variables: { token: `guess-${String(i).padStart(18, '0')}` },
                }),
            });
            const json = (await response.json()) as { errors?: Array<{ extensions?: { code?: string } }> };
            limited = json.errors?.[0]?.extensions?.code === 'RATE_LIMITED';
        }
        expect(limited).toBe(true);
    });
});
