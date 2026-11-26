import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { type ReactNode, useId } from 'react';
import { ApiError, adminApi } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useMessages } from '../../lib/i18n';
import type { Messages } from '../../messages/en';
import { useDigits } from '../form/inputs';
import { Select } from '../ui/input';
import { Alert, Skeleton } from '../ui/misc';
import { percentText } from './report-format';
import type { ReportGrouping, ReportRange } from './report-range';

/** Every report query's key starts with this, so "Update now" can refresh them all at once. */
export const REPORT_QUERY = 'report';

/** The `BdReportInput` for a range (and the chart grouping, for the reports that have one). */
export function reportInput(range: ReportRange, groupBy?: ReportGrouping) {
    return {
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
        includeLegacy: range.includeLegacy,
        ...(groupBy ? { groupBy: groupBy.toUpperCase() } : {}),
    };
}

/**
 * One report from the Admin API. The query takes `$input: BdReportInput!` (and `$by` when given).
 * The figures on screen stay while the next range loads.
 */
export function useReport<T>(
    field: string,
    query: string,
    range: ReportRange,
    options: { groupBy?: ReportGrouping; by?: string } = {},
): UseQueryResult<T> {
    const variables = {
        input: reportInput(range, options.groupBy),
        ...(options.by ? { by: options.by } : {}),
    };
    return useQuery({
        queryKey: [REPORT_QUERY, field, variables],
        queryFn: () => adminApi<Record<string, T>>(query, variables).then(result => result[field] as T),
        placeholderData: keepPreviousData,
    });
}

/** What went wrong, for the merchant: the server's own words for a bad range, else a plain sentence. */
export function reportErrorText(m: Messages, error: unknown): string {
    if (error instanceof ApiError && error.code === 'USER_INPUT_ERROR') return error.message;
    if (error instanceof ApiError && error.code === 'FORBIDDEN') return m.errors.forbidden;
    return m.errors.generic;
}

/** A report's body: placeholders while it first loads, the error if it fails, then the figures. */
export function ReportState<T>({
    query,
    children,
}: {
    query: UseQueryResult<T>;
    children(data: T): ReactNode;
}) {
    const m = useMessages();
    if (query.data === undefined) {
        if (query.error) return <Alert tone="error">{reportErrorText(m, query.error)}</Alert>;
        return (
            <div className="space-y-4" aria-busy="true">
                <div className={TILES}>
                    {[0, 1, 2, 3].map(index => (
                        <Skeleton key={index} className="h-[92px]" />
                    ))}
                </div>
                <Skeleton className="h-56 w-full" />
            </div>
        );
    }
    return (
        <div
            aria-busy={query.isFetching}
            className={cn('space-y-4 transition-opacity', query.isPlaceholderData && 'opacity-60')}
        >
            {children(query.data)}
        </div>
    );
}

/** The row of stat tiles at the top of a report: two a row on phones, four on a wide screen. */
export const TILES = 'grid grid-cols-2 gap-3 lg:grid-cols-4';

/** Two cards side by side on a wide screen, one under the other on a phone. */
export const PAIR = 'grid items-start gap-4 lg:grid-cols-2';

/** A share in the admin's digits ("২৬%"), or "—" when there was nothing to divide by. */
export function usePercent() {
    const digits = useDigits();
    return (rate: number | null | undefined) => digits(percentText(rate));
}

/** A small labelled choice for a card's header: what a chart or list is grouped by. */
export function ReportChoice<T extends string>({
    label,
    value,
    options,
    onChange,
}: {
    label: string;
    value: T;
    options: Array<{ value: T; label: string }>;
    onChange(value: T): void;
}) {
    const id = useId();
    return (
        <div className="flex items-center gap-2">
            <label htmlFor={id} className="text-[13px] text-ink-muted">
                {label}
            </label>
            <div className="w-40">
                <Select id={id} value={value} onChange={event => onChange(event.target.value as T)}>
                    {options.map(option => (
                        <option key={option.value} value={option.value}>
                            {option.label}
                        </option>
                    ))}
                </Select>
            </div>
        </div>
    );
}

/** Said in a card when its list or chart has nothing in the range. */
export function ReportEmpty({ text }: { text: string }) {
    return <p className="py-6 text-center text-sm text-ink-muted">{text}</p>;
}
