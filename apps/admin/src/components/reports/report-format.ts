import type { ReportGrouping } from './report-range';

/**
 * How report figures are written, as plain functions (tested without a browser). They return
 * ASCII digits: the screen turns them into Bangla digits in the Bangla admin.
 */

/** A fraction as a share: 0.256 → "26%", 0.034 → "3.4%"; "—" when there was nothing to divide by. */
export function percentText(rate: number | null | undefined): string {
    if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—';
    const percent = rate * 100;
    const shown = percent > 0 && percent < 10 ? Math.round(percent * 10) / 10 : Math.round(percent);
    return `${shown}%`;
}

const dayMonth = (key: string) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;

/** A bar's label: "26/11" for a day, "22/11–28/11" for a week, "11/2026" for a month. */
export function periodLabel(point: { from: string; to: string }, grouping: ReportGrouping): string {
    if (grouping === 'month') return `${point.from.slice(5, 7)}/${point.from.slice(0, 4)}`;
    if (grouping === 'week' && point.from !== point.to)
        return `${dayMonth(point.from)}–${dayMonth(point.to)}`;
    return dayMonth(point.from);
}

/** Groupings a chart offers for a range: by day only up to 93 days (more bars don't fit a phone). */
export function groupingsFor(days: number): ReportGrouping[] {
    return days <= 93 ? ['day', 'week', 'month'] : ['week', 'month'];
}

export type VitalName = 'LCP' | 'INP' | 'CLS';
export const VITAL_NAMES: readonly VitalName[] = ['LCP', 'INP', 'CLS'];

/** A speed figure and its unit: LCP in seconds (one decimal), INP in milliseconds, CLS bare. */
export function vitalText(name: string, p75: number): { value: string; unit: 'seconds' | 'ms' | null } {
    if (name === 'LCP') return { value: (p75 / 1000).toFixed(1), unit: 'seconds' };
    if (name === 'INP') return { value: String(Math.round(p75)), unit: 'ms' };
    return { value: p75.toFixed(2), unit: null };
}

/**
 * One figure per metric over every kind of page: each page type's p75 weighted by its number of
 * visits, the way the server combines days.
 */
export function overallVitals(
    pages: ReadonlyArray<{ name: string; samples: number; p75: number }>,
): Map<string, { samples: number; p75: number }> {
    const result = new Map<string, { samples: number; weighted: number }>();
    for (const page of pages) {
        const sum = result.get(page.name) ?? { samples: 0, weighted: 0 };
        sum.samples += page.samples;
        sum.weighted += page.p75 * page.samples;
        result.set(page.name, sum);
    }
    return new Map(
        [...result].map(([name, sum]) => [
            name,
            { samples: sum.samples, p75: sum.samples > 0 ? sum.weighted / sum.samples : 0 },
        ]),
    );
}

/** The CSV file's name: `report-sales-2026-10-27-2026-11-25.csv`. */
export function csvFileName(tab: string, dateFrom: string, dateTo: string): string {
    return `report-${tab}-${dateFrom}-${dateTo}.csv`;
}
