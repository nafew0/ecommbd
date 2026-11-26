import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    GA4_API_SECRET_PATTERN,
    GA4_MEASUREMENT_ID_PATTERN,
    gaClientIdFromHash,
    GTM_CONTAINER_ID_PATTERN,
    parseGaClientId,
    parseGaSessionId,
} from './ga4';
import {
    defaultMarketingSettings,
    isMarketingPlatform,
    marketingTarget,
    parseMarketingSettings,
} from './marketing';
import {
    classifyTiktokError,
    tiktokEmail,
    tiktokEventName,
    tiktokPhone,
    tiktokProperties,
    TIKTOK_PIXEL_PATTERN,
    TTCLID_PATTERN,
    TTP_PATTERN,
} from './tiktok';
import { tiktokUserData } from './tiktok-hash';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe('TikTok normalization and hashing', () => {
    it('matches the examples in TikTok’s documentation', () => {
        // Events API reference and "Advanced matching" (v1.3): input → SHA-256.
        expect(tiktokUserData({ email: ' ALICE_abc@gmail.com ' }).email).toBe(
            '848a771458438fc2ec420560d769fb9b9b86851ee338ec56517baabd79d3bb4f',
        );
        expect(tiktokUserData({ phone: '+12133734253' }).phone).toBe(
            '9f7ec22d72092cd3c0b58726ed9c2d91b92e51a3f29837508fb2948bb22dd2fd',
        );
        expect(tiktokUserData({ externalId: ' user_123 ' }).external_id).toBe(
            '80fba0ae1c48e3978e43e4efc365e14e12ea0c830ba8ba5b9a2dafc7e3f2ab8b',
        );
    });

    it('hashes a Bangladeshi phone with its plus, and never a placeholder email', () => {
        expect(tiktokPhone('+8801712345678')).toBe('+8801712345678');
        expect(tiktokPhone('8801712345678')).toBe('+8801712345678');
        expect(tiktokEmail('  Rahim@Example.COM ')).toBe('rahim@example.com');
        expect(
            tiktokUserData({
                phone: '+8801712345678',
                email: '8801712345678@phone.invalid',
                externalId: '42',
            }),
        ).toEqual({ phone: hash('+8801712345678'), external_id: hash('42') });
        expect(tiktokUserData({ phone: null, email: null, externalId: '  ' })).toEqual({});
        expect(tiktokUserData({})).toEqual({});
    });

    it('names events as TikTok does and checks its IDs', () => {
        expect(tiktokEventName('PageView')).toBe('Pageview');
        expect(tiktokEventName('ViewContent')).toBe('ViewContent');
        expect(tiktokEventName('Purchase')).toBe('Purchase');
        expect(TIKTOK_PIXEL_PATTERN.test('CUSG5HBC77UD11VVRQEG')).toBe(true);
        expect(TIKTOK_PIXEL_PATTERN.test('cusg5hbc77ud11vvrqeg')).toBe(false);
        expect(TIKTOK_PIXEL_PATTERN.test('123')).toBe(false);
        expect(TTP_PATTERN.test('UqBuLHl7TuWsDXUu-ViOGOLA5YP')).toBe(true);
        expect(TTP_PATTERN.test('94e2a4j9-h3j5-k2h5-98cc-c84a745mk098')).toBe(true);
        expect(TTP_PATTERN.test('short')).toBe(false);
        expect(TTP_PATTERN.test('has spaces in it and more')).toBe(false);
        expect(
            TTCLID_PATTERN.test('E.C.P.v3fQ2RHacdksKfofPmlyuStIIHJ4Af1tKYxF9zz2c2PLx1Oaw15oHpcfl5AH'),
        ).toBe(true);
        expect(TTCLID_PATTERN.test('a<script>')).toBe(false);
        expect(TTCLID_PATTERN.test('a'.repeat(1001))).toBe(false);
    });

    it('turns the storefront’s product data into TikTok’s properties', () => {
        expect(tiktokProperties(undefined)).toEqual({});
        expect(tiktokProperties({})).toEqual({});
        expect(
            tiktokProperties({
                contents: [
                    { id: '12', quantity: 2, item_price: 1250 },
                    { id: '13', quantity: 1 },
                ],
                value: 2500,
                currency: 'BDT',
                num_items: 3,
            }),
        ).toEqual({
            contents: [
                { content_id: '12', content_type: 'product', quantity: 2, price: 1250 },
                { content_id: '13', content_type: 'product', quantity: 1 },
            ],
            content_type: 'product',
            value: 2500,
            currency: 'BDT',
            num_items: 3,
        });
        expect(tiktokProperties({ content_ids: ['12'], value: 0 })).toEqual({
            contents: [{ content_id: '12', content_type: 'product' }],
            content_type: 'product',
            value: 0,
            currency: 'BDT',
        });
        expect(tiktokProperties({ content_ids: [] })).toEqual({});
    });

    it('reads TikTok’s answer: the code counts before the HTTP status', () => {
        expect(classifyTiktokError(200, 40105)).toBe('token');
        expect(classifyTiktokError(200, 40102)).toBe('token');
        expect(classifyTiktokError(200, 40104)).toBe('token');
        expect(classifyTiktokError(200, 40001)).toBe('pixel');
        expect(classifyTiktokError(200, 40100)).toBe('retry');
        expect(classifyTiktokError(200, 40133)).toBe('retry');
        expect(classifyTiktokError(200, 50000)).toBe('retry');
        expect(classifyTiktokError(200, 60001)).toBe('retry');
        expect(classifyTiktokError(200, 40002)).toBe('invalid');
        expect(classifyTiktokError(500, 40002)).toBe('invalid');
        expect(classifyTiktokError(401)).toBe('token');
        expect(classifyTiktokError(429)).toBe('retry');
        expect(classifyTiktokError(503)).toBe('retry');
        expect(classifyTiktokError(404)).toBe('invalid');
    });
});

