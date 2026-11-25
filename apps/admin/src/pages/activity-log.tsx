import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import { useState } from 'react';
import { Field } from '../components/form/field';
import { type Column, ListPage } from '../components/list-page';
import { Input, Select } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { EmptyState, PageHeader } from '../components/ui/misc';
import { adminApi, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

const PAGE_SIZE = 25;

interface Entry {
    id: string;
    at: string;
    administratorId: string | null;
    actorName: string;
    action: string;
    entityType: string;
    entityId: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    ip: string;
    device: string;
}

const LOG = `
    query ($filter: BdActivityFilter, $skip: Int, $take: Int) {
        bdActivityLog(filter: $filter, skip: $skip, take: $take) {
            totalItems
            items { id at administratorId actorName action entityType entityId before after ip device }
        }
    }
`;

/** A value from "before" or "after", short enough for one line. */
function show(value: unknown): string {
    if (value === null || value === undefined) return '—';
    if (typeof value === 'string') return value;
    if (Array.isArray(value) && value.every(item => typeof item !== 'object')) return value.join(', ');
    return JSON.stringify(value);
}

/**
 * The activity log (phase 24): who did what, when and from where, newest first. Reading only:
 * there is nothing to edit or delete here, by design. Dates are Dhaka days.
 */
export function ActivityLogPage() {
    const { messages: m } = useI18n();
    const a = m.staff.activity;
    const format = useFormat();
    const toast = useToast();
    const { can } = useAuth();
    const [page, setPage] = useState(1);
    const [administratorId, setAdministratorId] = useState('');
    const [area, setArea] = useState('');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const filter = {
        administratorId: administratorId || null,
        action: area || null,
        dateFrom: dateFrom || null,
        dateTo: dateTo || null,
    };
    const query = useQuery({
        queryKey: ['activityLog', filter, page],
        queryFn: () =>
            adminApi<{ bdActivityLog: { totalItems: number; items: Entry[] } }>(LOG, {
                filter,
                skip: (page - 1) * PAGE_SIZE,
                take: PAGE_SIZE,
            }).then(result => result.bdActivityLog),
        placeholderData: keepPreviousData,
    });
    // The areas come from the kinds of action the server records: "order.status" is in "order".
    const areas = useQuery({
        queryKey: ['activityActions'],
        staleTime: Infinity,
        queryFn: () =>
            adminApi<{ bdActivityActions: string[] }>(`{ bdActivityActions }`).then(result => [
                ...new Set(result.bdActivityActions.map(action => action.split('.')[0]!)),
            ]),
    });
    // The staff filter: everyone, for whoever manages staff; otherwise the names seen in the log so far.
    const staff = useQuery({
        queryKey: ['activityStaff'],
        enabled: can('ManageStaff'),
        queryFn: () =>
            adminApi<{ bdStaff: Array<{ administratorId: string; name: string }> }>(
                `{ bdStaff { administratorId name } }`,
            ).then(result => result.bdStaff),
    });
    const [seen, setSeen] = useState<Record<string, string>>({});
    const rows = query.data?.items ?? [];
    const fresh = rows.filter(row => row.administratorId && !seen[row.administratorId]);
    if (fresh.length > 0) {
        setSeen({ ...seen, ...Object.fromEntries(fresh.map(row => [row.administratorId!, row.actorName])) });
    }
    const people = staff.data ?? Object.entries(seen).map(([id, name]) => ({ administratorId: id, name }));

    const change = (set: (value: string) => void) => (value: string) => {
        set(value);
        setPage(1);
    };
    const exportCsv = async () => {
        try {
            const result = await adminApi<{ bdActivityLogCsv: string }>(
                `query ($filter: BdActivityFilter) { bdActivityLogCsv(filter: $filter) }`,
                { filter },
            );
            // The byte-order mark makes Excel read Bangla as UTF-8.
            const blob = new Blob(['\uFEFF', result.bdActivityLogCsv.replace(/^\uFEFF/, '')], {
                type: 'text/csv;charset=utf-8',
            });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'activity-log.csv';
            link.click();
            URL.revokeObjectURL(url);
            toast.success(a.exported);
        } catch (error) {
            toast.error(
                error instanceof ApiError && error.code === 'FORBIDDEN'
                    ? m.errors.forbidden
                    : m.errors.generic,
            );
        }
    };
    const verify = async () => {
        try {
            const { bdVerifyActivityLog: result } = await adminApi<{
                bdVerifyActivityLog: { ok: boolean; checked: number; brokenAtId: string | null };
            }>(`{ bdVerifyActivityLog { ok checked brokenAtId } }`);
            if (result.ok) toast.success(a.verifyOk(result.checked));
            else toast.error(a.verifyBroken(result.brokenAtId ?? ''));
        } catch {
            toast.error(m.errors.generic);
        }
    };

    const columns: Column<Entry>[] = [
        { key: 'at', header: a.when, cell: row => format.dateTime(row.at) },
        { key: 'who', header: a.who, cell: row => row.actorName || a.system },
        {
            key: 'what',
            header: a.what,
            className: 'min-w-44',
            cell: row => (
                <div className="min-w-0">
                    <p className="font-medium">{a.actions[row.action] ?? row.action}</p>
                    <Details entry={row} />
                </div>
            ),
        },
        {
            key: 'about',
            header: a.about,
            hideOnMobile: true,
            cell: row =>
                row.entityType
                    ? `${a.entities[row.entityType] ?? row.entityType} ${row.entityId}`.trim()
                    : '',
        },
        {
            key: 'from',
            header: a.from,
            hideOnMobile: true,
            cell: row => (
                <span className="text-[13px] text-ink-muted">
                    {row.ip}
                    {row.device && (
                        <>
                            <br />
                            {row.device}
                        </>
                    )}
                </span>
            ),
        },
    ];
    return (
        <Page width="full">
            <PageHeader
                title={a.title}
                description={a.description}
                menu={[
                    ...(can('ExportData') ? [{ label: a.export, onSelect: () => void exportCsv() }] : []),
                    { label: a.verify, onSelect: () => void verify() },
                ]}
            />
            <ListPage
                rows={rows}
                rowId={row => row.id}
                columns={columns}
                loading={query.isLoading}
                pagination={{
                    page,
                    pageSize: PAGE_SIZE,
                    total: query.data?.totalItems ?? 0,
                    onChange: setPage,
                }}
                filters={
                    <div className="flex flex-wrap gap-2">
                        <Select
                            className="sm:w-auto"
                            aria-label={a.staffFilter}
                            value={administratorId}
                            onChange={event => change(setAdministratorId)(event.target.value)}
                        >
                            <option value="">{a.allStaff}</option>
                            {people.map(person => (
                                <option key={person.administratorId} value={person.administratorId}>
                                    {person.name}
                                </option>
                            ))}
                        </Select>
                        <Select
                            className="sm:w-auto"
                            aria-label={a.areaFilter}
                            value={area}
                            onChange={event => change(setArea)(event.target.value)}
                        >
                            <option value="">{a.allAreas}</option>
                            {(areas.data ?? []).map(key => (
                                <option key={key} value={key}>
                                    {a.areas[key] ?? key}
                                </option>
                            ))}
                        </Select>
                    </div>
                }
                moreFilters={{
                    content: (
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Field label={a.fromDate}>
                                {control => (
                                    <Input
                                        {...control}
                                        type="date"
                                        value={dateFrom}
                                        onChange={event => change(setDateFrom)(event.target.value)}
                                    />
                                )}
                            </Field>
                            <Field label={a.toDate}>
                                {control => (
                                    <Input
                                        {...control}
                                        type="date"
                                        value={dateTo}
                                        onChange={event => change(setDateTo)(event.target.value)}
                                    />
                                )}
                            </Field>
                        </div>
                    ),
                    active: Number(Boolean(dateFrom)) + Number(Boolean(dateTo)),
                }}
                empty={
                    <EmptyState
                        icon={<ScrollText className="size-6" aria-hidden />}
                        title={a.emptyTitle}
                        body={a.emptyBody}
                    />
                }
            />
        </Page>
    );
}

/** Before and after, side by side per field, behind a native "Show" row (as in the other logs). */
function Details({ entry }: { entry: Entry }) {
    const { messages: m } = useI18n();
    const a = m.staff.activity;
    const keys = [...new Set([...Object.keys(entry.before ?? {}), ...Object.keys(entry.after ?? {})])];
    if (keys.length === 0) return null;
    return (
        <details className="text-[13px] text-ink-muted">
            <summary className="cursor-pointer rounded-sm py-1 text-accent focus-visible:outline-2 focus-visible:outline-accent">
                {a.details}
            </summary>
            <dl className="mt-1 space-y-1 break-all">
                {keys.map(key => (
                    <div key={key}>
                        <dt className="inline font-medium text-ink">{key}: </dt>
                        <dd className="inline">
                            {entry.before && key in entry.before && (
                                <>
                                    <span className="sr-only">{a.before} </span>
                                    {show(entry.before[key])}
                                    {' → '}
                                </>
                            )}
                            <span className="sr-only">{a.after} </span>
                            {entry.after && key in entry.after ? show(entry.after[key]) : '—'}
                        </dd>
                    </div>
                ))}
            </dl>
        </details>
    );
}
