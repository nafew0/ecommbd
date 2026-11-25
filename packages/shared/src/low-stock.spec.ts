import { describe, expect, it } from 'vitest';
import {
    defaultLowStockSettings,
    isLowStock,
    lowStockDigestText,
    lowStockThreshold,
    parseLowStockSettings,
    planLowStockDigest,
} from './low-stock';

const settings = defaultLowStockSettings();
const item = (variantId: string, available: number, name = `Item ${variantId}`) => ({
    variantId,
    name,
    available,
});

describe('low stock', () => {
    it('defaults to 5 or fewer and no digest', () => {
        expect(settings).toEqual({ threshold: 5, digest: 'off' });
    });

    it('checks the settings', () => {
        expect(parseLowStockSettings({ threshold: 3, digest: 'both' })).toEqual({
            ok: true,
            settings: { threshold: 3, digest: 'both' },
        });
        const bad = parseLowStockSettings({ threshold: -1, digest: 'fax' });
        expect(bad).toEqual({
            ok: false,
            errors: [
                { path: 'threshold', code: 'invalid' },
                { path: 'digest', code: 'invalid' },
            ],
        });
    });

    it('uses the variation’s own alert quantity before the store’s', () => {
        expect(lowStockThreshold(null, settings)).toBe(5);
        expect(lowStockThreshold(undefined, settings)).toBe(5);
        expect(lowStockThreshold(0, settings)).toBe(0);
        expect(lowStockThreshold(20, settings)).toBe(20);
    });

    it('selects what is low', () => {
        expect(isLowStock({ available: 5, continueSelling: false, alertQuantity: null }, settings)).toBe(
            true,
        );
        expect(isLowStock({ available: 6, continueSelling: false, alertQuantity: null }, settings)).toBe(
            false,
        );
        expect(isLowStock({ available: 6, continueSelling: false, alertQuantity: 10 }, settings)).toBe(true);
        expect(isLowStock({ available: 1, continueSelling: false, alertQuantity: 0 }, settings)).toBe(false);
        // Sold on order: it never runs out.
        expect(isLowStock({ available: -3, continueSelling: true, alertQuantity: null }, settings)).toBe(
            false,
        );
    });

    it('names an item once, until it has been restocked', () => {
        const plan = planLowStockDigest([item('1', 4), item('2', 0), item('3', 2)], ['3', '9']);
        expect(plan.fresh.map(row => row.variantId)).toEqual(['2', '1']);
        expect(plan.total).toBe(3);
        // 9 was told about and is no longer low: forgotten.
        expect(plan.restocked).toEqual(['9']);
        expect(planLowStockDigest([item('3', 2)], ['3']).fresh).toEqual([]);
    });

    it('writes a short SMS and a longer email, in Bangla and English', () => {
        const fresh = [item('1', 0, 'সুতি পাঞ্জাবি, নীল - L'), item('2', 1), item('3', 2), item('4', 3)];
        const sms = lowStockDigestText({ fresh, total: 12 }, 'bn', 'sms');
        expect(sms.subject).toBe('স্টক কম: ১২টি পণ্য');
        expect(sms.body).toBe(
            'স্টক কম: সুতি পাঞ্জাবি, নীল - L (০টি), Item 2 (১টি), Item 3 (২টি), এবং আরও ১টি. মোট ১২টি পণ্যের স্টক কম।',
        );
        expect(lowStockDigestText({ fresh, total: 4 }, 'en', 'sms').body).toContain(
            'Item 3 (2 left), and 1 more.',
        );
        const email = lowStockDigestText({ fresh: fresh.slice(0, 2), total: 2 }, 'en', 'email');
        expect(email.subject).toBe('Low stock: 2 item(s)');
        expect(email.body).toBe(
            'Low stock:\nসুতি পাঞ্জাবি, নীল - L (0 left)\nItem 2 (1 left)\n\n2 item(s) are low in total.',
        );
    });

    it('cuts a very long name', () => {
        const text = lowStockDigestText({ fresh: [item('1', 1, 'ক'.repeat(60))], total: 1 }, 'en', 'sms');
        expect(text.body).toContain(`${'ক'.repeat(39)}… (1 left)`);
    });
});
