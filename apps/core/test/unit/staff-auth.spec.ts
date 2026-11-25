import { describe, expect, it } from 'vitest';
import {
    base32Decode,
    base32Encode,
    describeDevice,
    generateRecoveryCode,
    generateTotpSecret,
    hashRecoveryCode,
    matchTotp,
    newDeviceToken,
    normalizeRecoveryCode,
    otpauthUri,
    readDeviceToken,
    safeEqual,
    totpCode,
    totpStep,
} from '../../src/plugins/bd-staff-auth/totp';

/** RFC 6238's test secret ("12345678901234567890") as base32. */
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP (RFC 6238)', () => {
    it('gives the RFC test vectors (SHA-1, last 6 digits)', () => {
        const vectors: Array<[number, string]> = [
            [59, '287082'],
            [1111111109, '081804'],
            [1111111111, '050471'],
            [1234567890, '005924'],
            [2000000000, '279037'],
            [20000000000, '353130'],
        ];
        for (const [seconds, code] of vectors) {
            expect(totpCode(RFC_SECRET, totpStep(new Date(seconds * 1000)))).toBe(code);
        }
    });

    it('encodes and decodes base32, as authenticator apps type it', () => {
        expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
        expect(base32Decode('gezd gnbv-gy3t qojq').toString()).toBe('1234567890');
        expect(() => base32Decode('not base32!')).toThrow();
        const secret = generateTotpSecret();
        expect(secret).toMatch(/^[A-Z2-7]{32}$/);
        expect(base32Encode(base32Decode(secret))).toBe(secret);
        expect(generateTotpSecret()).not.toBe(secret);
    });

    it('accepts this step and its neighbours, and says which', () => {
        const at = new Date(1111111111 * 1000);
        const step = totpStep(at);
        expect(matchTotp(RFC_SECRET, '050471', at)).toBe(step);
        expect(matchTotp(RFC_SECRET, ' 050 471 ', at)).toBe(step);
        expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), at)).toBe(step - 1);
        expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), at)).toBe(step + 1);
        expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 2), at)).toBeNull();
        expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 2), at)).toBeNull();
        expect(matchTotp(RFC_SECRET, '', at)).toBeNull();
        expect(matchTotp(RFC_SECRET, '05047', at)).toBeNull();
        expect(matchTotp(RFC_SECRET, '0504711', at)).toBeNull();
    });

    it('builds the address a QR code carries', () => {
        expect(otpauthUri('ABC234', 'rahim@example.com', 'Rahim Fashion')).toBe(
            'otpauth://totp/Rahim%20Fashion:rahim%40example.com?secret=ABC234&issuer=Rahim%20Fashion&algorithm=SHA1&digits=6&period=30',
        );
    });

    it('compares without caring about length', () => {
        expect(safeEqual('123456', '123456')).toBe(true);
        expect(safeEqual('123456', '123457')).toBe(false);
        expect(safeEqual('123456', '1234567')).toBe(false);
        expect(safeEqual('', '')).toBe(true);
    });
});

describe('recovery codes', () => {
    it('are 80 random bits in four groups, hashed with the server secret and the user', () => {
        const code = generateRecoveryCode();
        expect(code).toMatch(/^[a-z2-7]{4}(-[a-z2-7]{4}){3}$/);
        expect(generateRecoveryCode()).not.toBe(code);
        expect(normalizeRecoveryCode(` ${code.toUpperCase().replace(/-/g, ' ')} `)).toBe(
            code.replace(/-/g, ''),
        );
        const hash = hashRecoveryCode(code, 7, 'server-secret');
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(hashRecoveryCode(code.toUpperCase(), 7, 'server-secret')).toBe(hash);
        expect(hashRecoveryCode(code, 8, 'server-secret')).not.toBe(hash);
        expect(hashRecoveryCode(code, 7, 'another-secret')).not.toBe(hash);
    });
});

describe('device cookie', () => {
    it('is read back only with our signature', () => {
        const { token, device } = newDeviceToken('server-secret');
        expect(readDeviceToken(token, 'server-secret')).toBe(device);
        expect(readDeviceToken(token, 'another-secret')).toBeNull();
        expect(readDeviceToken(`${device}x.${token.split('.')[1]}`, 'server-secret')).toBeNull();
        expect(readDeviceToken(`${token}.more`, 'server-secret')).toBeNull();
        expect(readDeviceToken(device, 'server-secret')).toBeNull();
        expect(readDeviceToken(undefined, 'server-secret')).toBeNull();
        expect(readDeviceToken('', 'server-secret')).toBeNull();
    });
});

describe('device names', () => {
    it('names the browser and system from a user agent', () => {
        const cases: Array<[string, string]> = [
            [
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                'Chrome on Windows',
            ],
            [
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
                'Edge on Windows',
            ],
            [
                'Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
                'Chrome on Android',
            ],
            [
                'Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
                'Samsung Internet on Android',
            ],
            [
                'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
                'Safari on iPhone/iPad',
            ],
            [
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0',
                'Firefox on Mac',
            ],
            ['Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0', 'Firefox on Linux'],
            ['curl/8.7.1', 'Unknown device'],
            ['', 'Unknown device'],
        ];
        for (const [agent, name] of cases) expect(describeDevice(agent)).toBe(name);
        expect(describeDevice(null)).toBe('Unknown device');
    });
});
