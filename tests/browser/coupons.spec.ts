import { expect, type Page, test } from '@playwright/test';
import { signIn, watchForErrors } from './support/admin-ui';
import {
    adminSession,
    type ApiSession,
    ensureCheckoutFixtures,
    placePhoneOrder,
    randomPhone,
} from './support/store-api';

/**
 * Coupons, tags, draft orders and "duplicate" (roadmap phase 26, part A): a coupon made in the
 * admin and used at the storefront's checkout at phone width in Bangla, with the discount on the
 * order; a customer tagged and found by the tag; a phone order saved as a draft, opened again and
 * placed; an order duplicated.
 */

const SITE = process.env.STOREFRONT_URL ?? 'http://localhost:4321';
const PRODUCT_BN = `${SITE}/product/playwright-panjabi/`;
const DHAKA = 'BD3026';
const MIRPUR = 'BD3026M26';

let admin: ApiSession;
let variantId: string;
const made: string[] = [];

const stamp = () => `${Date.now() % 1_000_000}${Math.floor(Math.random() * 90 + 10)}`;

test.beforeAll(async () => {
    admin = await adminSession();
    variantId = await ensureCheckoutFixtures(admin);
});

test.afterAll(async () => {
    // Coupons made here are switched off, so later runs and other specs see the plain prices.
    const { bdCoupons } = await admin.query('{ bdCoupons(search: "PW", take: 100) { items { id code } } }');
    for (const coupon of bdCoupons.items as Array<{ id: string | null; code: string }>) {
        if (coupon.id && made.includes(coupon.code)) {
            await admin.query('mutation ($id: ID!) { deleteBdCoupon(id: $id) }', { id: coupon.id });
        }
    }
});

/** The storefront's checkout form in Bangla, by field name (the labels are the shopper's). */
async function fillCheckout(page: Page, phone: string) {
    const started = Date.now();
    await page.locator('#name').fill('পিডব্লিউ রহিম');
    await page.locator('#phone').fill(phone);
    await page.locator('[name="districtId"]').selectOption(DHAKA);
    await expect(page.locator(`[name="thanaId"] option[value="${MIRPUR}"]`)).toHaveCount(1);
    await page.locator('[name="thanaId"]').selectOption(MIRPUR);
    await page.locator('[name="streetLine1"]').fill('বাসা ১২, রোড ৫, মিরপুর ১০');
    await expect(page.locator('[data-part="summary"]')).toContainText('৳60');
    // Forms sent within 3 seconds look like a bot to the core (phase 11).
    await page.waitForTimeout(Math.max(0, 3200 - (Date.now() - started)));
}

