import { describe, expect, it } from 'vitest';
import { cleanAlt, MEDIA_LIMITS } from './media';

describe('a picture’s description', () => {
    it('is one clean line of at most 250 characters', () => {
        expect(cleanAlt('  লাল   শাড়ি,\nপেছন থেকে  ')).toBe('লাল শাড়ি, পেছন থেকে');
        expect(cleanAlt('x'.repeat(300))).toHaveLength(MEDIA_LIMITS.altMax);
        expect(cleanAlt(`${'a'.repeat(249)} b`)).toBe('a'.repeat(249));
    });

    it('is empty for anything that is not text', () => {
        expect(cleanAlt(null)).toBe('');
        expect(cleanAlt(42)).toBe('');
    });
});
