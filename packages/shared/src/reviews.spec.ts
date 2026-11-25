import { describe, expect, it } from 'vitest';
import {
    averageRating,
    cleanReviewName,
    cleanReviewText,
    DEFAULT_BLOCKED_WORDS,
    defaultReviewSettings,
    initialReviewStatus,
    parseRating,
    parseReviewSettings,
    REVIEW_LIMITS,
    reviewHoldReasons,
} from './reviews';

describe('cleanReviewText and cleanReviewName', () => {
    it('keeps the text as typed: NFC, line breaks, markup as plain characters', () => {
        // "কি" typed as two code points stays the same text; a decomposed "é" becomes one character.
        expect(cleanReviewText('  café\r\n\r\n\r\n\r\nভালো  পণ্য  ')).toBe('café\n\nভালো পণ্য');
        expect(cleanReviewText('<b>bold</b> <script>alert(1)</script>')).toBe(
            '<b>bold</b> <script>alert(1)</script>',
        );
        expect(cleanReviewText(null)).toBe('');
        expect(cleanReviewText(undefined)).toBe('');
    });

    it('removes control and zero-width characters, and cuts at the limit by character', () => {
        expect(cleanReviewText('a\u0000b​c')).toBe('abc');
        const long = 'ক'.repeat(REVIEW_LIMITS.text + 50);
        expect([...cleanReviewText(long)]).toHaveLength(REVIEW_LIMITS.text);
        // An emoji is one character, never cut in half.
        expect(cleanReviewText(`${'a'.repeat(REVIEW_LIMITS.text - 1)}😀😀`)).toBe(
            `${'a'.repeat(REVIEW_LIMITS.text - 1)}😀`,
        );
    });

    it('a name is one line, at most 60 characters', () => {
        expect(cleanReviewName('  রহিম\nউদ্দিন  ')).toBe('রহিম উদ্দিন');
        expect([...cleanReviewName('ন'.repeat(100))]).toHaveLength(REVIEW_LIMITS.name);
        expect(cleanReviewName(null)).toBe('');
        expect(cleanReviewName(undefined)).toBe('');
    });
});

describe('parseRating', () => {
    it('takes whole numbers from 1 to 5, in either digits', () => {
        expect(parseRating(5)).toBe(5);
        expect(parseRating('4')).toBe(4);
        expect(parseRating(' ৩ ')).toBe(3);
    });

    it('refuses everything else', () => {
        for (const value of [0, 6, 4.5, -1, '', 'five', null, undefined, Number.NaN, {}, '10']) {
            expect(parseRating(value)).toBeNull();
        }
    });
});

