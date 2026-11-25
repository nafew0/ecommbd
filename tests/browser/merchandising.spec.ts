import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { signIn, watchForErrors } from './support/admin-ui';
import { waitForStorefront } from './support/sections';
import { adminSession, type ApiSession } from './support/store-api';

/**
 * Merchandising tools (phase 26, part C), in Bangla, at desktop and phone widths: bulk edit a
 * price and undo it; export the products and put the file back through the import's dry run; add a
 * custom script with its domain, see it run late on the storefront with the CSP allowing it, then
 * turn on safe mode and see it gone; the low-stock list on the home page.
 */

const storefrontURL = process.env.STOREFRONT_URL ?? 'http://localhost:4321';

const SAVE_SCRIPTS = `mutation ($input: JSON!) { saveBdCustomScripts(input: $input) { errors { path code } } }`;
const noScripts = (admin: ApiSession) =>
    admin.query(SAVE_SCRIPTS, {
        input: { safeMode: false, allowCheckout: false, domains: [], keep: [], add: [] },
    });

async function createProduct(admin: ApiSession, run: string, stock: number) {
    const name = `PW Bulk ${run}`;
    const { saveBdProduct } = await admin.query(
        `mutation ($input: JSON!) { saveBdProduct(input: $input) { product errors { path } } }`,
        {
            input: {
                id: null,
                name: { bn: `পিডব্লিউ বাল্ক ${run}`, en: name },
                shortDescription: { bn: '', en: '' },
                description: { bn: 'প্রথম লাইন, কমা সহ\n"দ্বিতীয়" লাইন', en: 'One line' },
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
                        sku: `PWB-${run}`,
                        price: 50000,
                        oldPrice: null,
                        stock,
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
    expect(saveBdProduct.errors).toEqual([]);
    return { id: saveBdProduct.product.id as string, name, sku: `PWB-${run}` };
}

const priceOf = async (admin: ApiSession, sku: string): Promise<number> =>
    (
        await admin.query(`query ($search: String) { bdBulkRows(search: $search) { items { sku price } } }`, {
            search: sku,
        })
    ).bdBulkRows.items.find((row: { sku: string }) => row.sku === sku).price;

test('bulk edits a price and undoes it', async ({ page }, testInfo) => {
    const errors = watchForErrors(page);
    const admin = await adminSession();
    const run = `${testInfo.project.name}-${Date.now().toString(36)}`;
    const product = await createProduct(admin, run, 12);

    await signIn(page, 'bn');
    await page.goto('/admin/products/bulk');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('বাল্ক এডিট');
    await page.getByRole('searchbox').fill(product.sku);
    const price = page.getByLabel(`পিডব্লিউ বাল্ক ${run}-এর দাম`);
    await expect(price).toHaveValue('500');
    await price.fill('৪৫০');
    await expect(price).toHaveAttribute('data-changed', 'true');
    // A wrong cell is caught before anything is sent.
    const stock = page.getByLabel(`পিডব্লিউ বাল্ক ${run}-এর স্টক`);
    await stock.fill('-3');
    await page.getByRole('button', { name: '২টি পরিবর্তন সেভ করুন' }).click();
    await expect(page.getByText('পূর্ণ টাকা বা পূর্ণ সংখ্যা দিন, শূন্যের নিচে নয়।')).toBeVisible();
    expect(await priceOf(admin, product.sku)).toBe(50000);
    await stock.fill('15');
    await page.screenshot({
        path: `test-results/merchandising-bulk-${testInfo.project.name}.png`,
        fullPage: true,
    });
    // The grid stays inside its box on a phone: the page itself doesn't scroll sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(
        true,
    );
    await page.getByRole('button', { name: '২টি পরিবর্তন সেভ করুন' }).click();
    await expect(page.getByText('২টি ঘর বদলানো হয়েছে।')).toBeVisible();
    expect(await priceOf(admin, product.sku)).toBe(45000);
    await expect(price).toHaveValue('450');

    await page.getByRole('button', { name: 'শেষ পরিবর্তন ফিরিয়ে নিন' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'শেষ পরিবর্তন ফিরিয়ে নিন' }).click();
    await expect(page.getByText('২টি ঘর আগের অবস্থায় ফেরানো হয়েছে।')).toBeVisible();
    expect(await priceOf(admin, product.sku)).toBe(50000);
    await expect(price).toHaveValue('500');
    // Undone once: the button is gone.
    await expect(page.getByRole('button', { name: 'শেষ পরিবর্তন ফিরিয়ে নিন' })).toHaveCount(0);
    expect(errors, errors.join('\n')).toEqual([]);
});

test('exports the products and imports the file back through the dry run', async ({ page }, testInfo) => {
    const errors = watchForErrors(page);
    const admin = await adminSession();
    const run = `${testInfo.project.name}-${Date.now().toString(36)}`;
    const product = await createProduct(admin, run, 8);

    await signIn(page, 'bn');
    await page.goto('/admin/products/import');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('ইমপোর্ট ও এক্সপোর্ট');
    const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'পণ্য এক্সপোর্ট করুন' }).click(),
    ]);
    const file = testInfo.outputPath('products.csv');
    await download.saveAs(file);
    const csv = fs.readFileSync(file, 'utf8');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain(product.sku);
    // Bangla with a comma, quotes and a line break is one quoted cell.
    expect(csv).toContain('"প্রথম লাইন, কমা সহ\n""দ্বিতীয়"" লাইন"');

    // Our own product alone, unchanged: the dry run says there is nothing to do.
    const lines = csv.slice(1).split('\n');
    const start = lines.findIndex(line => line.startsWith(`${product.sku},`));
    const own = `${lines[0]}\n${lines[start]}\n${lines[start + 1]}\n`;
    const unchanged = testInfo.outputPath('unchanged.csv');
    fs.writeFileSync(unchanged, `\uFEFF${own}`);
    await page.getByTestId('import-file').setInputFiles(unchanged);
    await expect(page.getByText('প্রিভিউ: unchanged.csv')).toBeVisible();
    await expect(page.locator('[data-count="skip"]')).toHaveText('পরিবর্তন নেই: ১');
    await expect(page.getByText('ইমপোর্ট করার কিছু নেই')).toBeVisible();
    await expect(page.getByRole('button', { name: 'ইমপোর্ট শুরু করুন' })).toHaveCount(0);

    // A changed price, and a broken line: one update, one problem, nothing written yet.
    const changed = testInfo.outputPath('changed.csv');
    fs.writeFileSync(
        changed,
        `sku,price,name_en\n${product.sku},650,${product.name}\nPW-NEW-${run},,Missing price ${run}\n`,
    );
    await page.getByRole('button', { name: 'আরেকটি ফাইল আপলোড করুন' }).click();
    await page.getByTestId('import-file').setInputFiles(changed);
    await expect(page.locator('[data-count="update"]')).toHaveText('আপডেট: ১');
    await expect(page.locator('[data-count="error"]')).toHaveText('সমস্যা: ১');
    await expect(page.getByText('price: দিতে হবে')).toBeVisible();
    expect(await priceOf(admin, product.sku)).toBe(50000);
    await page.screenshot({
        path: `test-results/merchandising-import-${testInfo.project.name}.png`,
        fullPage: true,
    });

    // Then the job.
    await page.getByRole('button', { name: 'ইমপোর্ট শুরু করুন' }).click();
    await expect(page.getByText('ইমপোর্ট শেষ হয়েছে।')).toBeVisible({ timeout: 20_000 });
    expect(await priceOf(admin, product.sku)).toBe(65000);
    expect(errors, errors.join('\n')).toEqual([]);
});

