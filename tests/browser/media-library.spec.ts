import { LANDING_TEMPLATES } from '@ecommbd/sections';
import { expect, type Page, test } from '@playwright/test';
import path from 'node:path';
import sharp from 'sharp';
import { signIn, watchForErrors } from './support/admin-ui';
import { createSalesPage, type TestSalesPage } from './support/sales';
import { waitForStorefront } from './support/sections';
import { adminSession, type ApiSession } from './support/store-api';

/**
 * The media library (roadmap phase 29), against the running core and storefront, in Bangla:
 * - a picture is uploaded in Products → Media library and given a description in both languages
 *   (desktop and phone);
 * - it is chosen from the library on a product (both) and, in the page editor, on a sales page
 *   (desktop), without uploading it again; the storefront's product page and sales page show it
 *   with its description as `alt`, in Bangla and in English;
 * - deleting it says where it is used and asks first; confirmed, it is taken off those places.
 */

const SITE = process.env.STOREFRONT_URL ?? 'http://localhost:4321';
/** Set to a folder to keep screenshots. */
const SHOTS = process.env.SHOTS_DIR;
const PRODUCT_SLUG = 'media-test-saree';
const SALES_SLUG = 'media-test-offer';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in tests.
type Json = any;

let admin: ApiSession;
let productId: string;
let salesPage: TestSalesPage;

/** A screenshot of the whole page, or of the screen when a dialog is open (after its 120 ms fade). */
const shot = async (page: Page, name: string, dialog = false) => {
    if (!SHOTS) return;
    if (dialog) await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: !dialog });
};
const noSidewaysScroll = async (page: Page) =>
    expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);

/** This run's picture: one per project, so the desktop and phone runs don't share one. */
const fileName = () => `media-test-${test.info().project.name}.png`;
const description = () => ({
    bn: `নীল জামদানি শাড়ি, ভাঁজ করা (${test.info().project.name})`,
    en: `Blue Jamdani saree, folded (${test.info().project.name})`,
});

async function ensureProduct() {
    const { products } = await admin.query(
        'query ($slug: String!) { products(options: { filter: { slug: { eq: $slug } } }) { items { id } } }',
        { slug: PRODUCT_SLUG },
    );
    if (products.items[0]) return products.items[0].id as string;
    const { createProduct } = await admin.query(
        'mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }',
        {
            input: {
                translations: [
                    { languageCode: 'en', name: 'Media test saree', slug: PRODUCT_SLUG, description: '' },
                    { languageCode: 'bn', name: 'মিডিয়া টেস্ট শাড়ি', slug: PRODUCT_SLUG, description: '' },
                ],
            },
        },
    );
    await admin.query(
        'mutation ($input: [CreateProductVariantInput!]!) { createProductVariants(input: $input) { id } }',
        {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'MEDIA-TEST-1',
                    price: 250_000,
                    stockOnHand: 100,
                    translations: [
                        { languageCode: 'en', name: 'Media test saree' },
                        { languageCode: 'bn', name: 'মিডিয়া টেস্ট শাড়ি' },
                    ],
                },
            ],
        },
    );
    return createProduct.id as string;
}

/** The sales page, with its hero set to show "another image" (none chosen yet). */
async function ensureSalesPage() {
    const { bdSalesPages } = await admin.query(
        'query ($search: String) { bdSalesPages(search: $search) { items { id slug layoutId settings } } }',
        { search: 'মিডিয়া টেস্ট অফার' },
    );
    const page: TestSalesPage =
        bdSalesPages.items.find((item: Json) => item.slug === SALES_SLUG) ??
        (await createSalesPage(admin, {
            title: 'মিডিয়া টেস্ট অফার',
            slug: SALES_SLUG,
            template: LANDING_TEMPLATES[0]!.id,
            productId,
        }));
    const { bdPageLayout } = await admin.query(
        'query ($id: ID) { bdPageLayout(type: "landing", pageId: $id) { id draft draftRevision } }',
        { id: page.id },
    );
    const draft = bdPageLayout.draft as { sections: Json[] };
    // One hero: a run that failed half-way may have left a second one behind (or a block of one).
    const first = draft.sections.findIndex(section => section.type === 'sales-hero');
    draft.sections = draft.sections.filter(
        (section, index) =>
            (section.type !== 'sales-hero' || index === first) &&
            !(section.type === 'custom' && JSON.stringify(section).includes('"sales-hero"')),
    );
    for (const section of draft.sections) {
        if (section.type === 'sales-hero')
            section.settings = { ...section.settings, media: 'image', image: null };
    }
    await admin.query(
        `mutation ($id: ID!, $document: JSON!, $base: Int!) {
            saveBdLayoutDraft(layoutId: $id, document: $document, baseRevision: $base, force: true) { errors { code } }
        }`,
        { id: bdPageLayout.id, document: draft, base: bdPageLayout.draftRevision },
    );
    return page;
}

async function libraryCount(name: string) {
    const { bdMediaLibrary } = await admin.query(
        'query ($search: String) { bdMediaLibrary(search: $search) { totalItems items { id } } }',
        { search: name },
    );
    return bdMediaLibrary as { totalItems: number; items: Array<{ id: string }> };
}

