import { describe, expect, it } from 'vitest';
import {
    csvFileName,
    groupingsFor,
    overallVitals,
    percentText,
    periodLabel,
    vitalText,
} from './report-format';

describe('report format', () => {
    it('writes shares, with one decimal below 10%', () => {
        expect(percentText(0.256)).toBe('26%');
        expect(percentText(0.034)).toBe('3.4%');
        expect(percentText(0)).toBe('0%');
        expect(percentText(1)).toBe('100%');
        expect(percentText(null)).toBe('—');
    });

    it('labels days, weeks and months', () => {
        expect(periodLabel({ from: '2026-11-26', to: '2026-11-26' }, 'day')).toBe('26/11');
        expect(periodLabel({ from: '2026-11-21', to: '2026-11-27' }, 'week')).toBe('21/11–27/11');
        expect(periodLabel({ from: '2026-11-01', to: '2026-11-26' }, 'month')).toBe('11/2026');
    });

    it('offers days only for short ranges', () => {
        expect(groupingsFor(93)).toEqual(['day', 'week', 'month']);
        expect(groupingsFor(94)).toEqual(['week', 'month']);
    });

    it('writes speed figures and weighs them by visits', () => {
        expect(vitalText('LCP', 2430)).toEqual({ value: '2.4', unit: 'seconds' });
        expect(vitalText('INP', 180.4)).toEqual({ value: '180', unit: 'ms' });
        expect(vitalText('CLS', 0.051)).toEqual({ value: '0.05', unit: null });
        const overall = overallVitals([
            { name: 'LCP', samples: 3, p75: 2000 },
            { name: 'LCP', samples: 1, p75: 4000 },
        ]);
        expect(overall.get('LCP')).toEqual({ samples: 4, p75: 2500 });
    });

    it('names the CSV file', () => {
        expect(csvFileName('sales', '2026-10-27', '2026-11-25')).toBe(
            'report-sales-2026-10-27-2026-11-25.csv',
        );
    });
});