describe('reviewHoldReasons', () => {
    it('finds nothing in an ordinary review', () => {
        expect(reviewHoldReasons('খুব ভালো পণ্য। দাম ১,২৫০ টাকা, অর্ডার ১০২৪।', 'রহিম')).toEqual([]);
        expect(reviewHoldReasons('Great quality, arrived in 2 days. 10/10!', 'Karim')).toEqual([]);
        expect(reviewHoldReasons('', '')).toEqual([]);
    });

    it('holds links', () => {
        for (const text of [
            'see https://example.com',
            'WWW.Example.net',
            'cheap at best-shop.xyz today',
            'দেখুন bdshop.com.bd',
            'টেলিগ্রাম t.me/offers',
            'wa.me/8801712345678',
        ]) {
            expect(reviewHoldReasons(text, 'x')).toContain('link');
        }
        // A full stop without a space is not a link.
        expect(reviewHoldReasons('ভালো.ধন্যবাদ. Nice.thanks', 'x')).toEqual([]);
    });

    it('holds phone numbers, however they are spaced, in either digits', () => {
        for (const text of [
            '01712345678',
            '০১৭১২-৩৪৫৬৭৮',
            '+880 1712 345 678',
            'কল: 017 12 34 56 78',
            '(0171) 2345.678',
        ]) {
            expect(reviewHoldReasons(text, 'x')).toEqual(['phone']);
        }
        // Two short numbers in one sentence are not a phone number.
        expect(reviewHoldReasons('অর্ডার 1024 এর দাম 1250 টাকা', 'x')).toEqual([]);
    });

    it('holds blocked words in Bangla and English, as whole words', () => {
        expect(reviewHoldReasons('দোকানদার একটা হারামি', 'x')).toEqual(['profanity']);
        expect(reviewHoldReasons('কুত্তার   বাচ্চা!', 'x')).toEqual(['profanity']);
        expect(reviewHoldReasons('What a SHIT product.', 'x')).toEqual(['profanity']);
        expect(reviewHoldReasons('oi shala', 'x')).toEqual(['profanity']);
        // Part of another word is not the word.
        expect(reviewHoldReasons('বালিশ আর শালার দোকান নয়, শালবন', 'x')).toEqual(['profanity']);
        expect(reviewHoldReasons('বালিশ আর শালবন', 'x')).toEqual([]);
        expect(reviewHoldReasons('Shiitake and Scunthorpe', 'x')).toEqual([]);
    });

    it('checks the name too, and the store’s own words', () => {
        expect(reviewHoldReasons('ভালো', 'visit shop.com')).toEqual(['link']);
        expect(reviewHoldReasons('পণ্যটা নকল', 'x')).toEqual([]);
        expect(reviewHoldReasons('পণ্যটা নকল', 'x', ['নকল'])).toEqual(['profanity']);
        expect(reviewHoldReasons('a FAKE one', 'x', ['fake', '', '!!'])).toEqual(['profanity']);
        expect(reviewHoldReasons('www.x.com 01712345678 fuck', 'x')).toEqual(['link', 'phone', 'profanity']);
    });

    it('has both lists', () => {
        expect(DEFAULT_BLOCKED_WORDS.bn.length).toBeGreaterThan(5);
        expect(DEFAULT_BLOCKED_WORDS.en.length).toBeGreaterThan(5);
    });
});

describe('initialReviewStatus', () => {
    it('shows a review at once only when it is verified, clean and the store chose so', () => {
        expect(initialReviewStatus({ held: false, verified: true, autoPublishVerified: true })).toBe(
            'approved',
        );
        expect(initialReviewStatus({ held: true, verified: true, autoPublishVerified: true })).toBe(
            'pending',
        );
        expect(initialReviewStatus({ held: false, verified: false, autoPublishVerified: true })).toBe(
            'pending',
        );
        expect(initialReviewStatus({ held: false, verified: true, autoPublishVerified: false })).toBe(
            'pending',
        );
    });
});

describe('averageRating', () => {
    it('rounds to one decimal, half up', () => {
        expect(averageRating(9, 2)).toBe(4.5);
        expect(averageRating(17, 4)).toBe(4.3);
        expect(averageRating(14, 3)).toBe(4.7);
        expect(averageRating(5, 1)).toBe(5);
        expect(averageRating(0, 0)).toBe(0);
    });
});

describe('review settings', () => {
    it('defaults to reading every review first', () => {
        expect(defaultReviewSettings()).toEqual({ autoPublishVerified: false, blockedWords: [] });
    });

    it('tidies the store’s words: cleaned, lower case, no repeats', () => {
        expect(
            parseReviewSettings({
                autoPublishVerified: true,
                blockedWords: ['  Fake ', 'fake', 'নকল  পণ্য'],
            }),
        ).toEqual({ ok: true, settings: { autoPublishVerified: true, blockedWords: ['fake', 'নকল পণ্য'] } });
    });

    it('refuses empty or very long words, and too many of them', () => {
        expect(parseReviewSettings({ autoPublishVerified: true, blockedWords: [' '] })).toEqual({
            ok: false,
            errors: [{ path: 'blockedWords.0', code: 'required' }],
        });
        expect(parseReviewSettings({ autoPublishVerified: true, blockedWords: ['x'.repeat(41)] })).toEqual({
            ok: false,
            errors: [{ path: 'blockedWords.0', code: 'tooLong' }],
        });
        const many = Array.from({ length: REVIEW_LIMITS.words + 1 }, (_, index) => `word${index}`);
        expect(parseReviewSettings({ autoPublishVerified: false, blockedWords: many })).toEqual({
            ok: false,
            errors: [{ path: 'blockedWords', code: 'tooMany' }],
        });
        expect(parseReviewSettings({ blockedWords: [] }).ok).toBe(false);
    });
});