test.describe('coupons', () => {
    test('a coupon made in the admin is used at checkout on a phone in Bangla, and shows on the order', async ({
        page,
    }) => {
        const errors = watchForErrors(page);
        const code = `PW${stamp()}`;
        made.push(code);
        await signIn(page, 'bn');
        await page.goto('/admin/marketing/coupons');
        await expect(page.getByRole('heading', { name: 'কুপন', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'কুপন যোগ করুন' }).click();
        await expect(page.getByRole('heading', { name: 'নতুন কুপন' })).toBeVisible();
        await page.getByLabel('কুপন কোড').fill(code.toLowerCase());
        await page.getByLabel('ছাড়', { exact: true }).selectOption('percent');
        await page.getByLabel('শতকরা কত ছাড়').fill('10');
        // The conditions sit under "More options" until one is set.
        await expect(page.getByLabel('সর্বনিম্ন অর্ডার')).toBeHidden();
        await page.getByRole('button', { name: /শর্ত ও সীমা/ }).click();
        await page.getByLabel('সর্বনিম্ন অর্ডার').fill('500');
        await page.getByRole('button', { name: 'সেভ করুন' }).click();
        await expect(page.getByRole('status').filter({ hasText: 'কুপন সেভ হয়েছে।' })).toBeVisible();
        await expect(page.getByRole('heading', { name: code })).toBeVisible();
        await page.goto('/admin/marketing/coupons');
        const row = page.getByRole('row').filter({ hasText: code });
        await expect(row).toContainText('১০% ছাড়');
        await expect(row).toContainText('চালু');
        expect(errors).toEqual([]);

        // The storefront, at phone width, in Bangla (the store's default language).
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(PRODUCT_BN);
        await page.locator('[data-buy-form] button[value="buy"]').click();
        await expect(page).toHaveURL(/\/checkout\/$/);
        const summary = () => page.locator('[data-part="summary"]');
        // A wrong code: the one answer for every code that can't be used.
        await page.getByLabel('কুপন কোড').fill('NOSUCHCODE');
        await page.getByRole('button', { name: 'ব্যবহার করুন' }).click();
        await expect(summary().getByRole('alert')).toHaveText('এই কোডটি ব্যবহার করা যাচ্ছে না।');
        await page.getByLabel('কুপন কোড').fill(code.toLowerCase());
        await page.getByLabel('কুপন কোড').press('Enter');
        await expect(summary()).toContainText(`কুপন ${code} ব্যবহার হয়েছে`);
        // 10% of ৳1,250 is ৳125 off.
        await expect(summary().locator('.summary-totals')).toContainText(`কুপন ${code}`);
        await expect(summary().locator('.summary-totals')).toContainText('-৳125');
        // Remove, then apply again: the discount line follows.
        await summary().getByRole('button', { name: 'বাদ দিন' }).click();
        await expect(summary().locator('.summary-totals')).not.toContainText('৳125');
        await page.getByLabel('কুপন কোড').fill(code);
        await page.getByRole('button', { name: 'ব্যবহার করুন' }).click();
        await expect(summary()).toContainText(`কুপন ${code} ব্যবহার হয়েছে`);
        // Nothing wider than the phone's screen.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
        const phone = randomPhone();
        await fillCheckout(page, phone);
        await expect(summary().locator('.summary-total')).toContainText('৳1,185');
        await page.locator('[data-place]').click();
        await expect(page).toHaveURL(/\/checkout\/thank-you\/\?order=/);
        await expect(page.locator('.checkout-summary')).toContainText(`কুপন ${code}`);
        await expect(page.locator('.checkout-summary .summary-total')).toContainText('৳1,185');

        // The order in the admin carries the coupon and its discount.
        await page.setViewportSize(
            test.info().project.name === 'phone' ? { width: 412, height: 839 } : { width: 1280, height: 720 },
        );
        const { bdOrders } = await admin.query(
            'query ($search: String) { bdOrders(search: $search, take: 1) { items { id totalWithTax bdCoupon { code discount } } } }',
            { search: phone },
        );
        expect(bdOrders.items[0]).toMatchObject({
            totalWithTax: 118500,
            bdCoupon: { code, discount: 12500 },
        });
        await page.goto(`/admin/orders/${bdOrders.items[0].id}`);
        await expect(page.getByText(`কুপন ${code}`, { exact: true })).toBeVisible();
        await expect(page.getByText('-৳১২৫')).toBeVisible();
        await page.goto('/admin/marketing/coupons');
        await expect(page.getByRole('row').filter({ hasText: code })).toContainText('১');
    });

    test('the coupon field works without JavaScript', async ({ browser }, testInfo) => {
        test.skip(
            testInfo.project.name !== 'desktop',
            'Once is enough: the plain form is the same on a phone',
        );
        const code = `PWN${stamp()}`;
        made.push(code);
        const { saveBdCoupon } = await admin.query(
            'mutation ($input: BdCouponInput!) { saveBdCoupon(input: $input) { errors { path code } } }',
            { input: { automatic: false, code, type: 'fixed', value: 5000, minimumOrder: 500000 } },
        );
        expect(saveBdCoupon.errors).toEqual([]);
        const context = await browser.newContext({
            javaScriptEnabled: false,
            viewport: { width: 390, height: 844 },
        });
        const page = await context.newPage();
        await page.goto(`${SITE}/en/product/playwright-panjabi/`);
        await page.locator('[data-buy-form] button[value="buy"]').click();
        await page.getByLabel('Coupon code').fill(code);
        await page.getByRole('button', { name: 'Apply' }).click();
        // Valid for this shopper, so the helpful answer: what the order needs.
        await expect(page.locator('#coupon-error')).toHaveText('This code needs an order of ৳5,000 or more.');
        await expect(page.getByLabel('Coupon code')).toHaveValue(code);
        await admin.query(
            'mutation ($input: BdCouponInput!) { saveBdCoupon(input: $input) { errors { path code } } }',
            {
                input: {
                    id: (
                        await admin.query(
                            'query ($search: String) { bdCoupons(search: $search) { items { id } } }',
                            {
                                search: code,
                            },
                        )
                    ).bdCoupons.items[0].id,
                    automatic: false,
                    code,
                    type: 'fixed',
                    value: 5000,
                },
            },
        );
        await page.getByRole('button', { name: 'Apply' }).click();
        await expect(page.locator('.coupon-applied')).toContainText(`Coupon ${code} applied`);
        await expect(page.locator('.summary-totals')).toContainText('-৳50');
        await page.getByRole('button', { name: 'Remove' }).click();
        await expect(page.getByLabel('Coupon code')).toBeVisible();
        await expect(page.locator('.summary-totals')).not.toContainText('-৳50');
        await context.close();
    });

    test('tags a customer, and finds them and their orders by the tag', async ({ page }) => {
        const errors = watchForErrors(page);
        const name = `PW Tagged ${stamp()}`;
        const phone = randomPhone();
        await placePhoneOrder({ variantId, name, phone });
        await signIn(page, 'en');
        await page.goto('/admin/customers');
        await page.getByRole('searchbox').fill(phone);
        await page.getByRole('link', { name }).click();
        await expect(page.getByRole('heading', { name })).toBeVisible();
        await page.getByRole('button', { name: '+ VIP' }).click();
        await expect(page.getByRole('button', { name: 'Remove VIP' })).toBeVisible();
        const custom = `Wholesale ${stamp()}`;
        await page.getByLabel('Add a tag').fill(custom);
        await page.getByLabel('Add a tag').press('Enter');
        await expect(page.getByRole('button', { name: `Remove ${custom}` })).toBeVisible();

        await page.goto('/admin/customers');
        await page.getByLabel('Customer tag').selectOption(custom);
        const row = page.getByRole('row').filter({ hasText: name });
        await expect(row).toBeVisible();
        await expect(row).toContainText('VIP');
        await expect(page.getByRole('row')).toHaveCount(2);

        // The orders list: the tag shows beside the customer, and filters.
        await page.goto('/admin/orders');
        await page.getByRole('button', { name: /Filters/ }).click();
        await page.getByLabel('Customer tag').selectOption(custom);
        const order = page.getByRole('row').filter({ hasText: name });
        await expect(order).toHaveCount(1);
        await expect(order).toContainText('VIP');
        // An order tag, set on the order's page.
        await order.getByRole('link').first().click();
        const orderTag = `Gift ${stamp()}`;
        await page.getByLabel('Add a tag').fill(orderTag);
        await page.getByLabel('Add a tag').press('Enter');
        await expect(page.getByRole('button', { name: `Remove ${orderTag}` })).toBeVisible();
        await page.goto('/admin/orders');
        await page.getByRole('button', { name: /Filters/ }).click();
        await page.getByLabel('Order tag').selectOption(orderTag);
        await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(1);
        expect(errors).toEqual([]);
    });

    test('saves a phone order as a draft, opens it again and places it; then duplicates the order', async ({
        page,
    }) => {
        const errors = watchForErrors(page);
        const name = `PW Draft ${stamp()}`;
        const phone = randomPhone();
        await signIn(page, 'en');
        await page.goto('/admin/orders/phone');
        await page.getByLabel('Mobile number').fill(phone);
        await page.getByLabel('Name', { exact: true }).fill(name);
        await page.getByLabel('Search products by name or SKU').fill('Playwright panjabi');
        await page
            .getByRole('button', { name: /Playwright panjabi/ })
            .first()
            .click();
        // No address yet: a draft keeps the form as it is.
        await page.getByRole('button', { name: 'Save as draft' }).click();
        await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Draft orders' })).toBeVisible();
        const draft = page.getByRole('row').filter({ hasText: name });
        await expect(draft).toContainText('1 items');
        await expect(draft).toContainText('৳1,250');

        await draft.getByRole('link', { name: new RegExp(name) }).click();
        await expect(page.getByText('This is a saved draft.')).toBeVisible();
        await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name);
        await expect(page.getByText('Playwright panjabi').first()).toBeVisible();
        await page.getByLabel('District').selectOption(DHAKA);
        await page.getByLabel('Thana / Upazila').selectOption(MIRPUR);
        await page.getByLabel('House, road, village').fill('House 3, Road 1, Mirpur 2');
        await expect(page.getByText('Add products and the address to see the total.')).toBeHidden();
        await page.getByRole('button', { name: 'Create order' }).click();
        await expect(page.getByRole('status').filter({ hasText: 'Order created.' })).toBeVisible();
        await expect(page).toHaveURL(/\/admin\/orders\/\d+$/);
        const first = page.url();
        // The draft is gone once its order exists.
        await page.goto('/admin/orders/drafts');
        await expect(page.getByRole('heading', { name: 'Draft orders' })).toBeVisible();
        await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);

        // Duplicate: the same customer, address and product in a new phone order.
        await page.goto(first);
        // The page's own "More" (the sidebar has one too on a desktop).
        await page.locator('#main').getByRole('button', { name: 'More', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Duplicate order' }).click();
        await expect(page.getByText(/Copied from order/)).toBeVisible();
        await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name);
        await expect(page.getByLabel('House, road, village')).toHaveValue('House 3, Road 1, Mirpur 2');
        await expect(page.getByLabel('District')).toHaveValue(DHAKA);
        await expect(page.getByText('Playwright panjabi').first()).toBeVisible();
        await page.getByRole('button', { name: 'Create order' }).click();
        await expect(page.getByRole('status').filter({ hasText: 'Order created.' })).toBeVisible();
        await expect(page).toHaveURL(/\/admin\/orders\/\d+$/);
        expect(page.url()).not.toBe(first);
        expect(errors).toEqual([]);
    });
});
