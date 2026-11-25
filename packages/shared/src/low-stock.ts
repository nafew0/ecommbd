import { z } from 'zod';
import { type SettingsFieldError, toSettingsFieldErrors } from './store-settings';
import { asciiToBanglaDigits } from './text';

/**
 * Low-stock alerts (roadmap phase 26): the store's alert quantity, each variation's own one, and
 * the daily digest to the owner. Pure, so the stock list, the home widget and the digest agree.
 */

/** Settings store key (Vendure's settings store), read by the catalog and the digest. */
export const LOW_STOCK_SETTINGS_KEY = 'bdCatalog.lowStock';

export const LOW_STOCK_DIGESTS = ['off', 'sms', 'email', 'both'] as const;
export type LowStockDigest = (typeof LOW_STOCK_DIGESTS)[number];

export const LOW_STOCK_LIMITS = {
    maxThreshold: 10_000,
    /** Items named in the SMS and in the email; the rest are a count. */
    smsItems: 3,
    emailItems: 30,
    name: 40,
} as const;

export interface LowStockSettings {
    /** A variation with this many or fewer available is low, unless it has its own alert quantity. */
    threshold: number;
    /** Where the daily digest goes: nowhere, the owner's mobile, the store's email, or both. */
    digest: LowStockDigest;
}

export function defaultLowStockSettings(): LowStockSettings {
    return { threshold: 5, digest: 'off' };
}

const settingsSchema = z.object({
    threshold: z.number().int('invalid').min(0, 'invalid').max(LOW_STOCK_LIMITS.maxThreshold, 'invalid'),
    digest: z.enum(LOW_STOCK_DIGESTS, 'invalid'),
});

export type ParseLowStockSettingsResult =
    { ok: true; settings: LowStockSettings } | { ok: false; errors: SettingsFieldError[] };

export function parseLowStockSettings(input: unknown): ParseLowStockSettingsResult {
    const result = settingsSchema.safeParse(input);
    return result.success
        ? { ok: true, settings: result.data }
        : { ok: false, errors: toSettingsFieldErrors(result.error.issues) };
}

export interface StockLevelForAlert {
    /** On hand minus reserved, across every branch. */
    available: number;
    /** "Continue selling when out of stock": such a variation never runs out, so it is never low. */
    continueSelling: boolean;
    /** The variation's own alert quantity; null uses the store's. */
    alertQuantity: number | null | undefined;
}

/** The quantity at which a variation counts as low: its own, or the store's. */
export function lowStockThreshold(
    alertQuantity: number | null | undefined,
    settings: LowStockSettings,
): number {
    return alertQuantity == null ? settings.threshold : alertQuantity;
}

export function isLowStock(level: StockLevelForAlert, settings: LowStockSettings): boolean {
    return !level.continueSelling && level.available <= lowStockThreshold(level.alertQuantity, settings);
}

export interface LowStockItem {
    variantId: string;
    name: string;
    available: number;
}

export interface LowStockDigestPlan {
    /** Low now and not told about since they were last restocked: what the digest names, lowest first. */
    fresh: LowStockItem[];
    /** Every variation that is low now. */
    total: number;
    /** Told about earlier and no longer low: forgotten, so the next time they run low is news again. */
    restocked: string[];
}

/**
 * What today's digest says. An item is named once, when it becomes low; it is named again only
 * after it has been restocked above its alert quantity and run low again. Nothing new: no digest.
 */
export function planLowStockDigest(low: LowStockItem[], alreadyTold: Iterable<string>): LowStockDigestPlan {
    const told = new Set(alreadyTold);
    const lowIds = new Set(low.map(item => item.variantId));
    return {
        fresh: low.filter(item => !told.has(item.variantId)).sort((a, b) => a.available - b.available),
        total: low.length,
        restocked: [...told].filter(id => !lowIds.has(id)),
    };
}

const TEXT = {
    bn: {
        subject: (count: string) => `স্টক কম: ${count}টি পণ্য`,
        lead: 'স্টক কম:',
        item: (name: string, left: string) => `${name} (${left}টি)`,
        more: (count: string) => `এবং আরও ${count}টি`,
        total: (count: string) => `মোট ${count}টি পণ্যের স্টক কম।`,
    },
    en: {
        subject: (count: string) => `Low stock: ${count} item(s)`,
        lead: 'Low stock:',
        item: (name: string, left: string) => `${name} (${left} left)`,
        more: (count: string) => `and ${count} more`,
        total: (count: string) => `${count} item(s) are low in total.`,
    },
};

const short = (name: string) =>
    name.length > LOW_STOCK_LIMITS.name ? `${name.slice(0, LOW_STOCK_LIMITS.name - 1)}…` : name;

/** The digest's words: one line for an SMS, one item per line for an email. */
export function lowStockDigestText(
    plan: Pick<LowStockDigestPlan, 'fresh' | 'total'>,
    language: 'bn' | 'en',
    kind: 'sms' | 'email',
): { subject: string; body: string } {
    const t = TEXT[language];
    const n = (value: number) => (language === 'bn' ? asciiToBanglaDigits(String(value)) : String(value));
    const limit = kind === 'sms' ? LOW_STOCK_LIMITS.smsItems : LOW_STOCK_LIMITS.emailItems;
    const named = plan.fresh.slice(0, limit).map(item => t.item(short(item.name), n(item.available)));
    const rest = plan.fresh.length - named.length;
    if (rest > 0) named.push(t.more(n(rest)));
    const body =
        kind === 'sms'
            ? `${t.lead} ${named.join(', ')}. ${t.total(n(plan.total))}`
            : [t.lead, ...named, '', t.total(n(plan.total))].join('\n');
    return { subject: t.subject(n(plan.total)), body };
}
