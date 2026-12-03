import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { signIn as adminSignIn } from './support/admin-ui';
import { latestLoginCode } from './support/login-code';
import {
    adminSession,
    type ApiSession,
    ensureCheckoutFixtures,
    placePhoneOrder,
    randomPhone,
} from './support/store-api';

/**
 * Customer accounts on the storefront (roadmap phase 32), in Bangla and English, on a phone and a
 * desktop: signing in with an SMS code, the guest orders that come with the number, an order's
 * page, saved addresses that fill the checkout only after signing in, a password, logging out
 * everywhere, deleting the account, and the merchant's view of it.
 */

const SITE = process.env.STOREFRONT_URL ?? 'http://localhost:4321';
const PRODUCT_EN = `${SITE}/en/product/playwright-panjabi/`;
const DHAKA = 'BD3026';
const MIRPUR = 'BD3026M26';
const e164 = (phone: string) => `+880${phone.slice(1)}`;

const T = {
    en: {
        prefix: '/en',
        phone: 'Mobile number',
        sendCode: 'Send code',
        code: 'Code from SMS',
        signIn: 'Sign in',
        title: 'My account',
        orders: 'Orders',
        addresses: 'Addresses',
        profile: 'Profile',
    },
    bn: {
        prefix: '',
        phone: 'মোবাইল নম্বর',
        sendCode: 'কোড পাঠান',
        code: 'এসএমএসের কোড',
        signIn: 'লগইন করুন',
        title: 'আমার অ্যাকাউন্ট',
        orders: 'অর্ডার',
        addresses: 'ঠিকানা',
        profile: 'প্রোফাইল',
    },
} as const;

let admin: ApiSession;
let variantId: string;

test.beforeAll(async () => {
    admin = await adminSession();
    variantId = await ensureCheckoutFixtures(admin);
});

/** Signs the page in with a code sent to `phone`, in the given language. */
async function signInWithCode(page: Page, phone: string, lang: 'bn' | 'en' = 'en', next = '') {
    const t = T[lang];
    await page.goto(`${SITE}${t.prefix}/account/${next ? `?next=${encodeURIComponent(next)}` : ''}`);
    await page.getByLabel(t.phone, { exact: true }).fill(phone);
    await page.getByRole('button', { name: t.sendCode }).click();
    const code = await latestLoginCode(e164(phone));
    await page.getByLabel(t.code).fill(code);
    await page.getByRole('button', { name: t.signIn, exact: true }).click();
}

for (const lang of ['bn', 'en'] as const) {
    test(`signs in with an SMS code and sees the number's guest orders (${lang})`, async ({ page }) => {
        const t = T[lang];
        const phone = randomPhone();
        await placePhoneOrder({ variantId, phone, name: 'PW Account Guest' });
        await signInWithCode(page, phone, lang);
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(t.title);
        const nav = page.getByRole('navigation', { name: lang === 'en' ? 'Account' : 'অ্যাকাউন্ট' });
        for (const label of [t.orders, t.addresses, t.profile])
            await expect(nav.getByRole('link', { name: label })).toBeVisible();
        const orders = page.locator('.account-orders li');
        await expect(orders).toHaveCount(1);
        await expect(orders.first()).toContainText(lang === 'en' ? 'Order received' : 'অর্ডার পাওয়া গেছে');
        const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
        expect(accessibility.violations).toEqual([]);
        await orders.first().getByRole('link').click();
        await expect(page.getByRole('heading', { level: 1 })).toContainText('#');
        await expect(page.locator('.account-order')).toContainText('PW Account Guest');
        // No horizontal scrolling on a phone, even with long Bangla text.
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(0);
    });
}

test('a wrong code is refused with a clear message, and the number can be changed', async ({ page }) => {
    const phone = randomPhone();
    await page.goto(`${SITE}/en/account/`);
    await page.getByLabel('Mobile number', { exact: true }).fill(phone);
    await page.getByRole('button', { name: 'Send code' }).click();
    const code = await latestLoginCode(e164(phone));
    await page.getByLabel('Code from SMS').fill(code === '000000' ? '111111' : '000000');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('That code isn’t right');
    await page.getByRole('link', { name: 'Use another number' }).click();
    await expect(page.getByLabel('Mobile number', { exact: true })).toBeVisible();
});

