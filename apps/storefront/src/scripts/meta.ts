import { isPrivateMetaPath, metaPageUrl } from '@ecommbd/shared/meta-url';

/**
 * The tracker: Meta (roadmap phase 20) and TikTok, GA4 and Tag Manager (phase 31). Loaded only on
 * stores with one of them (the layout imports it when the page has `data-meta-pixels` or
 * `data-marketing`, which private pages never have): stores without any carry none of this code.
 * Each event gets an ID and goes twice: to our core (`/bd-events`, which sends it on with Meta's
 * Conversions API and TikTok's Events API, so ad blockers don't lose it) and, when the store wants
 * it, to the platform's own script with the same ID, so the platform keeps one. Their scripts load
 * only once the page is idle or touched, never before. TikTok's, Google's and Tag Manager's parts
 * are a file of their own (`marketing.ts`), fetched only by stores that turned one of them on.
 *
 * The address we send has no secrets: only campaign parameters stay in it (`metaPageUrl`). Meta's
 * own script reads the address itself; it never runs on the pages with secrets in theirs (tracking
 * and payment links), and we turn off its automatic form and button reading.
 */

export interface MetaEvent {
    name: string;
    data?: Record<string, unknown>;
    /** A fixed ID (Purchase, InitiateCheckout: the same on every reload); otherwise a new one. */
    eventId?: string;
    /** Only to the platforms' scripts (Purchase: the server sends its own copy from the order). */
    browserOnly?: boolean;
    /** Purchase: the order number, for Tag Manager's `transaction_id`. Never sent to our core. */
    order?: string;
}

/**
 * `data-marketing` on `<body>` (phase 31; lib/meta.ts `browserMarketing`): TikTok's Pixel code
 * (`tt`; `ttb` when its browser script is on too), GA4's measurement ID when its browser tag is on
 * (`ga`), and the Tag Manager container (`gtm`).
 */
export interface MarketingData {
    tt?: string;
    ttb?: 1;
    ga?: string;
    gtm?: string;
}

/**
 * Set by the storefront's server when "Add to cart" or "Buy now" really added the item (stock
 * allowing): `<variant ID>.<quantity>.<price in taka>`. Read once here and cleared, so AddToCart
 * fires only for an add that worked: on the next page, or when the cart drawer answers.
 */
export const META_ADDED_COOKIE = 'bd_meta_add';

/** Sent on `document` by the cart drawer (scripts/cart.ts) after a cart change it made in place. */
export const CART_UPDATED_EVENT = 'bd:cart-updated';

type Fbq = ((...args: unknown[]) => void) & {
    queue?: unknown[][];
    loaded?: boolean;
    version?: string;
    callMethod?: (...args: unknown[]) => void;
    push?: unknown;
};

declare global {
    interface Window {
        fbq?: Fbq;
        _fbq?: Fbq;
    }
}

const DAYS_90 = 90 * 86400;

