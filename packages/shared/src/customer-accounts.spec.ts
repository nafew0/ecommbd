import { describe, expect, it } from 'vitest';
import {
    isStaleHistory,
    legacyOrderStatus,
    normalizeTypedOrderNumber,
    passwordProblem,
    PASSWORD_RULES,
} from './customer-accounts';

describe('passwordProblem', () => {
    it('accepts ordinary passphrases, Bangla included', () => {
        expect(passwordProblem('mango-river-42')).toBeNull();
        expect(passwordProblem('আমার সোনার বাংলা')).toBeNull();
    });

    it('needs at least 8 characters, counted as characters, not bytes', () => {
        expect(passwordProblem('abc123!')).toBe('TOO_SHORT');
        // 8 Bangla letters are 8 characters (24 bytes in UTF-8).
        expect(passwordProblem('কখগঘঙচছজ')).toBeNull();
    });

    it('takes passwords of 64 characters and more, up to 128', () => {
        expect(passwordProblem('a1'.repeat(32))).toBeNull();
        expect(passwordProblem('x'.repeat(PASSWORD_RULES.maxLength - 1) + 'y')).toBeNull();
        expect(passwordProblem('x'.repeat(PASSWORD_RULES.maxLength + 1))).toBe('TOO_LONG');
    });

    it('refuses common passwords, with digits around them or in another case', () => {
        for (const common of [
            '12345678',
            'password',
            'Password123',
            'Bangladesh1971',
            'qwerty123',
            'aaaaaaaa',
        ])
            expect(passwordProblem(common), common).toBe('TOO_COMMON');
    });
});

describe('isStaleHistory', () => {
    const now = new Date('2026-12-04T06:00:00Z');

    it('is stale after 12 months without activity', () => {
        expect(isStaleHistory(new Date('2025-12-03T06:00:00Z'), now)).toBe(true);
        expect(isStaleHistory(new Date('2025-12-05T06:00:00Z'), now)).toBe(false);
    });

    it('is never stale without any activity (nothing to hide)', () => {
        expect(isStaleHistory(null, now)).toBe(false);
    });
});

describe('normalizeTypedOrderNumber', () => {
    it('takes Bangla digits, a leading #, spaces and lower case', () => {
        expect(normalizeTypedOrderNumber(' #১০৪৩ ')).toBe('1043');
        expect(normalizeTypedOrderNumber('mf-1043')).toBe('MF-1043');
    });
});

describe('legacyOrderStatus', () => {
    it('maps WooCommerce statuses to ours', () => {
        expect(legacyOrderStatus('completed')).toBe('delivered');
        expect(legacyOrderStatus('processing')).toBe('confirmed');
        expect(legacyOrderStatus('on-hold')).toBe('new');
        expect(legacyOrderStatus('refunded')).toBe('returned');
        expect(legacyOrderStatus('failed')).toBe('cancelled');
        expect(legacyOrderStatus('cancelled')).toBe('cancelled');
        expect(legacyOrderStatus('pending')).toBe('awaitingPayment');
        expect(legacyOrderStatus('shipped')).toBe('shipped');
        expect(legacyOrderStatus('returned')).toBe('returned');
    });
});
