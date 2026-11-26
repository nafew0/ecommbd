import { type BrowserEventData, tiktokEventName, tiktokProperties } from '@ecommbd/shared/tiktok';
import { afterInteractive, type MarketingData, type MetaEvent } from './meta';

/**
 * TikTok's Pixel, GA4's browser tag and Tag Manager (roadmap phase 31): a file of its own, fetched
 * by the tracker (`meta.ts`) only on stores that turned one of them on. Each platform's own script
 * is added once the page is idle or first touched, never before; until then calls wait in the
 * platform's queue, as its standard snippet does.
 *
 * - TikTok gets the events our core also sends, under the same names and the same event ID, so it
 *   keeps one of the two. A page view is `ttq.page()` (TikTok matches it by its cookie).
 * - GA4 gets page_view, view_item, add_to_cart and begin_checkout. **Never purchase:** the server
 *   sends that once per order (Measurement Protocol), whatever the Purchase trigger is.
 * - Tag Manager gets the same shopping events in `dataLayer` (GA4's ecommerce shape) for the
 *   merchant's own tags, and `purchase` on the thank-you page under the rule Meta's browser Purchase
 *   follows. A GA4 purchase tag inside the container would count the order a second time.
 *
 * gtag.js reads its commands from a layer of its own (`bdGtag`, Google's documented `l` parameter),
 * so the container never sees them as events and nothing is handled twice when both are on.
 */

type Queue = unknown[] & Record<string, unknown>;
type Ttq = Queue & {
    page: () => void;
    track: (name: string, properties: Record<string, unknown>, options: { event_id: string }) => void;
};

interface MarketingWindow {
    TiktokAnalyticsObject?: string;
    ttq?: Queue;
    bdGtag?: unknown[];
    dataLayer?: unknown[];
}

const TIKTOK_SCRIPT = 'https://analytics.tiktok.com/i18n/pixel/events.js';
const GOOGLE_SCRIPT = 'https://www.googletagmanager.com';
/** gtag.js's own command layer. */
export const GTAG_LAYER = 'bdGtag';

/** TikTok's methods, as its base code lists them: each one queues its call until the script loads. */
const TIKTOK_METHODS = [
    'page',
    'track',
    'identify',
    'instances',
    'debug',
    'on',
    'off',
    'once',
    'ready',
    'alias',
    'group',
    'enableCookie',
    'disableCookie',
    'holdConsent',
    'revokeConsent',
    'grantConsent',
];

const GA_EVENTS: Record<string, string> = {
    PageView: 'page_view',
    ViewContent: 'view_item',
    AddToCart: 'add_to_cart',
    InitiateCheckout: 'begin_checkout',
    Purchase: 'purchase',
};

/** Google's click IDs, kept in the address gtag.js reports; everything else is already cleaned. */
const GOOGLE_CLICK_PARAMS = ['gclid', 'gbraid', 'wbraid', 'dclid'];

/**
 * An event as Google names and shapes it (GA4's ecommerce parameters): `item_id` is the variant ID,
 * the same as Meta's `content_ids` and the server's purchase. Null for an event Google has no name for.
 */
export function gaEvent(event: MetaEvent): { name: string; params: Record<string, unknown> } | null {
    const name = GA_EVENTS[event.name];
    if (!name) return null;
    if (name === 'page_view') return { name, params: {} };
    const data = (event.data ?? {}) as BrowserEventData;
    const items: Array<{ item_id: string; quantity: number; price?: number }> =
        data.contents?.map(item => ({
            item_id: item.id,
            quantity: item.quantity,
            ...(item.item_price !== undefined ? { price: item.item_price } : {}),
        })) ?? (data.content_ids ?? []).map(id => ({ item_id: id, quantity: 1 }));
    // A product view names one item without a price: its value is that item's price.
    if (!data.contents && items.length === 1 && data.value !== undefined) items[0]!.price = data.value;
    return {
        name,
        params: {
            ...(name === 'purchase' && event.order ? { transaction_id: event.order } : {}),
            currency: 'BDT',
            ...(data.value !== undefined ? { value: data.value } : {}),
            items,
        },
    };
}