test('adds a custom script that runs late under the CSP, and safe mode removes it', async ({
    page,
}, testInfo) => {
    // Two cache refreshes of the storefront are waited for.
    test.setTimeout(90_000);
    const admin = await adminSession();
    await noScripts(admin);
    const mark = `pw${Date.now().toString(36)}`;
    const body = `document.documentElement.setAttribute('data-pw-script', '${mark}');`;

    await signIn(page, 'bn');
    await page.goto('/admin/marketing/scripts');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('কাস্টম স্ক্রিপ্ট');
    // Refused at once: only script, noscript and meta.
    await page.getByLabel('কোড').fill('<div onclick="x()">hello</div>');
    await page.getByRole('button', { name: 'যাচাই করে যোগ করুন' }).click();
    await expect(page.getByText('<div> অনুমোদিত নয়। শুধু <script>, <noscript> ও <meta>।')).toBeVisible();
    await page
        .getByLabel('কোড')
        .fill(`<script>${body}</script>\n<meta name="pw-verification" content="${mark}">`);
    await page.getByRole('button', { name: 'যাচাই করে যোগ করুন' }).click();
    await expect(page.getByTestId('script-list').locator('li')).toHaveCount(2);
    await page.getByLabel('ডোমেইন').fill('cdn.pw-example.com');
    await expect(page.getByTestId('script-cost')).toContainText('স্ক্রিপ্ট: ১');
    await page.screenshot({
        path: `test-results/merchandising-scripts-${testInfo.project.name}.png`,
        fullPage: true,
    });
    await page.getByRole('button', { name: 'সেভ করুন', exact: true }).click();
    await expect(page.getByText('কাস্টম স্ক্রিপ্ট সেভ হয়েছে।')).toBeVisible();

    // The storefront: the meta tag in the head, the script as data (never a script tag), and a
    // CSP that allows exactly the listed domain and this script's hash.
    const html = await waitForStorefront(`${storefrontURL}/`, text => text.includes(mark), 20_000);
    expect(html).toContain(`<meta name="pw-verification" content="${mark}"`);
    expect(html).toContain('data-custom-scripts=');
    expect(html).not.toContain(`<script>${body}`);
    const shop = await page.context().newPage();
    const errors = watchForErrors(shop);
    const response = await shop.goto(`${storefrontURL}/`);
    const csp = response!.headers()['content-security-policy']!;
    expect(csp).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/]{43}=' https:\/\/cdn\.pw-example\.com;/);
    expect(csp).toContain("connect-src 'self' https://cdn.pw-example.com;");
    expect(csp).not.toContain('unsafe-inline');
    // Late: the server's HTML has no such script tag (checked above); the loader adds it once the
    // page is idle, and the browser runs it because the CSP carries its hash.
    await expect(shop.locator('html')).toHaveAttribute('data-pw-script', mark, { timeout: 10_000 });
    expect(
        await shop.evaluate(() => document.head.querySelector('script:not([src]):not([type])')?.textContent),
    ).toBe(body);
    expect(errors, errors.join('\n')).toEqual([]);

    // Not on the cart or the checkout: no scripts there, and the CSP as it always was.
    const cart = await shop.goto(`${storefrontURL}/cart/`);
    expect(cart!.headers()['content-security-policy']).not.toContain('pw-example');
    expect(await shop.locator('body').getAttribute('data-custom-scripts')).toBeNull();
    await shop.waitForTimeout(500);
    expect(await shop.locator('html').getAttribute('data-pw-script')).toBeNull();

    // Never in the admin.
    expect(await page.locator('html').getAttribute('data-pw-script')).toBeNull();
    const adminPage = await page.request.get('/admin/');
    expect(adminPage.headers()['content-security-policy']).not.toContain('pw-example');
    expect(await adminPage.text()).not.toContain(mark);

    // Safe mode: gone from the storefront, and the CSP is back to the plain one.
    await page.getByText('সেফ মোড: সব কাস্টম স্ক্রিপ্ট বন্ধ করুন').click();
    await page.getByRole('button', { name: 'সেভ করুন', exact: true }).click();
    await expect(page.getByText('কাস্টম স্ক্রিপ্ট সেভ হয়েছে।')).toBeVisible();
    await expect(page.getByText('সেফ মোড চালু আছে।')).toBeVisible();
    await waitForStorefront(`${storefrontURL}/`, text => !text.includes(mark), 20_000);
    const safe = await shop.goto(`${storefrontURL}/`);
    expect(safe!.headers()['content-security-policy']).toContain("script-src 'self';");
    expect(safe!.headers()['content-security-policy']).not.toContain('sha256-');
    await shop.waitForTimeout(500);
    expect(await shop.locator('html').getAttribute('data-pw-script')).toBeNull();
    expect(errors, errors.join('\n')).toEqual([]);
    await noScripts(admin);
});