test.beforeAll(async () => {
    test.setTimeout(120_000);
    admin = await adminSession();
    productId = await ensureProduct();
    salesPage = await ensureSalesPage();
});

test.describe.configure({ mode: 'serial' });

test('uploads a picture in the media library and describes it, in Bangla', async ({ page }) => {
    test.setTimeout(60_000);
    const errors = watchForErrors(page);
    const project = test.info().project.name;
    // A picture left by an earlier run of this test is deleted first, so the run starts clean.
    for (const old of (await libraryCount(fileName())).items) {
        await admin.query('mutation ($id: ID!) { deleteBdMedia(id: $id, confirm: true) { deleted } }', {
            id: old.id,
        });
    }
    await signIn(page, 'bn');
    await page.goto('/admin/products/media');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('ছবির লাইব্রেরি');
    const picture = await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#1f4e8c' } })
        .png()
        .toBuffer();
    await page
        .locator('input[type="file"]')
        .setInputFiles({ name: fileName(), mimeType: 'image/png', buffer: picture });
    await expect(page.getByText('ছবি আপলোড হয়েছে।')).toBeVisible();
    // Straight to its details, to write the description.
    const details = page.getByRole('dialog', { name: 'ছবির তথ্য' });
    await expect(details).toContainText(fileName());
    await expect(details).toContainText('৯০০ × ১২০০ পিক্সেল');
    await expect(details).toContainText('এখনো কোথাও ব্যবহার হয়নি।');
    await details.getByLabel('বাংলায় বর্ণনা').fill(description().bn);
    await details.getByLabel('ইংরেজিতে বর্ণনা').fill(description().en);
    await details.getByRole('button', { name: 'বর্ণনা সেভ করুন' }).click();
    await expect(page.getByText('বর্ণনা সেভ হয়েছে।')).toBeVisible();
    await shot(page, `media-details-${project}-bn`, true);
    await details.getByRole('button', { name: 'বন্ধ করুন' }).last().click();
    // Found by its Bangla description.
    await page
        .getByRole('searchbox', { name: 'ফাইলের নাম বা বর্ণনা দিয়ে খুঁজুন' })
        .fill('জামদানি শাড়ি, ভাঁজ');
    await expect(page.getByRole('button', { name: `${fileName()} খুলুন` })).toBeVisible();
    await page.getByRole('searchbox').fill('');
    await page.getByRole('tab', { name: 'ব্যবহার হয়নি' }).click();
    await expect(page.getByRole('button', { name: `${fileName()} খুলুন` })).toBeVisible();
    await page.getByRole('tab', { name: 'সব ছবি' }).click();
    await shot(page, `media-library-${project}-bn`);
    if (project === 'phone') await noSidewaysScroll(page);
    expect((await libraryCount(fileName())).totalItems).toBe(1);
    expect(errors).toEqual([]);
});

test('chooses it from the library on a product, without uploading it again', async ({ page }) => {
    test.setTimeout(60_000);
    const errors = watchForErrors(page);
    const project = test.info().project.name;
    const [uploaded] = (await libraryCount(fileName())).items;
    await signIn(page, 'bn');
    await page.goto(`/admin/products/${productId}`);
    await expect(page.getByLabel('বাংলায় নাম')).toHaveValue('মিডিয়া টেস্ট শাড়ি');
    await page.getByRole('button', { name: 'লাইব্রেরি থেকে' }).first().click();
    const picker = page.getByRole('dialog', { name: 'একটি ছবি বেছে নিন' });
    await picker.getByRole('searchbox').fill(fileName());
    await expect(picker.getByRole('button', { name: `${fileName()} নিন` })).toBeVisible();
    await expect(picker.getByRole('button', { name: / নিন$/ })).toHaveCount(1);
    await shot(page, `media-picker-${project}-bn`, true);
    if (project === 'phone') await noSidewaysScroll(page);
    await picker.getByRole('button', { name: `${fileName()} নিন` }).click();
    await expect(picker).toBeHidden();
    // The field now shows the chosen picture, with "Upload new" and "From library" beside it.
    const images = page.locator('section', { has: page.getByRole('heading', { name: 'ছবি', exact: true }) });
    await expect(images.getByRole('button', { name: 'লাইব্রেরি থেকে' }).first()).toBeVisible();
    if (SHOTS) await images.screenshot({ path: path.join(SHOTS, `media-picker-field-${project}-bn.png`) });
    await page.getByRole('button', { name: 'পণ্য সেভ করুন' }).click();
    await expect(page.getByText('পণ্য সেভ হয়েছে।')).toBeVisible();
    const { product } = await admin.query('query ($id: ID!) { product(id: $id) { featuredAsset { id } } }', {
        id: productId,
    });
    expect(product.featuredAsset.id).toBe(uploaded!.id);
    expect((await libraryCount(fileName())).totalItems).toBe(1);

    // The storefront shows it with its description, in each language.
    const bnUrl = `${SITE}/product/${PRODUCT_SLUG}/`;
    await waitForStorefront(bnUrl, html => html.includes(description().bn), 20_000);
    await page.goto(bnUrl);
    await expect(page.locator('img.product-main-image')).toHaveAttribute('alt', description().bn);
    await page.goto(`${SITE}/en/product/${PRODUCT_SLUG}/`);
    await expect(page.locator('img.product-main-image')).toHaveAttribute('alt', description().en);
    expect(errors).toEqual([]);
});

