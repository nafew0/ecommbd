import { type Attribution, ATTRIBUTION_COOKIE, readAttribution } from '@ecommbd/shared/attribution';
import { DEVICE_COOKIE, isDeviceId, newDeviceId } from '@ecommbd/shared/device-id';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import type { AstroGlobal } from 'astro';
import { ACTIVE_ORDER, ADD_TO_CART, ADJUST_LINE, REMOVE_LINE } from './checkout-queries';
import { clientIpOf, type ResultOf, shopQuery } from './core';
import type { Lang, Strings } from './i18n';
import type { MarketingConfig } from './store';
import { cartCountCookie, deviceCookie, parseCookies, SALES_SESSION_COOKIE, ShopSession } from './session';

/**
 * The cart (roadmap phase 14), shared by the cart page (`/cart/`, plain forms) and the cart drawer
 * (`/cart/drawer/`, the script's fragments). Every change runs in the shopper's own session.
 */

export type CartOrder = NonNullable<ResultOf<typeof ACTIVE_ORDER>['activeOrder']>;

export interface ShopperContext {
    session: ShopSession;
    lang: Lang;
    clientIp?: string;
    /** Where the shopper came from (phase 16's cookie), copied onto the order when it's placed. */
    attribution?: Attribution | null;
    /** Meta's cookies and the browser (phase 20), saved on the order for a Purchase sent later. */
    meta?: {
        fbp: string | null;
        fbc: string | null;
        userAgent: string | null;
        /** TikTok's and Google Analytics' cookies (phase 31), as they are: the core checks them. */
        ttp?: string | null;
        ttclid?: string | null;
        gaClientId?: string | null;
        gaSessionId?: string | null;
    };
    /** This browser's device ID (phase 28): the core limits orders per device. */
    device?: string;
}

/** The attribution cookie (written by src/scripts/attribution.ts), read and checked. */
export function attributionOf(cookieHeader: string | null): Attribution | null {
    const raw = parseCookies(cookieHeader).get(ATTRIBUTION_COOKIE);
    if (!raw || raw.length > 3000) return null;
    try {
        return readAttribution(JSON.parse(decodeURIComponent(raw)));
    } catch {
        return null;
    }
}

/** The shopper's own session; a sales page's order form (phase 16) has one of its own. */
export function shopperContext(Astro: AstroGlobal, kind: 'cart' | 'sales' = 'cart'): ShopperContext {
    const cookies = Astro.request.headers.get('cookie');
    const session = new ShopSession(cookies, kind === 'sales' ? SALES_SESSION_COOKIE : undefined);
    return {
        session,
        device: deviceOf(cookies, session),
        lang: Astro.locals.lang,
        clientIp: clientIpOf(Astro.request, () => Astro.clientAddress),
        attribution: attributionOf(cookies),
        meta: {
            fbp: parseCookies(cookies).get('_fbp') ?? null,
            fbc: parseCookies(cookies).get('_fbc') ?? null,
            userAgent: Astro.request.headers.get('user-agent'),
            ...marketingCookies(parseCookies(cookies), Astro.locals.marketing),
        },
    };
}

/**
 * TikTok's and Google Analytics' cookies for the order (phase 31), each only while its platform is
 * on: `_ttp` and `ttclid`, and `_ga` with `_ga_<measurement ID without "G-">`, whole (the core
 * reads the IDs out of them and drops anything else). Read by the server, so it works without
 * JavaScript whenever the cookies are there.
 */
export function marketingCookies(
    cookies: Map<string, string>,
    marketing: MarketingConfig | undefined,
): { ttp?: string; ttclid?: string; gaClientId?: string; gaSessionId?: string } {
    const read = (name: string, max: number) => {
        const value = cookies.get(name);
        return value && value.length <= max ? value : undefined;
    };
    const { tiktok, ga4 } = marketing ?? {};
    return {
        ...(tiktok ? { ttp: read('_ttp', 64), ttclid: read('ttclid', 1000) } : {}),
        ...(ga4
            ? {
                  gaClientId: read('_ga', 100),
                  gaSessionId: read(`_ga_${ga4.measurementId.replace(/^G-/, '')}`, 300),
              }
            : {}),
    };
}

/** The browser's device ID; a new one (sent back as a cookie with the session's) when it has none. */
export function deviceOf(cookieHeader: string | null, session: ShopSession): string {
    const sent = parseCookies(cookieHeader).get(DEVICE_COOKIE);
    if (isDeviceId(sent)) return sent;
    const id = newDeviceId();
    session.addCookie(deviceCookie(id));
    return id;
}

export async function activeOrder(shopper: ShopperContext): Promise<CartOrder | null> {
    const { activeOrder: order } = await shopQuery(ACTIVE_ORDER, {}, shopper.lang, shopper);
    return order ?? null;
}

export type CartIntent = 'add' | 'buy' | 'update' | 'remove';

export interface CartActionResult {
    intent: CartIntent | null;
    order: CartOrder | null;
    /** For the shopper, in their language: stock limits and the like. */
    message?: string;
}

