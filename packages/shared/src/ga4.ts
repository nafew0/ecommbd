/**
 * Google Analytics 4 and its Measurement Protocol (roadmap phase 31). Browser-safe: the checks on
 * the IDs and the two GA cookies.
 */

/** `POST <GA4_MP_URL>/mp/collect?measurement_id=…&api_secret=…`; `/debug/mp/collect` only validates. */
export const GA4_MP_URL = 'https://www.google-analytics.com';

/**
 * Google takes events up to 72 hours old (older ones are moved to 72 hours ago or refused), and
 * joins a server event to the shopper's browser session only within 24 hours of the session's start.
 */
export const GA4_LIMITS = { maxAgeHours: 72, sessionJoinHours: 24 } as const;

/** `G-XXXXXXXXXX`. Google documents no rule beyond "starts with G-". */
export const GA4_MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9]{4,20}$/;
/** A Measurement Protocol API secret: Google documents no format; letters, digits, `-` and `_`. */
export const GA4_API_SECRET_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
/** `GTM-XXXXXXX`. */
export const GTM_CONTAINER_ID_PATTERN = /^GTM-[A-Z0-9]{4,12}$/;

/** A client ID as Google recommends it: two positive numbers joined by a period. */
export const GA_CLIENT_ID_PATTERN = /^\d{1,20}\.\d{1,20}$/;
/** A session ID: the session's start, a Unix timestamp in seconds. */
export const GA_SESSION_ID_PATTERN = /^\d{9,12}$/;

/**
 * The client ID from the `_ga` cookie (`GA1.1.1234567890.1700000000` → `1234567890.1700000000`:
 * the last two parts), or from a client ID given as it is. Null when it is neither.
 */
export function parseGaClientId(value: string | null | undefined): string | null {
    const text = (value ?? '').trim();
    if (!text || text.length > 100) return null;
    const parts = text.split('.');
    const id = parts.slice(-2).join('.');
    const cookie = parts.length === 4 && /^GA\d$/.test(parts[0]!) && /^\d+$/.test(parts[1]!);
    return (parts.length === 2 || cookie) && GA_CLIENT_ID_PATTERN.test(id) ? id : null;
}

/**
 * The session ID from the `_ga_<container>` cookie, in both forms Google has used, or from a
 * session ID given as it is:
 * - GS1: `GS1.1.<session id>.<session number>.<engaged>.<last hit>…` (the third part);
 * - GS2 (since 2025): `GS2.1.s<session id>$o<number>$g<engaged>$t<last hit>…` (the `s` field).
 * Null when it is none of these.
 */
export function parseGaSessionId(value: string | null | undefined): string | null {
    const text = (value ?? '').trim();
    if (!text || text.length > 300) return null;
    let id: string | undefined;
    if (/^GS1\.\d+\./.test(text)) id = text.split('.')[2];
    else if (/^GS2\.\d+\./.test(text))
        id = text
            .replace(/^GS2\.\d+\./, '')
            .split('$')
            .find(field => field.startsWith('s'))
            ?.slice(1);
    else id = text;
    return id && GA_SESSION_ID_PATTERN.test(id) ? id : null;
}

/**
 * A client ID for an order whose shopper had no `_ga` cookie (an ad blocker, a phone order): made
 * from a hash of the order (64 hex characters), so the same order always gets the same one.
 */
export function gaClientIdFromHash(hex: string): string {
    const part = (start: number) => Number.parseInt(hex.slice(start, start + 8).padEnd(8, '0'), 16) || 1;
    return `${part(0)}.${part(8)}`;
}
