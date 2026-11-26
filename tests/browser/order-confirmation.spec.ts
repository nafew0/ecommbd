import { type Browser, expect, type Page, test } from '@playwright/test';
import { signIn, watchForErrors } from './support/admin-ui';
import {
    adminSession,
    type ApiSession,
    ApiSession as Session,
    ensureCheckoutFixtures,
    randomPhone,
} from './support/store-api';

/**
 * Order confirmation services I (roadmap phase 28), in a real browser:
 * - the order limit per device on the storefront: the same browser is stopped after N orders with
 *   phase 11's message, even after its cookies are cleared (localStorage brings the ID back); a
 *   fresh browser can order;
 * - the address check on the order page: confirm a suggestion, or change it first; the history
 *   shows the change; the device limit in Fake-order protection.
 * Desktop and phone, English and Bangla. Screenshots go to SHOTS_DIR when it is set.
 */

const SITE = process.env.STOREFRONT_URL ?? 'http://localhost:4321';
const SHOTS = process.env.SHOTS_DIR;
const DHAKA = 'BD3026';
const MIRPUR = 'BD3026M26';
const PRODUCT = { en: `${SITE}/en/product/playwright-panjabi/`, bn: `${SITE}/product/playwright-panjabi/` };

let admin: ApiSession;
let variantId: string;
let fraudSettings: Record<string, unknown>;
let paymentSettings: Record<string, unknown>;

