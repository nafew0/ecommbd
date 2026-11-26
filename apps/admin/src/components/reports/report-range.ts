import { defaultGrouping, type ReportGrouping } from '@ecommbd/shared/reports';

/**
 * The date range of the reports screen (phase 30), as plain functions so they can be tested
 * without a browser. Days are Dhaka calendar days written `YYYY-MM-DD`; the server counts the same
 * way (both ends included).
 */

/** The ready-made ranges, in the order the merchant sees them. */
export const RANGE_PRESETS = ['7d', '30d', 'thisMonth', 'lastMonth', '90d'] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
export const DEFAULT_PRESET: RangePreset = '30d';

/** The longest range a report accepts, both ends counted (the server's limit too). */
export const MAX_RANGE_DAYS = 366;

/** What the reports ask the server for. */
export interface ReportRange {
    /** First Dhaka day, `YYYY-MM-DD`. */
    dateFrom: string;
    /** Last Dhaka day, `YYYY-MM-DD` (included). */
    dateTo: string;
    /** Count imported WooCommerce orders too. */
    includeLegacy: boolean;
    /** Days in the range, both ends counted. */
    days: number;
}

/** Why a custom range can't be used: a date is missing, the dates are the wrong way round, or it is too long. */
export type RangeProblem = 'missing' | 'order' | 'tooLong';

const DAY_MS = 86_400_000;

/** True for a real calendar day written `YYYY-MM-DD`. */
export function isDayKey(value: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A day key moved by whole days. */
export function shiftDay(key: string, days: number): string {
    return new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Days from `from` to `to`, both counted (1 for a single day; 0 or less when the order is wrong). */
export function daysBetween(from: string, to: string): number {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
}

/** The days a ready-made range covers, ending today (Dhaka) except "last month". */
export function presetDates(preset: RangePreset, today: string): { dateFrom: string; dateTo: string } {
    const firstOfMonth = `${today.slice(0, 8)}01`;
    switch (preset) {
        case '7d':
            return { dateFrom: shiftDay(today, -6), dateTo: today };
        case '30d':
            return { dateFrom: shiftDay(today, -29), dateTo: today };
        case '90d':
            return { dateFrom: shiftDay(today, -89), dateTo: today };
        case 'thisMonth':
            return { dateFrom: firstOfMonth, dateTo: today };
        case 'lastMonth': {
            const lastDay = shiftDay(firstOfMonth, -1);
            return { dateFrom: `${lastDay.slice(0, 8)}01`, dateTo: lastDay };
        }
    }
}

/** What's wrong with a custom range, or null when it can be used. */
export function rangeProblem(from: string, to: string): RangeProblem | null {
    if (!isDayKey(from) || !isDayKey(to)) return 'missing';
    const days = daysBetween(from, to);
    if (days < 1) return 'order';
    if (days > MAX_RANGE_DAYS) return 'tooLong';
    return null;
}

/** What every report tab gets from the page. */
export interface ReportTabProps {
    range: ReportRange;
}

export type { ReportGrouping };

/**
 * How the charts group days until the merchant chooses: by day up to 31 days, by week (Saturday to
 * Friday) up to 120, by month beyond. The server's own default, from the same shared function.
 */
export const defaultReportGrouping: (days: number) => ReportGrouping = defaultGrouping;

/** The URL's `?range=&from=&to=` read into a preset or custom dates. */
export interface RangeParams {
    range: string | null;
    from: string | null;
    to: string | null;
}

export interface ResolvedRange {
    /** The ready-made range in use, or `custom` when the dates were typed. */
    preset: RangePreset | 'custom';
    /** What the From and To inputs show (as typed for a custom range, even when unusable). */
    from: string;
    to: string;
    problem: RangeProblem | null;
}

/**
 * Reads the range from the URL. Custom dates (`from` and `to`) win over a preset (`range`); an
 * unknown preset falls back to the default. A custom range with a problem keeps the typed dates,
 * so the inputs show what the merchant typed and the error says what to fix.
 */
export function resolveRange(params: RangeParams, today: string): ResolvedRange {
    if (params.from !== null || params.to !== null) {
        const from = params.from ?? '';
        const to = params.to ?? '';
        return { preset: 'custom', from, to, problem: rangeProblem(from, to) };
    }
    const preset = (RANGE_PRESETS as readonly string[]).includes(params.range ?? '')
        ? (params.range as RangePreset)
        : DEFAULT_PRESET;
    const { dateFrom, dateTo } = presetDates(preset, today);
    return { preset, from: dateFrom, to: dateTo, problem: null };
}
