import { type BrowserContext, expect, type Page, type Request, test } from '@playwright/test';
import { waitForStorefront } from './support/sections';
import { adminSession, type ApiSession, ensureCheckoutFixtures, randomPhone } from './support/store-api';

/**
 * TikTok, GA4 and Tag Manager on the storefront (roadmap phase 31), with the platforms' own scripts
 * answered by this test, so nothing leaves the machine (and no token is saved, so the core sends
 * nothing either): no outside script before the shopper touches the page; the beacon carries
 * TikTok's cookie and click ID; TikTok's script gets the event ID the beacon has; Google's tag never
 * gets a purchase; the order keeps the browser's IDs; private pages carry nothing; the CSP names a
 * platform's origins only while its script is on; and the product feed reaches the core through
 * the storefront. Everything is turned off again at the end.
 */

const SITE = process.env.STOREFRONT_URL ?? 'http://localhost:4321';
const PRODUCT = `${SITE}/en/product/playwright-panjabi/`;
const DHAKA = 'BD3026';
const MIRPUR = 'BD3026M26';
const TIKTOK = 'PWSF5HBC77UD11VVRQEG';
const GA4 = 'G-PWSF123456';
const GTM = 'GTM-PWSF123';
const TTCLID = 'E.C.P.pwClick-123_abc';
const TTP = '2pwTtpCookie_abc-DEF123xyz';

type Settings = Record<string, Record<string, unknown>>;

let admin: ApiSession;
let variantId: string;
let marketing: Settings;
let meta: Record<string, unknown>;
let payments: Record<string, unknown>;
let fraud: { otp: Record<string, unknown> };

async function save(mutation: string, input: unknown) {
    const result = await admin.query(
        `mutation ($input: JSON!) { ${mutation}(input: $input) { errors { path code } } }`,
        {
            input,
        },
    );
    expect(result[mutation].errors).toEqual([]);
}

/** Saves the marketing settings and waits until the storefront's home page shows them. */
async function setMarketing(
    change: { tiktok?: object; ga4?: object; gtm?: object; feeds?: object },
    shows: (html: string) => boolean,
) {
    await save('updateBdMarketingSettings', {
        tiktok: { ...marketing.tiktok, enabled: false, ...change.tiktok },
        ga4: { ...marketing.ga4, enabled: false, ...change.ga4 },
        gtm: { ...marketing.gtm, enabled: false, ...change.gtm },
        feeds: { ...marketing.feeds, ...change.feeds },
    });
    return waitForStorefront(`${SITE}/`, shows, 20_000);
}

const allOn = () =>
    setMarketing(
        {
            tiktok: { enabled: true, pixelCode: TIKTOK, browserPixel: true, testEventCode: '' },
            ga4: { enabled: true, measurementId: GA4, browserTag: true },
            gtm: { enabled: true, containerId: GTM },
        },
        html => html.includes(TIKTOK) && html.includes(GA4) && html.includes(GTM),
    );
const allOff = () => setMarketing({}, html => !html.includes('data-marketing='));

/**
 * Answers every request that would leave the storefront, and keeps their addresses. TikTok's
 * "script" sets its cookie, as the real one does; Google's two only say they ran.
 */
async function answerOutside(context: BrowserContext): Promise<string[]> {
    const outside: string[] = [];
    await context.route(
        url => !url.href.startsWith(SITE),
        route => {
            const url = route.request().url();
            outside.push(url);
            const body = url.startsWith('https://analytics.tiktok.com/i18n/pixel/events.js')
                ? `document.cookie = '_ttp=${TTP}; Path=/'; window.pwTiktok = true;`
                : url.startsWith('https://www.googletagmanager.com/gtag/js')
                  ? 'window.pwGtag = true;'
                  : url.startsWith('https://www.googletagmanager.com/gtm.js')
                    ? 'window.pwGtm = true;'
                    : '';
            return route.fulfill({ status: 200, contentType: 'text/javascript', body });
        },
    );
    return outside;
}

/** The events the tracker posts to our core, read as they leave. */
function watchBeacons(page: Page) {
    const beacons: Array<Record<string, unknown>> = [];
    page.on('request', (request: Request) => {
        if (new URL(request.url()).pathname !== '/bd-events') return;
        beacons.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>);
    });
    return beacons;
}

