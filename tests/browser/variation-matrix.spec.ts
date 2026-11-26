import { expect, type Page, test } from '@playwright/test';
import path from 'node:path';
import { signIn, watchForErrors } from './support/admin-ui';
import { adminSession, type ApiSession, ensureCheckoutFixtures, randomPhone } from './support/store-api';

/**
 * Kinds of variation and the matrix editor (roadmap phase 29), against the running core and
 * storefront:
 * - the kinds screen, and a size × colour product made in the admin (desktop and phone, Bangla,
 *   long Bangla option names): XXL in olive switched off, prices and stock set for all and for one
 *   row, saved as five variations;
 * - the storefront's product page at phone width: one choice per kind, the switched-off
 *   combination can't be picked (it says why), and a chosen combination is bought; without
 *   JavaScript the same choice still reaches the cart.
 */

const SITE = process.env.STOREFRONT_URL ?? 'http://localhost:4321';
/** Set to a folder to keep screenshots. */
const SHOTS = process.env.SHOTS_DIR;
const DHAKA = 'BD3026';
const MIRPUR = 'BD3026M26';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in tests.
type Json = any;
type Name = { bn: string; en: string };

const SIZES: Name[] = [
    { bn: 'এম', en: 'M' },
    { bn: 'এল', en: 'L' },
    { bn: 'অতিরিক্ত বড় (XXL)', en: 'XXL' },
];
const COLOURS: Name[] = [
    { bn: 'লাল', en: 'Red' },
    { bn: 'গাঢ় সবুজ (জলপাই)', en: 'Olive' },
];
const KINDS = '{ bdVariationKinds { id code name { bn en } options { id name { bn en } } } }';
const SAVE_KIND = `mutation ($input: BdVariationKindInput!) {
    saveBdVariationKind(input: $input) { errors { path code } }
}`;

let admin: ApiSession;
/** The product the desktop run makes; the storefront tests buy from it. */
let slug = '';

const shot = async (page: Page, name: string) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
};
const noSidewaysScroll = async (page: Page) =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

/** The store's Size and Colour kinds have the options this test uses (added once, kept). */
async function ensureKindOptions() {
    const { bdVariationKinds } = await admin.query(KINDS);
    for (const [code, wanted] of [
        ['kind:size', SIZES],
        ['kind:colour', COLOURS],
    ] as const) {
        const kind = bdVariationKinds.find((item: Json) => item.code === code);
        if (!kind) throw new Error(`The store has no ${code} kind`);
        const missing = wanted.filter(name => !kind.options.some((option: Json) => option.name.en === name.en));
        if (!missing.length) continue;
        const { saveBdVariationKind } = await admin.query(SAVE_KIND, {
            input: {
                id: kind.id,
                name: kind.name,
                options: [
                    ...kind.options.map((option: Json) => ({ id: option.id, name: option.name })),
                    ...missing.map(name => ({ name })),
                ],
            },
        });
        expect(saveBdVariationKind.errors).toEqual([]);
    }
}

async function fillCheckout(page: Page, phone: string) {
    const started = Date.now();
    await page.locator('#name').fill('পিডব্লিউ সালমা');
    await page.locator('#phone').fill(phone);
    await page.locator('[name="districtId"]').selectOption(DHAKA);
    await expect(page.locator(`[name="thanaId"] option[value="${MIRPUR}"]`)).toHaveCount(1);
    await page.locator('[name="thanaId"]').selectOption(MIRPUR);
    await page.locator('[name="streetLine1"]').fill('বাসা ১২, রোড ৫, মিরপুর ১০');
    // Forms sent within 3 seconds look like a bot to the core (phase 11).
    await page.waitForTimeout(Math.max(0, 3200 - (Date.now() - started)));
}

test.beforeAll(async () => {
    test.setTimeout(120_000);
    admin = await adminSession();
    await ensureCheckoutFixtures(admin);
    await ensureKindOptions();
});

test.describe.configure({ mode: 'serial' });