test('saved addresses fill the checkout only after signing in', async ({ page, browser }) => {
    const phone = randomPhone();
    await signInWithCode(page, phone);
    await page.goto(`${SITE}/en/account/addresses/`);
    await page.getByLabel('Full name').fill('PW Saved Address');
    await page.getByLabel('District').selectOption(DHAKA);
    await page.getByRole('button', { name: 'Show thanas' }).click();
    await page.getByLabel('Thana / upazila').selectOption(MIRPUR);
    await page.getByLabel('Full address').fill('House 99, Road 11, Saved Lane');
    await page.getByRole('button', { name: 'Save address' }).click();
    await expect(page.getByRole('status')).toHaveText('Address saved.');
    await expect(page.locator('.account-addresses li')).toContainText('House 99, Road 11, Saved Lane');

    await page.goto(PRODUCT_EN);
    await page.locator('[data-buy-form] button[value="buy"]').click();
    await expect(page).toHaveURL(/\/checkout\/$/);
    await expect(page.getByLabel('Full address')).toHaveValue('House 99, Road 11, Saved Lane');
    await expect(page.getByLabel('District')).toHaveValue(DHAKA);
    await expect(page.getByLabel('Mobile number', { exact: true })).toHaveValue(phone);
    await expect(page.locator('.saved-addresses')).toContainText('PW Saved Address');

    // A guest on the same store gets nothing filled in, only a way to sign in.
    const guest = await browser.newContext();
    const guestPage = await guest.newPage();
    await guestPage.goto(PRODUCT_EN);
    await guestPage.locator('[data-buy-form] button[value="buy"]').click();
    await expect(guestPage).toHaveURL(/\/checkout\/$/);
    await expect(guestPage.getByLabel('Full address')).toHaveValue('');
    await expect(guestPage.getByRole('link', { name: /Sign in to use your saved addresses/ })).toBeVisible();
    await guest.close();
});

test('a password, signing in with it, and logging out everywhere', async ({ page, browser }) => {
    const phone = randomPhone();
    await signInWithCode(page, phone);
    await page.goto(`${SITE}/en/account/profile/`);
    await page.getByLabel('New password').fill('PW-river-lantern-2026');
    await page.getByRole('button', { name: 'Set a password' }).click();
    await expect(page.getByRole('status').first()).toContainText('Password saved');

    const other = await browser.newContext();
    const second = await other.newPage();
    await second.goto(`${SITE}/en/account/?with=password`);
    await second.getByLabel('Mobile number or email').fill(phone);
    await second.getByLabel('Password', { exact: true }).fill('PW-river-lantern-2026');
    await second.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(second.getByRole('heading', { level: 1 })).toHaveText('My account');

    await page.goto(`${SITE}/en/account/profile/`);
    await page.getByRole('button', { name: 'Log out everywhere' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await second.goto(`${SITE}/en/account/orders/`);
    await expect(second.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await other.close();
});

test('deleting the account with a code, and the merchant sees the request (bn admin)', async ({
    page,
    browser,
}) => {
    const phone = randomPhone();
    await placePhoneOrder({ variantId, phone, name: 'PW Delete Me' });
    await signInWithCode(page, phone, 'bn');
    await page.goto(`${SITE}/account/profile/`);
    await page.getByRole('button', { name: 'মুছতে কোড পাঠান' }).click();
    const code = await latestLoginCode(e164(phone), 'delete');
    await page.getByLabel('এসএমএসের কোড').fill(code);
    await page.getByLabel(/আমি বুঝেছি/).check();
    await page.getByRole('button', { name: 'আমার অ্যাকাউন্ট মুছুন' }).click();
    await expect(page.getByRole('status')).toContainText('আপনার অ্যাকাউন্ট মুছে ফেলা হয়েছে');

    const context = await browser.newContext({
        baseURL: process.env.BROWSER_BASE_URL ?? 'http://localhost:3000',
    });
    const adminPage = await context.newPage();
    await adminSignIn(adminPage, 'bn');
    await adminPage.goto('/admin/customers/privacy');
    await expect(adminPage.getByRole('heading', { level: 1 })).toHaveText('প্রাইভেসি অনুরোধ');
    await expect(adminPage.getByText('অ্যাকাউন্ট মুছে ফেলা').first()).toBeVisible();
    await context.close();
});

test('the customer page shows the online account (en admin)', async ({ page, browser }) => {
    const phone = randomPhone();
    await signInWithCode(page, phone);
    const { bdCustomers } = await admin.query(
        'query ($s: String) { bdCustomers(search: $s) { items { id } } }',
        {
            s: phone,
        },
    );
    const context = await browser.newContext({
        baseURL: process.env.BROWSER_BASE_URL ?? 'http://localhost:3000',
    });
    const adminPage = await context.newPage();
    await adminSignIn(adminPage, 'en');
    await adminPage.goto(`/admin/customers/${bdCustomers.items[0].id}`);
    await expect(adminPage.getByRole('heading', { name: 'Online account' })).toBeVisible();
    await expect(adminPage.getByText('Signs in on your store with this phone number.')).toBeVisible();
    await adminPage.getByRole('button', { name: 'Customer data' }).click();
    await expect(adminPage.getByRole('button', { name: 'Download customer data' })).toBeVisible();
    await context.close();
});