/**
 * A page whose idle callback never comes, with the beacon sent by `fetch` (Chromium doesn't show a
 * test what `sendBeacon` posted): only the shopper's first touch loads the outside scripts.
 */
async function neverIdle(context: BrowserContext) {
    await context.addInitScript(() => {
        window.requestIdleCallback = () => 0;
        Object.defineProperty(navigator, 'sendBeacon', { value: undefined });
    });
}

/** What the page handed each platform's queue, as plain arrays. */
const queues = (page: Page) =>
    page.evaluate(() => {
        const w = window as unknown as Record<string, unknown[] | undefined>;
        const plain = (list: unknown[] | undefined) =>
            JSON.parse(
                JSON.stringify((list ?? []).map(item => Array.from(item as ArrayLike<unknown>))),
            ) as unknown[][];
        return {
            ttq: plain(w.ttq),
            gtag: plain(w.bdGtag),
            dataLayer: JSON.parse(JSON.stringify(w.dataLayer ?? [])) as Array<Record<string, unknown>>,
        };
    });

test.beforeAll(async () => {
    admin = await adminSession();
    variantId = await ensureCheckoutFixtures(admin);
    marketing = (await admin.query('{ bdMarketingSetup { settings } }')).bdMarketingSetup.settings;
    meta = (await admin.query('{ bdMetaSetup { settings } }')).bdMetaSetup.settings;
    ({ bdPaymentSettings: payments } = await admin.query('{ bdPaymentSettings }'));
    ({ bdFraudSettings: fraud } = await admin.query('{ bdFraudSettings }'));
    // Meta off, Purchase "when placed": the thank-you page then fires the browser Purchase.
    await save('updateBdMetaSettings', { ...meta, enabled: false, purchaseTrigger: 'placed' });
    // Cash on delivery, no advance, no SMS code: the shortest checkout.
    await save('updateBdPaymentSettings', {
        ...payments,
        cod: { enabled: true, maxOrderTotal: null, zones: [] },
        advance: { ...(payments.advance as object), enabled: false },
    });
    await save('updateBdFraudSettings', { ...fraud, otp: { ...fraud.otp, mode: 'off' } });
});

test.afterAll(async () => {
    // Off, so no other spec's pages carry any of it.
    await allOff();
    await save('updateBdMetaSettings', meta);
    await save('updateBdPaymentSettings', payments);
    await save('updateBdFraudSettings', fraud);
});

test('with every platform off the pages carry none of it, and the CSP names none of them', async ({
    page,
    context,
}) => {
    await allOff();
    const outside = await answerOutside(context);
    const response = await page.goto(PRODUCT);
    const csp = response!.headers()['content-security-policy']!;
    expect(csp).not.toMatch(/tiktok|googletagmanager|google-analytics|analytics\.google/);
    expect(await page.locator('body').getAttribute('data-marketing')).toBeNull();
    await page.mouse.move(20, 20);
    await page.keyboard.press('Tab');
    await page.waitForTimeout(500);
    expect(outside).toEqual([]);
    expect(await page.evaluate(() => 'ttq' in window || 'bdGtag' in window || 'dataLayer' in window)).toBe(
        false,
    );
    // Our own files too: no tracker and no platform file was fetched.
    const files = await page.evaluate(() =>
        performance.getEntriesByType('resource').map(entry => entry.name),
    );
    expect(files.filter(name => /\/_astro\/(meta|marketing)\./.test(name))).toEqual([]);
});

