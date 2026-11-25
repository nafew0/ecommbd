import { expect, type Page, test } from '@playwright/test';
import { gzipSync } from 'node:zlib';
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
import { ensureStorefrontFixtures, type StorefrontFixtures } from './support/storefront-seed';

/**
 * Store controls (roadmap phase 27), against the running core and storefront:
 * - maintenance mode switched on in the admin: every storefront page answers the "back soon" page
 *   (503, Retry-After, no script), robots.txt and the theme keep working, the cart and checkout are
 *   closed; the staff preview link shows the live store (never stored) until a new link is made;
 *   switched off, the store is back;
 * - "hide from search engines": robots.txt says `Disallow: /`, every page carries `noindex,
 *   nofollow` (meta and header), and the admin's home page warns;
 * - VAT and the invoice logo on a printed invoice;
 * - the storefront switches: cart page instead of the drawer, no breadcrumbs, back to top.
 *
 * The store's settings are put back as they were at the end. Without Varnish in front (the usual
 * local setup), the VCL's part is covered by tests/speed, not here.
 */

const SITE = process.env.STOREFRONT_URL ?? 'http://localhost:4321';
/** Set to a folder to keep screenshots (phone and desktop, Bangla). */
const SHOTS = process.env.SHOTS_DIR;
const enc = (slug: string) => encodeURIComponent(slug.normalize('NFC'));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in tests.
type Json = any;

let admin: ApiSession;
let fixtures: StorefrontFixtures;
let original: { status: Json; print: Json; theme: Json };

const STATUS = '{ bdStoreStatus { settings previewUrl } }';
const SET_STATUS = 'mutation ($input: JSON!) { updateBdStoreStatus(input: $input) { errors { path code } } }';
const SET_PRINT =
    'mutation ($input: JSON!) { updateBdPrintSettings(input: $input) { errors { path code } } }';
const SET_THEME =
    'mutation ($input: JSON!) { updateBdThemeSettings(input: $input) { errors { path code } } }';

