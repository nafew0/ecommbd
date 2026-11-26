import { GA4_MEASUREMENT_ID_PATTERN, GTM_CONTAINER_ID_PATTERN } from '@ecommbd/shared/ga4';
import { checkoutEventId, purchaseEventId } from '@ecommbd/shared/meta';
import { TIKTOK_PIXEL_PATTERN } from '@ecommbd/shared/tiktok';
import { env } from '../env';
import { type MarketingData, META_ADDED_COOKIE, type MetaEvent } from '../scripts/meta';
import { type CartActionResult, type CartOrder, formInteger } from './cart';
import type { MarketingConfig, MetaConfig } from './store';

/**
 * Meta events the storefront's server puts on a page (phase 20), for `scripts/meta.ts` to send.
 * Product IDs are variant IDs as the Shop API gives them: the server's Purchase uses the same form.
 * Values in whole taka.
 */

const taka = (minor: number) => Math.round(minor / 100);

/**
 * What the tracker needs to know about TikTok, GA4 and Tag Manager (phase 31), as it travels in
 * `data-marketing` on `<body>`; null when none of it concerns the browser (GA4 without its browser
 * tag is the server's alone). The IDs are checked again here: they end up in script addresses.
 */
export function browserMarketing(marketing: MarketingConfig | undefined): MarketingData | null {
    const data: MarketingData = {};
    const { tiktok, ga4, gtm } = marketing ?? {};
    if (tiktok && TIKTOK_PIXEL_PATTERN.test(tiktok.pixelCode)) {
        data.tt = tiktok.pixelCode;
        if (tiktok.browserPixel) data.ttb = 1;
    }
    if (ga4?.browserTag && GA4_MEASUREMENT_ID_PATTERN.test(ga4.measurementId)) data.ga = ga4.measurementId;
    if (gtm && GTM_CONTAINER_ID_PATTERN.test(gtm.containerId)) data.gtm = gtm.containerId;
    return Object.keys(data).length ? data : null;
}

/** Whether the store's pages carry the tracker at all: a Meta Pixel, or any of phase 31's. */
export function tracksEvents(meta: MetaConfig, marketing: MarketingConfig | undefined): boolean {
    return meta.pixelIds.length > 0 || !!browserMarketing(marketing);
}

type OrderLines = Pick<CartOrder, 'lines'>['lines'];

function contents(lines: OrderLines) {
    return {
        content_ids: lines.map(line => line.productVariant.id),
        contents: lines.map(line => ({
            id: line.productVariant.id,
            quantity: line.quantity,
            item_price: taka(line.unitPriceWithTax),
        })),
        content_type: 'product',
        num_items: lines.reduce((sum, line) => sum + line.quantity, 0),
    };
}

/** ViewContent of one product (its variant on show and that variant's price). */
export function viewContentEvent(variantId: string, price: number): MetaEvent {
    return {
        name: 'ViewContent',
        data: { content_ids: [variantId], content_type: 'product', value: taka(price), currency: 'BDT' },
    };
}

/**
 * InitiateCheckout, once per cart: its ID comes from the order's code, so reloading the checkout or
 * coming back to it sends nothing new (Meta and our outbox both keep one event per ID).
 */
export function initiateCheckoutEvent(
    order: Pick<CartOrder, 'code' | 'lines' | 'subTotalWithTax'>,
): MetaEvent {
    return {
        name: 'InitiateCheckout',
        eventId: checkoutEventId(order.code),
        data: { ...contents(order.lines), value: taka(order.subTotalWithTax), currency: 'BDT' },
    };
}

/**
 * The thank-you pages' Purchase (the store's checkout and sales pages): only for the browser scripts
 * (Meta's Pixel, TikTok's Pixel, Tag Manager's dataLayer; never GA4's own tag, whose purchase is the
 * server's alone), only when the store sends Purchase on placing, and not while an online payment
 * is still awaited. Its ID is the server's (`purchase-<code>`), so Meta and TikTok keep one of the two.
 */
export function purchaseEvents(
    order:
        | (Pick<CartOrder, 'code' | 'state' | 'lines' | 'totalWithTax' | 'shippingWithTax'> & {
              customFields?: { orderNumber?: string | null } | null;
          })
        | null,
    meta: MetaConfig,
    marketing?: MarketingConfig,
): MetaEvent[] {
    const scripts = browserMarketing(marketing);
    if (
        !order ||
        !(meta.browserPixel || scripts?.ttb || scripts?.gtm) ||
        meta.purchaseTrigger !== 'placed' ||
        order.state === 'AwaitingPayment'
    )
        return [];
    const value = order.totalWithTax - (meta.purchaseValue === 'withDelivery' ? 0 : order.shippingWithTax);
    return [
        {
            name: 'Purchase',
            eventId: purchaseEventId(order.code),
            browserOnly: true,
            // The number the merchant sees: the server's GA4 purchase has the same `transaction_id`.
            order: order.customFields?.orderNumber ?? order.code,
            data: { ...contents(order.lines), value: taka(value), currency: 'BDT' },
        },
    ];
}

/**
 * After "Add to cart" or "Buy now": the cookie value telling the tracker the add worked
 * (`<variant ID>.<quantity>.<price in taka>`), or null when it didn't (a stock or cart limit) or the
 * store tracks nothing (`tracksEvents`).
 */
export function metaAddedValue(tracking: boolean, result: CartActionResult, form: FormData): string | null {
    if (!tracking || result.message || (result.intent !== 'add' && result.intent !== 'buy')) return null;
    const id = form.get('variantId');
    const line = result.order?.lines.find(item => item.productVariant.id === id);
    if (!line || typeof id !== 'string' || !/^[\w-]{1,40}$/.test(id)) return null;
    const quantity = formInteger(form.get('quantity'), 1, 99) ?? 1;
    return `${id}.${quantity}.${taka(line.unitPriceWithTax)}`;
}

/** The Set-Cookie line for `metaAddedValue` (five minutes; the tracker reads and clears it). */
export function metaAddedCookie(value: string): string {
    return `${META_ADDED_COOKIE}=${value}; Path=/; Max-Age=300; SameSite=Lax${env().SECURE_COOKIES ? '; Secure' : ''}`;
}
