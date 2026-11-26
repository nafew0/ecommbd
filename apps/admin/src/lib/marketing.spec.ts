import { defaultMarketingSettings } from '@ecommbd/shared/marketing';
import { describe, expect, it } from 'vitest';
import { feedState, fileSize, testOutcome, tidyId, trackingPart, withFeeds, withTracking } from './marketing';

describe('marketing helpers', () => {
    it('saves one screen’s part without undoing the other screen', () => {
        const latest = {
            ...defaultMarketingSettings(),
            feeds: { enabled: true, access: 'public' as const },
        };
        const part = trackingPart(defaultMarketingSettings());
        part.ga4 = { enabled: true, measurementId: 'G-AB12CD34EF', browserTag: false };
        const saved = withTracking(latest, part);
        expect(saved.feeds).toEqual({ enabled: true, access: 'public' });
        expect(saved.ga4.measurementId).toBe('G-AB12CD34EF');

        const withTiktok = {
            ...defaultMarketingSettings(),
            tiktok: {
                enabled: true,
                pixelCode: 'CUSG5HBC77UD11VVRQEG',
                browserPixel: true,
                testEventCode: '',
            },
        };
        const feeds = withFeeds(withTiktok, { enabled: true, access: 'private' });
        expect(feeds.tiktok.pixelCode).toBe('CUSG5HBC77UD11VVRQEG');
        expect(feeds.feeds.enabled).toBe(true);
        expect(Object.keys(trackingPart(feeds))).toEqual(['tiktok', 'ga4', 'gtm']);
    });

    it('tidies a pasted ID', () => {
        expect(tidyId(' g-ab12 cd34ef\n')).toBe('G-AB12CD34EF');
        expect(tidyId('gtm-ab12cd3')).toBe('GTM-AB12CD3');
    });

    it('writes a file size', () => {
        expect(fileSize(0)).toBe('0 KB');
        expect(fileSize(300)).toBe('1 KB');
        expect(fileSize(12_800)).toBe('13 KB');
        expect(fileSize(3_565_158)).toBe('3.4 MB');
        expect(fileSize(Number.NaN)).toBe('0 KB');
    });

    it('names a feed’s state', () => {
        expect(feedState({ builtAt: null, dirty: false, building: false })).toBe('none');
        expect(feedState({ builtAt: null, dirty: true, building: false })).toBe('dirty');
        expect(feedState({ builtAt: '2026-11-26T00:00:00Z', dirty: false, building: false })).toBe('ready');
        expect(feedState({ builtAt: '2026-11-26T00:00:00Z', dirty: true, building: true })).toBe('building');
    });

    it('reads a test event’s answer', () => {
        const answer = { ok: false, code: 'refused', message: null, validationMessages: [] };
        expect(testOutcome({ ...answer, ok: true, code: null })).toBe('ok');
        expect(testOutcome({ ...answer, code: 'noSecret' })).toBe('setup');
        expect(testOutcome({ ...answer, code: 'noTestCode' })).toBe('setup');
        expect(testOutcome({ ...answer, message: 'Invalid access token' })).toBe('refused');
        expect(testOutcome(answer)).toBe('unreachable');
        expect(
            testOutcome({
                ...answer,
                validationMessages: [
                    { fieldPath: 'events', description: 'Bad name', validationCode: 'NAME_INVALID' },
                ],
            }),
        ).toBe('invalid');
    });
});