test('the CSP names a platform’s origins only while its browser script is on', async ({
    request,
}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Headers: once is enough');
    test.setTimeout(90_000);
    const cspOf = async (path = '/') =>
        (await request.get(`${SITE}${path}`)).headers()['content-security-policy']!;
    await allOff();
    const plain = await cspOf();

    // TikTok and GA4 on the server only: nothing for the browser to load, so not one byte moves.
    const html = await setMarketing(
        {
            tiktok: { enabled: true, pixelCode: TIKTOK, browserPixel: false, testEventCode: '' },
            ga4: { enabled: true, measurementId: GA4, browserTag: false },
        },
        text => text.includes(TIKTOK),
    );
    expect(html).not.toContain(GA4);
    expect(await cspOf()).toBe(plain);

    // TikTok's Pixel only.
    await setMarketing(
        { tiktok: { enabled: true, pixelCode: TIKTOK, browserPixel: true, testEventCode: '' } },
        text => text.includes('&quot;ttb&quot;:1'),
    );
    let csp = await cspOf();
    expect(csp).toContain("script-src 'self' https://analytics.tiktok.com;");
    expect(csp).toContain(
        "connect-src 'self' https://analytics.tiktok.com https://analytics-ipv6.tiktokw.us https://ads.tiktok.com;",
    );
    expect(csp).not.toMatch(/googletagmanager|google-analytics/);

    // Tag Manager only: Google's origins, none of TikTok's.
    await setMarketing({ gtm: { enabled: true, containerId: GTM } }, text => text.includes(GTM));
    csp = await cspOf();
    expect(csp).toContain("script-src 'self' https://www.googletagmanager.com;");
    expect(csp).toContain(
        "connect-src 'self' https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com;",
    );
    expect(csp).not.toContain('tiktok');
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|nonce-/);

    // Private pages (tracking, the account) keep the plain policy and carry nothing.
    await allOn();
    for (const path of ['/track/', '/en/track/', '/account/']) {
        const response = await request.get(`${SITE}${path}`);
        expect(response.headers()['content-security-policy'], path).not.toMatch(/tiktok|googletagmanager/);
        const text = await response.text();
        expect(text, path).not.toContain('data-marketing=');
        expect(text, path).not.toContain(TIKTOK);
    }
});

test('private pages load no platform script, even when touched', async ({ page, context }) => {
    await allOn();
    const outside = await answerOutside(context);
    const beacons = watchBeacons(page);
    await page.goto(`${SITE}/en/track/`);
    await page.mouse.move(20, 20);
    await page.keyboard.press('Tab');
    await page.waitForTimeout(700);
    expect(outside).toEqual([]);
    expect(beacons).toEqual([]);
    expect(await page.evaluate(() => 'ttq' in window || 'bdGtag' in window || 'dataLayer' in window)).toBe(
        false,
    );
});