test('the kinds screen lists Size and Colour with their options, in Bangla', async ({ page }) => {
    const errors = watchForErrors(page);
    await signIn(page, 'bn');
    await page.goto('/admin/products/variation-kinds');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('ভেরিয়েশনের ধরন');
    const sizeCard = page.locator('section', { has: page.getByRole('heading', { name: /^সাইজ/ }) });
    await expect(sizeCard).toContainText('অতিরিক্ত বড় (XXL)');
    const colourCard = page.locator('section', { has: page.getByRole('heading', { name: /^রং/ }) });
    await expect(colourCard).toContainText('গাঢ় সবুজ (জলপাই)');
    // Editing shows the options in order, each with its move and remove buttons.
    await sizeCard.getByRole('button', { name: 'বদলান' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'অতিরিক্ত বড় (XXL) উপরে নিন' })).toBeVisible();
    await shot(page, `kinds-edit-${test.info().project.name}-bn`);
    await dialog.getByRole('button', { name: 'বাতিল' }).click();
    await shot(page, `kinds-${test.info().project.name}-bn`);
    if (test.info().project.name === 'phone') await noSidewaysScroll(page);
    expect(errors).toEqual([]);
});

test('makes a size × colour product in the matrix editor, with XXL in olive switched off', async ({ page }) => {
    test.setTimeout(90_000);
    const errors = watchForErrors(page);
    const project = test.info().project.name;
    const run = `${project}-${Date.now().toString(36)}`;
    const english = `PW Matrix Shirt ${run}`;
    await signIn(page, 'bn');
    await page.goto('/admin/products/new');
    await page.getByLabel('বাংলায় নাম', { exact: true }).fill(`পিডব্লিউ ম্যাট্রিক্স শার্ট ${run}`);
    await page.getByLabel(/^ইংরেজিতে নাম/).fill(english);

    // Size, from the store's list: three options.
    await page.getByRole('button', { name: 'ভেরিয়েশনের ধরন যোগ করুন' }).click();
    let dialog = page.getByRole('dialog');
    await dialog.getByLabel('ভেরিয়েশনের ধরন').selectOption({ label: 'সাইজ' });
    for (const size of SIZES) await dialog.getByLabel(size.bn, { exact: true }).check();
    await dialog.getByRole('button', { name: 'ভেরিয়েশনের ধরন যোগ করুন' }).click();
    await expect(dialog).toBeHidden();

    // Colour: two options; every combination starts on.
    await page.getByRole('button', { name: 'আরেকটি ধরন যোগ করুন' }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel('ভেরিয়েশনের ধরন').selectOption({ label: 'রং' });
    for (const colour of COLOURS) await dialog.getByLabel(colour.bn, { exact: true }).check();
    await dialog.getByRole('button', { name: 'ভেরিয়েশনের ধরন যোগ করুন' }).click();
    await expect(dialog).toBeHidden();

    const sell = (size: Name, colour: Name) => page.getByLabel(`${size.bn} / ${colour.bn} বিক্রি করুন`);
    await expect(sell(SIZES[2]!, COLOURS[1]!)).toBeChecked();
    await sell(SIZES[2]!, COLOURS[1]!).uncheck();
    await expect(page.getByLabel(`${SIZES[2]!.bn} / ${COLOURS[1]!.bn}-এর দাম`)).toHaveCount(0);

    // ৳1,250 and 10 for every variation, then ৳1,300 for L.
    await page.getByRole('button', { name: 'দাম বা স্টক একসাথে দিন', exact: true }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^দাম/).fill('1250');
    await dialog.getByLabel(/^দাম/).blur();
    await dialog.getByLabel(/^স্টক/).fill('১০');
    await dialog.getByRole('button', { name: 'দিন', exact: true }).click();
    await page.getByRole('button', { name: `${SIZES[1]!.bn}-এর দাম বা স্টক একসাথে দিন` }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^দাম/).fill('1300');
    await dialog.getByLabel(/^দাম/).blur();
    await dialog.getByRole('button', { name: 'দিন', exact: true }).click();
    await expect(page.getByLabel(`${SIZES[1]!.bn} / ${COLOURS[0]!.bn}-এর দাম`)).toHaveValue('১,৩০০');
    await expect(page.getByLabel(`${SIZES[0]!.bn} / ${COLOURS[1]!.bn}-এর স্টক`)).toHaveValue('১০');
    if (project === 'phone') await noSidewaysScroll(page);
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'ভেরিয়েশন', exact: true }) });
    if (SHOTS) await card.screenshot({ path: path.join(SHOTS, `matrix-${project}-bn.png`) });

    await page.getByRole('button', { name: 'পণ্য সেভ করুন' }).click();
    await expect(page.getByText('পণ্য সেভ হয়েছে।')).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/products\/\d+$/);
    const id = page.url().split('/').pop()!;
    const { bdProductForm } = await admin.query('query ($id: ID!) { bdProductForm(id: $id) }', { id });
    expect(
        bdProductForm.variants
            .map((variant: Json) => [variant.options.map((option: Name) => option.en).join('/'), variant.price, variant.stock])
            .sort((a: Json[], b: Json[]) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
        ['L/Olive', 130000, 10],
        ['L/Red', 130000, 10],
        ['M/Olive', 125000, 10],
        ['M/Red', 125000, 10],
        ['XXL/Red', 125000, 10],
    ]);
    // Reopened, the switched-off combination shows as not sold.
    await page.reload();
    await expect(sell(SIZES[2]!, COLOURS[1]!)).not.toBeChecked();
    if (project === 'desktop') slug = bdProductForm.name.en.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    expect(errors).toEqual([]);
});

