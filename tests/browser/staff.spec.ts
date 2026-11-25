import { type Browser, expect, type Page, test } from '@playwright/test';
// The server's own helper (pure functions on node:crypto): the test is its authenticator app.
import { totpCode, totpStep } from '../../apps/core/src/plugins/bd-staff-auth/totp';
import { signIn, signOut, watchForErrors } from './support/admin-ui';
import {
    adminSession,
    type ApiSession,
    ensureCheckoutFixtures,
    placePhoneOrder,
    randomPhone,
} from './support/store-api';

/**
 * Staff, two-factor sign-in, sessions and the activity log (roadmap phase 24), in Bangla on a
 * desktop and a phone. The store's owner here is the superadmin, signed in as the other specs do
 * (two-factor is not enforced on a development server). Everything that is locked out, signed out
 * or changed is a staff user this spec made for itself; each is deactivated at the end and stays
 * in the dev database like the other fixtures.
 *
 * The server counts per address: 10 invitation-link calls and 30 wrong sign-in tries in 15 minutes.
 * One run of this spec uses 6 and 4 of them, so running it three times in a row trips the limits.
 */

const PASSWORD = 'staff-browser-pass-1';
const BANGLA_DIGITS = '০১২৩৪৫৬৭৮৯';
const toBangla = (text: string) => text.replace(/\d/g, digit => BANGLA_DIGITS[Number(digit)]!);

let admin: ApiSession;
let orderId: string;
const made: string[] = [];

/** A second person's browser: its own cookies, the same screen size and device as this project. */
async function secondBrowser(browser: Browser, page: Page, baseURL: string | undefined) {
    const context = await browser.newContext({
        baseURL,
        viewport: page.viewportSize(),
        userAgent: await page.evaluate(() => navigator.userAgent),
    });
    return { context, page: await context.newPage() };
}

/** Runs a query as whoever is signed in on the page, and says whether the server refused it. */
function refused(page: Page, query: string) {
    return page.evaluate(async text => {
        const response = await fetch('/admin-api', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: text }),
        });
        const json = (await response.json()) as { errors?: Array<{ extensions?: { code?: string } }> };
        return json.errors?.[0]?.extensions?.code === 'FORBIDDEN';
    }, query);
}

