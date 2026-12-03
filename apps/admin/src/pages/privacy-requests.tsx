import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { type Column, ListPage } from '../components/list-page';
import { Page } from '../components/ui/layout';
import { EmptyState, PageHeader } from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';

const PAGE_SIZE = 25;

const LIST = `
    query PrivacyRequests($skip: Int, $take: Int) {
        bdPrivacyRequests(skip: $skip, take: $take) {
            totalItems
            items { id createdAt customerId kind requestedBy staffName summary }
        }
    }
`;

interface Row {
    id: string;
    createdAt: string;
    customerId: string;
    kind: 'export' | 'delete';
    requestedBy: 'shopper' | 'staff';
    staffName: string | null;
    summary: { orders?: number; addresses?: number } | null;
}

/**
 * Privacy requests (roadmap phase 32): every "download my data" and "delete my account", by the
 * customer or by staff for them. A record without personal data: the customer's number only.
 */
export function PrivacyRequestsPage() {
    const { messages: m } = useI18n();
    const t = m.customerAccounts.requests;
    const format = useFormat();
    const [page, setPage] = useState(1);
    const query = useQuery({
        queryKey: ['privacyRequests', page],
        queryFn: () =>
            adminApi<{ bdPrivacyRequests: { totalItems: number; items: Row[] } }>(LIST, {
                skip: (page - 1) * PAGE_SIZE,
                take: PAGE_SIZE,
            }),
        placeholderData: keepPreviousData,
    });
    const columns: Column<Row>[] = [
        {
            key: 'when',
            header: t.columns.when,
            cell: row => <span className="tabular-nums">{format.dateTime(row.createdAt)}</span>,
        },
        {
            key: 'request',
            header: t.columns.request,
            cell: row => <span className="font-medium">{t.kinds[row.kind] ?? row.kind}</span>,
        },
        {
            key: 'who',
            header: t.columns.who,
            cell: row => (row.requestedBy === 'staff' ? t.byStaff(row.staffName) : t.byShopper),
        },
        {
            key: 'customer',
            header: t.columns.customer,
            cell: row =>
                row.kind === 'delete' ? (
                    <span className="text-ink-muted">{t.customer(row.customerId)}</span>
                ) : (
                    <Link className="underline" to={`/customers/${row.customerId}`}>
                        {t.customer(row.customerId)}
                    </Link>
                ),
        },
        {
            key: 'details',
            header: t.columns.details,
            hideOnMobile: true,
            cell: row => (
                <span className="text-ink-muted">
                    {row.kind === 'delete'
                        ? t.summary(row.summary?.orders ?? 0, row.summary?.addresses ?? 0)
                        : t.ordersOnly(row.summary?.orders ?? 0)}
                </span>
            ),
        },
    ];
    const data = query.data?.bdPrivacyRequests;
    return (
        <Page width="full">
            <PageHeader title={t.title} description={t.description} />
            <ListPage
                rows={data?.items ?? []}
                rowId={row => row.id}
                columns={columns}
                loading={query.isLoading}
                pagination={{ page, pageSize: PAGE_SIZE, total: data?.totalItems ?? 0, onChange: setPage }}
                empty={
                    <EmptyState
                        icon={<ShieldCheck className="size-6" aria-hidden />}
                        title={t.empty}
                        body={t.emptyBody}
                    />
                }
            />
        </Page>
    );
}
