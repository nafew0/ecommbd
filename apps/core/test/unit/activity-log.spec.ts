import { describe, expect, it } from 'vitest';
import { ActivityLogService } from '../../src/plugins/bd-activity-log';
import { changedPaths, entryHash, sanitizeData } from '../../src/plugins/bd-activity-log/sanitize';

/** The activity log's pure parts (roadmap phase 24): what may be kept, the hash chain, the service's shape. */

describe('what an entry may keep', () => {
    it('drops secrets, passwords, tokens and codes by field name', () => {
        const kept = JSON.parse(
            sanitizeData({
                name: 'Rahim',
                password: 'hunter2',
                newPassword: 'hunter3',
                apiKey: 'sk-123',
                accessToken: 'abc',
                otp: '123456',
                totpSecret: 'JBSWY3DP',
                recoveryCodes: ['aaaa-bbbb'],
                code: '654321',
                nested: { secret: 'x', fine: 1 },
            })!,
        );
        expect(kept.name).toBe('Rahim');
        expect(kept.nested.fine).toBe(1);
        const text = JSON.stringify(kept);
        for (const leak of [
            'hunter2',
            'hunter3',
            'sk-123',
            'abc"',
            '123456',
            'JBSWY3DP',
            'aaaa-bbbb',
            '654321',
        ]) {
            expect(text).not.toContain(leak);
        }
        expect(kept).not.toHaveProperty('totpSecret');
        expect(kept).not.toHaveProperty('recoveryCodes');
        expect(kept).not.toHaveProperty('code');
    });

    it('masks phone numbers and emails wherever they are', () => {
        const text = sanitizeData({
            contact: '+8801712345678',
            note: 'Call 01712-345678 or write to rahim@example.com',
            list: ['karim@example.com'],
        })!;
        expect(text).not.toContain('1712345678');
        expect(text).not.toContain('345678');
        expect(text).not.toContain('rahim@');
        expect(text).not.toContain('karim@');
        expect(text).toContain('r***@example.com');
    });

    it('keeps nothing big, and nothing at all for nothing', () => {
        expect(sanitizeData(null)).toBeNull();
        expect(sanitizeData({})).toBeNull();
        const big = JSON.parse(sanitizeData({ description: 'x'.repeat(5000), title: 'y' })!);
        expect(big).toEqual({ truncated: true, fields: ['description', 'title'] });
    });

    it('names the settings that changed, never their values', () => {
        const before = { profile: { storeName: 'A', phones: ['1'] }, locale: { language: 'bn' }, flag: true };
        const after = {
            profile: { storeName: 'B', phones: ['1'] },
            locale: { language: 'bn' },
            flag: false,
            added: 1,
        };
        expect(changedPaths(before, after).sort()).toEqual(['added', 'flag', 'profile.storeName']);
        expect(changedPaths(before, before)).toEqual([]);
        expect(changedPaths('a', 'b')).toEqual(['value']);
    });
});

describe('the hash chain', () => {
    const entry = {
        at: new Date('2026-11-25T10:00:00.000Z'),
        administratorId: '7',
        actorName: 'Rahim',
        action: 'order.status',
        entityType: 'Order',
        entityId: '12',
        before: '{"state":"PaymentAuthorized"}',
        after: '{"state":"Confirmed"}',
        ip: '203.0.113.9',
        device: 'Chrome on Windows',
    };

    it('changes with any field and with the entry before it', () => {
        const hash = entryHash('', entry);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(entryHash('', entry)).toBe(hash);
        expect(entryHash('previous', entry)).not.toBe(hash);
        for (const [field, value] of Object.entries({
            actorName: 'Karim',
            after: '{"state":"Cancelled"}',
            ip: '203.0.113.10',
            at: new Date('2026-11-25T10:00:00.001Z'),
            administratorId: null,
        })) {
            expect(entryHash('', { ...entry, [field]: value }), field).not.toBe(hash);
        }
    });
});

describe('the service is append-only', () => {
    it('has no method that changes or deletes an entry: only the yearly clean-up removes any', () => {
        const methods = Object.getOwnPropertyNames(ActivityLogService.prototype)
            .filter(name => name !== 'constructor')
            .sort();
        expect(methods).toEqual([
            'actorOf',
            'anchor',
            'csv',
            'filtered',
            'lastHash',
            'list',
            'prune',
            'record',
            'verify',
        ]);
        expect(methods.filter(name => /update|delete|remove|edit|clear|set|save|write/i.test(name))).toEqual(
            [],
        );
    });
});
