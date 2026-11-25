import { expect, type Page, test } from '@playwright/test';
import { MockCouriers, REDX_CREDENTIALS } from '../../apps/core/test/support/mock-couriers';
import { signIn, watchForErrors } from './support/admin-ui';
import { adminSession, type ApiSession, ensureCheckoutFixtures, placePhoneOrder } from './support/store-api';

/**
 * Couriers II, part A (roadmap phase 25), in Bangla on a desktop and a phone: the courier score
 * card on the order page and in the confirmation queue, and booking an order with RedX.
 *
 * RedX is the mock here (`apps/core/test/support/mock-couriers.ts`), so the core under test must be
 * started with `COURIER_REDX_BASE_URL=http://127.0.0.1:4195/redx` and a `SECRETS_KEYRING`. This file
 * starts the mock on port 4195 itself, unless one is already running there
 * (`npm run mock:couriers -w @ecommbd/core`). Either way a phone's history at the courier comes from
 * its last digit: 10 parcels, that many delivered. Without those two settings the tests are skipped.
 */

const MOCK_PORT = 4195;
const toBangla = (text: string) => text.replace(/[0-9]/g, digit => '০১২৩৪৫৬৭৮৯'.charAt(Number(digit)));
const UPDATE = 'mutation ($input: JSON!) { updateBdCourierSettings(input: $input) { errors { path code } } }';

let admin: ApiSession;
let variantId: string;
let original: Record<string, unknown>;
let mock: MockCouriers | undefined;
let ready = false;

/** A phone whose history at the courier is `delivered` of 10 parcels. */
const phoneEnding = (delivered: number) =>
    `0171${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}${delivered}`;

/** A new order from that phone; confirmed when asked. Returns its ID and number. */
async function order(name: string, phone: string, confirm: boolean) {
    const code = await placePhoneOrder({ variantId, name, phone });
    const { orders } = await admin.query(
        'query ($code: String!) { orders(options: { filter: { code: { eq: $code } } }) { items { id customFields { orderNumber } } } }',
        { code },
    );
    const id = orders.items[0].id as string;
    if (confirm) {
        await admin.query('mutation ($id: ID!) { confirmBdOrder(input: { orderId: $id }) { __typename } }', {
            id,
        });
    }
    return { id, number: orders.items[0].customFields.orderNumber as string };
}

async function noSidewaysScroll(page: Page) {
    const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(width).toBeLessThanOrEqual(0);
}

test.beforeAll(async () => {
    admin = await adminSession();
    variantId = await ensureCheckoutFixtures(admin);
    // Earlier runs' test orders leave the queue, so this run's are on the first page.
    const { bdConfirmationQueue } = await admin.query(
        '{ bdConfirmationQueue(take: 100) { items { id shippingAddress { fullName } } } }',
    );
    for (const waiting of bdConfirmationQueue.items) {
        if (waiting.shippingAddress?.fullName?.startsWith('PW ')) {
            await admin.query(
                'mutation ($id: ID!) { cancelBdOrder(input: { orderId: $id, reason: "other", note: "Browser test cleanup" }) { __typename } }',
                { id: waiting.id },
            );
        }
    }
    mock = new MockCouriers(MOCK_PORT);
    mock.autoHistory = true;
    // Already running (`npm run mock:couriers`): that one is used.
    await mock.start().catch(() => (mock = undefined));

    const { bdCourierSetup } = await admin.query('{ bdCourierSetup { settings keyringConfigured } }');
    original = bdCourierSetup.settings;
    if (!bdCourierSetup.keyringConfigured) return;
    await admin.query(
        'mutation ($input: JSON!) { saveBdCourierCredentials(courier: "redx", mode: "sandbox", input: $input) { errors { path } } }',
        { input: REDX_CREDENTIALS },
    );
    const { updateBdCourierSettings } = await admin.query(UPDATE, {
        input: {
            ...original,
            redx: { enabled: true, mode: 'sandbox', pickupStoreId: '' },
            defaultByZone: { ...(original.defaultByZone as object), dhaka_city: 'redx' },
            defaultByDistrict: {},
            fraudCheck: { steadfast: false, pathao: false, redx: true },
        },
    });
    expect(updateBdCourierSettings.errors).toEqual([]);
    const { testBdCourierConnection } = await admin.query(
        'mutation { testBdCourierConnection(courier: "redx", mode: "sandbox") { ok } }',
    );
    if (!testBdCourierConnection.ok) return;
    await admin.query('mutation { syncBdCourierLocations(courier: "redx") { cities zones } }');
    ready = true;
});

test.afterAll(async () => {
    if (original) await admin.query(UPDATE, { input: original });
    await mock?.stop();
});

test.beforeEach(() => {
    test.skip(
        !ready,
        'The core needs SECRETS_KEYRING and COURIER_REDX_BASE_URL=http://127.0.0.1:4195/redx (the mock couriers)',
    );
});

