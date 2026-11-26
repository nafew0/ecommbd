import { describe, expect, it } from 'vitest';
import { isDeviceId, newDeviceId } from './device-id';

describe('device ID', () => {
    it('is 128 random bits as 22 base64url characters', () => {
        const ids = new Set(Array.from({ length: 50 }, () => newDeviceId()));
        expect(ids.size).toBe(50);
        for (const id of ids) expect(isDeviceId(id)).toBe(true);
        // Every byte value maps into the URL-safe alphabet (no "+", "/" or "=").
        expect(newDeviceId(bytes => bytes.fill(0xff))).toBe('_____________________w');
        expect(newDeviceId(bytes => bytes.fill(0xfb))).toBe('-_v7-_v7-_v7-_v7-_v7-w');
    });

    it('accepts only that shape', () => {
        expect(isDeviceId('AAAAAAAAAAAAAAAAAAAAAA')).toBe(true);
        expect(isDeviceId('AAAAAAAAAAAAAAAAAAAAA')).toBe(false);
        expect(isDeviceId('AAAAAAAAAAAAAAAAAAAAA=')).toBe(false);
        expect(isDeviceId('AAAAAAAAAA;AAAAAAAAAAA')).toBe(false);
        expect(isDeviceId(undefined)).toBe(false);
        expect(isDeviceId(42)).toBe(false);
    });
});
