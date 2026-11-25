import { z } from 'zod';
import { type SettingsFieldError, toSettingsFieldErrors } from './store-settings';
import { cleanText } from './text';

/**
 * Store status (roadmap phase 27, Vendure's settings store `bdStoreStatus.settings`):
 * - **maintenance mode**: shoppers see a "back soon" page (503 with Retry-After), with an optional
 *   message in each language and an optional "back by" time; staff with the preview link still see
 *   the store;
 * - **hide from search engines**: `noindex, nofollow` on every page and `Disallow: /` in robots.txt.
 *
 * Browser-safe (the merchant admin and the storefront import it by path). The preview link's
 * token is made on the server.
 */

export const STORE_STATUS_LIMITS = { message: 300, backBy: 40 } as const;

/** The query parameter of the staff preview link: `https://shop.example.com/?store-preview=<token>`. */
export const STORE_PREVIEW_PARAM = 'store-preview';
/** The cookie the preview link sets: this browser sees the store while it is closed. */
export const STORE_PREVIEW_COOKIE = 'bd-store-preview';
/** How long the preview cookie lasts: one working day. */
export const STORE_PREVIEW_MAX_AGE = 12 * 60 * 60;

/** Retry-After when no "back by" time is set, or it has passed: an hour. */
export const DEFAULT_RETRY_AFTER_SECONDS = 3600;
/** Retry-After never asks for less than a minute or more than a day. */
const MIN_RETRY_AFTER = 60;
const MAX_RETRY_AFTER = 86_400;

const message = z
    .string()
    .transform(value => cleanText(value, { multiline: true }))
    .pipe(z.string().max(STORE_STATUS_LIMITS.message, 'tooLong'));

/** An ISO date and time (stored in UTC), or null. A time in the past is kept: it is simply not shown. */
const backBy = z
    .string()
    .max(STORE_STATUS_LIMITS.backBy, 'invalid')
    .nullable()
    .transform((value, context) => {
        if (value === null || value.trim() === '') return null;
        const time = Date.parse(value);
        if (Number.isNaN(time)) {
            context.addIssue({ code: 'custom', message: 'invalid' });
            return z.NEVER;
        }
        return new Date(time).toISOString();
    });

export const storeStatusSchema = z.object({
    maintenance: z.object({
        enabled: z.boolean(),
        /** Shown on the "back soon" page instead of the standard sentence, when not empty. */
        message: z.object({ bn: message, en: message }),
        backBy,
    }),
    hideFromSearch: z.boolean(),
});

export type StoreStatus = z.output<typeof storeStatusSchema>;

export function defaultStoreStatus(): StoreStatus {
    return {
        maintenance: { enabled: false, message: { bn: '', en: '' }, backBy: null },
        hideFromSearch: false,
    };
}

export type ParseStoreStatusResult =
    { ok: true; settings: StoreStatus } | { ok: false; errors: SettingsFieldError[] };

export function parseStoreStatus(input: unknown): ParseStoreStatusResult {
    const result = storeStatusSchema.safeParse(input);
    return result.success
        ? { ok: true, settings: result.data }
        : { ok: false, errors: toSettingsFieldErrors(result.error.issues) };
}

/** The "back by" time when it is still ahead, else null (a time that has passed isn't shown). */
export function upcomingBackBy(value: string | null, now: Date = new Date()): Date | null {
    if (!value) return null;
    const time = Date.parse(value);
    return Number.isNaN(time) || time <= now.getTime() ? null : new Date(time);
}

/**
 * The `Retry-After` of the "back soon" page, in seconds: until the "back by" time (at least a
 * minute, at most a day), or an hour without one. Search engines come back then instead of
 * dropping the pages.
 */
export function retryAfterSeconds(value: string | null, now: Date = new Date()): number {
    const until = upcomingBackBy(value, now);
    if (!until) return DEFAULT_RETRY_AFTER_SECONDS;
    const seconds = Math.ceil((until.getTime() - now.getTime()) / 1000);
    return Math.min(MAX_RETRY_AFTER, Math.max(MIN_RETRY_AFTER, seconds));
}

/** The staff preview link: the storefront's address with the token (`/?store-preview=…`). */
export function storePreviewUrl(storefrontUrl: string | null | undefined, token: string): string {
    const base = (storefrontUrl ?? '').replace(/\/+$/, '');
    return `${base}/?${STORE_PREVIEW_PARAM}=${encodeURIComponent(token)}`;
}
