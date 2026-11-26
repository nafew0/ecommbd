import { dhakaDateKey } from '@ecommbd/shared/time';
import { useId, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { useI18n } from '../../lib/i18n';
import { Field } from '../form/field';
import { Input, Select } from '../ui/input';
import { Switch } from '../ui/switch';
import {
    daysBetween,
    DEFAULT_PRESET,
    RANGE_PRESETS,
    type RangePreset,
    type ReportRange,
    type ResolvedRange,
    resolveRange,
} from './report-range';

export interface ReportRangeState extends ResolvedRange {
    /** What the reports ask for, or null while the typed dates can't be used (the error says why). */
    range: ReportRange | null;
    includeLegacy: boolean;
    /** A ready-made range, or `custom` to start typing from the dates shown now. */
    choose(preset: RangePreset | 'custom'): void;
    /** Typed dates (`YYYY-MM-DD`, or '' when an input was cleared). */
    setDates(from: string, to: string): void;
    setIncludeLegacy(on: boolean): void;
}

/**
 * The reports' date range, kept in the URL so a link or the back button shows the same figures:
 * `?range=` for a ready-made range (left out for 30 days), or `?from=&to=` for typed dates, and
 * `?legacy=1` to count imported WooCommerce orders. Other parameters (`?tab=`) are kept.
 *
 * `legacyAvailable: false` (the store has no imported orders) turns the WooCommerce switch off
 * whatever the URL says; leave it undefined while that isn't known yet.
 */
export function useReportRange({ legacyAvailable }: { legacyAvailable?: boolean } = {}): ReportRangeState {
    const [params, setParams] = useSearchParams();
    const today = dhakaDateKey(new Date());
    const resolved = resolveRange(
        { range: params.get('range'), from: params.get('from'), to: params.get('to') },
        today,
    );
    const includeLegacy = params.get('legacy') === '1' && legacyAvailable !== false;
    const { from, to, problem } = resolved;
    const range = useMemo<ReportRange | null>(
        () =>
            problem
                ? null
                : {
                      dateFrom: from,
                      dateTo: to,
                      includeLegacy,
                      days: daysBetween(from, to),
                  },
        [from, to, problem, includeLegacy],
    );

    const update = (change: (next: URLSearchParams) => void) =>
        setParams(
            current => {
                const next = new URLSearchParams(current);
                change(next);
                return next;
            },
            { replace: true },
        );

    return {
        ...resolved,
        range,
        includeLegacy,
        choose: preset =>
            update(next => {
                if (preset === 'custom') {
                    // Start from the dates on screen, so the inputs don't jump.
                    next.set('from', from);
                    next.set('to', to);
                    next.delete('range');
                    return;
                }
                next.delete('from');
                next.delete('to');
                if (preset === DEFAULT_PRESET) next.delete('range');
                else next.set('range', preset);
            }),
        setDates: (dateFrom, dateTo) =>
            update(next => {
                next.set('from', dateFrom);
                next.set('to', dateTo);
                next.delete('range');
            }),
        setIncludeLegacy: on =>
            update(next => {
                if (on) next.set('legacy', '1');
                else next.delete('legacy');
            }),
    };
}

interface DateRangeBarProps {
    state: ReportRangeState;
    /** The store has imported WooCommerce orders: shows the switch to count them. */
    legacyAvailable?: boolean;
}

/**
 * The reports' controls: a ready-made period, the From and To dates (Dhaka days, at most 366), and
 * the WooCommerce switch when the store has imported orders. Typing a date switches to custom dates.
 */
export function DateRangeBar({ state, legacyAvailable }: DateRangeBarProps) {
    const { messages: m } = useI18n();
    const r = m.reports.range;
    const errorId = useId();
    const today = dhakaDateKey(new Date());
    const invalid = state.problem ? { 'aria-invalid': true, 'aria-describedby': errorId } : {};
    return (
        <div className="mb-4 space-y-3">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,11rem)_minmax(0,11rem)] sm:items-start">
                <Field label={r.period}>
                    {control => (
                        <Select
                            {...control}
                            value={state.preset}
                            onChange={event => state.choose(event.target.value as RangePreset | 'custom')}
                        >
                            {RANGE_PRESETS.map(preset => (
                                <option key={preset} value={preset}>
                                    {r.presets[preset]}
                                </option>
                            ))}
                            <option value="custom">{r.custom}</option>
                        </Select>
                    )}
                </Field>
                <div className="grid grid-cols-2 gap-3 sm:contents">
                    <Field label={r.from}>
                        {control => (
                            <Input
                                {...control}
                                {...invalid}
                                type="date"
                                value={state.from}
                                max={today}
                                onChange={event => state.setDates(event.target.value, state.to)}
                            />
                        )}
                    </Field>
                    <Field label={r.to}>
                        {control => (
                            <Input
                                {...control}
                                {...invalid}
                                type="date"
                                value={state.to}
                                max={today}
                                onChange={event => state.setDates(state.from, event.target.value)}
                            />
                        )}
                    </Field>
                </div>
            </div>
            {state.problem && (
                <p id={errorId} role="alert" className="text-sm text-danger">
                    {r.problems[state.problem]}
                </p>
            )}
            {legacyAvailable && (
                <Switch
                    checked={state.includeLegacy}
                    onChange={state.setIncludeLegacy}
                    label={r.legacy}
                    description={r.legacyHint}
                />
            )}
        </div>
    );
}