function cookie(name: string): string | null {
    const match = document.cookie.split('; ').find(part => part.startsWith(`${name}=`));
    return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

function setCookie(name: string, value: string, maxAge = DAYS_90) {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${value}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}

/** `_fbc` from an ad click's `fbclid`; `_fbp` made once per browser (Meta's own formats). */
function metaCookies(): { fbp: string; fbc: string | null } {
    const now = Date.now();
    const fbclid = new URL(location.href).searchParams.get('fbclid');
    if (fbclid && /^[\w-]{1,500}$/.test(fbclid)) setCookie('_fbc', `fb.1.${now}.${fbclid}`);
    let fbp = cookie('_fbp');
    if (!fbp || !/^fb\.[0-2]\.\d{10,16}\.\d{1,20}$/.test(fbp)) {
        fbp = `fb.1.${now}.${Math.floor(Math.random() * 1e10)}`;
        setCookie('_fbp', fbp);
    }
    return { fbp, fbc: cookie('_fbc') };
}

/**
 * TikTok's cookie and click ID as the core accepts them: copies of `TTP_PATTERN` and
 * `TTCLID_PATTERN` in `@ecommbd/shared/tiktok` (a test keeps them equal). Importing that file here
 * would put all of it in the tracker, which stores with only Meta on also load.
 */
export const TTP_COOKIE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
export const TTCLID_VALUE_PATTERN = /^[A-Za-z0-9._-]{1,1000}$/;

/**
 * A cookie's value when it has the form we expect; otherwise it isn't sent at all (the core
 * refuses the whole event for one bad value).
 */
export function checked(value: string | null, pattern: RegExp): string | undefined {
    return value && pattern.test(value) ? value : undefined;
}

/**
 * TikTok (phase 31): an ad click's `ttclid` kept in a first-party cookie of the same name (the one
 * TikTok's own script writes), and `_ttp` when TikTok's script has set it.
 */
function tiktokCookies(): { ttp?: string; ttclid?: string } {
    const clicked = checked(new URL(location.href).searchParams.get('ttclid'), TTCLID_VALUE_PATTERN);
    if (clicked) setCookie('ttclid', clicked);
    return {
        ttp: checked(cookie('_ttp'), TTP_COOKIE_PATTERN),
        ttclid: clicked ?? checked(cookie('ttclid'), TTCLID_VALUE_PATTERN),
    };
}

function newEventId(): string {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The AddToCart event of an add that worked, from the server's cookie value; null otherwise. */
export function addedEvent(value: string | null): MetaEvent | null {
    const match = /^([\w-]{1,40})\.(\d{1,3})\.(\d{1,9})$/.exec(value ?? '');
    if (!match) return null;
    const id = match[1]!;
    const quantity = Math.max(1, Number(match[2]));
    const price = Number(match[3]);
    return {
        name: 'AddToCart',
        data: {
            content_ids: [id],
            contents: [{ id, quantity, item_price: price }],
            content_type: 'product',
            value: price * quantity,
            currency: 'BDT',
        },
    };
}

/** Meta's standard loader, without loading yet: calls wait in its queue. */
function pixelStub(): Fbq {
    if (window.fbq) return window.fbq;
    const fbq: Fbq = (...args: unknown[]) => {
        if (fbq.callMethod) fbq.callMethod(...args);
        else fbq.queue!.push(args);
    };
    fbq.queue = [];
    fbq.loaded = true;
    fbq.version = '2.0';
    fbq.push = fbq;
    window.fbq = fbq;
    window._fbq = fbq;
    return fbq;
}

function loadPixelScript() {
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(script);
}

/** Once: when the browser is idle or the shopper first touches the page, whichever is first. */
export function afterInteractive(run: () => void) {
    let done = false;
    const once = () => {
        if (done) return;
        done = true;
        run();
    };
    for (const type of ['pointerdown', 'keydown', 'scroll', 'touchstart']) {
        addEventListener(type, once, { once: true, passive: true });
    }
    if ('requestIdleCallback' in window) requestIdleCallback(once, { timeout: 4000 });
    else setTimeout(once, 3000);
}

export function initMeta() {
    const body = document.body;
    const pixels = (body.dataset.metaPixels ?? '').split(',').filter(Boolean);
    // The layout leaves private pages out already; the same rule again costs nothing.
    const url = metaPageUrl(location.href);
    let marketing: MarketingData = {};
    try {
        marketing = JSON.parse(body.dataset.marketing ?? '{}') as MarketingData;
    } catch {
        /* none of phase 31's platforms */
    }
    const scripts = !!(marketing.ttb || marketing.ga || marketing.gtm);
    // Our core takes events for Meta and TikTok; GA4's tag and Tag Manager live in the browser only.
    const beacon = pixels.length > 0 || !!marketing.tt;
    if ((!beacon && !scripts) || !url || isPrivateMetaPath(location.pathname)) return;
    const { fbp, fbc } = pixels.length ? metaCookies() : { fbp: undefined, fbc: null };
    const tiktok = marketing.tt ? tiktokCookies() : {};
    // TikTok's, Google's and Tag Manager's scripts: their own file. If it can't load, nothing else stops.
    const others = scripts
        ? import('./marketing').then(
              file => file.initMarketing(marketing, url),
              () => null,
          )
        : null;
    const browser = pixels.length > 0 && body.dataset.metaBrowser === '1';
    const fbq = browser ? pixelStub() : null;
    if (fbq) {
        for (const pixel of pixels) {
            // No automatic events: Meta's script would otherwise read buttons and form fields
            // (the checkout's phone and address) on its own. Before `init`, as Meta documents.
            fbq('set', 'autoConfig', false, pixel);
            fbq('init', pixel);
        }
        afterInteractive(loadPixelScript);
    }
    const track = (event: MetaEvent) => {
        const eventId = event.eventId ?? newEventId();
        if (!event.browserOnly && beacon) {
            const payload = JSON.stringify({
                event: event.name,
                eventId,
                url,
                fbp,
                fbc: fbc ?? undefined,
                ...tiktok,
                data: event.data,
            });
            const sent = navigator.sendBeacon?.(
                '/bd-events',
                new Blob([payload], { type: 'application/json' }),
            );
            if (!sent)
                void fetch('/bd-events', {
                    method: 'POST',
                    body: payload,
                    headers: { 'content-type': 'application/json' },
                    keepalive: true,
                }).catch(() => undefined);
        }
        fbq?.('track', event.name, event.data ?? {}, { eventID: eventId });
        void others?.then(send => send?.(event, eventId));
    };
    /** An add to cart that worked: the server left its cookie (read once, then cleared). */
    const added = () => {
        const event = addedEvent(cookie(META_ADDED_COOKIE));
        if (!event) return;
        setCookie(META_ADDED_COOKIE, '', 0);
        track(event);
    };
    track({ name: 'PageView' });
    added();
    document.addEventListener(CART_UPDATED_EVENT, added);
    try {
        const events = JSON.parse(body.dataset.metaEvents ?? '[]') as MetaEvent[];
        for (const event of events) track(event);
    } catch {
        /* a page without events */
    }
}
