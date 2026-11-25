import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FilePen, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useDigits } from '../components/form/inputs';
import { type Column, ListPage } from '../components/list-page';
import { ActionMenu } from '../components/ui/action-menu';
import { Button } from '../components/ui/button';
import { Page } from '../components/ui/layout';
import { EmptyState, PageHeader } from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useConfirm } from '../lib/confirm';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

interface Draft {
    id: string;
    updatedAt: string;
    expiresAt: string;
    itemCount: number;
    subTotal: number;
    prefill: { name: string | null; phone: string | null };
}

const PAGE_SIZE = 25;
const DRAFTS = `
    query Drafts($skip: Int, $take: Int) {
        bdManualDrafts(skip: $skip, take: $take) {
            totalItems
            items { id updatedAt expiresAt itemCount subTotal prefill { name phone } }
        }
    }
`;

/** Draft orders (roadmap phase 26): phone orders saved before they were finished. */
export function DraftOrdersPage() {
    const { messages: m } = useI18n();
    const d = m.coupons.drafts;
    const format = useFormat();
    const digits = useDigits();
    const toast = useToast();
    const confirm = useConfirm();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [page, setPage] = useState(1);
    const query = useQuery({
        queryKey: ['manualDrafts', page],
        queryFn: () =>
            adminApi<{ bdManualDrafts: { totalItems: number; items: Draft[] } }>(DRAFTS, {
                skip: (page - 1) * PAGE_SIZE,
                take: PAGE_SIZE,
            }).then(result => result.bdManualDrafts),
    });
    const remove = async (draft: Draft) => {
        const ok = await confirm({
            title: d.deleteTitle,
            body: d.deleteBody,
            confirmLabel: m.common.delete,
            danger: true,
        });
        if (!ok) return;
        await adminApi('mutation ($id: ID!) { deleteBdManualDraft(id: $id) }', { id: draft.id }).then(
            () => {
                toast.success(d.deleted);
                void queryClient.invalidateQueries({ queryKey: ['manualDrafts'] });
            },
            () => toast.error(m.errors.generic),
        );
    };
    const columns: Column<Draft>[] = [
        {
            key: 'customer',
            header: d.columns.customer,
            cell: row => (
                <Link
                    to={`/orders/phone?draft=${row.id}`}
                    className="font-semibold text-accent underline-offset-2 hover:underline"
                >
                    {row.prefill.name || d.noName}
                    {row.prefill.phone && (
                        <span className="block font-normal text-ink-muted tabular-nums">
                            {format.phone(row.prefill.phone)}
                        </span>
                    )}
                </Link>
            ),
        },
        { key: 'items', header: d.columns.items, cell: row => d.items(digits(row.itemCount)) },
        {
            key: 'total',
            header: d.columns.total,
            className: 'text-right tabular-nums',
            cell: row => format.money(row.subTotal),
        },
        {
            key: 'saved',
            header: d.columns.saved,
            hideOnMobile: true,
            cell: row => format.dateTime(row.updatedAt),
        },
        {
            key: 'expires',
            header: d.columns.expires,
            hideOnMobile: true,
            cell: row => format.date(row.expiresAt),
        },
        {
            key: 'actions',
            header: m.common.more,
            className: 'w-12 text-right',
            cell: row => (
                <ActionMenu
                    items={[
                        { label: d.continue, onSelect: () => void navigate(`/orders/phone?draft=${row.id}`) },
                        { label: d.delete, tone: 'danger', onSelect: () => void remove(row) },
                    ]}
                />
            ),
        },
    ];
    return (
        <Page width="full">
            <PageHeader
                back={{ to: '/orders', label: m.orders.back }}
                title={d.title}
                description={d.description}
                actions={
                    <Button onClick={() => void navigate('/orders/phone')}>
                        <Plus className="size-4" aria-hidden />
                        {m.finder.createOrder}
                    </Button>
                }
            />
            <ListPage
                rows={query.data?.items ?? []}
                rowId={row => row.id}
                columns={columns}
                loading={query.isPending}
                pagination={{
                    page,
                    pageSize: PAGE_SIZE,
                    total: query.data?.totalItems ?? 0,
                    onChange: setPage,
                }}
                empty={
                    <EmptyState
                        icon={<FilePen className="size-6" aria-hidden />}
                        title={d.empty}
                        body={d.emptyBody}
                    />
                }
            />
        </Page>
    );
}
