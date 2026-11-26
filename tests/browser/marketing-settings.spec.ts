import { type Browser, expect, type Page, test } from '@playwright/test';
import { signIn, watchForErrors } from './support/admin-ui';
import { adminSession, type ApiSession } from './support/store-api';

/**
 * Marketing integrations and product feeds (phase 31), in Bangla, at desktop and phone widths:
 * TikTok's Pixel code and its write-only token, a wrong GA4 measurement ID, GTM's speed warning, a
 * GA4 test event; the product feeds turned on, rebuilt, copied, given a new secret link, and the
 * products left out; what marketing and order staff may do. The core needs `SECRETS_KEYRING` (the
 * token and secret steps are skipped without it). Everything is turned off again at the end; the
 * staff members made here are deactivated.
 */

const PASSWORD = 'marketing-browser-pass-1';
const OFF = {
    tiktok: { enabled: false, pixelCode: '', browserPixel: true, testEventCode: '' },
    ga4: { enabled: false, measurementId: '', browserTag: true },
    gtm: { enabled: false, containerId: '' },
    feeds: { enabled: false, access: 'private' },
};
const UPDATE = `mutation ($input: JSON!) { updateBdMarketingSettings(input: $input) { settings errors { path code } } }`;

let admin: ApiSession;
let keyring = false;
const made: string[] = [];

const turnOff = () => admin.query(UPDATE, { input: OFF });

const sideways = (page: Page) =>
    page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** Every answer of the Admin API this page receives, as text: a secret must never be in one. */
function watchAnswers(page: Page) {
    const answers: string[] = [];
    page.on('response', response => {
        if (!response.url().includes('/admin-api')) return;
        void response
            .text()
            .then(text => answers.push(text))
            .catch(() => undefined);
    });
    return answers;
}

/** An enabled product with a price and no picture: it must show up as left out of the feeds. */
async function productWithoutPicture(run: string) {
    const name = `PW Feed ${run}`;
    const { saveBdProduct } = await admin.query(
        `mutation ($input: JSON!) { saveBdProduct(input: $input) { product errors { path } } }`,
        {
            input: {
                id: null,
                name: { bn: `পিডব্লিউ ফিড ${run}`, en: name },
                shortDescription: { bn: '', en: '' },
                description: { bn: '', en: '' },
                enabled: true,
                featuredAssetId: null,
                galleryAssetIds: [],
                feedbackAssetIds: [],
                youtubeUrl: '',
                featured: false,
                isNew: false,
                categoryId: null,
                delivery: { free: false, insideDhaka: null, outsideDhaka: null, surcharge: 0 },
                seo: { title: { bn: '', en: '' }, description: { bn: '', en: '' } },
                variationType: 'none',
                variationName: { bn: '', en: '' },
                variants: [
                    {
                        id: null,
                        option: { bn: '', en: '' },
                        sku: `PWF-${run}`,
                        price: 50000,
                        oldPrice: null,
                        stock: 3,
                        assetId: null,
                        isDefault: true,
                        enabled: true,
                        allowBackorder: false,
                        weightGrams: null,
                    },
                ],
            },
        },
    );
    if (!saveBdProduct.product) throw new Error(`Product refused: ${JSON.stringify(saveBdProduct.errors)}`);
}

/** A staff member with one of the store's roles, signed in on their own browser. */
async function staffPage(
    browser: Browser,
    page: Page,
    baseURL: string | undefined,
    role: string,
    stamp: string,
) {
    const email = `marketing-${role}-${stamp}@example.com`;
    made.push(email);
    const { roles } = await admin.query(
        'query ($code: String!) { roles(options: { filter: { code: { eq: $code } } }) { items { id } } }',
        { code: role },
    );
    await admin.query(
        'mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }',
        {
            input: {
                firstName: 'মার্কেটিং',
                lastName: role,
                emailAddress: email,
                password: PASSWORD,
                roleIds: [roles.items[0].id],
            },
        },
    );
    const context = await browser.newContext({
        baseURL,
        viewport: page.viewportSize(),
        userAgent: await page.evaluate(() => navigator.userAgent),
    });
    const theirs = await context.newPage();
    await signIn(theirs, 'bn', email, PASSWORD);
    return { context, page: theirs };
}

