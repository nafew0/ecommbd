import { dhakaDateKey } from '@ecommbd/shared/time';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ClipboardList } from 'lucide-react';
import { useState } from 'react';
import { Field } from '../components/form/field';
import { type Column, ListPage } from '../components/list-page';
import { Input } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, EmptyState, PageHeader } from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useI18n } from '../lib/i18n';

interface Row {
    administratorId: string;
    name: string;
    confirmed: number;
    cancelled: number;
    callAttempts: number;
    pending: number;
    removed: boolean;
    /** Phase 30: median minutes from a web order being placed to its first Confirmed; null for none. */
    medianConfirmMinutes: number | null;
}

/** The staff report (phase 24): what each person confirmed, cancelled and called in a Dhaka date range. */
export function StaffReportPage() {
    const { messages: m } = useI18n();
    const r = m.staff.report;
    const n = m.common.number;
    const [dateTo, setDateTo] = useState(() => dhakaDateKey(new Date()));
    const [dateFrom, setDateFrom] = useState(() => dhakaDateKey(new Date(Date.now() - 6 * 86_400_000)));
    const days = (Date.parse(dateTo) - Date.parse(dateFrom)) / 86_400_000;
    const valid = Boolean(dateFrom && dateTo) && days >= 0 && days <= 366;
    const query = useQuery({
        queryKey: ['staffReport', dateFrom, dateTo],
        enabled: valid,
        queryFn: () =>
            adminApi<{ bdStaffReport: Row[] }>(
                `query ($dateFrom: String!, $dateTo: String!) {
                    bdStaffReport(dateFrom: $dateFrom, dateTo: $dateTo) {
                        administratorId name confirmed cancelled callAttempts pending removed medianConfirmMinutes
                    }
                }`,
                { dateFrom, dateTo },
            ).then(result => result.bdStaffReport),
        placeholderData: keepPreviousData,
    });
    const number = 'text-right tabular-nums';
    const columns: Column<Row>[] = [
        {
            key: 'name',
            header: r.staff,
            cell: row => (
                <span className="font-medium break-words">
                    {row.name}
                    {row.removed && <span className="font-normal text-ink-muted"> ({r.left})</span>}
                </span>
            ),
        },
        { key: 'confirmed', header: r.confirmed, className: number, cell: row => n(row.confirmed) },
        { key: 'cancelled', header: r.cancelled, className: number, cell: row => n(row.cancelled) },
        { key: 'calls', header: r.calls, className: number, cell: row => n(row.callAttempts) },
        {
            key: 'median',
            header: r.medianConfirm,
            className: number,
            hideOnMobile: true,
            cell: row => (row.medianConfirmMinutes === null ? '—' : r.duration(row.medianConfirmMinutes)),
        },
        {
            key: 'pending',
            header: r.pending,
            className: number,
            hideOnMobile: true,
            cell: row => n(row.pending),
        },
    ];
    return (
        <Page width="full">
            <PageHeader title={r.title} description={r.description} />
            {(!valid || query.isError) && (
                <div className="mb-4">
                    <Alert tone="error">{valid ? m.errors.generic : r.badRange}</Alert>
                </div>
            )}
            <ListPage
                rows={valid ? (query.data ?? []) : []}
                rowId={row => row.administratorId}
                columns={columns}
                loading={query.isLoading}
                filters={
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={r.fromDate}>
                            {control => (
                                <Input
                                    {...control}
                                    type="date"
                                    value={dateFrom}
                                    max={dateTo}
                                    onChange={event => setDateFrom(event.target.value)}
                                />
                            )}
                        </Field>
                        <Field label={r.toDate}>
                            {control => (
                                <Input
                                    {...control}
                                    type="date"
                                    value={dateTo}
                                    min={dateFrom}
                                    onChange={event => setDateTo(event.target.value)}
                                />
                            )}
                        </Field>
                    </div>
                }
                empty={
                    <EmptyState
                        icon={<ClipboardList className="size-6" aria-hidden />}
                        title={r.emptyTitle}
                        body={r.emptyBody}
                    />
                }
            />
            <p className="mt-3 text-[13px] text-ink-muted">{r.medianHint}</p>
        </Page>
    );
}
