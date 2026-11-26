import { z } from 'zod';
import { GA4_MEASUREMENT_ID_PATTERN, GTM_CONTAINER_ID_PATTERN } from './ga4';
import { type SettingsFieldError, toSettingsFieldErrors } from './store-settings';
import { TIKTOK_LIMITS, TIKTOK_PIXEL_PATTERN } from './tiktok';

/**
 * Marketing integrations beside Meta (roadmap phase 31): TikTok, Google Analytics 4, Google Tag
 * Manager and the product feeds. Browser-safe. The Purchase trigger, the Purchase value and "send
 * manual orders" are Meta's settings (`meta.ts`): one choice for every platform.
 */

export const MARKETING_PLATFORMS = ['tiktok', 'ga4'] as const;
/** A platform the server sends events to (Meta has its own plugin and table). */
export type MarketingPlatform = (typeof MARKETING_PLATFORMS)[number];

export function isMarketingPlatform(value: unknown): value is MarketingPlatform {
    return (MARKETING_PLATFORMS as readonly unknown[]).includes(value);
}

export const FEED_ACCESS = ['private', 'public'] as const;

/** An ID that may be empty while its integration is off. */
const optionalId = (pattern: RegExp) =>
    z
        .string()
        .trim()
        .refine(value => value === '' || pattern.test(value), 'invalid');

/** Turned on without its ID: `required` on the ID. */
function needsId<T extends { enabled: boolean }>(key: keyof T & string) {
    return (value: T, ctx: z.core.$RefinementCtx) => {
        if (value.enabled && !value[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'required' });
    };
}

const tiktokSchema = z
    .object({
        enabled: z.boolean(),
        pixelCode: optionalId(TIKTOK_PIXEL_PATTERN),
        /** Load TikTok's own script in the browser too (the same events, deduplicated by event ID). */
        browserPixel: z.boolean(),
        /** From TikTok's Test Events tool; empty in normal use. */
        testEventCode: z.string().trim().max(TIKTOK_LIMITS.testCode, 'tooLong'),
    })
    .superRefine(needsId('pixelCode'));

const ga4Schema = z
    .object({
        enabled: z.boolean(),
        measurementId: optionalId(GA4_MEASUREMENT_ID_PATTERN),
        /** Load Google's gtag in the browser (page views, product views, carts; never the purchase). */
        browserTag: z.boolean(),
    })
    .superRefine(needsId('measurementId'));

const gtmSchema = z
    .object({
        enabled: z.boolean(),
        containerId: optionalId(GTM_CONTAINER_ID_PATTERN),
    })
    .superRefine(needsId('containerId'));

const feedsSchema = z.object({
    enabled: z.boolean(),
    /** private: the feed address needs the secret token. public: anyone with the address. */
    access: z.enum(FEED_ACCESS),
});

export const marketingSettingsSchema = z.object({
    tiktok: tiktokSchema,
    ga4: ga4Schema,
    gtm: gtmSchema,
    feeds: feedsSchema,
});

export type MarketingSettings = z.output<typeof marketingSettingsSchema>;

export function defaultMarketingSettings(): MarketingSettings {
    return {
        tiktok: { enabled: false, pixelCode: '', browserPixel: true, testEventCode: '' },
        ga4: { enabled: false, measurementId: '', browserTag: true },
        gtm: { enabled: false, containerId: '' },
        feeds: { enabled: false, access: 'private' },
    };
}

export function parseMarketingSettings(
    input: unknown,
): { ok: true; settings: MarketingSettings } | { ok: false; errors: SettingsFieldError[] } {
    const result = marketingSettingsSchema.safeParse(input);
    return result.success
        ? { ok: true, settings: result.data }
        : { ok: false, errors: toSettingsFieldErrors(result.error.issues) };
}

/** The ID events are sent to: TikTok's Pixel code or GA4's measurement ID. Empty when not set. */
export function marketingTarget(settings: MarketingSettings, platform: MarketingPlatform): string {
    return platform === 'tiktok' ? settings.tiktok.pixelCode : settings.ga4.measurementId;
}
