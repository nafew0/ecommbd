import { tiktokEventName, tiktokProperties, TTCLID_PATTERN, TTP_PATTERN } from '@ecommbd/shared/tiktok';
import { describe, expect, it } from 'vitest';
import { type CartOrder, marketingCookies } from '../src/lib/cart';
import {
    browserMarketing,
    initiateCheckoutEvent,
    purchaseEvents,
    tracksEvents,
    viewContentEvent,
} from '../src/lib/meta';
import type { MarketingConfig, MetaConfig } from '../src/lib/store';
import { gaEvent, googlePageUrl, tiktokEvent } from '../src/scripts/marketing';
import { addedEvent, checked, TTCLID_VALUE_PATTERN, TTP_COOKIE_PATTERN } from '../src/scripts/meta';

/** TikTok, GA4 and Tag Manager on the storefront (phase 31). */

const meta: MetaConfig = {
    pixelIds: [],
    browserPixel: false,
    purchaseTrigger: 'placed',
    purchaseValue: 'withoutDelivery',
};
const off: MarketingConfig = { ga4: null, tiktok: null, gtm: null };
const tiktok = { pixelCode: 'CUSG5HBC77UD11VVRQEG', browserPixel: true };
const ga4 = { measurementId: 'G-ABC123DEF4', browserTag: true };
const gtm = { containerId: 'GTM-ABC1234' };

const order = {
    code: 'ABC123XYZ',
    state: 'PaymentAuthorized',
    subTotalWithTax: 250_000,
    shippingWithTax: 6_000,
    totalWithTax: 256_000,
    customFields: { orderNumber: '1042' },
    lines: [
        { quantity: 2, unitPriceWithTax: 125_000, productVariant: { id: '12' } },
        { quantity: 1, unitPriceWithTax: 0, productVariant: { id: '13' } },
    ],
} as unknown as CartOrder;

describe('what the page tells the tracker', () => {
    it('is nothing when every platform is off, or only GA4’s server side is on', () => {
        expect(browserMarketing(off)).toBeNull();
        expect(browserMarketing(undefined)).toBeNull();
        expect(browserMarketing({ ...off, ga4: { ...ga4, browserTag: false } })).toBeNull();
        expect(tracksEvents(meta, off)).toBe(false);
        expect(tracksEvents({ ...meta, pixelIds: ['1111111111'] }, off)).toBe(true);
    });

    it('carries each platform that concerns the browser', () => {
        expect(browserMarketing({ tiktok, ga4, gtm })).toEqual({
            tt: 'CUSG5HBC77UD11VVRQEG',
            ttb: 1,
            ga: 'G-ABC123DEF4',
            gtm: 'GTM-ABC1234',
        });
        // TikTok without its browser script: the beacon still needs its cookies.
        expect(browserMarketing({ ...off, tiktok: { ...tiktok, browserPixel: false } })).toEqual({
            tt: 'CUSG5HBC77UD11VVRQEG',
        });
        expect(tracksEvents(meta, { ...off, gtm })).toBe(true);
    });

    it('drops an ID that could not be one: it ends up in a script address', () => {
        expect(
            browserMarketing({
                tiktok: { pixelCode: 'x&lib=evil', browserPixel: true },
                ga4: { measurementId: 'G-1"></script>', browserTag: true },
                gtm: { containerId: 'GTM-1&l=x' },
            }),
        ).toBeNull();
    });
});

describe('cookies', () => {
    it('sends a cookie only in the form the core accepts', () => {
        // The tracker's own copies of the core's two checks.
        expect(TTP_COOKIE_PATTERN.source).toBe(TTP_PATTERN.source);
        expect(TTCLID_VALUE_PATTERN.source).toBe(TTCLID_PATTERN.source);
        expect(checked('abcDEF123_-abcDEF123', TTP_COOKIE_PATTERN)).toBe('abcDEF123_-abcDEF123');
        expect(checked('short', TTP_COOKIE_PATTERN)).toBeUndefined();
        expect(checked('E.C.P.<script>', TTCLID_VALUE_PATTERN)).toBeUndefined();
        expect(checked(null, /^x$/)).toBeUndefined();
    });

    it('gives the order TikTok’s and Google’s cookies only while that platform is on', () => {
        const cookies = new Map([
            ['_ttp', '2abcDEF123_-abcDEF123xyz'],
            ['ttclid', 'E.C.P.abc-123_x'],
            ['_ga', 'GA1.1.1234567890.1700000000'],
            ['_ga_ABC123DEF4', 'GS2.1.s1700000100$o1$g1$t1700000200$j60$l0$h0'],
            ['_ga_OTHER', 'GS1.1.1.1.1.1'],
        ]);
        expect(marketingCookies(cookies, off)).toEqual({});
        expect(marketingCookies(cookies, undefined)).toEqual({});
        expect(marketingCookies(cookies, { ...off, tiktok })).toEqual({
            ttp: '2abcDEF123_-abcDEF123xyz',
            ttclid: 'E.C.P.abc-123_x',
        });
        // GA4 without its browser tag still gets them: Tag Manager may have set the cookies.
        expect(marketingCookies(cookies, { ...off, ga4: { ...ga4, browserTag: false } })).toEqual({
            gaClientId: 'GA1.1.1234567890.1700000000',
            gaSessionId: 'GS2.1.s1700000100$o1$g1$t1700000200$j60$l0$h0',
        });
        expect(marketingCookies(new Map([['ttclid', 'x'.repeat(1001)]]), { ...off, tiktok })).toEqual({
            ttp: undefined,
            ttclid: undefined,
        });
    });
});

