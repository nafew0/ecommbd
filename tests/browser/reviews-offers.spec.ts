import { expect, type Page, test } from '@playwright/test';
import path from 'node:path';
import sharp from 'sharp';
import { signIn, watchForErrors } from './support/admin-ui';
import {
    adminSession,
    type ApiSession,
    ensureCheckoutFixtures,
    placePhoneOrder,
    randomPhone,
} from './support/store-api';

/**
 * Product reviews and quantity offers (roadmap phase 26, part B), in Bangla:
 * - a quantity offer made in the admin, "2 pieces" chosen on the product page at phone width with a
 *   different variation for the second piece, and the offer's price through checkout;
 * - a review written through the SMS link at phone width (with a photo and an attempt at HTML),
 *   approved in the admin, and shown on the product page with its structured data.
 * The product is this spec's own, so other specs' prices stay as they are.
 */

const SITE = process.env.STOREFRONT_URL ?? 'http://localhost:4321';
/** Set to a folder to keep screenshots of the product page (phone and desktop). */
const SHOTS = process.env.SHOTS_DIR;
const SLUG = 'playwright-offer-panjabi';
const PRODUCT = `${SITE}/product/${SLUG}/`;
const NAME = 'প্লেরাইট অফার পাঞ্জাবি: নরম সুতির ঈদ কালেকশন, হাতের কাজ করা';
const DHAKA = 'BD3026';
const MIRPUR = 'BD3026M26';

let admin: ApiSession;
let product: { id: string; medium: string; large: string };
let smsBefore: Record<string, unknown>;
const offers: string[] = [];
const reviewTexts: string[] = [];

const stamp = () => `${Date.now() % 1_000_000}${Math.floor(Math.random() * 90 + 10)}`;