test('shows low stock on the home page', async ({ page }, testInfo) => {
    const errors = watchForErrors(page);
    const admin = await adminSession();
    const run = `${testInfo.project.name}-${Date.now().toString(36)}`;
    await createProduct(admin, run, 1);
    const { bdLowStock } = await admin.query(`{ bdLowStock(take: 5) { total } }`);
    expect(bdLowStock.total).toBeGreaterThan(0);

    await signIn(page, 'bn');
    const widget = page.getByTestId('low-stock-widget');
    await expect(widget).toBeVisible();
    await expect(widget.getByRole('heading', { name: 'স্টক কম' })).toBeVisible();
    await expect(widget).toContainText('টি পণ্যের স্টক কম');
    await expect(widget.locator('li').first()).toContainText('টি বাকি');
    await page.screenshot({
        path: `test-results/merchandising-home-${testInfo.project.name}.png`,
        fullPage: true,
    });
    await widget.getByRole('link', { name: 'স্টক পাতায় সব দেখুন' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('স্টক');
    // The store's alert quantity is on the stock page.
    await page.getByRole('button', { name: 'স্টক অ্যালার্ট' }).click();
    await expect(page.getByRole('dialog').getByLabel('স্টক অ্যালার্টের পরিমাণ')).toBeVisible();
    expect(errors, errors.join('\n')).toEqual([]);
});