test.describe('the storefront', () => {
    test.beforeEach(({ page }, info) => {
        test.skip(info.project.name !== 'desktop' || !slug, 'Buys the product the desktop run made');
        return page.setViewportSize({ width: 390, height: 844 });
    });

    test('one choice per kind at phone width; the switched-off combination can’t be picked; one is bought', async ({
        page,
    }) => {
        test.setTimeout(60_000);
        const errors = watchForErrors(page);
        const url = `${SITE}/product/${slug}/`;
        await expect.poll(async () => (await fetch(url)).status, { timeout: 20_000 }).toBe(200);
        await page.goto(url);
        const picker = page.locator('[data-kind-picker]');
        const option = (name: string) => picker.locator('label', { has: page.locator('[data-name]', { hasText: name }) });
        await expect(picker.locator('fieldset')).toHaveCount(2);
        await expect(picker.locator('legend').first()).toContainText('সাইজ');
        await option(SIZES[2]!.bn).click();
        const olive = option(COLOURS[1]!.bn);
        await expect(olive.locator('input')).toBeDisabled();
        await expect(olive).toContainText('পাওয়া যায় না');
        await noSidewaysScroll(page);
        await shot(page, 'storefront-two-kinds-phone-bn');
        // L in olive: ৳1,300.
        await option(SIZES[1]!.bn).click();
        await expect(olive.locator('input')).toBeEnabled();
        await olive.click();
        // The store's own digits setting decides Bangla or Latin digits.
        await expect(page.locator('.price-large .price-now')).toContainText(/1,300|১,৩০০/);
        await page.locator('[data-buy-form] button[value="buy"]').click();
        await expect(page).toHaveURL(/\/checkout\/$/);
        const summary = page.locator('[data-part="summary"]');
        await expect(summary).toContainText(`${SIZES[1]!.bn} / ${COLOURS[1]!.bn}`);
        await fillCheckout(page, randomPhone());
        await page.locator('[data-place]').click();
        await expect(page).toHaveURL(/\/checkout\/thank-you\/\?order=/);
        await expect(page.locator('.checkout-summary')).toContainText(`${SIZES[1]!.bn} / ${COLOURS[1]!.bn}`);
        expect(errors).toEqual([]);
    });

    test('without JavaScript the chosen combination reaches the cart, and a switched-off one is refused', async ({
        browser,
    }) => {
        const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        await page.goto(`${SITE}/product/${slug}/`);
        const picker = page.locator('[data-kind-picker]');
        const option = (name: string) => picker.locator('label', { has: page.locator('[data-name]', { hasText: name }) });
        await option(SIZES[0]!.bn).click();
        await option(COLOURS[1]!.bn).click();
        await page.locator('[data-buy-form] button[value="add"]').click();
        await expect(page).toHaveURL(/\/cart\/$/);
        await expect(page.locator('.cart-lines')).toContainText(`${SIZES[0]!.bn} / ${COLOURS[1]!.bn}`);
        await page.goto(`${SITE}/product/${slug}/`);
        await option(SIZES[2]!.bn).click();
        await option(COLOURS[1]!.bn).click();
        await page.locator('[data-buy-form] button[value="add"]').click();
        await expect(page.getByRole('alert')).toContainText('এই কম্বিনেশনটি পাওয়া যায় না');
        await context.close();
    });
});
