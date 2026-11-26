import { describe, expect, it } from 'vitest';
import {
    assessRisk,
    combineRisk,
    COURIER_HISTORY_MIN_PARCELS,
    defaultFraudSettings,
    looksLikeGibberish,
    parseFraudSettings,
    riskLevel,
    type RiskAssessment,
    type RiskInputs,
    successRate,
    sumHistories,
} from './fraud';

const clean: RiskInputs = {
    delivered: 0,
    returned: 0,
    fake: 0,
    ordersLast24h: 0,
    duplicateCart: false,
    street: 'House 12, Road 5, Mirpur 10',
    otherThana: false,
    name: 'Rahim Uddin',
};

describe('assessRisk', () => {
    it('gives a new shopper with a real address no risk', () => {
        expect(assessRisk(clean)).toEqual({ score: 0, level: 'low', reasons: [] });
    });

    it('adds up the reasons, with counts', () => {
        expect(assessRisk({ ...clean, returned: 2, fake: 1 })).toEqual({
            score: 70,
            level: 'high',
            reasons: [
                { code: 'fakeBefore', count: 1 },
                { code: 'returnsBefore', count: 2 },
            ],
        });
        expect(
            assessRisk({
                ...clean,
                ordersLast24h: 2,
                duplicateCart: true,
                street: 'Mirpur',
                otherThana: true,
            }),
        ).toEqual({
            score: 55,
            level: 'medium',
            reasons: [
                { code: 'manyOrders', count: 3 },
                { code: 'duplicateCart' },
                { code: 'shortAddress' },
                { code: 'unlistedThana' },
            ],
        });
    });

    it('caps each reason and the total at 100', () => {
        const worst = assessRisk({
            ...clean,
            fake: 5,
            returned: 9,
            ordersLast24h: 9,
            duplicateCart: true,
            name: 'x',
        });
        expect(worst.score).toBe(100);
        expect(worst.reasons.map(r => r.code)).toContain('oddName');
    });

    it('lets delivered orders earn trust back, never below 0', () => {
        expect(assessRisk({ ...clean, returned: 1, delivered: 1 })).toMatchObject({ score: 5, level: 'low' });
        expect(assessRisk({ ...clean, delivered: 8 })).toEqual({
            score: 0,
            level: 'low',
            reasons: [{ code: 'deliveredBefore', count: 8 }],
        });
    });
});

describe('looksLikeGibberish', () => {
    it.each(['Rahim Uddin', 'রহিম উদ্দিন', 'Md. Karim', 'Nusrat Jahan', 'Shyamol'])('accepts %s', name => {
        expect(looksLikeGibberish(name)).toBe(false);
    });

    it.each(['a', 'asdfgh', 'Rahim 123', 'রহিম ১২', 'aaaa', 'Bcdfgh', 'qwerty'])('flags %s', name => {
        expect(looksLikeGibberish(name)).toBe(true);
    });
});

describe('fraud settings', () => {
    it('accepts the defaults and refuses bad values with field paths', () => {
        expect(parseFraudSettings(defaultFraudSettings())).toEqual({
            ok: true,
            settings: defaultFraudSettings(),
        });
        const settings = defaultFraudSettings();
        const result = parseFraudSettings({
            ...settings,
            velocity: {
                ...settings.velocity,
                duplicateOrderMinutes: 5000,
                duplicateOrderMessage: { bn: ' ', en: 'x' },
            },
            device: { maxOrders: -1, windowHours: 0 },
        });
        expect(result).toEqual({
            ok: false,
            errors: [
                { path: 'velocity.duplicateOrderMinutes', code: 'invalid' },
                { path: 'velocity.duplicateOrderMessage.bn', code: 'required' },
                { path: 'device.maxOrders', code: 'invalid' },
                { path: 'device.windowHours', code: 'invalid' },
            ],
        });
    });

    it('limits orders per device to 3 in 24 hours by default (phase 28), 0 turns it off', () => {
        expect(defaultFraudSettings().device).toEqual({ maxOrders: 3, windowHours: 24 });
        const off = { ...defaultFraudSettings(), device: { maxOrders: 0, windowHours: 168 } };
        expect(parseFraudSettings(off)).toEqual({ ok: true, settings: off });
    });
});

describe('courier history in the risk score (phase 25)', () => {
    const own = (score: number): RiskAssessment => ({
        score,
        level: riskLevel(score),
        reasons: [{ code: 'shortAddress' }],
    });

    it('works out a delivery rate and adds histories up', () => {
        expect(successRate({ total: 0, delivered: 0 })).toBeNull();
        expect(successRate({ total: 3, delivered: 2 })).toBe(67);
        expect(sumHistories([])).toEqual({ total: 0, delivered: 0 });
        expect(
            sumHistories([
                { total: 10, delivered: 4 },
                { total: 5, delivered: 5 },
            ]),
        ).toEqual({ total: 15, delivered: 9 });
    });

    it('names the level of a score', () => {
        expect([0, 29, 30, 59, 60, 100].map(riskLevel)).toEqual([
            'low',
            'low',
            'medium',
            'medium',
            'high',
            'high',
        ]);
    });

    it('leaves the own-store score alone without enough courier parcels', () => {
        expect(combineRisk(own(40), null)).toEqual(own(40));
        expect(combineRisk(own(40), { total: 0, delivered: 0 })).toEqual(own(40));
        expect(combineRisk(own(40), { total: COURIER_HISTORY_MIN_PARCELS - 1, delivered: 0 })).toEqual(
            own(40),
        );
    });

    it('adds points for a poor courier record', () => {
        expect(combineRisk(own(40), { total: 10, delivered: 4 })).toEqual({
            score: 70,
            level: 'high',
            reasons: [{ code: 'shortAddress' }, { code: 'courierReturns', count: 40 }],
        });
        expect(combineRisk(own(10), { total: 10, delivered: 6 })).toMatchObject({ score: 25, level: 'low' });
        expect(combineRisk(own(90), { total: 3, delivered: 0 }).score).toBe(100);
    });

    it('takes points off for a good one over at least 5 parcels, and says nothing in between', () => {
        expect(combineRisk(own(40), { total: 10, delivered: 9 })).toEqual({
            score: 25,
            level: 'low',
            reasons: [{ code: 'shortAddress' }, { code: 'courierDelivered', count: 90 }],
        });
        expect(combineRisk(own(5), { total: 20, delivered: 20 }).score).toBe(0);
        // Four perfect parcels are too few to earn trust; 80% is neither good nor bad.
        expect(combineRisk(own(40), { total: 4, delivered: 4 })).toEqual(own(40));
        expect(combineRisk(own(40), { total: 10, delivered: 8 })).toEqual(own(40));
    });
});
