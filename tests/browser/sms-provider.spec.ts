import { expect, test } from '@playwright/test';
import { signIn, watchForErrors } from './support/admin-ui';
import { adminSession, type ApiSession } from './support/store-api';

/**
 * Settings → SMS, the provider part (roadmap phase 23), in Bangla on a desktop and a phone. The
 * test servers use the `log` SMS driver: nothing is sent, the balance is a pretend ৳500, and a sent
 * SMS is reported delivered, so the whole flow shows without a provider. They have no SMTP either,
 * which is what the test email must say.
 */

let admin: ApiSession;
let original: Record<string, unknown>;

const SAVE = 'mutation ($input: JSON!) { updateBdSmsSettings(input: $input) { errors { path } } }';

test.beforeAll(async () => {
    admin = await adminSession();
    ({ bdSmsSettings: original } = await admin.query('{ bdSmsSettings }'));
});

test.afterAll(async () => {
    await admin.query(SAVE, { input: original });
});

test('shows the balance, sends a test SMS whose status changes, and reports on a test email', async ({
    page,
}, testInfo) => {
    test.setTimeout(90_000);
    const errors = watchForErrors(page);
    // The warning level back to ৳100: the pretend balance (৳500) is not low.
    await admin.query(SAVE, { input: { ...original, lowBalance: 10_000 } });
    await signIn(page, 'bn');
    await page.goto('/admin/settings/sms');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('এসএমএস');

    // The provider and its balance.
    await expect(page.getByRole('heading', { name: 'এসএমএস প্রোভাইডার' })).toBeVisible();
    await expect(page.getByText('টেস্ট মোড', { exact: true })).toBeVisible();
    await expect(page.getByTestId('sms-balance')).toHaveText('৳৫০০');
    await expect(page.getByText(/আপনার এসএমএস ব্যালেন্স কম/)).toHaveCount(0);

    // A number that is not a Bangladeshi mobile is refused, in Bangla.
    const phoneField = page.getByLabel('যে নম্বরে পরীক্ষামূলক এসএমএস যাবে');
    const sendSms = page.getByRole('button', { name: 'পরীক্ষামূলক এসএমএস পাঠান' });
    await phoneField.fill('12345');
    await sendSms.click();
    await expect(page.getByText(/বাংলাদেশি মোবাইল নম্বর দিন/)).toBeVisible();

    // A test SMS (a new number each run: the daily limit per phone applies) is sent, then delivered.
    const phone = `0171${String(Date.now()).slice(-7)}`;
    await phoneField.fill(phone);
    await sendSms.click();
    await expect(page.getByText(/পরীক্ষামূলক এসএমএস পাঠানো হচ্ছে/).first()).toBeVisible();
    const latest = page.getByTestId('sms-test-messages').getByRole('listitem').first();
    // The number is masked on the screen.
    await expect(latest).not.toContainText(phone.slice(3));
    await expect(latest).toContainText('পৌঁছেছে', { timeout: 45_000 });

    // Test email: a placeholder address is refused; this server has no SMTP, and the screen says so.
    const emailField = page.getByLabel('যে ঠিকানায় পরীক্ষামূলক ইমেইল যাবে');
    const sendEmail = page.getByRole('button', { name: 'পরীক্ষামূলক ইমেইল পাঠান' });
    await emailField.fill('8801712345678@phone.invalid');
    await sendEmail.click();
    await expect(page.getByText('এটি আসল ইমেইল ঠিকানা নয়।')).toBeVisible();
    await emailField.fill('owner@example.com');
    await sendEmail.click();
    await expect(
        page.getByText(/এই সার্ভারে এখনো ইমেইল চালু করা হয়নি, তাই ইমেইল পাঠানো যাচ্ছে না/),
    ).toBeVisible();

    // No sideways scrolling on a phone.
    if (testInfo.project.name === 'phone') {
        const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(width).toBeLessThanOrEqual(0);
    }
    expect(errors).toEqual([]);
});

test('warns on the screen and in the bell when the balance is below the store’s level', async ({ page }) => {
    const errors = watchForErrors(page);
    // Above the pretend balance of ৳500.
    await admin.query(SAVE, { input: { ...original, lowBalance: 60_000 } });
    await signIn(page, 'bn');
    await page.goto('/admin/settings/sms');
    await expect(page.getByText(/আপনার এসএমএস ব্যালেন্স কম: ৳৫০০ বাকি/)).toBeVisible();

    await page.getByRole('button', { name: /বাকি কাজ/ }).click();
    await page.getByRole('menuitem', { name: 'এসএমএস ব্যালেন্স কম' }).click();
    await expect(page).toHaveURL(/\/admin\/settings\/sms$/);
    expect(errors).toEqual([]);
});