async function shot(page: Page, name: string, project: string) {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${project}.png`, fullPage: false });
}

test.beforeAll(async () => {
    admin = await adminSession();
    variantId = await ensureCheckoutFixtures(admin);
    ({ bdFraudSettings: fraudSettings } = await admin.query('{ bdFraudSettings }'));
    ({ bdPaymentSettings: paymentSettings } = await admin.query('{ bdPaymentSettings }'));
    // COD on without an advance, no SMS code, no limit per phone: only the device limit counts.
    await admin.query(
        'mutation ($input: JSON!) { updateBdPaymentSettings(input: $input) { errors { path } } }',
        {
            input: {
                ...paymentSettings,
                cod: { enabled: true, maxOrderTotal: null, zones: [] },
                advance: { ...(paymentSettings.advance as object), enabled: false },
            },
        },
    );
    const velocity = fraudSettings.velocity as Record<string, unknown>;
    const { updateBdFraudSettings } = await admin.query(
        'mutation ($input: JSON!) { updateBdFraudSettings(input: $input) { errors { path code } } }',
        {
            input: {
                ...fraudSettings,
                velocity: { ...velocity, maxOrdersPerPhonePerDay: 0, duplicateOrderMinutes: 0 },
                otp: { mode: 'off', allowUnverified: false },
                device: { maxOrders: 2, windowHours: 24 },
            },
        },
    );
    expect(updateBdFraudSettings.errors).toEqual([]);
});

test.afterAll(async () => {
    await admin.query(
        'mutation ($input: JSON!) { updateBdFraudSettings(input: $input) { errors { path } } }',
        {
            input: fraudSettings,
        },
    );
    await admin.query(
        'mutation ($input: JSON!) { updateBdPaymentSettings(input: $input) { errors { path } } }',
        {
            input: paymentSettings,
        },
    );
});

const LABELS = {
    en: {
        name: 'Your name',
        phone: 'Mobile number',
        district: 'District',
        thana: 'Thana / upazila',
        address: 'Full address',
        place: /^Place order/,
    },
    bn: {
        name: 'আপনার নাম',
        phone: 'মোবাইল নম্বর',
        district: 'জেলা',
        thana: 'থানা / উপজেলা',
        address: 'পুরো ঠিকানা',
        place: /^অর্ডার করুন/,
    },
};

/** Product page → Buy now → a filled checkout → Place order. Returns where the browser ended up. */
async function orderOnce(page: Page, lang: 'en' | 'bn') {
    const label = LABELS[lang];
    await page.goto(PRODUCT[lang]);
    await page.locator('[data-buy-form] button[value="buy"]').click();
    await expect(page).toHaveURL(/\/checkout\/$/);
    const started = Date.now();
    await page.getByLabel(label.name).fill(lang === 'bn' ? 'রহিম উদ্দিন' : 'PW Device Test');
    await page.getByLabel(label.phone, { exact: true }).fill(randomPhone());
    await page.getByLabel(label.district, { exact: true }).selectOption(DHAKA);
    await expect(page.getByLabel(label.thana).locator(`option[value="${MIRPUR}"]`)).toHaveCount(1);
    await page.getByLabel(label.thana).selectOption(MIRPUR);
    await page
        .getByLabel(label.address)
        .fill(lang === 'bn' ? 'বাসা ১২, রোড ৫, মিরপুর ১০' : 'House 12, Road 5, Mirpur 10');
    await expect(page.locator('[data-part="summary"]')).toContainText('৳');
    // The core's bot check wants a person's few seconds on the form (phase 11).
    await page.waitForTimeout(Math.max(0, 3300 - (Date.now() - started)));
    await page.getByRole('button', { name: label.place }).click();
}

async function placed(page: Page) {
    await expect(page).toHaveURL(/\/checkout\/thank-you\/\?order=/, { timeout: 20_000 });
}

const REFUSED = {
    en: 'You have placed several orders today. Please call or message us to order more.',
    bn: 'আজ আপনি কয়েকটি অর্ডার করেছেন। আরও অর্ডার করতে আমাদের কল বা মেসেজ করুন।',
};

async function freshPage(browser: Browser, project: string) {
    const context = await browser.newContext(
        project === 'phone' ? { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true } : {},
    );
    return { context, page: await context.newPage() };
}

test.describe('the order limit per device', () => {
    test('stops repeat orders from one browser, even with its cookies cleared; a fresh browser orders', async ({
        page,
        context,
        browser,
    }, testInfo) => {
        test.setTimeout(120_000);
        // Desktop in English, the phone in Bangla.
        const lang = testInfo.project.name === 'phone' ? 'bn' : 'en';
        await orderOnce(page, lang);
        await placed(page);
        // The ID is in a first-party cookie and in localStorage, the same value.
        const cookie = (await context.cookies(SITE)).find(item => item.name === 'bd_device');
        expect(cookie?.value).toMatch(/^[\w-]{22}$/);
        expect(cookie?.sameSite).toBe('Lax');
        expect(await page.evaluate(() => localStorage.getItem('bd-device'))).toBe(cookie!.value);
        await orderOnce(page, lang);
        await placed(page);

        // The third from this browser is refused with phase 11's message.
        await orderOnce(page, lang);
        await expect(page.locator('[data-form-alert]')).toHaveText(REFUSED[lang]);
        await expect(page).toHaveURL(/\/checkout\/$/);
        await shot(page, `device-limit-refused-${lang}`, testInfo.project.name);

        // Clearing the cookies doesn't reset it: the page puts the ID back from localStorage.
        await context.clearCookies();
        await orderOnce(page, lang);
        await expect(page.locator('[data-form-alert]')).toHaveText(REFUSED[lang]);
        expect((await context.cookies(SITE)).find(item => item.name === 'bd_device')?.value).toBe(
            cookie!.value,
        );

        // Another browser can order.
        const fresh = await freshPage(browser, testInfo.project.name);
        await orderOnce(fresh.page, lang);
        await placed(fresh.page);
        await fresh.context.close();
    });

    test('works without JavaScript: the server sets the cookie', async ({ browser }, testInfo) => {
        test.skip(testInfo.project.name !== 'desktop', 'One run is enough');
        test.setTimeout(90_000);
        const context = await browser.newContext({ javaScriptEnabled: false });
        const page = await context.newPage();
        await page.goto(PRODUCT.en);
        await page.locator('[data-buy-form] button[value="buy"]').click();
        await expect(page).toHaveURL(/\/checkout\/$/);
        const cookie = (await context.cookies(SITE)).find(item => item.name === 'bd_device');
        expect(cookie?.value).toMatch(/^[\w-]{22}$/);
        expect(cookie?.httpOnly).toBe(false);
        await context.close();
    });
});

/** An order whose thana is "Other / not listed" (typed as text), placed through the Shop API. */
async function freeTextOrder(streetLine1: string, area: string): Promise<string> {
    const shop = new Session('shop-api');
    const { addItemToOrder } = await shop.query(
        'mutation ($id: ID!) { addItemToOrder(productVariantId: $id, quantity: 1) { ... on Order { code } } }',
        { id: variantId },
    );
    await shop.query(
        'mutation ($input: SetCustomerForOrderByPhoneInput!) { setCustomerForOrderByPhone(input: $input) { __typename } }',
        { input: { name: 'PW Address Check', phone: randomPhone() } },
    );
    await shop.query(
        'mutation ($input: SetOrderShippingAddressBDInput!) { setOrderShippingAddressBD(input: $input) { __typename } }',
        { input: { districtId: DHAKA, thanaId: 'other', area, streetLine1 } },
    );
    const { eligibleShippingMethods } = await shop.query('{ eligibleShippingMethods { id code } }');
    const delivery = eligibleShippingMethods.find(
        (method: { code: string }) => method.code === 'playwright-delivery',
    );
    await shop.query(
        'mutation ($id: [ID!]!) { setOrderShippingMethod(shippingMethodId: $id) { __typename } }',
        {
            id: [delivery.id],
        },
    );
    const { transitionOrderToState } = await shop.query(
        'mutation { transitionOrderToState(state: "ArrangingPayment") { ... on OrderStateTransitionError { transitionError } } }',
    );
    expect(transitionOrderToState?.transitionError).toBeUndefined();
    await shop.query(
        'mutation { addPaymentToOrder(input: { method: "playwright-payment", metadata: {} }) { __typename } }',
    );
    const { orders } = await admin.query(
        'query ($code: String!) { orders(options: { filter: { code: { eq: $code } } }) { items { id } } }',
        {
            code: addItemToOrder.code,
        },
    );
    return orders.items[0].id as string;
}

test.describe('the address check on the order page', () => {
    test('confirms a suggestion; the history shows the old and new address', async ({ page }, testInfo) => {
        const errors = watchForErrors(page);
        const lang = testInfo.project.name === 'phone' ? 'bn' : 'en';
        const orderId = await freeTextOrder('House 12, Road 5, Mirpur 10, Dhaka', 'Mirpur 10');
        await signIn(page, lang);
        await page.goto(`/admin/orders/${orderId}`);
        const card = page.locator('[data-address-check]');
        await expect(
            page.getByRole('heading', { name: lang === 'bn' ? 'ঠিকানা যাচাই করুন' : 'Check the address' }),
        ).toBeVisible();
        await expect(card).toContainText(lang === 'bn' ? 'মিরপুর' : 'Mirpur');
        await expect(card).toContainText(lang === 'bn' ? 'নিশ্চিত' : 'Sure');
        await shot(page, `address-panel-${lang}`, testInfo.project.name);
        // No sideways scrolling on a phone.
        expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
            false,
        );

        await page.getByRole('button', { name: lang === 'bn' ? 'এটি ব্যবহার করুন' : 'Use this' }).click();
        await expect(
            page.getByText(lang === 'bn' ? 'ঠিকানা বদলানো হয়েছে।' : 'Address updated.'),
        ).toBeVisible();
        await expect(card).toHaveCount(0);
        const history = page
            .locator('li')
            .filter({ hasText: lang === 'bn' ? 'ঠিকানা বদলানো হয়েছে' : 'Address changed' });
        await expect(history).toContainText('House 12, Road 5, Mirpur 10, Dhaka');
        await expect(history).toContainText('→');
        await history.scrollIntoViewIfNeeded();
        await shot(page, `address-history-${lang}`, testInfo.project.name);

        const { order } = await admin.query(
            'query ($id: ID!) { order(id: $id) { shippingAddress { streetLine1 city customFields { thanaId } } } }',
            {
                id: orderId,
            },
        );
        expect(order.shippingAddress).toMatchObject({
            streetLine1: 'House 12, Road 5, Mirpur 10',
            city: 'Mirpur',
            customFields: { thanaId: MIRPUR },
        });
        expect(errors).toEqual([]);
    });

    test('changes the address before saving it, in Bangla', async ({ page }, testInfo) => {
        const errors = watchForErrors(page);
        const orderId = await freeTextOrder('বাসা ৯, ব্লক সি, বনশ্রী', 'বনশ্রী');
        await signIn(page, 'bn');
        await page.goto(`/admin/orders/${orderId}`);
        const card = page.locator('[data-address-check]');
        // Only the district is clear (no AI in this test store): staff choose the thana.
        await expect(card).toContainText('থানা বেছে নেওয়া হয়নি');
        await expect(card).toContainText('শুধু অনুমান');
        await shot(page, 'address-panel-guess-bn', testInfo.project.name);
        await page.getByRole('button', { name: 'জেলা ও থানা বেছে নিন' }).click();
        const dialog = page.getByRole('dialog', { name: 'ঠিকানা নিশ্চিত করুন' });
        await dialog.getByLabel('থানা / উপজেলা').selectOption('BD3026M34');
        // Let the dialog finish opening (a short fade) before the picture.
        await page.waitForTimeout(400);
        await shot(page, 'address-dialog-bn', testInfo.project.name);
        await dialog.getByRole('button', { name: 'ঠিকানা সেভ করুন' }).click();
        await expect(page.getByText('ঠিকানা বদলানো হয়েছে।')).toBeVisible();
        await expect(card).toHaveCount(0);
        await expect(page.locator('li').filter({ hasText: 'স্টাফ নিজে লিখেছেন' })).toContainText('রামপুরা');
        expect(errors).toEqual([]);
    });

    test('shows the device limit in Fake-order protection', async ({ page }, testInfo) => {
        const lang = testInfo.project.name === 'phone' ? 'bn' : 'en';
        await signIn(page, lang);
        await page.goto('/admin/settings/fraud');
        const field = page.getByLabel(
            lang === 'bn'
                ? 'একটি ব্রাউজার থেকে সর্বোচ্চ ওয়েবসাইট অর্ডার'
                : 'Most website orders from one browser',
        );
        await expect(field).toHaveValue(lang === 'bn' ? '২' : '2');
        await field.scrollIntoViewIfNeeded();
        await shot(page, `fraud-settings-device-${lang}`, testInfo.project.name);
    });
});
