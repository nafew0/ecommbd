import { expect, type Page, test } from '@playwright/test';
import { signIn, watchForErrors } from './support/admin-ui';
import { adminSession, type ApiSession, ensureCheckoutFixtures, randomPhone } from './support/store-api';

/**
 * Couriers II, part B (roadmap phase 25), in Bangla on a desktop and a phone: a partial delivery
 * recorded on the order page, the rest received in "Returned parcels" by its consignment ID (what a
 * barcode scanner types), the stock checked, then a courier statement uploaded and its short
 * payment found in the discrepancies.
 */

const toBangla = (text: string) => text.replace(/[0-9]/g, digit => '০১২৩৪৫৬৭৮৯'.charAt(Number(digit)));

let admin: ApiSession;
let variantId: string;

async function noSidewaysScroll(page: Page) {
    const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(width).toBeLessThanOrEqual(0);
}

async function onHand(): Promise<number> {
    const { productVariant } = await admin.query(
        'query ($id: ID!) { productVariant(id: $id) { stockLevels { stockOnHand } } }',
        { id: variantId },
    );
    return (productVariant.stockLevels as Array<{ stockOnHand: number }>).reduce(
        (sum, level) => sum + level.stockOnHand,
        0,
    );
}

/** A cash-on-delivery order for two units, shipped with a parcel booked by hand. */
async function shippedOrder(consignment: string) {
    const { createBdManualOrder: created } = await admin.query(
        `mutation ($input: BdManualOrderInput!) {
            createBdManualOrder(input: $input) {
                ... on Order { id totalWithTax customFields { orderNumber } }
                ... on BdManualOrderError { reason message }
            }
        }`,
        {
            input: {
                customer: { name: 'PW Returns', phone: randomPhone() },
                address: {
                    districtId: 'BD3026',
                    thanaId: 'BD3026M26',
                    area: 'Mirpur 10',
                    streetLine1: 'House 12, Road 5',
                },
                lines: [{ variantId, quantity: 2 }],
                payment: { type: 'cod' },
                source: 'phone',
                sendSms: false,
                confirm: true,
            },
        },
    );
    if (created.reason) throw new Error(`createBdManualOrder: ${created.reason} ${created.message}`);
    const id = created.id as string;
    await admin.query('mutation ($id: ID!) { packBdOrder(input: { orderId: $id }) { __typename } }', { id });
    await admin.query(
        `mutation ($id: ID!, $code: String!) {
            markBdCourierBooked(orderId: $id, courierName: "Sundarban", trackingCode: $code) { __typename }
        }`,
        { id, code: consignment },
    );
    await admin.query('mutation ($id: ID!) { markBdOrderShipped(input: { orderId: $id }) { __typename } }', {
        id,
    });
    return { id, number: created.customFields.orderNumber as string, total: created.totalWithTax as number };
}

test.beforeAll(async () => {
    admin = await adminSession();
    variantId = await ensureCheckoutFixtures(admin);
});