describe('the same event for each platform', () => {
    const view = viewContentEvent('12', 125_000);
    const added = addedEvent('12.2.1250')!;
    const checkout = initiateCheckoutEvent(order);

    it('uses the names and properties the server sends to TikTok, so TikTok keeps one', () => {
        expect(tiktokEvent(view)).toEqual({
            name: tiktokEventName('ViewContent'),
            properties: tiktokProperties(view.data),
        });
        expect(tiktokEvent(added)).toEqual({
            name: 'AddToCart',
            properties: {
                contents: [{ content_id: '12', content_type: 'product', quantity: 2, price: 1250 }],
                content_type: 'product',
                value: 2500,
                currency: 'BDT',
            },
        });
        expect(tiktokEvent(checkout)!.name).toBe('InitiateCheckout');
        // A page view is `ttq.page()`, not a tracked event.
        expect(tiktokEvent({ name: 'PageView' })).toBeNull();
        expect(tiktokEvent({ name: 'Lead' })).toBeNull();
    });

    it('gives Google its own names and item shape, with the variant ID as item_id', () => {
        expect(gaEvent({ name: 'PageView' })).toEqual({ name: 'page_view', params: {} });
        expect(gaEvent(view)).toEqual({
            name: 'view_item',
            params: { currency: 'BDT', value: 1250, items: [{ item_id: '12', quantity: 1, price: 1250 }] },
        });
        expect(gaEvent(added)).toEqual({
            name: 'add_to_cart',
            params: { currency: 'BDT', value: 2500, items: [{ item_id: '12', quantity: 2, price: 1250 }] },
        });
        expect(gaEvent(checkout)).toEqual({
            name: 'begin_checkout',
            params: {
                currency: 'BDT',
                value: 2500,
                items: [
                    { item_id: '12', quantity: 2, price: 1250 },
                    { item_id: '13', quantity: 1, price: 0 },
                ],
            },
        });
        expect(gaEvent({ name: 'Lead' })).toBeNull();
    });

    it('keeps Google’s click IDs in the cleaned address, and nothing else', () => {
        expect(
            googlePageUrl(
                'https://shop.example.com/checkout/thank-you/?utm_source=google',
                'https://shop.example.com/checkout/thank-you/?order=ABC123XYZ&utm_source=google&gclid=Cj0_x-1&wbraid=<b>',
            ),
        ).toBe('https://shop.example.com/checkout/thank-you/?utm_source=google&gclid=Cj0_x-1');
    });
});

describe('the thank-you Purchase for TikTok and Tag Manager', () => {
    it('follows the rule of Meta’s: only on "placed", never while payment is awaited', () => {
        for (const marketing of [
            { ...off, tiktok },
            { ...off, gtm },
        ]) {
            const [purchase] = purchaseEvents(order, meta, marketing);
            expect(purchase).toMatchObject({
                name: 'Purchase',
                eventId: 'purchase-ABC123XYZ',
                browserOnly: true,
                order: '1042',
            });
            expect(purchaseEvents(order, { ...meta, purchaseTrigger: 'confirmed' }, marketing)).toEqual([]);
            expect(purchaseEvents(order, { ...meta, purchaseTrigger: 'delivered' }, marketing)).toEqual([]);
            expect(purchaseEvents({ ...order, state: 'AwaitingPayment' }, meta, marketing)).toEqual([]);
        }
    });

    it('is not made for GA4’s tag, or for TikTok without its browser script', () => {
        expect(purchaseEvents(order, meta, { ...off, ga4 })).toEqual([]);
        expect(purchaseEvents(order, meta, { ...off, tiktok: { ...tiktok, browserPixel: false } })).toEqual(
            [],
        );
        expect(purchaseEvents(order, meta, off)).toEqual([]);
    });

    it('reaches Tag Manager with the order number as transaction_id', () => {
        const [purchase] = purchaseEvents(order, meta, { ...off, gtm });
        expect(gaEvent(purchase!)).toMatchObject({
            name: 'purchase',
            params: { transaction_id: '1042', currency: 'BDT', value: 2500 },
        });
    });
});