test.beforeAll(async () => {
    admin = await adminSession();
    const { bdMarketingSetup } = await admin.query('{ bdMarketingSetup { keyringConfigured } }');
    keyring = bdMarketingSetup.keyringConfigured;
    await turnOff();
});

test.afterAll(async () => {
    // Off, with the IDs cleared: a cleared ID drops its token or secret too.
    await turnOff();
    const { bdStaff } = await admin.query('{ bdStaff { administratorId identifier status } }');
    for (const member of bdStaff as Array<{ administratorId: string; identifier: string; status: string }>) {
        if (made.includes(member.identifier) && member.status === 'active') {
            await admin.query('mutation ($id: ID!) { deactivateBdStaff(administratorId: $id) { ok } }', {
                id: member.administratorId,
            });
        }
    }
});

test('the owner sets up TikTok, Google Analytics and GTM; tokens are never shown again', async ({
    page,
}, testInfo) => {
    test.setTimeout(120_000);
    const errors = watchForErrors(page);
    const answers = watchAnswers(page);
    const stamp = Date.now().toString(36);
    const token = `pwtiktoktoken${stamp}`;
    const secret = `pwga4secret_${stamp}`;
    // New IDs each run: a token stays with the ID it was saved for.
    const pixelCode = `PWTEST5HBC77${stamp.toUpperCase()}`;
    const measurementId = `G-PW${stamp.toUpperCase()}`;
    const save = page.getByRole('button', { name: 'পরিবর্তন সেভ করুন' });

    await signIn(page, 'bn');
    await page.goto('/admin/marketing/tiktok-google');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('TikTok ও Google ট্র্যাকিং');
    const tiktok = page.getByTestId('tiktok-card');
    const ga4 = page.getByTestId('ga4-card');
    const gtm = page.getByTestId('gtm-card');

    // GTM: the speed warning is there before anything is turned on, with the three rules.
    await expect(gtm.getByText('GTM আপনার স্টোরকে ধীর করে দিতে পারে')).toBeVisible();
    await expect(gtm.getByText(/Custom HTML/)).toBeVisible();
    await expect(gtm.getByText(/দুইবার গোনা হবে/)).toBeVisible();
    await expect(gtm.getByRole('link', { name: 'কাস্টম স্ক্রিপ্ট → অনুমোদিত ডোমেইন' })).toHaveAttribute(
        'href',
        '/admin/marketing/scripts',
    );
    // Purchase follows the trigger on the Meta tracking screen.
    await expect(tiktok.getByRole('link', { name: 'মেটা ট্র্যাকিং পেজে বদলান' })).toHaveAttribute(
        'href',
        '/admin/marketing/tracking',
    );
    await expect(ga4.getByText(/২৪ ঘণ্টারও পরে/)).toBeVisible();

    // TikTok: the Pixel code first. The token can't be given before the code is saved.
    await expect(tiktok.getByText('আগে সেটিংস সেভ করুন। তারপর এখানে এটি দিতে পারবেন।')).toBeVisible();
    await tiktok.getByText('TikTok এ ইভেন্ট পাঠান').click();
    await tiktok.getByLabel('পিক্সেল কোড').fill(` ${pixelCode.toLowerCase()} `);
    await expect(tiktok.getByLabel('পিক্সেল কোড')).toHaveValue(pixelCode);
    await save.click();
    await expect(page.getByText('ট্র্যাকিং সেটিংস সেভ হয়েছে').first()).toBeVisible();

    // GA4: a wrong measurement ID is refused, in words, and nothing is saved.
    await ga4.getByText('Google Analytics এ ডেটা পাঠান').click();
    await ga4.getByLabel('মেজারমেন্ট আইডি').fill('UA-12345');
    await save.click();
    await expect(ga4.getByText('এই তথ্যটি সঠিক নয়।')).toBeVisible();
    const { bdMarketingSetup: before } = await admin.query('{ bdMarketingSetup { settings } }');
    expect(before.settings.ga4.measurementId).toBe('');
    expect(before.settings.tiktok.pixelCode).toBe(pixelCode);
    await ga4.getByLabel('মেজারমেন্ট আইডি').fill(measurementId);
    await save.click();
    await expect(ga4.getByText('এই তথ্যটি সঠিক নয়।')).toHaveCount(0);
    await expect(ga4.getByTestId('ga4-secret')).toBeVisible();

    if (keyring) {
        // The token: saved, then gone from the page for good.
        const tokenForm = tiktok.getByTestId('tiktok-secret');
        await expect(tokenForm.getByText('সেভ করা নেই')).toBeVisible();
        await tokenForm.getByLabel('Events API অ্যাক্সেস টোকেন').fill(token);
        await tokenForm.getByRole('button', { name: 'টোকেন সেভ করুন' }).click();
        await expect(tokenForm.getByText('সেভ করা আছে', { exact: true })).toBeVisible();
        await expect(tokenForm.getByLabel('Events API অ্যাক্সেস টোকেন')).toHaveValue('');
        // No test event without a test event code: it would count as a real visit.
        await expect(tokenForm.getByRole('button', { name: 'টেস্ট ইভেন্ট পাঠান' })).toBeDisabled();

        // GA4's secret, then a test event. Offline, or with this made-up ID, Google may refuse or
        // not answer: either way the screen says what happened in a sentence.
        const secretForm = ga4.getByTestId('ga4-secret');
        await secretForm.getByLabel('Measurement Protocol API সিক্রেট').fill(secret);
        await secretForm.getByRole('button', { name: 'API সিক্রেট সেভ করুন' }).click();
        await expect(secretForm.getByText('সেভ করা আছে', { exact: true })).toBeVisible();
        await secretForm.getByRole('button', { name: 'টেস্ট ইভেন্ট পাঠান' }).click();
        const result = ga4.getByTestId('ga4-test-result');
        await expect(result).toBeVisible({ timeout: 30_000 });
        await expect(result).toContainText(/Google/);
        expect((await result.innerText()).trim().length).toBeGreaterThan(20);

        // The event log has the test, with what was sent.
        const log = page.getByTestId('marketing-log');
        await log.getByRole('button', { name: /ইভেন্ট লগ/ }).click();
        await log.getByLabel('প্ল্যাটফর্ম').selectOption('ga4');
        const row = log.locator('li').filter({ hasText: 'Google Analytics · Purchase' }).first();
        await expect(row).toBeVisible();
        await expect(row).toContainText('টেস্ট');
        await row.getByText('বিস্তারিত').click();
        await expect(row.locator('pre').first()).toContainText('transaction_id');
    }

    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.screenshot({
        path: `test-results/marketing-tracking-${testInfo.project.name}.png`,
        fullPage: true,
    });

    // After a reload: the IDs are there, the token and the secret are nowhere.
    await page.reload();
    await expect(tiktok.getByLabel('পিক্সেল কোড')).toHaveValue(pixelCode);
    if (keyring) {
        await expect(
            tiktok.getByTestId('tiktok-secret').getByText('সেভ করা আছে', { exact: true }),
        ).toBeVisible();
        const html = await page.content();
        expect(html).not.toContain(token);
        expect(html).not.toContain(secret);
        const { bdMarketingSetup, bdMarketingEvents } = await admin.query(
            '{ bdMarketingSetup { settings tiktokTokenSaved ga4SecretSaved } bdMarketingEvents(take: 20) { items { payload response error } } }',
        );
        expect(bdMarketingSetup.tiktokTokenSaved).toBe(true);
        expect(bdMarketingSetup.ga4SecretSaved).toBe(true);
        const seen = `${answers.join('\n')}\n${JSON.stringify([bdMarketingSetup, bdMarketingEvents])}`;
        expect(seen).not.toContain(token);
        expect(seen).not.toContain(secret);
    }

    // The Meta tracking screen says its trigger is everyone's.
    await page.goto('/admin/marketing/tracking');
    await expect(page.getByTestId('trigger-applies')).toContainText(
        'এই পছন্দ TikTok ও Google Analytics এর জন্যও কাজ করে।',
    );
    expect(errors, errors.join('\n')).toEqual([]);
});