test('chooses the same picture for a sales page in the page editor', async ({ page, isMobile }) => {
    test.skip(isMobile, 'The page editor is used on a computer; phones did the product form');
    test.setTimeout(90_000);
    const errors = watchForErrors(page);
    const [uploaded] = (await libraryCount(fileName())).items;
    await signIn(page, 'bn');
    await page.goto(`/admin/store/design/landing/${salesPage.id}`);
    const preview = page.frameLocator('iframe[title="পেজের প্রিভিউ"]');
    await expect(preview.locator('body[data-preview="editor"]')).toBeAttached({ timeout: 15_000 });
    // Chosen in Structure (কাঠামো): the Add panel's tile of the same name would add another one.
    await page.getByRole('button', { name: 'কাঠামো', exact: true }).click();
    await page
        .getByRole('region', { name: 'কাঠামো' })
        .getByRole('button', { name: /^সেলস হিরো/ })
        .first()
        .click();
    await page.getByRole('button', { name: 'লাইব্রেরি থেকে' }).first().click();
    const picker = page.getByRole('dialog', { name: 'একটি ছবি বেছে নিন' });
    await picker.getByRole('searchbox').fill('জামদানি');
    await picker.getByRole('button', { name: `${fileName()} নিন` }).click();
    await expect(picker).toBeHidden();
    await expect(preview.locator('.sales-hero-media img')).toHaveAttribute('alt', description().bn, {
        timeout: 15_000,
    });
    await page.getByRole('button', { name: 'পাবলিশ করুন' }).click();
    await expect(page.getByText('পাবলিশ হয়েছে। কয়েক সেকেন্ডের মধ্যে লাইভ পেজ বদলে যাবে।')).toBeVisible();
    expect((await libraryCount(fileName())).totalItems).toBe(1);

    const url = `${SITE}/s/${SALES_SLUG}/`;
    await waitForStorefront(url, html => html.includes(description().bn), 20_000);
    await page.goto(url);
    const hero = page.locator('.sales-hero-media img');
    await expect(hero).toHaveAttribute('alt', description().bn);
    expect(await hero.getAttribute('src')).toBeTruthy();
    const { bdMedia } = await admin.query('query ($id: ID!) { bdMedia(id: $id) { uses { kind name } } }', {
        id: uploaded!.id,
    });
    expect(bdMedia.uses).toEqual(
        expect.arrayContaining([
            { kind: 'product', name: 'মিডিয়া টেস্ট শাড়ি' },
            { kind: 'salesPage', name: 'মিডিয়া টেস্ট অফার' },
        ]),
    );
    expect(errors.filter(error => !/frame-ancestors|Content Security Policy/.test(error))).toEqual([]);
});

test('deleting it says where it is used, asks first, then takes it off the product', async ({ page }) => {
    test.setTimeout(60_000);
    const errors = watchForErrors(page);
    const project = test.info().project.name;
    await signIn(page, 'bn');
    await page.goto('/admin/products/media');
    await page.getByRole('searchbox', { name: 'ফাইলের নাম বা বর্ণনা দিয়ে খুঁজুন' }).fill(fileName());
    await page.getByRole('button', { name: `${fileName()} খুলুন` }).click();
    const details = page.getByRole('dialog', { name: 'ছবির তথ্য' });
    await expect(details.getByTestId('media-uses')).toContainText('মিডিয়া টেস্ট শাড়ি');
    await details.getByRole('button', { name: 'ছবি মুছুন' }).click();
    const warning = page.getByRole('dialog', { name: 'এই ছবিটি ব্যবহার হচ্ছে' });
    await expect(warning).toContainText('পণ্য');
    await expect(warning).toContainText('মিডিয়া টেস্ট শাড়ি');
    if (project === 'desktop') await expect(warning).toContainText('মিডিয়া টেস্ট অফার');
    await shot(page, `media-delete-warning-${project}-bn`, true);
    if (project === 'phone') await noSidewaysScroll(page);
    // Not without asking: cancelling keeps it.
    await warning.getByRole('button', { name: 'বাতিল' }).click();
    expect((await libraryCount(fileName())).totalItems).toBe(1);
    await details.getByRole('button', { name: 'ছবি মুছুন' }).click();
    await warning.getByRole('button', { name: 'সব জায়গা থেকে সরিয়ে মুছুন' }).click();
    await expect(page.getByText('ছবি মুছে ফেলা হয়েছে।')).toBeVisible();
    expect((await libraryCount(fileName())).totalItems).toBe(0);
    const { product } = await admin.query('query ($id: ID!) { product(id: $id) { featuredAsset { id } } }', {
        id: productId,
    });
    expect(product.featuredAsset).toBeNull();
    expect(errors).toEqual([]);
});