describe('Google Analytics cookies', () => {
    it('reads the client ID from the _ga cookie', () => {
        expect(parseGaClientId('GA1.1.1234567890.1700000000')).toBe('1234567890.1700000000');
        expect(parseGaClientId('GA1.2.444332364.1729750000')).toBe('444332364.1729750000');
        expect(parseGaClientId(' 1234567890.1700000000 ')).toBe('1234567890.1700000000');
        for (const bad of [
            null,
            undefined,
            '',
            'GA1.1.abc.1700000000',
            'GA1.1.1234567890',
            'XX1.1.1234567890.1700000000',
            'GA1.x.1234567890.1700000000',
            '1.2.3.4.5',
            '1234567890',
            `GA1.1.${'1'.repeat(120)}.1`,
            'GA1.1.<script>.1',
        ])
            expect(parseGaClientId(bad)).toBeNull();
    });

    it('reads the session ID from both forms of the _ga_<id> cookie', () => {
        expect(parseGaSessionId('GS1.1.1746825440.14.0.1746825440.0.0.0')).toBe('1746825440');
        expect(parseGaSessionId('GS2.1.s1746825440$o14$g0$t1746825440$j60$l0$h0')).toBe('1746825440');
        expect(parseGaSessionId('GS2.1.o14$s1746825440$g1')).toBe('1746825440');
        expect(parseGaSessionId('1746825440')).toBe('1746825440');
        for (const bad of [
            null,
            undefined,
            '',
            'GS1.1',
            'GS1.1.abc.14',
            'GS2.1.o14$g0',
            'GS2.1.sabc$o1',
            'GS3.1.s1746825440',
            '12',
            'x'.repeat(301),
        ])
            expect(parseGaSessionId(bad)).toBeNull();
    });

    it('makes a stable client ID for an order without a cookie', () => {
        const id = gaClientIdFromHash(hash('order-ABC'));
        expect(id).toMatch(/^\d{1,10}\.\d{1,10}$/);
        expect(gaClientIdFromHash(hash('order-ABC'))).toBe(id);
        expect(gaClientIdFromHash(hash('order-XYZ'))).not.toBe(id);
        expect(parseGaClientId(id)).toBe(id);
        // Never zero or empty, whatever it is given.
        expect(gaClientIdFromHash('')).toBe('1.1');
        expect(gaClientIdFromHash('0000000000000000')).toBe('1.1');
    });

    it('checks the IDs merchants paste', () => {
        expect(GA4_MEASUREMENT_ID_PATTERN.test('G-ABC123DEF4')).toBe(true);
        expect(GA4_MEASUREMENT_ID_PATTERN.test('UA-12345-1')).toBe(false);
        expect(GTM_CONTAINER_ID_PATTERN.test('GTM-ABC1234')).toBe(true);
        expect(GTM_CONTAINER_ID_PATTERN.test('GTM-abc')).toBe(false);
        expect(GA4_API_SECRET_PATTERN.test('aB3_dEf-9hIjKlMnOpQrSt')).toBe(true);
        expect(GA4_API_SECRET_PATTERN.test('has space')).toBe(false);
    });
});