test('events reach each platform once, with one ID, from the product page to the thank-you page', async ({
    page,
    context,
}) => {
    test.setTimeout(120_000);
    await allOn();
    await neverIdle(context);
    const outside = await answerOutside(context);
    const beacons = watchBeacons(page);
    const errors: string[] = [];
    page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
    });

    // An ad click lands on the product page.
    const response = await page.goto(`${PRODUCT}?ttclid=${TTCLID}&utm_source=tiktok`);
    const csp = response!.headers()['content-security-policy']!;
    expect(csp).toContain("script-src 'self' https://analytics.tiktok.com https://www.googletagmanager.com;");
    // The server's HTML has no outside script, and nothing was fetched: the page hasn't been touched.
    expect(await response!.text()).not.toMatch(/<script[^>]+src="https?:\/\/(?!localhost)/);
    await expect.poll(() => beacons.length).toBe(2);
    await page.waitForTimeout(500);
    expect(outside).toEqual([]);

    // The beacons: the click ID from the address (kept in a cookie), no `_ttp` yet, nothing of Meta's.
    const [pageView, viewContent] = beacons;
    expect(pageView).toMatchObject({ event: 'PageView', ttclid: TTCLID });
    expect(viewContent).toMatchObject({ event: 'ViewContent', ttclid: TTCLID });
    expect(pageView).not.toHaveProperty('ttp');
    expect(pageView).not.toHaveProperty('fbp');
    expect(String(pageView!.url)).not.toContain('ttclid');
    expect((await context.cookies(SITE)).find(cookie => cookie.name === 'ttclid')?.value).toBe(TTCLID);

    // Each platform's queue has the same events; TikTok's has the beacon's event ID.
    let queued = await queues(page);
    expect(queued.ttq).toEqual([
        ['page'],
        [
            'track',
            'ViewContent',
            {
                contents: [{ content_id: variantId, content_type: 'product' }],
                content_type: 'product',
                value: expect.any(Number),
                currency: 'BDT',
            },
            { event_id: viewContent!.eventId },
        ],
    ]);
    expect(queued.gtag.map(call => call.slice(0, 2))).toEqual([
        ['js', expect.any(String)],
        ['config', GA4],
        ['event', 'page_view'],
        ['event', 'view_item'],
    ]);
    // Google gets the cleaned address (campaign tags only) and sends no page view of its own.
    expect(queued.gtag[1]![2]).toEqual({
        send_page_view: false,
        page_location: `${PRODUCT}?utm_source=tiktok`,
    });
    expect(queued.gtag[3]![2]).toMatchObject({
        currency: 'BDT',
        items: [{ item_id: variantId, quantity: 1, price: expect.any(Number) }],
    });
    expect(queued.dataLayer.map(entry => entry.event ?? 'clear')).toEqual(['gtm.js', 'clear', 'view_item']);
    expect(queued.dataLayer[2]).toMatchObject({
        event: 'view_item',
        event_id: viewContent!.eventId,
        ecommerce: { currency: 'BDT', items: [{ item_id: variantId }] },
    });

    // The first touch loads all three scripts, each once, and the CSP lets them run.
    await page.mouse.move(30, 30);
    await page.keyboard.press('Shift');
    await expect
        .poll(() => page.evaluate(() => (window as unknown as { pwTiktok?: boolean }).pwTiktok))
        .toBe(true);
    expect(
        await page.evaluate(() => {
            const w = window as unknown as { pwGtag?: boolean; pwGtm?: boolean };
            return [w.pwGtag, w.pwGtm];
        }),
    ).toEqual([true, true]);
    expect(outside.sort()).toEqual([
        `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${TIKTOK}&lib=ttq`,
        `https://www.googletagmanager.com/gtag/js?id=${GA4}&l=bdGtag`,
        `https://www.googletagmanager.com/gtm.js?id=${GTM}`,
    ]);

    // Google's own cookies, as its tag would have set them.
    await context.addCookies([
        { name: '_ga', value: 'GA1.1.1234567890.1700000000', url: SITE },
        { name: `_ga_${GA4.slice(2)}`, value: 'GS2.1.s1700000100$o1$g1$t1700000200$j60$l0$h0', url: SITE },
    ]);

    // Buy now → checkout: TikTok's cookie (set by its script) now travels with every beacon.
    beacons.length = 0;
    await page.locator('[data-buy-form] button[value="buy"]').click();
    await expect(page).toHaveURL(/\/checkout\/$/);
    await expect
        .poll(() => beacons.map(beacon => beacon.event).sort())
        .toEqual(['AddToCart', 'InitiateCheckout', 'PageView']);
    for (const beacon of beacons) expect(beacon).toMatchObject({ ttp: TTP, ttclid: TTCLID });
    const checkout = beacons.find(beacon => beacon.event === 'InitiateCheckout')!;
    expect(checkout.eventId).toMatch(/^checkout-\w+$/);
    // The platforms' own chunk loads after the beacons leave: wait for its calls.
    await expect
        .poll(async () =>
            (await queues(page)).ttq.filter(call => call[0] === 'track').map(call => [call[1], call[3]]),
        )
        .toEqual(
            expect.arrayContaining([
                ['InitiateCheckout', { event_id: checkout.eventId }],
                ['AddToCart', { event_id: beacons.find(beacon => beacon.event === 'AddToCart')!.eventId }],
            ]),
        );
    queued = await queues(page);
    expect(
        queued.gtag
            .filter(call => call[0] === 'event')
            .map(call => call[1])
            .sort(),
    ).toEqual(['add_to_cart', 'begin_checkout', 'page_view']);

    // Place the order (cash on delivery).
    const started = Date.now();
    await page.getByLabel('Your name').fill('PW Marketing Shopper');
    await page.getByLabel('Mobile number', { exact: true }).fill(randomPhone());
    await page.getByLabel('District').selectOption(DHAKA);
    await expect(page.getByLabel('Thana / upazila').locator(`option[value="${MIRPUR}"]`)).toHaveCount(1);
    await page.getByLabel('Thana / upazila').selectOption(MIRPUR);
    await page.getByLabel('Full address').fill('House 12, Road 5, Mirpur 10');
    await expect(page.locator('[data-part="summary"]')).toContainText('৳60');
    // Forms sent within 3 seconds look like a bot to the core: take a person's time.
    await page.waitForTimeout(Math.max(0, 3200 - (Date.now() - started)));
    beacons.length = 0;
    await page.getByRole('button', { name: /^Place order/ }).click();
    await expect(page).toHaveURL(/\/checkout\/thank-you\/\?order=/);
    const code = new URL(page.url()).searchParams.get('order')!;
    const number = (await page.locator('.thank-you-number').textContent())!.replace('Order number: ', '');

    // The thank-you page: Purchase for TikTok's script and Tag Manager, with the server's ID;
    // never for Google's own tag, and never in a beacon (the server makes its own from the order).
    await expect.poll(() => beacons.map(beacon => beacon.event)).toEqual(['PageView']);
    queued = await queues(page);
    expect(queued.ttq.filter(call => call[0] === 'track').map(call => [call[1], call[3]])).toEqual([
        ['Purchase', { event_id: `purchase-${code}` }],
    ]);
    expect(queued.gtag.filter(call => call[0] === 'event').map(call => call[1])).toEqual(['page_view']);
    expect(JSON.stringify(queued.gtag)).not.toContain('purchase');
    // Google's tag is told the page without the order's code.
    expect(JSON.stringify(queued.gtag)).not.toContain(code);
    expect(queued.dataLayer.find(entry => entry.event === 'purchase')).toMatchObject({
        event_id: `purchase-${code}`,
        ecommerce: { transaction_id: number, currency: 'BDT', items: [{ item_id: variantId, quantity: 1 }] },
    });
    expect(errors, errors.join('\n')).toEqual([]);

    // The order kept the browser's IDs: the server's own Purchase (queued, never sent: no token is
    // saved) carries TikTok's cookie and click ID, and Google's client and session.
    const eventsOf = async (platform: string) =>
        (
            await admin.query(
                `query ($platform: String!, $order: String!) {
                    bdMarketingEvents(platform: $platform, order: $order) { items { eventName eventId status payload } }
                }`,
                { platform, order: number },
            )
        ).bdMarketingEvents.items as Array<{
            eventName: string;
            eventId: string;
            status: string;
            payload: never;
        }>;
    await expect.poll(async () => (await eventsOf('tiktok')).length, { timeout: 15_000 }).toBe(1);
    const [tiktok] = await eventsOf('tiktok');
    expect(tiktok).toMatchObject({
        eventName: 'Purchase',
        eventId: `purchase-${code}`,
        payload: { user: { ttp: TTP, ttclid: TTCLID } },
    });
    const [google] = await eventsOf('ga4');
    expect(google).toMatchObject({
        eventName: 'Purchase',
        payload: {
            client_id: '1234567890.1700000000',
            events: [{ name: 'purchase', params: { transaction_id: number, session_id: '1700000100' } }],
        },
    });
});

