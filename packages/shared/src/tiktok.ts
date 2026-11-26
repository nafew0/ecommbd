import type { BrowserEventName } from './meta';

/**
 * TikTok Pixel and Events API (roadmap phase 31). Browser-safe: the events, the checks on TikTok's
 * cookie and click ID, and user data normalized the way TikTok specifies before hashing (hashing is
 * in `tiktok-hash.ts`, Node only).
 */

/**
 * Pinned Events API version (checked 2026-11-26: v1.3 is the current one for events; TikTok's
 * "v2.0" documentation covers reporting only). `POST <TIKTOK_API_URL>/<version>/event/track/`,
 * with the trailing slash: without it TikTok answers 404.
 */
export const TIKTOK_API_VERSION = 'v1.3';
export const TIKTOK_API_URL = 'https://business-api.tiktok.com/open_api';

/** TikTok takes up to 1,000 events a request; more and it refuses the whole request. */
export const TIKTOK_LIMITS = { batch: 1000, testCode: 40 } as const;

/**
 * A Pixel code. TikTok documents no rule; its examples are 20 capital letters and digits
 * (`CUSG5HBC77UD11VVRQEG`), so a little room is left on both sides.
 */
export const TIKTOK_PIXEL_PATTERN = /^[A-Z0-9]{15,30}$/;

/**
 * The `_ttp` cookie and the `ttclid` click ID, checked before we trust them. TikTok documents no
 * format: its examples are 27 to 36 letters, digits, `-` and `_` for `_ttp`, and up to 1,000
 * characters for `ttclid` (`E.C.P.…`), which must never be cut.
 */
export const TTP_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
export const TTCLID_PATTERN = /^[A-Za-z0-9._-]{1,1000}$/;

/**
 * TikTok's name for each of our events. Purchase is `Purchase` (TikTok renamed `CompletePayment`
 * on 2025-05-01). A page view has no name in TikTok's event list (the browser calls `ttq.page()`);
 * TikTok's own server-side GTM template sends `Pageview`, so that is what the server sends.
 */
export const TIKTOK_EVENT_NAMES = {
    PageView: 'Pageview',
    ViewContent: 'ViewContent',
    AddToCart: 'AddToCart',
    InitiateCheckout: 'InitiateCheckout',
    Purchase: 'Purchase',
} as const satisfies Record<BrowserEventName | 'Purchase', string>;

export function tiktokEventName(event: BrowserEventName | 'Purchase'): string {
    return TIKTOK_EVENT_NAMES[event];
}

/** A phone as TikTok hashes it: E.164 with the plus (`+8801712345678`), no spaces or symbols. */
export function tiktokPhone(e164: string): string {
    return `+${e164.replace(/\D/g, '')}`;
}

/** Trimmed and lower-case; nothing else. */
export function tiktokEmail(email: string): string {
    return email.trim().toLowerCase();
}

/** Product data as the storefront sends it with an event (Meta's shape, phase 20). */
export interface BrowserEventData {
    content_ids?: string[];
    contents?: Array<{ id: string; quantity: number; item_price?: number }>;
    value?: number;
    currency?: 'BDT';
    content_type?: 'product';
    num_items?: number;
}

/** The same product data as TikTok's `properties`. */
export function tiktokProperties(data: BrowserEventData | undefined): Record<string, unknown> {
    if (!data) return {};
    const contents =
        data.contents?.map(item => ({
            content_id: item.id,
            content_type: 'product',
            quantity: item.quantity,
            ...(item.item_price !== undefined ? { price: item.item_price } : {}),
        })) ?? data.content_ids?.map(id => ({ content_id: id, content_type: 'product' }));
    return {
        ...(contents?.length ? { contents, content_type: 'product' } : {}),
        ...(data.value !== undefined ? { value: data.value, currency: 'BDT' } : {}),
        ...(data.num_items !== undefined ? { num_items: data.num_items } : {}),
    };
}

/**
 * What TikTok's refusal means for sending. TikTok answers most errors with HTTP 200 and a `code`
 * (0 is success, 20001 partial success); the code counts before the HTTP status.
 * - `token`: the access token is wrong (40105), expired (40102) or empty (40104), or HTTP 401.
 * - `pixel`: no permission for this Pixel code (40001).
 * - `retry`: rate limits (40100, 40016, 40132, 40133), TikTok's own errors (codes from 50000, and
 *   60001 maintenance), HTTP 429 and 5xx.
 * - `invalid`: something in the events themselves (40000, 40002 and the rest): find the bad one.
 * Codes from TikTok's return-codes appendix (v1.3), read 2026-11-26: check them when moving versions.
 */
export type TiktokErrorKind = 'token' | 'pixel' | 'retry' | 'invalid';

const TIKTOK_TOKEN_CODES = new Set([40102, 40104, 40105]);
const TIKTOK_RETRY_CODES = new Set([40016, 40100, 40132, 40133]);

export function classifyTiktokError(status: number, code?: number): TiktokErrorKind {
    if (code !== undefined && TIKTOK_TOKEN_CODES.has(code)) return 'token';
    if (code === 40001) return 'pixel';
    if (code !== undefined && (TIKTOK_RETRY_CODES.has(code) || code >= 50000)) return 'retry';
    if (code !== undefined) return 'invalid';
    if (status === 401) return 'token';
    if (status === 429 || status >= 500) return 'retry';
    return 'invalid';
}