async function shot(page: Page, name: string) {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

/** The storefront's answer once its data cache (2 seconds in tests) has caught up. */
async function waitForStatus(url: string, status: number) {
    await expect
        .poll(async () => (await fetch(url, { redirect: 'manual' })).status, { timeout: 20_000 })
        .toBe(status);
}

async function setStatus(patch: Json) {
    const { bdStoreStatus } = await admin.query(STATUS);
    const { updateBdStoreStatus } = await admin.query(SET_STATUS, {
        input: { ...bdStoreStatus.settings, ...patch },
    });
    expect(updateBdStoreStatus.errors).toEqual([]);
}

test.beforeAll(async () => {
    test.setTimeout(180_000);
    admin = await adminSession();
    fixtures = await ensureStorefrontFixtures(admin);
    const { bdStoreStatus, bdPrintSettings, bdThemeSettings } = await admin.query(
        '{ bdStoreStatus { settings } bdPrintSettings bdThemeSettings }',
    );
    original = { status: bdStoreStatus.settings, print: bdPrintSettings, theme: bdThemeSettings };
    // Every test starts with the store open and visible.
    await setStatus({
        maintenance: { enabled: false, message: { bn: '', en: '' }, backBy: null },
        hideFromSearch: false,
    });
    await waitForStatus(`${SITE}/`, 200);
});

test.afterAll(async () => {
    await admin.query(SET_STATUS, { input: original.status });
    await admin.query(SET_PRINT, { input: original.print });
    await admin.query(SET_THEME, { input: original.theme });
});

test.describe.serial('maintenance mode', () => {
    test('closes the store from the admin, shows the "back soon" page and opens again', async ({
        page,
        browser,
        isMobile,
    }, testInfo) => {
        test.setTimeout(120_000);
        const errors = watchForErrors(page);
        await signIn(page, 'bn');
        await page.goto('/admin/store');
        // Online store's overview lists it with what it is for.
        await page
            .getByRole('link', { name: /মেইনটেন্যান্সের জন্য স্টোর বন্ধ রাখুন, বা সার্চ ইঞ্জিন/ })
            .click();
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('স্টোরের অবস্থা');
        await expect(page.getByTestId('store-state')).toHaveText('খোলা');
        await page
            .getByRole('switch', { name: 'মেইনটেন্যান্সের জন্য স্টোর বন্ধ রাখুন' })
            .check({ force: true });
        await page.getByLabel('বার্তা (বাংলায়)').fill('নতুন ঈদ কালেকশন সাজানো হচ্ছে। রাত ৮টায় ফিরছি।');
        await page.getByLabel('কখন খুলবে').fill('2030-01-01T20:00');
        await page.getByRole('button', { name: 'পরিবর্তন সেভ করুন' }).click();
        await expect(page.getByText('স্টোরের অবস্থা সেভ হয়েছে।')).toBeVisible();
        // Saved: nothing left to save.
        await expect(page.getByRole('region', { name: 'কিছু পরিবর্তন এখনো সেভ হয়নি' })).toBeHidden();
        await expect(page.getByTestId('store-state')).toHaveText('বন্ধ');
        await expect(page.getByText(/আপনার স্টোর এখন বন্ধ/)).toBeVisible();
        const previewUrl = await page.getByTestId('preview-url').inputValue();
        expect(previewUrl).toMatch(/\/\?store-preview=[\w-]{43}$/);
        await shot(page, `store-status-admin-${testInfo.project.name}-bn`);

        // Shoppers: the "back soon" page, 503 with Retry-After, no script, in Bangla first.
        await waitForStatus(`${SITE}/`, 503);
        const home = await fetch(`${SITE}/`);
        expect(home.headers.get('retry-after')).toBe('86400');
        expect(home.headers.get('cache-control')).toBe('no-store');
        expect(home.headers.get('x-store-maintenance')).toBe('1');
        const shopper = await browser.newPage({
            ...(isMobile ? { viewport: { width: 390, height: 844 } } : {}),
        });
        const answer = await shopper.goto(`${SITE}/`);
        expect(answer?.status()).toBe(503);
        await expect(shopper.getByRole('heading', { level: 1 })).toHaveText('শিগগিরই ফিরছি');
        await expect(shopper.getByText('নতুন ঈদ কালেকশন সাজানো হচ্ছে। রাত ৮টায় ফিরছি।')).toBeVisible();
        await expect(shopper.getByText(/০১\/০১\/২০৩০ ২০:০০|01\/01\/2030 20:00/).first()).toBeVisible();
        await expect(shopper.getByRole('heading', { name: 'We’ll be back soon' })).toBeVisible();
        expect(await shopper.locator('script').count()).toBe(0);
        // Nothing sticks out sideways on a phone.
        expect(await shopper.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
            true,
        );
        await shot(shopper, `maintenance-${testInfo.project.name}-bn`);
        const english = await shopper.goto(`${SITE}/en/product/${fixtures.panjabi.en}/`);
        expect(english?.status()).toBe(503);
        await expect(shopper.getByRole('heading', { level: 1 })).toHaveText('We’ll be back soon');

        // The cart and checkout are closed too, GET and POST; robots.txt, the sitemap and the theme are not.
        expect((await fetch(`${SITE}/cart/`)).status).toBe(503);
        expect(
            (await fetch(`${SITE}/checkout/`, { method: 'POST', body: new URLSearchParams() })).status,
        ).toBe(503);
        for (const file of ['/robots.txt', '/sitemap.xml', '/store-closed.css', '/health/live'])
            expect((await fetch(`${SITE}${file}`)).status, file).toBe(200);

        // Staff: the preview link sets a cookie and goes back to the clean address; the live store,
        // never stored, with a notice that the store is closed.
        const staffContext = await browser.newContext();
        const staff = await staffContext.newPage();
        const previewed = await staff.goto(previewUrl.replace(/^https?:\/\/[^/]+/, SITE));
        expect(previewed?.status()).toBe(200);
        expect(staff.url()).toBe(`${SITE}/`);
        expect(previewed?.headers()['cache-control']).toBe('private, no-store');
        await expect(staff.locator('[data-staff-preview]')).toContainText('স্টাফ প্রিভিউ লিংক');
        const product = await staff.goto(`${SITE}/product/${enc(fixtures.panjabi.bn)}/`);
        expect(product?.status()).toBe(200);
        expect(product?.headers()['cache-control']).toBe('private, no-store');
        await expect(staff.getByRole('heading', { level: 1 })).toContainText('সুতির পাঞ্জাবি');
        // A wrong token sets no cookie.
        const stranger = await browser.newPage();
        await stranger.goto(`${SITE}/?store-preview=${'x'.repeat(43)}`);
        expect(stranger.url()).toBe(`${SITE}/`);
        await expect(stranger.getByRole('heading', { level: 1 })).toHaveText('শিগগিরই ফিরছি');
        await stranger.close();

        // A new link: the old cookie stops working (the browser sees the closed store again).
        await page.getByRole('button', { name: 'নতুন লিংক তৈরি করুন' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'নতুন লিংক তৈরি করুন' }).click();
        await expect(page.getByText('নতুন প্রিভিউ লিংক তৈরি হয়েছে।')).toBeVisible();
        await expect(page.getByTestId('preview-url')).not.toHaveValue(previewUrl);
        expect((await staff.goto(`${SITE}/`))?.status()).toBe(503);
        await staffContext.close();

        // Open again: the store is back.
        await page
            .getByRole('switch', { name: 'মেইনটেন্যান্সের জন্য স্টোর বন্ধ রাখুন' })
            .uncheck({ force: true });
        await page.getByRole('button', { name: 'পরিবর্তন সেভ করুন' }).click();
        await expect(page.getByTestId('store-state')).toHaveText('খোলা');
        await waitForStatus(`${SITE}/`, 200);
        const back = await shopper.goto(`${SITE}/`);
        expect(back?.status()).toBe(200);
        expect(back?.headers()['x-store-maintenance']).toBeUndefined();
        await shopper.close();
        expect(errors).toEqual([]);
    });
});

test.describe.serial('hide from search engines', () => {
    test('robots.txt, the meta tag, the header and the admin warning', async ({ page }, testInfo) => {
        test.setTimeout(90_000);
        await signIn(page, 'bn');
        await page.goto('/admin/store/status');
        await page
            .getByRole('switch', { name: 'সার্চ ইঞ্জিন থেকে স্টোর লুকিয়ে রাখুন' })
            .check({ force: true });
        await page.getByRole('button', { name: 'পরিবর্তন সেভ করুন' }).click();
        await expect(page.getByText(/আপনার স্টোর সার্চ ইঞ্জিন থেকে লুকানো/)).toBeVisible();
        await shot(page, `store-status-hidden-${testInfo.project.name}-bn`);
        await page.goto('/admin');
        await expect(page.getByTestId('store-status-notice')).toContainText('সার্চ ইঞ্জিন থেকে লুকানো');
        await shot(page, `home-warning-${testInfo.project.name}-bn`);

        await expect
            .poll(async () => (await fetch(`${SITE}/robots.txt`)).text(), { timeout: 20_000 })
            .toBe('User-agent: *\nDisallow: /\n');
        const product = `${SITE}/product/${enc(fixtures.panjabi.bn)}/`;
        const answer = await page.goto(product);
        expect(answer?.headers()['x-robots-tag']).toBe('noindex, nofollow');
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
        expect((await fetch(`${SITE}/en/`)).headers.get('x-robots-tag')).toBe('noindex, nofollow');

        await setStatus({ hideFromSearch: false });
        await expect
            .poll(async () => (await fetch(`${SITE}/robots.txt`)).text(), { timeout: 20_000 })
            .toContain('Sitemap:');
        await page.goto(product);
        await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    });
});

test.describe.serial('VAT and the invoice logo', () => {
    test.skip(({ isMobile }) => isMobile, 'The packing desk prints from a PC');

    test('the invoice shows "VAT included" and its own logo', async ({ page }) => {
        test.setTimeout(90_000);
        const variantId = await ensureCheckoutFixtures(admin);
        const code = await placePhoneOrder({ variantId, name: 'ভ্যাট পরীক্ষা', phone: randomPhone() });
        const { orders } = await admin.query(
            'query ($code: String!) { orders(options: { filter: { code: { eq: $code } } }) { items { id subTotalWithTax } } }',
            { code },
        );
        const order = orders.items[0];

        await signIn(page, 'bn');
        await page.goto('/admin/settings/invoice');
        await page.getByLabel('ভ্যাটের হার (%)').fill('১৫');
        const logo = await sharp({ create: { width: 360, height: 90, channels: 3, background: '#1a1a1a' } })
            .png()
            .toBuffer();
        await page.locator('input[type="file"]').first().setInputFiles({
            name: 'invoice-logo.png',
            mimeType: 'image/png',
            buffer: logo,
        });
        // Uploaded through the image pipeline (phase 09), like the store logo: it can now be removed.
        await expect(page.getByRole('button', { name: 'সরান' })).toBeVisible({ timeout: 30_000 });
        await page.getByRole('button', { name: 'পরিবর্তন সেভ করুন' }).click();
        await expect(page.getByText('প্রিন্ট সেটিংস সেভ হয়েছে।')).toBeVisible();
        const { bdPrintSettings, bdInvoiceLogo } = await admin.query(
            '{ bdPrintSettings bdInvoiceLogo { id } }',
        );
        expect(bdPrintSettings.vatPercent).toBe(15);
        expect(bdInvoiceLogo?.id).toBeTruthy();

        await page.goto(`/admin/print?${new URLSearchParams({ document: 'invoice', orders: order.id })}`);
        await expect(page.locator('[data-print-ready="true"]')).toBeVisible({ timeout: 15_000 });
        const vat = page.locator('[data-vat]').first();
        await expect(vat).toContainText('ভ্যাট অন্তর্ভুক্ত (15%)');
        // ৳1,250 at 15%: ৳163 (163.04 rounded); delivery isn't counted.
        const expected = Math.floor((order.subTotalWithTax * 1500 * 2 + 1_150_000) / 2_300_000);
        await expect(vat).toContainText(`৳${expected.toLocaleString('en-IN')}`);
        await expect(page.locator('[data-print-page] img').first()).toHaveAttribute('src', /\/assets\//);
        await shot(page, 'invoice-vat-logo-desktop-bn');
    });
});

test.describe.serial('storefront switches', () => {
    test('cart page instead of the drawer, no breadcrumbs, back to top, within the JS budget', async ({
        page,
    }, testInfo) => {
        test.setTimeout(90_000);
        const { bdThemeSettings } = await admin.query('{ bdThemeSettings }');
        const { updateBdThemeSettings } = await admin.query(SET_THEME, {
            input: { ...bdThemeSettings, switches: { cart: 'page', breadcrumbs: false, backToTop: true } },
        });
        expect(updateBdThemeSettings.errors).toEqual([]);
        const product = `${SITE}/product/${enc(fixtures.panjabi.bn)}/`;
        await expect
            .poll(async () => (await (await fetch(product)).text()).includes('data-cart-opens="page"'), {
                timeout: 20_000,
            })
            .toBe(true);

        const scripts: string[] = [];
        page.on('response', response => {
            if (response.request().resourceType() === 'script') scripts.push(response.url());
        });
        await page.goto(product);
        await page.waitForLoadState('networkidle');
        let gzipped = 0;
        for (const url of scripts)
            gzipped += gzipSync(Buffer.from(await (await fetch(url)).arrayBuffer())).length;
        expect(gzipped).toBeLessThanOrEqual(30 * 1024);

        await expect(page.locator('nav.breadcrumbs')).toHaveCount(0);
        const top = page.locator('a.back-to-top');
        await expect(top).toHaveAttribute('href', '#top');
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        if (
            (await page.evaluate(() => document.body.scrollHeight)) >
            2 * (await page.evaluate(() => innerHeight))
        ) {
            await expect(top).toBeInViewport();
            await top.click();
            await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        }
        await shot(page, `switches-${testInfo.project.name}-bn`);

        // "Add to cart" goes to the cart page.
        await page.getByRole('button', { name: 'কার্টে যোগ করুন' }).click();
        await page.waitForURL(/\/cart\/$/);
        await expect(page.locator('.cart-drawer')).toHaveCount(0);

        // Back as it was: breadcrumbs again.
        await admin.query(SET_THEME, { input: bdThemeSettings });
        await expect
            .poll(async () => (await (await fetch(product)).text()).includes('class="breadcrumbs"'), {
                timeout: 20_000,
            })
            .toBe(true);
    });
});