test('the owner turns on the product feeds, rebuilds, copies a link and makes a new secret link', async ({
    page,
    context,
    browserName,
}, testInfo) => {
    test.setTimeout(180_000);
    const errors = watchForErrors(page);
    await productWithoutPicture(`${testInfo.project.name}-${Date.now().toString(36)}`);
    if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    await signIn(page, 'bn');
    await page.goto('/admin/marketing/feeds');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('পণ্যের ফিড');
    await expect(page.getByTestId('feed-meta')).toHaveCount(0);
    await page.getByText('পণ্যের ফিড তৈরি করুন').click();
    await page.getByRole('button', { name: 'পরিবর্তন সেভ করুন' }).click();
    await expect(page.getByText('পণ্যের ফিডের সেটিংস সেভ হয়েছে')).toBeVisible();

    // Both feeds, each with its secret link; Google's with the note about Bangladesh.
    const meta = page.getByTestId('feed-meta');
    const google = page.getByTestId('feed-google');
    const metaLink = meta.getByLabel('ফিডের লিংক');
    await expect(metaLink).toHaveValue(/\/feeds\/meta\.xml\?token=[\w-]{20,}$/);
    await expect(google.getByLabel('ফিডের লিংক')).toHaveValue(/\/feeds\/google\.xml\?token=[\w-]{20,}$/);
    await expect(google.getByText(/বাংলাদেশ এখনো নেই/)).toBeVisible();

    // Rebuild now: the file's time, items and size appear.
    await page.getByRole('button', { name: 'এখনই নতুন করে তৈরি করুন' }).click();
    await expect(meta.getByText('হালনাগাদ আছে')).toBeVisible({ timeout: 90_000 });
    await expect(meta.getByText('ফাইলে আইটেম')).toBeVisible();
    await expect(meta.getByText(/\d+(\.\d)? (KB|MB)|[০-৯]+(\.[০-৯])? (KB|MB)/)).toBeVisible();

    // The products left out, each with its reason and a link to the product.
    const left = page.getByTestId('feed-excluded');
    await expect(left.getByText(/ছবি বা দাম না থাকলে/)).toBeVisible();
    const first = left.locator('li').first();
    await expect(first.getByText(/ছবি নেই|দাম নেই/)).toBeVisible();
    await expect(first.getByRole('link')).toHaveAttribute('href', /\/admin\/products\/\d+$/);

    // Copy.
    const address = await metaLink.inputValue();
    await meta.getByRole('button', { name: /লিংক কপি করুন/ }).click();
    await expect(page.getByText('লিংক কপি হয়েছে')).toBeVisible();
    if (browserName === 'chromium') {
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address);
    }

    await page.getByRole('button', { name: /Meta Commerce Manager এ কীভাবে যোগ করবেন/ }).click();
    await page.getByRole('button', { name: /ফিড কীভাবে কাজ করে/ }).click();
    await expect(page.getByText(/"স্টকে নেই" হিসেবে/)).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.screenshot({
        path: `test-results/product-feeds-${testInfo.project.name}.png`,
        fullPage: true,
    });

    // A new secret link: asked first; "Cancel" keeps the old one.
    await page
        .getByRole('button', { name: /নতুন গোপন লিংক/ })
        .first()
        .click();
    await page.getByTestId('new-feed-link').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/পুরোনো লিংকগুলো সঙ্গে সঙ্গে বন্ধ হয়ে যাবে/)).toBeVisible();
    await dialog.getByRole('button', { name: 'বাতিল' }).click();
    await expect(metaLink).toHaveValue(address);
    await page.getByTestId('new-feed-link').click();
    await dialog.getByRole('button', { name: 'নতুন লিংক বানান' }).click();
    await expect(page.getByText('নতুন লিংক তৈরি হয়েছে। Meta ও Google এ পুরোনোগুলো বদলে দিন।')).toBeVisible();
    await expect(metaLink).not.toHaveValue(address);
    await expect(metaLink).toHaveValue(/\/feeds\/meta\.xml\?token=[\w-]{20,}$/);

    // Public: a plain link, and no "new secret link".
    await page.getByText('যে কেউ', { exact: true }).click();
    await page.getByRole('button', { name: 'পরিবর্তন সেভ করুন' }).click();
    await expect(metaLink).toHaveValue(/\/feeds\/meta\.xml$/);
    await expect(page.getByTestId('new-feed-link')).toHaveCount(0);
    expect(errors, errors.join('\n')).toEqual([]);
});