/** The same event for TikTok's script: null for a page view (`ttq.page()` instead). */
export function tiktokEvent(event: MetaEvent): { name: string; properties: Record<string, unknown> } | null {
    if (event.name === 'PageView' || !(event.name in GA_EVENTS)) return null;
    return {
        name: tiktokEventName(event.name as 'ViewContent'),
        properties: tiktokProperties(event.data as BrowserEventData | undefined),
    };
}

/** The cleaned page address plus Google's own click IDs from the real one, for gtag.js. */
export function googlePageUrl(clean: string, href: string): string {
    const url = new URL(clean);
    const real = new URL(href).searchParams;
    for (const name of GOOGLE_CLICK_PARAMS) {
        const value = real.get(name);
        if (value && /^[\w.-]{1,500}$/.test(value)) url.searchParams.set(name, value);
    }
    return url.href;
}

/** TikTok's base code without the script itself: `ttq` with methods that queue. */
function tiktokQueue(w: MarketingWindow, code: string): Ttq {
    w.TiktokAnalyticsObject = 'ttq';
    const ttq = (w.ttq ??= [] as unknown as Queue);
    const defer = (target: Queue, method: string) => {
        target[method] = (...args: unknown[]) => target.push([method, ...args]);
    };
    for (const method of TIKTOK_METHODS) defer(ttq, method);
    const instances = (ttq._i ??= {}) as Record<string, Queue>;
    ttq.instance = (id: string) => {
        const instance = instances[id] ?? ([] as unknown as Queue);
        for (const method of TIKTOK_METHODS) defer(instance, method);
        return instance;
    };
    // What `ttq.load` records for the script to read when it arrives.
    const instance = [] as unknown as Queue;
    instance._u = TIKTOK_SCRIPT;
    instances[code] = instance;
    ((ttq._t ??= {}) as Record<string, number>)[code] = Date.now();
    ((ttq._o ??= {}) as Record<string, unknown>)[code] = {};
    return ttq as Ttq;
}

function addScript(src: string) {
    const script = document.createElement('script');
    script.async = true;
    script.src = src;
    document.head.appendChild(script);
}

/** Sets the platforms up and returns the function the tracker calls with each event. */
export function initMarketing(config: MarketingData, url: string) {
    const w = window as unknown as MarketingWindow;
    const sources: string[] = [];
    const ttq = config.tt && config.ttb ? tiktokQueue(w, config.tt) : null;
    if (ttq) sources.push(`${TIKTOK_SCRIPT}?sdkid=${config.tt}&lib=ttq`);
    let gtag: ((...args: unknown[]) => void) | null = null;
    if (config.ga) {
        const layer = (w[GTAG_LAYER] ??= []);
        // gtag.js reads `arguments` objects, not arrays: Google's own snippet, word for word.
        gtag = function () {
            // eslint-disable-next-line prefer-rest-params -- gtag.js ignores plain arrays
            layer.push(arguments);
        };
        gtag('js', new Date());
        // We send the page view ourselves, with the address cleaned of order codes and tokens.
        gtag('config', config.ga, {
            send_page_view: false,
            page_location: googlePageUrl(url, location.href),
        });
        sources.push(`${GOOGLE_SCRIPT}/gtag/js?id=${config.ga}&l=${GTAG_LAYER}`);
    }
    const dataLayer = config.gtm ? (w.dataLayer ??= []) : null;
    if (dataLayer) {
        dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
        sources.push(`${GOOGLE_SCRIPT}/gtm.js?id=${config.gtm}`);
    }
    afterInteractive(() => sources.forEach(addScript));

    return (event: MetaEvent, eventId: string) => {
        if (ttq) {
            const tiktok = tiktokEvent(event);
            if (tiktok) ttq.track(tiktok.name, tiktok.properties, { event_id: eventId });
            else if (event.name === 'PageView') ttq.page();
        }
        const google = gaEvent(event);
        if (!google) return;
        // GA4's own tag never gets the purchase: the server sends it, once per order.
        if (gtag && google.name !== 'purchase') gtag('event', google.name, google.params);
        // Tag Manager has its own page view; shopping events clear the last one's data first.
        if (dataLayer && google.name !== 'page_view') {
            dataLayer.push({ ecommerce: null });
            dataLayer.push({ event: google.name, event_id: eventId, ecommerce: google.params });
        }
    };
}
