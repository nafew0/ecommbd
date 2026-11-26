import { type Browser, expect, type Page, test } from '@playwright/test';
import { signIn, watchForErrors } from './support/admin-ui';
import {
    adminSession,
    type ApiSession,
    ensureCheckoutFixtures,
    placePhoneOrder,
    randomPhone,
} from './support/store-api';

/**
 * Reports (roadmap phase 30), in Bangla on a desktop and a phone: a few orders placed, delivered
 * and cancelled through the APIs, "Update now", every tab, the CSV export, screenshots of Sales,
 * Delivery and Campaigns, and what marketing and order staff may see. The staff members made here
 * are deactivated at the end; the orders stay in the dev database like the other specs' ("PW …").
 */

const PASSWORD = 'reports-browser-pass-1';
const TABS = [
    'বিক্রি',
    'পণ্য',
    'অর্ডার',
    'ডেলিভারি',
    'ক্যাম্পেইন',
    'কাস্টমার',
    'ব্যবহার',
    'গতি',
    'টাকার হিসাব',
];

let admin: ApiSession;
let campaign: string;
const made: string[] = [];

async function orderIdOf(code: string): Promise<string> {
    const { orders } = await admin.query(
        'query ($code: String!) { orders(options: { filter: { code: { eq: $code } } }) { items { id } } }',
        { code },
    );
    return orders.items[0].id as string;
}

async function step(name: string, orderId: string, extra = '') {
    const result = await admin.query(
        `mutation ($id: ID!) { ${name}(input: { orderId: $id${extra} }) {
            ... on Order { id } ... on BdOrderActionError { reason message } } }`,
        { id: orderId },
    );
    if (result[name].reason) throw new Error(`${name}: ${result[name].reason} ${result[name].message}`);
}

