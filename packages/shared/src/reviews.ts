import { z } from 'zod';
import { type SettingsFieldError, toSettingsFieldErrors } from './store-settings';
import { banglaToAsciiDigits, cleanText } from './text';

/**
 * Product reviews (roadmap phase 26): the limits, the statuses, the store's settings and the
 * checks that hold a review for a person to read. A review's text is plain text, always: it is
 * cleaned here and never rendered as HTML.
 */

export const REVIEW_STATUSES = ['pending', 'approved', 'rejected', 'spam'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** Where a review came from: the SMS link, written by staff, or imported from WooCommerce. */
export const REVIEW_SOURCES = ['sms', 'staff', 'import'] as const;
export type ReviewSource = (typeof REVIEW_SOURCES)[number];

/** Why a review waits for a person, whatever the store's "publish automatically" setting. */
export const REVIEW_HOLD_REASONS = ['link', 'phone', 'profanity'] as const;
export type ReviewHoldReason = (typeof REVIEW_HOLD_REASONS)[number];

export const REVIEW_LIMITS = {
    text: 1000,
    name: 60,
    /** Photos on one review, and the size of each. */
    photos: 3,
    photoBytes: 5 * 1024 * 1024,
    /** The store's own blocked words. */
    words: 200,
    wordLength: 40,
    /** Days the link in the SMS works. */
    linkDays: 30,
} as const;

/**
 * Words that hold a review, in Bangla (Bangla and Latin letters) and English. A short list of the
 * commonest abuse; the store adds its own under Reviews → More. A held review is only read by a
 * person before it shows, so a false alarm costs little.
 */
export const DEFAULT_BLOCKED_WORDS: { bn: readonly string[]; en: readonly string[] } = {
    bn: [
        'শালা',
        'শালার',
        'হারামি',
        'হারামজাদা',
        'কুত্তার বাচ্চা',
        'শুয়োরের বাচ্চা',
        'খানকি',
        'মাগি',
        'বেশ্যা',
        'মাদারচোদ',
        'চুদি',
        'বালের',
        'shala',
        'harami',
        'haramjada',
        'kuttar baccha',
        'khanki',
        'madarchod',
    ],
    en: ['fuck', 'fucking', 'shit', 'bitch', 'bastard', 'asshole', 'motherfucker', 'dick', 'slut'],
};

/** A review's text as stored: NFC, no control characters, line breaks kept, at most 1,000 characters. */
export function cleanReviewText(input: string | null | undefined): string {
    return [...cleanText(input ?? '', { multiline: true })].slice(0, REVIEW_LIMITS.text).join('').trim();
}

/** The name shown with a review: one line, at most 60 characters. */
export function cleanReviewName(input: string | null | undefined): string {
    return [...cleanText(input ?? '')].slice(0, REVIEW_LIMITS.name).join('').trim();
}

/** A rating from a form or an import: a whole number from 1 to 5, else null. */
export function parseRating(input: unknown): number | null {
    const rating = typeof input === 'string' ? Number(banglaToAsciiDigits(input.trim())) : input;
    return typeof rating === 'number' && Number.isInteger(rating) && rating >= 1 && rating <= 5
        ? rating
        : null;
}

const LINK =
    /(https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(com|net|org|bd|info|xyz|io|co|me|shop|store|site|online|link|ly|app)\b|t\.me\/|wa\.me\/)/i;

/** Letters and marks only, lower case, single spaces: how text is compared with the word lists. */
const words = (text: string) =>
    (
        text
            .normalize('NFC')
            .toLowerCase()
            .match(/[\p{L}\p{M}]+/gu) ?? []
    ).join(' ');

/**
 * Why this review must wait for a person: it has a link, a phone number or a blocked word. Checked
 * on the text and the name together. Empty when nothing was found.
 */
export function reviewHoldReasons(
    text: string,
    name: string,
    extraWords: readonly string[] = [],
): ReviewHoldReason[] {
    const all = `${name}\n${text}`;
    const reasons: ReviewHoldReason[] = [];
    if (LINK.test(all)) reasons.push('link');
    // Digits as typed in either script, with the spaces, dots and dashes people put in numbers taken out.
    const digits = banglaToAsciiDigits(all).replace(/(?<=\d)[\s.\-()]+(?=\d)/g, '');
    if (/\d{9,}/.test(digits)) reasons.push('phone');
    const padded = ` ${words(all)} `;
    const blocked = [...DEFAULT_BLOCKED_WORDS.bn, ...DEFAULT_BLOCKED_WORDS.en, ...extraWords];
    if (blocked.some(word => words(word) && padded.includes(` ${words(word)} `))) reasons.push('profanity');
    return reasons;
}

/** What a new review's status is. Held reviews and unverified ones always wait. */
export function initialReviewStatus(input: {
    held: boolean;
    verified: boolean;
    autoPublishVerified: boolean;
}): ReviewStatus {
    return !input.held && input.verified && input.autoPublishVerified ? 'approved' : 'pending';
}

/** The average shown for a product: one decimal, half up (4.25 → 4.3). 0 without reviews. */
export function averageRating(sum: number, count: number): number {
    return count > 0 ? Math.round((sum / count) * 10 + Number.EPSILON) / 10 : 0;
}

const word = z
    .string()
    .transform(value => cleanText(value).toLowerCase())
    .pipe(z.string().min(1, 'required').max(REVIEW_LIMITS.wordLength, 'tooLong'));

export const reviewSettingsSchema = z.object({
    /** Reviews from the SMS link show at once, unless a check holds them. Off: every review is read first. */
    autoPublishVerified: z.boolean(),
    /** The store's own words that hold a review, besides the built-in lists. */
    blockedWords: z
        .array(word)
        .max(REVIEW_LIMITS.words, 'tooMany')
        .transform(list => [...new Set(list)]),
});

export type ReviewSettings = z.output<typeof reviewSettingsSchema>;

export function defaultReviewSettings(): ReviewSettings {
    return { autoPublishVerified: false, blockedWords: [] };
}

export type ParseReviewSettingsResult =
    { ok: true; settings: ReviewSettings } | { ok: false; errors: SettingsFieldError[] };

export function parseReviewSettings(input: unknown): ParseReviewSettingsResult {
    const result = reviewSettingsSchema.safeParse(input);
    return result.success
        ? { ok: true, settings: result.data }
        : { ok: false, errors: toSettingsFieldErrors(result.error.issues) };
}