test('the product feed reaches the core through the storefront', async ({ request }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'A proxy rule: once is enough');
    test.setTimeout(60_000);
    try {
        await setMarketing({ feeds: { enabled: true, access: 'public' } }, () => true);
        // Built on the first fetch: 503 with Retry-After until the file is there, then the feed.
        let status = 0;
        let body = '';
        let retryAfter: string | undefined;
        for (let tries = 0; tries < 20 && status !== 200; tries++) {
            const response = await request.get(`${SITE}/feeds/meta.xml`);
            status = response.status();
            body = await response.text();
            retryAfter = response.headers()['retry-after'];
            if (status !== 200) await new Promise(resolve => setTimeout(resolve, 1000));
        }
        // Either answer is the core's own, never the storefront's "page not found".
        expect([200, 503]).toContain(status);
        if (status === 200) expect(body).toMatch(/^<\?xml[^>]*>\s*<rss[^>]+xmlns:g=/);
        else expect(retryAfter).toBe('60');
        expect(body).not.toContain('<!DOCTYPE html>');

        // Private: no token, no feed, and the answer is still the core's.
        await setMarketing({ feeds: { enabled: true, access: 'private' } }, () => true);
        const refused = await request.get(`${SITE}/feeds/meta.xml`);
        expect(refused.status()).toBe(404);
        expect(await refused.text()).not.toContain('<!DOCTYPE html>');
    } finally {
        await setMarketing({ feeds: marketing.feeds }, () => true);
    }
});