/** A staff member with one of the store's roles, signed in on their own browser. */
async function staffPage(
    browser: Browser,
    page: Page,
    baseURL: string | undefined,
    role: string,
    stamp: string,
) {
    const email = `reports-${role}-${stamp}@example.com`;
    made.push(email);
    const { roles } = await admin.query(
        'query ($code: String!) { roles(options: { filter: { code: { eq: $code } } }) { items { id } } }',
        {
            code: role,
        },
    );
    await admin.query(
        'mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }',
        {
            input: {
                firstName: 'রিপোর্ট',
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

// eslint-disable-next-line no-empty-pattern -- Playwright passes testInfo second
test.beforeAll(async ({}, testInfo) => {
    test.setTimeout(180_000);
    admin = await adminSession();
    const variantId = await ensureCheckoutFixtures(admin);
    campaign = `pw-report-${testInfo.project.name}-${Date.now()}`;
    // Delivered, from a Facebook campaign: counts in sales, delivery and delivered revenue.
    const delivered = await placePhoneOrder({
        variantId,
        name: 'PW রিপোর্ট ডেলিভারি',
        phone: randomPhone(),
        attribution: { source: 'facebook', medium: 'paid', campaign, landing: '/bn/' },
    });
    const deliveredId = await orderIdOf(delivered);
    await step('confirmBdOrder', deliveredId, ', ignoreStockWarning: true');
    for (const name of ['packBdOrder', 'markBdOrderShipped', 'markBdOrderDelivered'])
        await step(name, deliveredId);
    // Cancelled as fake: the fake-order rate.
    const fake = await orderIdOf(
        await placePhoneOrder({ variantId, name: 'PW রিপোর্ট ভুয়া', phone: randomPhone() }),
    );
    await admin.query(
        'mutation ($id: ID!) { cancelBdOrder(input: { orderId: $id, reason: "fake", note: "Browser test" }) { __typename } }',
        { id: fake },
    );
    // Bring the summary tables up to date (a first run may have a backlog to work through).
    await expect
        .poll(
            async () =>
                (await admin.query('mutation { refreshBdReports { pending } }')).refreshBdReports.pending,
            {
                timeout: 150_000,
                intervals: [1000],
            },
        )
        .toBe(0);
});

test.afterAll(async () => {
    const { bdStaff } = await admin.query('{ bdStaff { administratorId identifier status } }');
    for (const member of bdStaff as Array<{ administratorId: string; identifier: string; status: string }>) {
        if (made.includes(member.identifier) && member.status === 'active') {
            await admin.query('mutation ($id: ID!) { deactivateBdStaff(administratorId: $id) { ok } }', {
                id: member.administratorId,
            });
        }
    }
});

test('the owner reads every report in Bangla, updates the figures and exports a CSV', async ({
    page,
}, testInfo) => {
    test.setTimeout(120_000);
    const errors = watchForErrors(page);
    const project = testInfo.project.name;
    await signIn(page, 'bn');
    await page.goto('/admin/reports');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('রিপোর্ট');

    await page.getByRole('button', { name: 'এখনই আপডেট করুন' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'সংখ্যাগুলো এখন হালনাগাদ।' })).toBeVisible({
        timeout: 30_000,
    });

    // Sales: tiles in Bangla digits and taka, and the chart (30 days, so by day).
    const panel = page.getByRole('tabpanel');
    await expect(panel.getByText('অর্ডারের মূল্য', { exact: true }).first()).toBeVisible();
    await expect(panel.getByText(/৳[০-৯]/).first()).toBeVisible();
    await expect(panel.getByText('ক্যাশ অন ডেলিভারি', { exact: true })).toBeVisible();
    await expect(panel.locator('figure').filter({ hasText: 'প্রতিদিনের অর্ডারের মূল্য' })).toBeVisible();
    await page.screenshot({ path: `test-results/reports-sales-${project}.png`, fullPage: true });

    // Every tab opens without an error.
    for (const name of TABS) {
        await page.getByRole('tab', { name, exact: true }).click();
        await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
        await expect(panel.getByText('কীভাবে গোনা হয়').first()).toBeVisible();
        await expect(panel.getByRole('alert')).toHaveCount(0);
        if (name === 'ডেলিভারি') {
            await expect(panel.getByText('ডেলিভারি সফলতার হার', { exact: true })).toBeVisible();
            await page.screenshot({ path: `test-results/reports-delivery-${project}.png`, fullPage: true });
        }
        if (name === 'ক্যাম্পেইন') {
            await expect(panel.getByText(`facebook / paid / ${campaign}`).first()).toBeVisible();
            await page.screenshot({ path: `test-results/reports-campaigns-${project}.png`, fullPage: true });
        }
    }
    await expect(page).toHaveURL(/tab=finance/);

    // On a phone nothing scrolls sideways.
    if (project === 'phone') {
        for (const tab of ['sales', 'delivery', 'campaigns']) {
            await page.goto(`/admin/reports?tab=${tab}`);
            await expect(page.getByRole('heading', { level: 1 })).toHaveText('রিপোর্ট');
            await expect(page.getByText('কীভাবে গোনা হয়').first()).toBeVisible();
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
            ).toBeLessThanOrEqual(0);
        }
    }

    // Export the open report as CSV: Bangla headers, with the byte-order mark for Excel.
    await page.goto('/admin/reports?tab=campaigns');
    await page.locator('main header').getByRole('button', { name: 'আরও' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'CSV এক্সপোর্ট করুন' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^report-campaigns-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/);
    const text = await (
        await file.createReadStream()
    )
        .toArray()
        .then(parts => Buffer.concat(parts).toString('utf8'));
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text).toContain('ডেলিভারি হওয়া বিক্রি');
    expect(text).toContain(campaign);
    expect(errors, errors.join('\n')).toEqual([]);
});

test('marketing sees the reports without Finance or Export; order staff cannot open them', async ({
    page,
    browser,
    baseURL,
}, testInfo) => {
    test.setTimeout(90_000);
    const stamp = `${testInfo.project.name}-${Date.now()}`;
    await page.goto('/admin/login');

    const marketing = await staffPage(browser, page, baseURL, 'marketing', stamp);
    const errors = watchForErrors(marketing.page);
    await marketing.page.goto('/admin/reports');
    await expect(marketing.page.getByRole('heading', { level: 1 })).toHaveText('রিপোর্ট');
    await expect(marketing.page.getByRole('tab', { name: 'বিক্রি', exact: true })).toBeVisible();
    await expect(marketing.page.getByRole('tab', { name: 'টাকার হিসাব' })).toHaveCount(0);
    await expect(marketing.page.locator('main header').getByRole('button', { name: 'আরও' })).toHaveCount(0);
    // A link to the finance tab opens Sales instead.
    await marketing.page.goto('/admin/reports?tab=finance');
    await expect(marketing.page.getByRole('tab', { name: 'বিক্রি', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
    );
    expect(errors, errors.join('\n')).toEqual([]);
    await marketing.context.close();

    const staff = await staffPage(browser, page, baseURL, 'order-staff', stamp);
    await staff.page.goto('/admin/reports');
    await expect(staff.page.getByTestId('no-access')).toBeVisible();
    await staff.context.close();
});