test('shows the courier score on the order page and books the order with RedX', async ({
    page,
}, testInfo) => {
    const errors = watchForErrors(page);
    const placed = await order('PW Courier Score', phoneEnding(7), true);
    await signIn(page, 'bn');
    await page.goto(`/admin/orders/${placed.id}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(toBangla(placed.number));

    // The score card: this store's history and what RedX says about the phone.
    const score = page.getByTestId('courier-score');
    await expect(score.getByRole('heading', { name: 'কুরিয়ার স্কোর' })).toBeVisible();
    await expect(score.getByTestId('courier-score-redx')).toContainText(
        '১০টির মধ্যে ৭টি ডেলিভারি হয়েছে (৭০%)',
    );
    await expect(score).toContainText('৭০% ডেলিভারি হয়েছে');
    await expect(score).toContainText('এখানে প্রথম অর্ডার');

    // The store's rule suggests RedX for Dhaka city, and it is chosen already.
    await expect(page.getByTestId('courier-suggested')).toHaveText('প্রস্তাবিত: রেডএক্স');
    await expect(page.getByLabel('কুরিয়ার', { exact: true })).toHaveValue('redx');
    await page.getByRole('button', { name: 'কুরিয়ার বুক করুন' }).click();
    await expect(page.getByText('পিকআপের অপেক্ষায়')).toBeVisible();
    // RedX's tracking ID, and its tracking page.
    await expect(page.getByText(/^RX\d+BD$/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'কুরিয়ারের ট্র্যাকিং পাতা' })).toHaveAttribute(
        'href',
        /redx\.com\.bd\/track-parcel/,
    );
    // RedX's API can cancel: the button says so (the others are cancelled in the courier's panel).
    await expect(page.getByRole('button', { name: 'বুকিং বাতিল করুন' })).toBeVisible();

    const { bdCourierBooking } = await admin.query(
        'query ($id: ID!) { bdCourierBooking(orderId: $id) { courier status consignmentId } }',
        { id: placed.id },
    );
    expect(bdCourierBooking).toMatchObject({ courier: 'redx', status: 'booked' });
    if (testInfo.project.name === 'phone') await noSidewaysScroll(page);
    expect(errors).toEqual([]);
});

test('puts courier history into the risk panel of the confirmation queue', async ({ page }, testInfo) => {
    const errors = watchForErrors(page);
    // RedX delivered only 2 of this phone's 10 parcels: 30 points on top of the store's own score.
    const placed = await order('PW Courier Risk', phoneEnding(2), false);
    await signIn(page, 'bn');
    await page.goto('/admin/orders/confirm');
    const card = page.getByRole('listitem').filter({ hasText: `#${toBangla(placed.number)}` });
    // The queue is oldest first, 50 to a page: a store with many orders waiting has this one further on.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('অর্ডার কনফার্ম');
    const next = page.getByRole('button', { name: 'পরের', exact: true });
    for (let pages = 0; pages < 10 && (await card.count()) === 0; pages++) {
        await expect(page.getByRole('listitem').filter({ hasText: '#' }).first()).toBeVisible();
        if ((await card.count()) > 0 || !(await next.isEnabled().catch(() => false))) break;
        await next.click();
    }
    const panel = card.getByTestId('courier-score-panel');
    await expect(panel).toContainText('১০টি পার্সেলের ২০% ডেলিভারি হয়েছে');
    await expect(panel).toContainText('রেডএক্স: ২/১০');
    await expect(panel).toContainText(/কুরিয়ারের ইতিহাসসহ ঝুঁকি: [০-৯]+/);
    await expect(panel).toContainText('কুরিয়ারে মাত্র ২০% ডেলিভারি হয়েছে');
    if (testInfo.project.name === 'phone') await noSidewaysScroll(page);

    await admin.query(
        'mutation ($id: ID!) { cancelBdOrder(input: { orderId: $id, reason: "other", note: "Browser test cleanup" }) { __typename } }',
        { id: placed.id },
    );
    expect(errors).toEqual([]);
});

test('sets RedX, couriers booked by hand and the default courier in Settings → Couriers', async ({
    page,
}, testInfo) => {
    const errors = watchForErrors(page);
    await signIn(page, 'bn');
    await page.goto('/admin/settings/couriers');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('কুরিয়ার');
    await expect(page.getByRole('heading', { name: 'রেডএক্স', exact: true })).toBeVisible();
    await expect(page.getByRole('switch', { name: 'রেডএক্স ব্যবহার করুন' })).toBeChecked();
    // The mock has areas for Dhaka and Chattogram.
    await expect(page.getByTestId('redx-places')).toHaveText('২টি জেলার রেডএক্স এলাকা সেভ করা আছে');
    await page.getByRole('button', { name: 'এখনই রেডএক্সের এলাকা আনুন' }).click();
    await expect(page.getByText('২টি জেলার ৪টি এলাকা সেভ হয়েছে')).toBeVisible();

    // The access token is write-only: the field is empty and says "saved".
    const credentials = page
        .locator('section')
        .filter({ has: page.getByRole('heading', { name: /রেডএক্স এর তথ্য \(স্যান্ডবক্স/ }) });
    await expect(credentials.getByLabel('অ্যাক্সেস টোকেন')).toHaveValue('');
    await expect(credentials).toContainText('সেভ করা আছে');

    // Your own courier: its name and charges appear once it is on (not saved here).
    await expect(page.getByRole('heading', { name: 'হাতে বুক করা কুরিয়ার' })).toBeVisible();
    await page.getByText('নিজের কুরিয়ার ব্যবহার করুন').click();
    await page.getByLabel('আপনার কুরিয়ারের নাম').fill('রকেট রাইডার');
    await page.getByRole('button', { name: 'কুরিয়ার চার্জ', exact: true }).click();
    await expect(page.getByRole('group', { name: 'রকেট রাইডার' })).toBeVisible();
    if (testInfo.project.name === 'phone') await noSidewaysScroll(page);
    expect(errors).toEqual([]);
});