test.beforeAll(async () => {
    admin = await adminSession();
    // A new order to call, so the confirmation queue and "My tasks" are never empty.
    // Named "PW …" like the other specs' orders, so orders.spec.ts clears it from the queue.
    const variantId = await ensureCheckoutFixtures(admin);
    const code = await placePhoneOrder({ variantId, name: 'PW স্টাফ টেস্ট', phone: randomPhone() });
    const { orders } = await admin.query(
        'query ($code: String!) { orders(options: { filter: { code: { eq: $code } } }) { items { id } } }',
        { code },
    );
    orderId = orders.items[0].id;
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

test('the owner invites order staff, who joins, works inside the role and is signed out by the owner', async ({
    page,
    browser,
    baseURL,
}, testInfo) => {
    test.setTimeout(120_000);
    const stamp = `${testInfo.project.name}-${Date.now()}`;
    const email = `rina-${stamp}@example.com`;
    const name = `রিনা ${stamp}`;
    made.push(email);

    // The owner invites by email, as order staff, and takes the link from the dialog.
    await signIn(page, 'bn');
    await page.goto('/admin/settings/staff');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('স্টাফ');
    await expect(page.getByText(/প্রত্যেককে আলাদা অ্যাকাউন্ট দিন/)).toBeVisible();
    await page.getByRole('button', { name: 'স্টাফ আমন্ত্রণ করুন' }).click();
    await page.getByLabel('ইমেইল বা মোবাইল নম্বর').fill(email);
    await expect(page.getByLabel('রোল')).toContainText('অর্ডার স্টাফ');
    await page.getByRole('button', { name: 'আমন্ত্রণ পাঠান' }).click();
    const link = await page.getByTestId('invite-link').inputValue();
    expect(link).toMatch(/\/admin\/invite\/[\w-]{20,}$/);
    await page.getByRole('button', { name: 'শেষ', exact: true }).click();
    await expect(page.getByTestId('staff-invites')).toContainText(email);

    // The invitee opens the link in their own browser: store and role, a name and a password.
    const invitee = await secondBrowser(browser, page, baseURL);
    const theirs = invitee.page;
    await theirs.goto(`/admin/invite/${link.split('/').pop()}`);
    await expect(theirs.getByRole('heading', { level: 1 })).toHaveText('স্টোরে যোগ দিন');
    await expect(theirs.getByText(/অর্ডার স্টাফ হিসেবে আমন্ত্রণ করা হয়েছে/)).toBeVisible();
    await theirs.getByLabel('আপনার নাম').fill(name);
    await theirs.getByLabel('একটি পাসওয়ার্ড ঠিক করুন').fill(PASSWORD);
    await theirs.getByRole('button', { name: 'আমার অ্যাকাউন্ট তৈরি করুন' }).click();

    // On to sign-in, with the name to sign in with already filled.
    await expect(theirs.getByText('আপনার অ্যাকাউন্ট তৈরি হয়েছে। শুরু করতে সাইন ইন করুন।')).toBeVisible();
    await expect(theirs.getByLabel('ইমেইল বা ইউজারনেম')).toHaveValue(email);
    await theirs.getByLabel('পাসওয়ার্ড', { exact: true }).fill(PASSWORD);
    await theirs.getByRole('button', { name: 'সাইন ইন' }).click();
    await expect(theirs.getByRole('heading', { level: 1 })).toContainText('স্বাগতম');

    // The link works once: a second visit gets the one message every bad link gets.
    const again = await secondBrowser(browser, page, baseURL);
    await again.page.goto(`/admin/invite/${link.split('/').pop()}`);
    await expect(again.page.getByRole('heading', { level: 1 })).toHaveText('লিংকটি কাজ করছে না');
    await again.context.close();

    // Order staff see no sales totals on the home page.
    await expect(theirs.getByText('আজকের অর্ডার', { exact: true })).toBeVisible();
    await expect(theirs.getByText('আজকের অর্ডারের মূল্য')).toHaveCount(0);

    // They can open the confirmation queue, pick an order to call and put it back, and print.
    await theirs.goto('/admin/orders/confirm');
    await expect(theirs.getByRole('heading', { level: 1 })).toHaveText('অর্ডার কনফার্ম');
    await theirs.getByRole('link', { name: 'আমার কাজ' }).first().click();
    await expect(theirs.getByRole('heading', { level: 1 })).toHaveText('আমার কাজ');
    await expect(theirs.getByTestId('pick-limit')).toContainText('০টি আছে');
    await theirs.getByRole('tab', { name: /নতুন অর্ডার/ }).click();
    await theirs.getByRole('button', { name: 'নিন', exact: true }).first().click();
    await expect(theirs.getByText('১টি নেওয়া হয়েছে।')).toBeVisible();
    await theirs.getByRole('tab', { name: /আমার নেওয়া/ }).click();
    await expect(theirs.getByTestId('pick-limit')).toContainText('১টি আছে');
    await theirs.getByRole('button', { name: 'ফেরত রাখুন' }).click();
    await expect(theirs.getByText('কিউতে ফেরত রাখা হয়েছে।')).toBeVisible();
    await theirs.goto(`/admin/print?document=invoice&orders=${orderId}`);
    await expect(theirs.locator('[data-print-ready="true"]')).toBeVisible({ timeout: 15_000 });

    // No staff screen, no activity log, no export: a plain "no access", and the server refuses too.
    for (const path of ['/admin/settings/staff', '/admin/settings/activity', '/admin/orders/staff-report']) {
        await theirs.goto(path);
        await expect(theirs.getByTestId('no-access')).toContainText('আপনার রোলে এটি খোলা যায় না');
    }
    expect(await refused(theirs, '{ bdStaff { administratorId } }')).toBe(true);
    expect(await refused(theirs, '{ bdActivityLog { totalItems } }')).toBe(true);
    expect(await refused(theirs, '{ bdActivityLogCsv }')).toBe(true);
    expect(await refused(theirs, '{ bdTransactionsCsv }')).toBe(true);

    // The owner changes their role.
    await page.reload();
    await page.getByRole('button', { name: `আরও: ${name}` }).click();
    await page.getByRole('menuitem', { name: 'রোল বদলান' }).click();
    await page.getByLabel('নতুন রোল').selectOption({ label: 'প্যাকার' });
    await page.getByRole('button', { name: 'সেভ করুন' }).click();
    await expect(page.getByText(/রোল বদলানো হয়েছে/)).toBeVisible();
    await expect(page.getByRole('row', { name: new RegExp(name) })).toContainText('প্যাকার');

    // The activity log has the invitation, the joining and the role change, and is intact.
    await page.goto('/admin/settings/activity');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('কার্যক্রমের লগ');
    await page.getByLabel('কাজের ধরন').selectOption({ label: 'স্টাফ' });
    await expect(page.getByText('রোল বদলেছে').first()).toBeVisible();
    await expect(page.getByText('স্টাফ যোগ দিয়েছেন').first()).toBeVisible();
    await expect(page.getByText('স্টাফকে আমন্ত্রণ').first()).toBeVisible();
    await page.getByRole('button', { name: 'আরও', exact: true }).click();
    await page.getByRole('menuitem', { name: 'লগ অক্ষত আছে কি না দেখুন' }).click();
    await expect(page.getByText(/কিছুই বদলানো বা মোছা হয়নি/)).toBeVisible();

    // The owner signs them out everywhere: their next page is the sign-in page.
    await page.goto('/admin/settings/staff');
    await page.getByRole('button', { name: `আরও: ${name}` }).click();
    await page.getByRole('menuitem', { name: 'সব জায়গা থেকে সাইন আউট' }).click();
    await page.getByRole('button', { name: 'নিশ্চিত করুন' }).click();
    await expect(page.getByText(/ডিভাইস থেকে সাইন আউট হয়েছে/)).toBeVisible();
    await theirs.goto('/admin/orders');
    await expect(theirs).toHaveURL(/\/admin\/login$/);
    await invitee.context.close();
});

test('a staff member turns on two-factor, signs out, and signs in with a code', async ({
    page,
}, testInfo) => {
    test.setTimeout(90_000);
    const errors = watchForErrors(page);
    const email = `karim-${testInfo.project.name}-${Date.now()}@example.com`;
    made.push(email);
    // This one is made by support (the superadmin), the one caller Vendure's own call is left to.
    const { roles } = await admin.query(
        '{ roles(options: { filter: { code: { eq: "order-staff" } } }) { items { id } } }',
    );
    await admin.query(
        'mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }',
        {
            input: {
                firstName: 'করিম',
                lastName: 'টেস্ট',
                emailAddress: email,
                password: PASSWORD,
                roleIds: [roles.items[0].id],
            },
        },
    );

    await signIn(page, 'bn', email, PASSWORD);
    await page.getByRole('button', { name: 'আপনার অ্যাকাউন্ট' }).click();
    await page.getByRole('menuitem', { name: 'আমার নিরাপত্তা' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('আমার নিরাপত্তা');
    await expect(page.getByTestId('two-factor-state')).toHaveText('বন্ধ');
    // This device is in the list of sessions.
    await expect(page.getByTestId('my-sessions')).toContainText('এই ডিভাইস');

    // Setup: the QR code is drawn (the strict CSP allows it), the key is shown as text too.
    await page.getByRole('button', { name: 'টু-ফ্যাক্টর চালু করুন' }).click();
    await expect(page.getByRole('img', { name: 'অথেনটিকেটর অ্যাপের জন্য কিউআর কোড' })).toBeVisible();
    const secret = (await page.getByTestId('totp-secret').innerText()).replace(/\s/g, '');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const field = page.getByLabel(/অ্যাপে দেখানো ৬ সংখ্যার কোডটি লিখুন/);
    // A wrong code is refused; the right one, typed in Bangla digits, turns it on.
    await field.fill('000000');
    await page.getByRole('button', { name: 'চালু করুন', exact: true }).click();
    await expect(page.getByText('কোডটি ঠিক নয়। অ্যাপ দেখে আবার চেষ্টা করুন।')).toBeVisible();
    await field.fill(toBangla(totpCode(secret, totpStep(new Date()))));
    await page.getByRole('button', { name: 'চালু করুন', exact: true }).click();

    // Ten recovery codes, shown once; "Done" waits for "I saved them".
    const codes = page.locator('[data-recovery-codes] li');
    await expect(codes).toHaveCount(10);
    const recoveryCode = await codes.first().innerText();
    const done = page.getByRole('button', { name: 'শেষ', exact: true });
    await expect(done).toBeDisabled();
    await page.getByLabel('আমি কোডগুলো রেখে দিয়েছি').check();
    await done.click();
    await expect(page.getByTestId('two-factor-state')).toHaveText('চালু');
    await expect(page.getByText(/১০টি রিকভারি কোড বাকি/)).toBeVisible();

    // Sign out, then sign in: the password alone is not enough any more.
    await signOut(page, 'bn');
    await expect(page).toHaveURL(/\/admin\/login$/);
    await page.getByLabel('ইমেইল বা ইউজারনেম').fill(email);
    await page.getByLabel('পাসওয়ার্ড', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'সাইন ইন' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('আপনার কোড দিন');
    await expect(page.getByLabel('এই ডিভাইসটি ৩০ দিন মনে রাখুন')).not.toBeChecked();
    await page.getByLabel('কোড', { exact: true }).fill('123456');
    await page.getByRole('button', { name: 'যাচাই করুন' }).click();
    await expect(page.getByText('কোডটি ঠিক নয়। অ্যাপ দেখে আবার চেষ্টা করুন।')).toBeVisible();
    // A code works once, so this is the next 30 seconds' code (the server allows one step of drift).
    await page.getByLabel('কোড', { exact: true }).fill(totpCode(secret, totpStep(new Date()) + 1));
    await page.getByRole('button', { name: 'যাচাই করুন' }).click();
    // Signed in, and back on the screen they signed out from.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('আমার নিরাপত্তা');
    await expect(page.getByTestId('two-factor-state')).toHaveText('চালু');

    // A recovery code works in the same box, once.
    await signOut(page, 'bn');
    await page.getByLabel('ইমেইল বা ইউজারনেম').fill(email);
    await page.getByLabel('পাসওয়ার্ড', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'সাইন ইন' }).click();
    await page.getByLabel('কোড', { exact: true }).fill(recoveryCode);
    await page.getByRole('button', { name: 'যাচাই করুন' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('আমার নিরাপত্তা');
    await expect(page.getByText(/৯টি রিকভারি কোড বাকি/)).toBeVisible();
    expect(errors).toEqual([]);
});

test('a name nobody has gets the same answer as a wrong password', async ({ page }) => {
    // One try only: wrong tries are counted per address, and every spec signs in from this one.
    await page.goto('/admin/login');
    await page.getByRole('button', { name: 'বাংলা' }).click();
    await page.getByLabel('ইমেইল বা ইউজারনেম').fill(`nobody-${Date.now()}@example.com`);
    await page.getByLabel('পাসওয়ার্ড', { exact: true }).fill('not-the-password');
    await page.getByRole('button', { name: 'সাইন ইন' }).click();
    await expect(page.getByRole('alert')).toHaveText('ইমেইল বা পাসওয়ার্ড ভুল। আবার চেষ্টা করুন।');
});