test('delivers part of an order, receives the rest by scan, and finds a short payout', async ({
    page,
}, testInfo) => {
    const errors = watchForErrors(page);
    const consignment = `PW${Date.now()}${testInfo.project.name === 'phone' ? 'P' : 'D'}`;
    const order = await shippedOrder(consignment);
    const stockAfterShipping = await onHand();

    await signIn(page, 'bn');
    await page.goto(`/admin/orders/${order.id}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(toBangla(order.number));

    // Partial delivery, under "More": the customer kept one of the two.
    // The page's own "More" (the sidebar has one too on a desktop).
    await page.locator('#main').getByRole('button', { name: 'আরও', exact: true }).click();
    await page.getByRole('menuitem', { name: 'আংশিক ডেলিভারি' }).click();
    const partial = page.getByRole('dialog');
    await expect(partial).toContainText('আংশিক ডেলিভারি');
    await partial.getByLabel('রেখেছেন').fill('1');
    await expect(partial.getByLabel('কত টাকা নেওয়া হয়েছে')).not.toHaveValue('');
    await partial.getByRole('button', { name: 'আংশিক ডেলিভারি লিখুন' }).click();
    await expect(page.getByText('আংশিক ডেলিভারি লেখা হয়েছে')).toBeVisible();
    // The order's status, and the return waiting to be received.
    await expect(page.getByRole('heading', { name: 'ফেরত ও এক্সচেঞ্জ' })).toBeVisible();
    await expect(page.getByText('গ্রহণের অপেক্ষায়').first()).toBeVisible();
    await noSidewaysScroll(page);
    // Nothing is back on the shelf yet.
    expect(await onHand()).toBe(stockAfterShipping);

    // Returned parcels: the scanner types the consignment ID and presses Enter.
    await page.goto('/admin/orders/returns');
    await expect(page.getByRole('heading', { level: 1, name: 'ফেরত আসা পার্সেল' })).toBeVisible();
    const scan = page.getByLabel('স্টিকার স্ক্যান করুন, অথবা কনসাইনমেন্ট আইডি বা অর্ডার নম্বর লিখুন');
    await scan.fill(consignment);
    await scan.press('Enter');
    await expect(page.getByText(`অর্ডার ${order.number}`).first()).toBeVisible();
    await expect(page.getByText('১টি ফেরত এসেছে · ১টি স্টকে ফিরবে')).toBeVisible();
    await noSidewaysScroll(page);
    await page.getByRole('button', { name: 'পার্সেল গ্রহণ করুন' }).click();
    await expect(page.getByText(/গ্রহণ করা হয়েছে: ১টি স্টকে, ০টি নষ্ট/)).toBeVisible();
    // One unit is saleable again.
    await expect.poll(onHand).toBe(stockAfterShipping + 1);
    // Scanning it again changes nothing, and says so.
    await scan.fill(consignment);
    await scan.press('Enter');
    await expect(page.getByText(/আগেই গ্রহণ করা হয়েছে/)).toBeVisible();
    expect(await onHand()).toBe(stockAfterShipping + 1);

    // The courier's statement pays 200 taka less than it collected.
    const { order: placed } = await admin.query(
        'query ($id: ID!) { order(id: $id) { payments { method state amount } } }',
        { id: order.id },
    );
    const collected = (placed.payments as Array<{ method: string; amount: number }>).find(
        payment => payment.method === 'bd-cod',
    )!.amount;
    const csv = [
        'consignment_id,invoice,cod_collected,delivery_charge,cod_charge,return_charge,paid_out,payout_date,payout_ref',
        `${consignment},,${collected / 100},60,0,0,${collected / 100 - 260},2026-11-24,PW-${consignment}`,
        `UNKNOWN-${consignment},,500,60,0,0,440,2026-11-24,PW-${consignment}`,
    ].join('\n');
    await page.goto('/admin/accounts/reconciliation');
    await expect(page.getByRole('heading', { level: 1, name: 'COD রিকনসিলিয়েশন' })).toBeVisible();
    await page.getByRole('button', { name: 'স্টেটমেন্ট আপলোড' }).click();
    const upload = page.getByRole('dialog');
    await upload.getByLabel('কুরিয়ার', { exact: true }).selectOption('generic');
    await upload.getByLabel('CSV ফাইল').setInputFiles({
        name: `payout-${consignment}.csv`,
        mimeType: 'text/csv',
        buffer: Buffer.from(`${csv}\n`),
    });
    await upload.getByRole('button', { name: 'আপলোড', exact: true }).click();
    // The statement's own page: one line matched, one unknown.
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`payout-${consignment}.csv`);
    await expect(page.getByText('২টি লাইন · ১টি মিলেছে · ১টি অচেনা · ০টি ডুপ্লিকেট')).toBeVisible();
    await noSidewaysScroll(page);

    // The discrepancies: this order was paid short.
    await page.goto('/admin/accounts/reconciliation');
    const row = page.getByRole('row').filter({ hasText: consignment }).first();
    await expect(row).toContainText('কম দিয়েছে');
    await expect(row).toContainText(toBangla(order.number));
    await noSidewaysScroll(page);

    // Leave the queue as it was found.
    await admin.query(
        `mutation ($id: ID!) {
            setBdReconciliationDecision(input: { orderId: $id, decision: "writtenOff", note: "Browser test" }) { decision }
        }`,
        { id: order.id },
    );
    const { bdDiscrepancies } = await admin.query(
        '{ bdDiscrepancies(kind: "unknown") { items { rowId consignmentId } } }',
    );
    for (const stray of bdDiscrepancies.items as Array<{ rowId: string; consignmentId: string }>) {
        if (stray.consignmentId !== `UNKNOWN-${consignment}`) continue;
        await admin.query(
            'mutation ($rowId: ID!) { dismissBdPayoutRow(rowId: $rowId, note: "Browser test") }',
            {
                rowId: stray.rowId,
            },
        );
    }
    expect(errors).toEqual([]);
});