test('marketing staff use both screens; order staff only read tracking and can’t open the feeds', async ({
    page,
    browser,
    baseURL,
}, testInfo) => {
    test.setTimeout(90_000);
    const stamp = `${testInfo.project.name}-${Date.now()}`;
    await page.goto('/admin/login');

    const marketing = await staffPage(browser, page, baseURL, 'marketing', stamp);
    const errors = watchForErrors(marketing.page);
    await marketing.page.goto('/admin/marketing/tiktok-google');
    await expect(marketing.page.getByRole('heading', { level: 1 })).toHaveText('TikTok ও Google ট্র্যাকিং');
    const gtm = marketing.page.getByTestId('gtm-card');
    await gtm.getByText('স্টোরে Google Tag Manager চালু করুন').click();
    await gtm.getByLabel('কন্টেইনার আইডি').fill('GTM-PWTEST1');
    await marketing.page.getByRole('button', { name: 'পরিবর্তন সেভ করুন' }).click();
    await expect(marketing.page.getByText('ট্র্যাকিং সেটিংস সেভ হয়েছে').first()).toBeVisible();
    await marketing.page.goto('/admin/marketing/feeds');
    await expect(marketing.page.getByRole('heading', { level: 1 })).toHaveText('পণ্যের ফিড');
    await expect(marketing.page.getByText('পণ্যের ফিড তৈরি করুন')).toBeVisible();
    expect(errors, errors.join('\n')).toEqual([]);
    await marketing.context.close();

    // Order staff may read settings, as on Meta tracking: nothing can be changed, no token field.
    const staff = await staffPage(browser, page, baseURL, 'order-staff', stamp);
    await staff.page.goto('/admin/marketing/tiktok-google');
    await expect(
        staff.page.getByText('আপনি সেটিংস দেখতে পারবেন, কিন্তু আপনার রোলে পরিবর্তনের অনুমতি নেই।'),
    ).toBeVisible();
    await expect(staff.page.getByTestId('gtm-card').getByRole('switch')).toBeDisabled();
    await expect(staff.page.getByTestId('tiktok-secret')).toHaveCount(0);
    await expect(staff.page.locator('input[type="password"]')).toHaveCount(0);
    await staff.page.goto('/admin/marketing/feeds');
    await expect(staff.page.getByTestId('no-access')).toBeVisible();
    await staff.context.close();
    // The server refuses them too, whatever the screen shows.
    const theirs = await adminSession(`marketing-order-staff-${stamp}@example.com`, PASSWORD);
    await expect(theirs.query('{ bdProductFeeds { token } }')).rejects.toThrow();
    await expect(theirs.query(UPDATE, { input: OFF })).rejects.toThrow();
});