/** This spec's product: two variations at the same price, a long Bangla name. Made once. */
async function ensureProduct(): Promise<typeof product> {
    const { products } = await admin.query(
        `{ products(options: { filter: { slug: { eq: "${SLUG}" } } }) { items { id variants { id sku } } } }`,
    );
    const found = products.items[0];
    if (found) {
        const id = (sku: string) => found.variants.find((v: { sku: string }) => v.sku === sku).id as string;
        return { id: found.id, medium: id('PW-OFFER-M'), large: id('PW-OFFER-L') };
    }
    const { createProduct } = await admin.query(
        `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
        {
            input: {
                translations: [
                    { languageCode: 'bn', name: NAME, slug: SLUG, description: '' },
                    { languageCode: 'en', name: 'Playwright offer panjabi', slug: SLUG, description: '' },
                ],
            },
        },
    );
    const { createProductOptionGroup: group } = await admin.query(
        `mutation ($input: CreateProductOptionGroupInput!) {
            createProductOptionGroup(input: $input) { id options { id code } }
        }`,
        {
            input: {
                code: `pw-offer-size-${stamp()}`,
                translations: [
                    { languageCode: 'bn', name: 'সাইজ' },
                    { languageCode: 'en', name: 'Size' },
                ],
                options: [
                    {
                        code: 'medium',
                        translations: [
                            { languageCode: 'bn', name: 'মিডিয়াম' },
                            { languageCode: 'en', name: 'Medium' },
                        ],
                    },
                    {
                        code: 'large',
                        translations: [
                            { languageCode: 'bn', name: 'লার্জ' },
                            { languageCode: 'en', name: 'Large' },
                        ],
                    },
                ],
            },
        },
    );
    await admin.query(
        `mutation ($productId: ID!, $groupId: ID!) {
            addOptionGroupToProduct(productId: $productId, optionGroupId: $groupId) { id }
        }`,
        { productId: createProduct.id, groupId: group.id },
    );
    const option = (code: string) =>
        group.options.find((o: { code: string }) => o.code === code).id as string;
    const { createProductVariants } = await admin.query(
        `mutation ($input: [CreateProductVariantInput!]!) { createProductVariants(input: $input) { id sku } }`,
        {
            input: [
                ['PW-OFFER-M', 'medium', 'মিডিয়াম', 'Medium'],
                ['PW-OFFER-L', 'large', 'লার্জ', 'Large'],
            ].map(([sku, code, bn, en]) => ({
                productId: createProduct.id,
                sku,
                price: 125000,
                stockOnHand: 1_000_000,
                optionIds: [option(code!)],
                translations: [
                    { languageCode: 'bn', name: `${NAME} ${bn}` },
                    { languageCode: 'en', name: `Playwright offer panjabi ${en}` },
                ],
            })),
        },
    );
    const id = (sku: string) =>
        createProductVariants.find((v: { sku: string }) => v.sku === sku).id as string;
    return { id: createProduct.id, medium: id('PW-OFFER-M'), large: id('PW-OFFER-L') };
}

async function setReviewSms(enabled: boolean) {
    const { bdSmsSettings } = await admin.query('{ bdSmsSettings }');
    smsBefore ??= bdSmsSettings;
    const input = enabled
        ? {
              ...bdSmsSettings,
              // The test may run at night: the SMS is written at once either way, sent or scheduled.
              events: { ...bdSmsSettings.events, review: { ...bdSmsSettings.events.review, enabled: true } },
          }
        : smsBefore;
    const { updateBdSmsSettings } = await admin.query(
        'mutation ($input: JSON!) { updateBdSmsSettings(input: $input) { errors { path code } } }',
        { input },
    );
    expect(updateBdSmsSettings.errors).toEqual([]);
}

/** Confirms, packs, ships and delivers an order, then returns the token of its review link. */
async function deliverAndGetReviewToken(code: string): Promise<string> {
    const { orders } = await admin.query(
        'query ($code: String!) { orders(options: { filter: { code: { eq: $code } } }) { items { id } } }',
        { code },
    );
    const orderId = orders.items[0].id as string;
    for (const step of ['confirmBdOrder', 'packBdOrder', 'markBdOrderShipped', 'markBdOrderDelivered']) {
        const extra = step === 'confirmBdOrder' ? ', ignoreStockWarning: true' : '';
        const result = await admin.query(
            `mutation ($id: ID!) { ${step}(input: { orderId: $id${extra} }) {
                ... on Order { id } ... on BdOrderActionError { reason message } } }`,
            { id: orderId },
        );
        if (result[step].reason) throw new Error(`${step}: ${result[step].reason} ${result[step].message}`);
    }
    let token: string | undefined;
    await expect
        .poll(
            async () => {
                const { bdSmsMessages } = await admin.query(
                    'query ($id: ID!) { bdSmsMessages(orderId: $id) { event body } }',
                    { id: orderId },
                );
                const sms = bdSmsMessages.find((message: { event: string }) => message.event === 'review');
                token = /\/r\/([A-Za-z0-9_-]{20,32})/.exec(sms?.body ?? '')?.[1];
                return !!token;
            },
            { timeout: 15_000 },
        )
        .toBe(true);
    return token!;
}

/** The storefront's checkout form in Bangla, by field name (the labels are the shopper's). */
async function fillCheckout(page: Page, phone: string) {
    const started = Date.now();
    await page.locator('#name').fill('পিডব্লিউ সালমা');
    await page.locator('#phone').fill(phone);
    await page.locator('[name="districtId"]').selectOption(DHAKA);
    await expect(page.locator(`[name="thanaId"] option[value="${MIRPUR}"]`)).toHaveCount(1);
    await page.locator('[name="thanaId"]').selectOption(MIRPUR);
    await page.locator('[name="streetLine1"]').fill('বাসা ১২, রোড ৫, মিরপুর ১০');
    await expect(page.locator('[data-part="summary"]')).toContainText('৳60');
    // Forms sent within 3 seconds look like a bot to the core (phase 11).
    await page.waitForTimeout(Math.max(0, 3200 - (Date.now() - started)));
}

const phoneWidth = (page: Page) => page.setViewportSize({ width: 390, height: 844 });
const noSidewaysScroll = async (page: Page) =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
const shot = async (page: Page, name: string) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
};

test.beforeAll(async () => {
    admin = await adminSession();
    await ensureCheckoutFixtures(admin);
    product = await ensureProduct();
    await setReviewSms(true);
});

test.afterAll(async () => {
    // Left as found: the review SMS as it was, this spec's offers deleted, its reviews taken down.
    await setReviewSms(false);
    for (const id of offers)
        await admin.query('mutation ($id: ID!) { deleteBdQuantityOffer(id: $id) }', { id });
    const { bdReviews } = await admin.query(
        'query ($id: ID!) { bdReviews(productId: $id, take: 100) { items { id text status } } }',
        { id: product.id },
    );
    const mine = (bdReviews.items as Array<{ id: string; text: string; status: string }>).filter(
        review => reviewTexts.some(text => review.text.includes(text)) && review.status !== 'rejected',
    );
    if (mine.length) {
        await admin.query('mutation ($ids: [ID!]!) { setBdReviewStatus(ids: $ids, status: "rejected") }', {
            ids: mine.map(review => review.id),
        });
    }
});

test.describe('quantity offers', () => {
    test('an offer made in the admin: "2 pieces" on a phone, with another variation, at the offer price through checkout', async ({
        page,
    }) => {
        test.setTimeout(90_000);
        const errors = watchForErrors(page);
        const name = `PW দুটি নিলে কম ${stamp()}`;
        await signIn(page, 'bn');
        await page.goto('/admin/marketing/quantity-offers');
        await expect(page.getByRole('heading', { name: 'পরিমাণ অফার', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'পরিমাণ অফার যোগ করুন' }).click();
        await expect(page.getByRole('heading', { name: 'নতুন পরিমাণ অফার' })).toBeVisible();
        await page.getByLabel('নাম', { exact: true }).fill(name);
        // One product, chosen in the picker.
        await page.getByRole('button', { name: 'পণ্য বেছে নিন' }).click();
        await page.getByLabel('নাম দিয়ে পণ্য খুঁজুন').fill('প্লেরাইট অফার');
        await page.getByRole('button', { name: new RegExp(NAME.slice(0, 20)) }).click();
        await expect(page.getByText(NAME, { exact: true })).toBeVisible();
        // The form starts with "1" and "2": a price for each, "1" chosen first.
        const options = page.locator('fieldset').filter({ has: page.getByLabel('কয়টি') });
        await expect(options).toHaveCount(2);
        await options.nth(0).getByLabel('সবগুলোর দাম').fill('1250');
        await options.nth(1).getByLabel('সবগুলোর দাম').fill('2300');
        await options.nth(0).getByLabel('শুরুতে বাছাই করা').check();
        // The label and the dates sit under "More" until one is set.
        await expect(page.getByLabel(/লেবেল \(বাংলা\)/).first()).toBeHidden();
        await page.getByRole('button', { name: /লেবেল ও তারিখ/ }).click();
        await page.getByLabel('২টি-এর লেবেল (বাংলা)').fill('জনপ্রিয়');
        // A mistake first: the same number of pieces twice is refused, on that row.
        await options.nth(1).getByLabel('কয়টি').fill('1');
        await page.getByRole('button', { name: 'সেভ করুন' }).click();
        await expect(options.nth(1)).toContainText('এটি একবারের বেশি ব্যবহার হয়েছে।');
        await options.nth(1).getByLabel('কয়টি').fill('2');
        await page.getByRole('button', { name: 'সেভ করুন' }).click();
        await expect(page.getByRole('status').filter({ hasText: 'পরিমাণ অফার সেভ হয়েছে।' })).toBeVisible();
        await expect(page).toHaveURL(/\/marketing\/quantity-offers\/\d+$/);
        offers.push(page.url().split('/').pop()!);
        await page.goto('/admin/marketing/quantity-offers');
        const row = page.getByRole('row').filter({ hasText: name });
        await expect(row).toContainText('চালু');
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            await page.evaluate(() => window.innerWidth),
        );
        expect(errors).toEqual([]);

        // The storefront, at phone width, in Bangla (the store's default language).
        await phoneWidth(page);
        await page.goto(PRODUCT);
        const offer = page.locator('.quantity-offer');
        await expect(offer.getByText('কয়টি নেবেন?')).toBeVisible();
        // The options are in the page as it arrives: the quantity box is gone, "1" is chosen.
        await expect(page.locator('[data-buy-form] input[type="number"]')).toHaveCount(0);
        await expect(offer.locator('input[value="1"]')).toBeChecked();
        await expect(offer.locator('.offer-option').nth(1)).toContainText('৳2,300');
        await expect(offer.locator('.offer-option').nth(1)).toContainText('৳200 সাশ্রয়');
        await expect(offer.locator('.offer-label')).toHaveText('জনপ্রিয়');
        // A rectangle label, never a pill.
        expect(
            Number.parseFloat(
                await offer.locator('.offer-label').evaluate(el => getComputedStyle(el).borderRadius),
            ),
        ).toBeLessThanOrEqual(4);
        // The second piece's variation shows only once "2 pieces" is chosen.
        const second = offer.locator('select[name="piece-2-2"]');
        await expect(second).toBeHidden();
        await offer.getByText('2টি', { exact: false }).first().click();
        await expect(offer.locator('input[value="2"]')).toBeChecked();
        await expect(second).toBeVisible();
        await second.selectOption({ label: 'লার্জ' });
        await noSidewaysScroll(page);
        await shot(page, `offer-${test.info().project.name}-390`);
        await page.locator('[data-buy-form] button[value="buy"]').click();
        await expect(page).toHaveURL(/\/checkout\/$/);
        const summary = () => page.locator('[data-part="summary"]');
        // One medium and one large, ৳2,500 together; the offer takes ৳200 off, by its name.
        await expect(summary()).toContainText('মিডিয়াম');
        await expect(summary()).toContainText('লার্জ');
        await expect(summary().locator('.summary-totals')).toContainText(name);
        await expect(summary().locator('.summary-totals')).toContainText('-৳200');
        await noSidewaysScroll(page);
        await fillCheckout(page, randomPhone());
        // ৳2,300 for the two and ৳60 delivery.
        await expect(summary().locator('.summary-total')).toContainText('৳2,360');
        await page.locator('[data-place]').click();
        await expect(page).toHaveURL(/\/checkout\/thank-you\/\?order=/);
        await expect(page.locator('.checkout-summary .summary-total')).toContainText('৳2,360');
        await expect(page.locator('.checkout-summary')).toContainText(name);
    });

    test('without JavaScript the form still orders the chosen quantity at the offer price', async ({
        browser,
    }) => {
        const context = await browser.newContext({
            javaScriptEnabled: false,
            viewport: { width: 390, height: 844 },
        });
        const page = await context.newPage();
        await page.goto(PRODUCT);
        const offer = page.locator('.quantity-offer');
        await expect(offer.locator('input[type="radio"]')).toHaveCount(2);
        await offer.locator('input[value="2"]').check();
        await page.locator('[data-buy-form] button[value="add"]').click();
        await expect(page).toHaveURL(/\/cart\/$/);
        // Two of the variation chosen above, at ৳2,300 for both.
        await expect(page.locator('.cart-subtotal')).toContainText('৳2,300');
        await context.close();
    });
});

test.describe('reviews', () => {
    test('a review through the SMS link on a phone, approved in the admin, shows on the product page with its structured data', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        const logged = watchForErrors(page);
        // The form answers 422 (no rating yet) and 410 (link used) on purpose; the browser logs both.
        const errors = () => logged.filter(error => !/status of (422|410)/.test(error));
        const phone = randomPhone();
        const marker = `পিডব্লিউ-${stamp()}`;
        const text = `${marker} <b>কাপড় খুব ভালো</b>, মাপও ঠিক।\nআবার কিনব।`;
        reviewTexts.push(marker);
        const code = await placePhoneOrder({ variantId: product.medium, name: 'পিডব্লিউ করিম', phone });
        const token = await deliverAndGetReviewToken(code);

        // The link from the SMS, on a phone, in Bangla. No sign-in.
        await phoneWidth(page);
        await page.goto(`${SITE}/r/${token}/`);
        await expect(page.getByRole('heading', { name: 'আপনার অর্ডারের রিভিউ দিন' })).toBeVisible();
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
        await expect(page.locator('.review-product-head')).toContainText(NAME);
        // The name on the order is suggested; the shopper may change it.
        await expect(page.getByLabel('আপনার নাম')).toHaveValue('পিডব্লিউ করিম');
        // Sent without a rating: asked for one, nothing saved.
        await page.getByRole('button', { name: 'রিভিউ পাঠান' }).click();
        await expect(page.getByRole('alert')).toHaveText('অন্তত একটি পণ্যের রেটিং দিন।');
        await page.getByText('5 · খুব ভালো').click();
        await page.getByLabel('আপনার মতামত (ঐচ্ছিক)').fill(text);
        const photo = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#1f6f5b' } })
            .jpeg()
            .toBuffer();
        await page
            .getByLabel('ছবি (ঐচ্ছিক, সর্বোচ্চ ৩টি)')
            .setInputFiles({ name: 'review.jpg', mimeType: 'image/jpeg', buffer: photo });
        await noSidewaysScroll(page);
        await shot(page, `review-form-${test.info().project.name}-390`);
        await page.getByRole('button', { name: 'রিভিউ পাঠান' }).click();
        await expect(page.getByRole('heading', { name: 'রিভিউয়ের জন্য ধন্যবাদ' })).toBeVisible();
        // The store reads reviews first (the default): it isn't on the product page yet.
        await expect(page.getByText('একবার দেখে নিয়ে আমরা এটি প্রকাশ করব।')).toBeVisible();
        await page.goto(PRODUCT);
        await expect(page.getByText(marker)).toHaveCount(0);
        // The link works once.
        await page.goto(`${SITE}/r/${token}/`);
        await expect(page.getByRole('alert')).toHaveText('আপনি আগেই রিভিউ দিয়েছেন। ধন্যবাদ।');
        await expect(page.getByRole('button', { name: 'রিভিউ পাঠান' })).toHaveCount(0);
        expect(errors()).toEqual([]);

        // The admin's queue, in Bangla, at this project's own size.
        await page.setViewportSize(
            test.info().project.name === 'phone' ? { width: 412, height: 839 } : { width: 1280, height: 720 },
        );
        await signIn(page, 'bn');
        await page.goto('/admin/products/reviews');
        await expect(page.getByRole('heading', { name: 'রিভিউ', exact: true })).toBeVisible();
        const row = page.getByRole('row').filter({ hasText: marker });
        await expect(row).toContainText('যাচাইকৃত ক্রেতা');
        await expect(row).toContainText('পিডব্লিউ করিম');
        // The markup the shopper typed is text here too.
        await expect(row).toContainText('<b>কাপড় খুব ভালো</b>');
        await expect(row.locator('b')).toHaveCount(0);
        await expect(row.getByRole('img', { name: 'রিভিউয়ের ছবি' })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            await page.evaluate(() => window.innerWidth),
        );
        await row.getByRole('button', { name: 'অনুমোদন করুন' }).click();
        await expect(
            page.getByRole('status').filter({ hasText: 'অনুমোদিত হয়েছে। এখন পণ্যের পেজে দেখাবে।' }),
        ).toBeVisible();
        await expect(page.getByRole('row').filter({ hasText: marker })).toHaveCount(0);
        await page.getByRole('tab', { name: 'অনুমোদিত' }).click();
        await expect(page.getByRole('row').filter({ hasText: marker })).toBeVisible();
        expect(errors()).toEqual([]);

        // The product page, at phone width.
        await phoneWidth(page);
        await page.goto(PRODUCT);
        const reviews = page.locator('#reviews');
        await expect(reviews.getByRole('heading', { name: 'গ্রাহকদের রিভিউ' })).toBeVisible();
        const review = reviews.locator('.product-review').filter({ hasText: marker });
        await expect(review).toContainText('পিডব্লিউ করিম');
        await expect(review).toContainText('যাচাইকৃত ক্রেতা');
        // Plain text: the tags show as typed, nothing became an element, the line break is kept.
        await expect(review.locator('.product-review-text')).toHaveText(text);
        await expect(review.locator('.product-review-text b')).toHaveCount(0);
        expect(
            await review.locator('.product-review-text').evaluate(el => getComputedStyle(el).whiteSpace),
        ).toBe('pre-line');
        await expect(review.getByRole('img', { name: 'পাঁচের মধ্যে 5' })).toBeVisible();
        // The photo: our WebP sizes once the worker has made them, with its size and lazy loading.
        const image = review.locator('.product-review-photos img');
        await expect(image).toHaveAttribute('loading', 'lazy');
        await expect(image).toHaveAttribute('width', /\d+/);
        await expect(image).toHaveAttribute('height', /\d+/);
        await expect
            .poll(
                async () => {
                    await page.reload();
                    return image.getAttribute('srcset');
                },
                { timeout: 20_000 },
            )
            .toMatch(/\.webp \d+w/);
        // The average under the title links to the list.
        await expect(page.locator('.rating-summary')).toHaveAttribute('href', '#reviews');
        await expect(page.locator('.rating-summary')).toContainText('রিভিউ');
        // Structured data: a rating and the review, from approved real reviews.
        const data = await page.locator('script[type="application/ld+json"]').allTextContents();
        const productData = data.map(json => JSON.parse(json)).find(item => item['@type'] === 'Product');
        expect(productData.aggregateRating).toMatchObject({ '@type': 'AggregateRating', bestRating: 5 });
        expect(productData.aggregateRating.reviewCount).toBeGreaterThanOrEqual(1);
        const listed = productData.review.find((item: { reviewBody?: string }) =>
            item.reviewBody?.includes(marker),
        );
        expect(listed).toMatchObject({
            '@type': 'Review',
            author: { '@type': 'Person', name: 'পিডব্লিউ করিম' },
            reviewRating: { ratingValue: 5 },
        });
        // No pills, no shadows: stars are our own icons in the text colour.
        expect(await review.locator('.rating-stars svg').count()).toBe(5);
        await noSidewaysScroll(page);
        expect(errors()).toEqual([]);
        await shot(page, `product-${test.info().project.name}-390`);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(PRODUCT);
        await expect(page.locator('#reviews')).toBeVisible();
        await shot(page, `product-${test.info().project.name}-1280`);
    });
});
