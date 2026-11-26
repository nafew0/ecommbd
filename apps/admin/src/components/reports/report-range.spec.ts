import { describe, expect, it } from 'vitest';
import {
    daysBetween,
    defaultReportGrouping,
    isDayKey,
    presetDates,
    rangeProblem,
    resolveRange,
} from './report-range';

const none = { range: null, from: null, to: null };

describe('report range', () => {
    it('works out the ready-made ranges from a Dhaka day', () => {
        expect(presetDates('7d', '2026-11-26')).toEqual({ dateFrom: '2026-11-20', dateTo: '2026-11-26' });
        expect(presetDates('30d', '2026-11-26')).toEqual({ dateFrom: '2026-10-28', dateTo: '2026-11-26' });
        expect(presetDates('90d', '2026-11-26')).toEqual({ dateFrom: '2026-08-29', dateTo: '2026-11-26' });
        expect(presetDates('thisMonth', '2026-11-26')).toEqual({
            dateFrom: '2026-11-01',
            dateTo: '2026-11-26',
        });
        expect(presetDates('lastMonth', '2026-11-26')).toEqual({
            dateFrom: '2026-10-01',
            dateTo: '2026-10-31',
        });
        // Across a year, and a leap February.
        expect(presetDates('lastMonth', '2027-01-05')).toEqual({
            dateFrom: '2026-12-01',
            dateTo: '2026-12-31',
        });
        expect(presetDates('lastMonth', '2028-03-01')).toEqual({
            dateFrom: '2028-02-01',
            dateTo: '2028-02-29',
        });
    });

    it('counts both ends and allows at most 366 days', () => {
        expect(daysBetween('2026-11-26', '2026-11-26')).toBe(1);
        expect(daysBetween('2026-01-01', '2026-12-31')).toBe(365);
        expect(rangeProblem('2028-01-01', '2028-12-31')).toBeNull();
        expect(rangeProblem('2026-01-01', '2027-01-01')).toBeNull();
        expect(rangeProblem('2026-01-01', '2027-01-02')).toBe('tooLong');
        expect(rangeProblem('2026-11-27', '2026-11-26')).toBe('order');
        expect(rangeProblem('', '2026-11-26')).toBe('missing');
        expect(rangeProblem('2026-02-30', '2026-03-02')).toBe('missing');
        expect(isDayKey('2026-11-26')).toBe(true);
        expect(isDayKey('26/11/2026')).toBe(false);
    });

    it('reads the URL: 30 days by default, a preset, or typed dates', () => {
        expect(resolveRange(none, '2026-11-26')).toEqual({
            preset: '30d',
            from: '2026-10-28',
            to: '2026-11-26',
            problem: null,
        });
        expect(resolveRange({ ...none, range: 'lastMonth' }, '2026-11-26')).toMatchObject({
            preset: 'lastMonth',
            from: '2026-10-01',
            to: '2026-10-31',
        });
        // An unknown preset falls back to the default.
        expect(resolveRange({ ...none, range: 'forever' }, '2026-11-26').preset).toBe('30d');
        // Typed dates win over a preset, and keep what was typed when they can't be used.
        expect(resolveRange({ range: '7d', from: '2026-11-01', to: '2026-11-10' }, '2026-11-26')).toEqual({
            preset: 'custom',
            from: '2026-11-01',
            to: '2026-11-10',
            problem: null,
        });
        expect(resolveRange({ ...none, from: '2026-11-10', to: '' }, '2026-11-26')).toEqual({
            preset: 'custom',
            from: '2026-11-10',
            to: '',
            problem: 'missing',
        });
    });

    it('groups the Sales chart by day, week or month', () => {
        expect(defaultReportGrouping(1)).toBe('day');
        expect(defaultReportGrouping(31)).toBe('day');
        expect(defaultReportGrouping(32)).toBe('week');
        expect(defaultReportGrouping(120)).toBe('week');
        expect(defaultReportGrouping(121)).toBe('month');
        expect(defaultReportGrouping(366)).toBe('month');
    });
});