/** A whole number from a form field, Bangla digits too; null when it isn't one. */
export function formInteger(value: FormDataEntryValue | null, min: number, max: number): number | null {
    if (typeof value !== 'string') return null;
    const digits = banglaToAsciiDigits(value.trim());
    if (!/^\d{1,4}$/.test(digits)) return null;
    return Math.min(Math.max(Number(digits), min), max);
}

const MAX_QUANTITY = 99;

/**
 * How many of each variation an "add" asks for. Normally all of one. A quantity offer on a product
 * with variations (phase 26) lets the shopper choose each further piece: `piece-<quantity>-<n>` for
 * pieces 2 to `quantity`; an empty or missing one is the variation chosen for the first piece.
 */
export function piecesByVariant(
    variantId: string,
    quantity: number,
    /** A form field's value when it is an ID, else null. */
    id: (name: string) => string | null,
): Map<string, number> {
    const counts = new Map<string, number>([[variantId, 1]]);
    for (let piece = 2; piece <= quantity; piece += 1) {
        const chosen = id(`piece-${quantity}-${piece}`) ?? variantId;
        counts.set(chosen, (counts.get(chosen) ?? 0) + 1);
    }
    return counts;
}

/**
 * A product with two or more kinds of variation (phase 29) sends one choice per kind (`option-0`,
 * `option-1`…, option IDs) and the page's list of which variation each combination is
 * (`combination` = `<optionId>.<optionId>=<variantId>`), so the choice works without JavaScript.
 * Null when the form has no such choice; `unavailable` when the combination isn't sold.
 */
export function variantFromOptions(form: FormData): string | null | 'unavailable' {
    const chosen: string[] = [];
    for (let kind = 0; kind < 3; kind += 1) {
        const value = form.get(`option-${kind}`);
        if (typeof value !== 'string') break;
        chosen.push(value);
    }
    if (!chosen.length) return null;
    const key = chosen.join('.');
    for (const entry of form.getAll('combination')) {
        if (typeof entry !== 'string') continue;
        const at = entry.lastIndexOf('=');
        const variantId = entry.slice(at + 1);
        if (entry.slice(0, at) === key && /^[\w-]{1,40}$/.test(variantId)) return variantId;
    }
    return 'unavailable';
}

/** Carries out one cart change from a form. */
export async function cartAction(
    shopper: ShopperContext,
    form: FormData,
    s: Strings,
): Promise<CartActionResult> {
    const raw = form.get('intent');
    const intent = (['add', 'buy', 'update', 'remove'] as const).find(value => value === raw) ?? null;
    const id = (name: string) => {
        const value = form.get(name);
        return typeof value === 'string' && /^[\w-]{1,40}$/.test(value) ? value : null;
    };
    let result:
        | ResultOf<typeof ADD_TO_CART>['addItemToOrder']
        | ResultOf<typeof REMOVE_LINE>['removeOrderLine']
        | null = null;
    if (intent === 'add' || intent === 'buy') {
        const fromOptions = variantFromOptions(form);
        if (fromOptions === 'unavailable')
            return { intent, order: await activeOrder(shopper), message: s.combinationUnavailable };
        const variantId = id('variantId') ?? fromOptions;
        const quantity = formInteger(form.get('quantity'), 1, MAX_QUANTITY) ?? 1;
        if (!variantId) return { intent, order: await activeOrder(shopper), message: s.chooseOption };
        // One request per variation; the first refusal (stock, the cart's limit) ends it.
        for (const [piece, count] of piecesByVariant(variantId, quantity, id)) {
            result = (
                await shopQuery(ADD_TO_CART, { variantId: piece, quantity: count }, shopper.lang, shopper)
            ).addItemToOrder;
            if (result.__typename !== 'Order') break;
        }
    } else if (intent === 'update' || intent === 'remove') {
        const lineId = id('lineId');
        const quantity = intent === 'remove' ? 0 : formInteger(form.get('quantity'), 0, MAX_QUANTITY);
        if (lineId && quantity === 0) {
            result = (await shopQuery(REMOVE_LINE, { lineId }, shopper.lang, shopper)).removeOrderLine;
        } else if (lineId && quantity != null) {
            result = (await shopQuery(ADJUST_LINE, { lineId, quantity }, shopper.lang, shopper))
                .adjustOrderLine;
        }
    }
    if (!result) return { intent, order: await activeOrder(shopper) };
    if (result.__typename === 'Order') return { intent, order: result as CartOrder };
    // Vendure still adds what it can when stock runs short.
    const message =
        result.__typename === 'InsufficientStockError'
            ? s.onlyLeft('quantityAvailable' in result ? Number(result.quantityAvailable) : 0)
            : result.__typename === 'OrderLimitError'
              ? s.cartLimit
              : s.cartError;
    return { intent, order: await activeOrder(shopper), message };
}

/** The session cookies and the header's item count, for the browser. */
export function applyCartCookies(headers: Headers, shopper: ShopperContext, order: CartOrder | null) {
    shopper.session.apply(headers);
    headers.append('set-cookie', cartCountCookie(order?.totalQuantity ?? 0));
}

/** Lines whose product sold out since they were added. */
export function soldOutLines(order: CartOrder | null) {
    return (order?.lines ?? []).filter(line => line.productVariant.stockLevel === 'OUT_OF_STOCK');
}
