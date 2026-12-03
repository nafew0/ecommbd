import { formatBdPhone } from '@ecommbd/shared/phone';
import type { AstroGlobal } from 'astro';
import { ACCOUNT } from './account-queries';
import { shopperContext, type ShopperContext } from './cart';
import { type ResultOf, shopQuery } from './core';
import { csrfToken, isSameSite, verifyCsrf } from './csrf';
import { pageContext } from './page';

/**
 * The account pages (roadmap phase 32): plain forms posted to the page itself, in the shopper's
 * own session (the same `shop-session` as the cart, so signing in keeps the cart). Never cached.
 */

export type Account = NonNullable<ResultOf<typeof ACCOUNT>['bdAccount']>;

export interface AccountPage {
    shopper: ShopperContext;
    /** The signed-in shopper's account, or null for a guest. */
    account: Account | null;
    /** The form's CSRF token for this session. */
    csrf: string;
}

export async function loadAccount(Astro: AstroGlobal): Promise<AccountPage> {
    const shopper = shopperContext(Astro);
    const account = shopper.session.exists
        ? (await shopQuery(ACCOUNT, {}, shopper.lang, shopper)).bdAccount
        : null;
    return { shopper, account, csrf: csrfToken(shopper.session.id) };
}

/** A posted form from this site with the session's CSRF token, or null. */
export async function postedForm(Astro: AstroGlobal, page: AccountPage): Promise<FormData | null> {
    if (Astro.request.method !== 'POST' || !isSameSite(Astro.request)) return null;
    const form = await Astro.request.formData();
    return verifyCsrf(form.get('csrf'), page.shopper.session.id) ? form : null;
}

/** A 303 to `location`, carrying the session's cookies (a new one after signing in). */
export function seeOther(page: AccountPage, location: string): Response {
    const headers = new Headers({ location, 'cache-control': 'no-store' });
    page.shopper.session.apply(headers);
    return new Response(null, { status: 303, headers });
}

/** Signed-in pages send guests to sign in, then back here. */
export function signInFirst(Astro: AstroGlobal, page: AccountPage): Response {
    const { href } = pageContext(Astro);
    const next = Astro.url.pathname;
    return seeOther(page, `${href('/account/')}?next=${encodeURIComponent(next)}`);
}

/** Where to go after signing in: a path on this site only (never another site's address). */
export function safeNext(value: unknown, fallback: string): string {
    if (typeof value !== 'string' || value.length > 200) return fallback;
    return /^\/(?!\/)[\w\-/.%]*$/.test(value) && !value.includes('..') ? value : fallback;
}

/** A form field as trimmed text, cut to `max`. */
export function field(form: FormData, name: string, max = 300): string {
    const value = form.get(name);
    return typeof value === 'string' ? value.slice(0, max).trim() : '';
}

/** `+8801712345678` as `01712-345678`. */
export function showPhone(phone: string | null | undefined): string {
    return phone ? formatBdPhone(phone) : '';
}

/** A wa.me link to the store's WhatsApp number (E.164). */
export function whatsappLink(phone: string | null | undefined): string | null {
    const digits = (phone ?? '').replace(/\D/g, '');
    return digits ? `https://wa.me/${digits}` : null;
}

/** Applies the session's cookies (a refreshed lifetime, or a new session) to the page's answer. */
export function keepSession(Astro: AstroGlobal, page: AccountPage) {
    page.shopper.session.apply(Astro.response.headers);
}
