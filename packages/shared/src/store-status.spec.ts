import { describe, expect, it } from 'vitest';
import {
    DEFAULT_RETRY_AFTER_SECONDS,
    defaultStoreStatus,
    parseStoreStatus,
    retryAfterSeconds,
    storePreviewUrl,
    upcomingBackBy,
} from './store-status';

const NOW = new Date('2026-11-26T06:00:00.000Z');

describe('store status settings', () => {
    it('has defaults that pass the schema: open, and visible to search engines', () => {
        const settings = defaultStoreStatus();
        expect(settings).toEqual({
            maintenance: { enabled: false, message: { bn: '', en: '' }, backBy: null },
            hideFromSearch: false,
        });
        expect(parseStoreStatus(settings)).toEqual({ ok: true, settings });
    });

    it('cleans the message and stores the "back by" time in UTC', () => {
        const parsed = parseStoreStatus({
            maintenance: {
                enabled: true,
                message: { bn: '  নতুন পণ্য আসছে!  ', en: 'New stock\n\n\n\narriving' },
                backBy: '2026-11-26T20:00:00+06:00',
            },
            hideFromSearch: true,
        });
        expect(parsed).toEqual({
            ok: true,
            settings: {
                maintenance: {
                    enabled: true,
                    message: { bn: 'নতুন পণ্য আসছে!', en: 'New stock\n\narriving' },
                    backBy: '2026-11-26T14:00:00.000Z',
                },
                hideFromSearch: true,
            },
        });
    });

    it('treats an empty "back by" as none', () => {
        const settings = defaultStoreStatus();
        const parsed = parseStoreStatus({
            ...settings,
            maintenance: { ...settings.maintenance, backBy: ' ' },
        });
        expect(parsed.ok && parsed.settings.maintenance.backBy).toBeNull();
    });

    it('refuses a long message, a date it cannot read and a missing switch', () => {
        const settings = defaultStoreStatus();
        expect(
            parseStoreStatus({
                maintenance: { enabled: true, message: { bn: 'ক'.repeat(301), en: '' }, backBy: 'tomorrow' },
            }),
        ).toEqual({
            ok: false,
            errors: [
                { path: 'maintenance.message.bn', code: 'tooLong' },
                { path: 'maintenance.backBy', code: 'invalid' },
                { path: 'hideFromSearch', code: 'invalid' },
            ],
        });
        expect(
            parseStoreStatus({
                ...settings,
                maintenance: { ...settings.maintenance, backBy: 'x'.repeat(41) },
            }),
        ).toEqual({ ok: false, errors: [{ path: 'maintenance.backBy', code: 'invalid' }] });
    });
});

describe('the "back soon" page timing', () => {
    it('shows a "back by" time only while it is ahead', () => {
        expect(upcomingBackBy('2026-11-26T08:00:00.000Z', NOW)).toEqual(new Date('2026-11-26T08:00:00.000Z'));
        expect(upcomingBackBy('2026-11-26T06:00:00.000Z', NOW)).toBeNull();
        expect(upcomingBackBy(null, NOW)).toBeNull();
        expect(upcomingBackBy('not a date', NOW)).toBeNull();
    });

    it('asks search engines to come back at the "back by" time, between a minute and a day', () => {
        expect(retryAfterSeconds('2026-11-26T08:00:00.000Z', NOW)).toBe(7200);
        expect(retryAfterSeconds('2026-11-26T06:00:10.000Z', NOW)).toBe(60);
        expect(retryAfterSeconds('2026-11-30T06:00:00.000Z', NOW)).toBe(86_400);
        expect(retryAfterSeconds(null, NOW)).toBe(DEFAULT_RETRY_AFTER_SECONDS);
        expect(retryAfterSeconds('2026-11-25T06:00:00.000Z', NOW)).toBe(DEFAULT_RETRY_AFTER_SECONDS);
        // Without a "now", the clock's.
        expect(retryAfterSeconds(null)).toBe(DEFAULT_RETRY_AFTER_SECONDS);
        expect(upcomingBackBy('2000-01-01T00:00:00.000Z')).toBeNull();
    });
});

describe('the staff preview link', () => {
    it('is the storefront address with the token', () => {
        expect(storePreviewUrl('https://shop.example.com/', 'abc_-9')).toBe(
            'https://shop.example.com/?store-preview=abc_-9',
        );
        expect(storePreviewUrl(null, 'a b')).toBe('/?store-preview=a%20b');
    });
});