describe('marketing settings', () => {
    it('starts with everything off and private feeds', () => {
        const settings = defaultMarketingSettings();
        expect(parseMarketingSettings(settings)).toEqual({ ok: true, settings });
        expect(settings.feeds).toEqual({ enabled: false, access: 'private' });
    });

    it('accepts valid IDs, trimmed', () => {
        const parsed = parseMarketingSettings({
            tiktok: {
                enabled: true,
                pixelCode: ' CUSG5HBC77UD11VVRQEG ',
                browserPixel: false,
                testEventCode: ' TEST1 ',
            },
            ga4: { enabled: true, measurementId: 'G-ABC123DEF4', browserTag: true },
            gtm: { enabled: true, containerId: 'GTM-ABC1234' },
            feeds: { enabled: true, access: 'public' },
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.settings.tiktok).toEqual({
            enabled: true,
            pixelCode: 'CUSG5HBC77UD11VVRQEG',
            browserPixel: false,
            testEventCode: 'TEST1',
        });
        expect(marketingTarget(parsed.settings, 'tiktok')).toBe('CUSG5HBC77UD11VVRQEG');
        expect(marketingTarget(parsed.settings, 'ga4')).toBe('G-ABC123DEF4');
    });

    it('names the field that is wrong', () => {
        const base = defaultMarketingSettings();
        const errors = (input: unknown) => {
            const parsed = parseMarketingSettings(input);
            return parsed.ok ? [] : parsed.errors;
        };
        expect(errors({ ...base, tiktok: { ...base.tiktok, enabled: true } })).toEqual([
            { path: 'tiktok.pixelCode', code: 'required' },
        ]);
        expect(errors({ ...base, ga4: { ...base.ga4, enabled: true } })).toEqual([
            { path: 'ga4.measurementId', code: 'required' },
        ]);
        expect(errors({ ...base, gtm: { enabled: true, containerId: '' } })).toEqual([
            { path: 'gtm.containerId', code: 'required' },
        ]);
        expect(errors({ ...base, tiktok: { ...base.tiktok, pixelCode: 'not a code' } })).toEqual([
            { path: 'tiktok.pixelCode', code: 'invalid' },
        ]);
        expect(errors({ ...base, ga4: { ...base.ga4, measurementId: 'UA-1-1' } })).toEqual([
            { path: 'ga4.measurementId', code: 'invalid' },
        ]);
        expect(errors({ ...base, gtm: { enabled: false, containerId: '<script>' } })).toEqual([
            { path: 'gtm.containerId', code: 'invalid' },
        ]);
        expect(errors({ ...base, tiktok: { ...base.tiktok, testEventCode: 'x'.repeat(41) } })).toEqual([
            { path: 'tiktok.testEventCode', code: 'tooLong' },
        ]);
        expect(errors({ ...base, feeds: { enabled: true, access: 'everyone' } })).toEqual([
            { path: 'feeds.access', code: 'invalid' },
        ]);
        expect(errors({})).not.toEqual([]);
    });

    it('knows its platforms', () => {
        expect(isMarketingPlatform('tiktok')).toBe(true);
        expect(isMarketingPlatform('ga4')).toBe(true);
        expect(isMarketingPlatform('meta')).toBe(false);
    });
});
