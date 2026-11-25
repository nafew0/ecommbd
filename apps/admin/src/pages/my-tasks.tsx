import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks, Phone } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { type Column, ListPage } from '../components/list-page';
import { Button } from '../components/ui/button';
import { Page } from '../components/ui/layout';
import { Alert, EmptyState, PageHeader } from '../components/ui/misc';
import { Tabs } from '../components/ui/tabs';
import { adminApi } from '../lib/api';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { ORDER_FIELDS, type OrderRow, useAgo } from '../lib/orders';
import { useToast } from '../lib/toast';

const PAGE_SIZE = 25;

const TASKS = `
    query MyTasks($skip: Int, $take: Int) {
        bdMyTasks(skip: $skip, take: $take) {
            pickLimit
            canUnpick
            picked { totalItems items { ...BdOrderRow } }
            unpicked { totalItems items { ...BdOrderRow } }
        }
    }
    ${ORDER_FIELDS}
`;

interface Tasks {
    pickLimit: number;
    canUnpick: boolean;
    picked: { totalItems: number; items: OrderRow[] };
    unpicked: { totalItems: number; items: OrderRow[] };
}

interface ActionResult {
    __typename: string;
    message?: string;
}

/**
 * "My tasks" for call staff (phase 24): the new orders I picked to call, and the new orders nobody
 * has picked yet. A picked order is mine until it is confirmed or cancelled; the store sets how
 * many one person may hold, and whether staff may put one back.
 */
export function MyTasksPage() {
    const { messages: m } = useI18n();
    const t = m.staff.tasks;
    const format = useFormat();
    const ago = useAgo();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [params, setParams] = useSearchParams();
    const tab = params.get('tab') === 'free' ? 'free' : 'mine';
    const [page, setPage] = useState(1);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const query = useQuery({
        queryKey: ['orders', 'tasks', page],
        queryFn: () =>
            adminApi<{ bdMyTasks: Tasks }>(TASKS, { skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }).then(
                result => result.bdMyTasks,
            ),
        placeholderData: keepPreviousData,
        // Other staff pick orders too: the list of free ones keeps itself fresh.
        refetchInterval: 20_000,
    });
    const tasks = query.data;
    const done = () => {
        setSelected(new Set());
        setBusy(false);
        void queryClient.invalidateQueries({ queryKey: ['orders'] });
    };
    const pick = async (ids: string[]) => {
        setBusy(true);
        try {
            const { pickBdOrders } = await adminApi<{ pickBdOrders: ActionResult[] }>(
                `mutation ($ids: [ID!]!) {
                    pickBdOrders(orderIds: $ids) { __typename ... on BdOrderActionError { message } }
                }`,
                { ids },
            );
            const picked = pickBdOrders.filter(result => result.__typename === 'Order').length;
            if (picked) toast.success(t.picked(picked));
            // The same refusal for several orders (the pick limit) is said once.
            [...new Set(pickBdOrders.flatMap(result => result.message ?? []))].forEach(message =>
                toast.error(message),
            );
        } catch {
            toast.error(m.errors.generic);
        }
        done();
    };
    const unpick = async (id: string) => {
        setBusy(true);
        try {
            const { unpickBdOrder } = await adminApi<{ unpickBdOrder: ActionResult }>(
                `mutation ($id: ID!) {
                    unpickBdOrder(orderId: $id) { __typename ... on BdOrderActionError { message } }
                }`,
                { id },
            );
            if (unpickBdOrder.message) toast.error(unpickBdOrder.message);
            else toast.success(t.unpicked);
        } catch {
            toast.error(m.errors.generic);
        }
        done();
    };

    const number = (order: OrderRow) => order.customFields.orderNumber ?? order.code;
    const base: Column<OrderRow>[] = [
        {
            key: 'order',
            header: t.order,
            cell: order => (
                <div className="min-w-0">
                    <Link to={`/orders/${order.id}`} className="font-semibold text-accent hover:underline">
                        {m.orders.number(number(order))}
                    </Link>
                    <p className="text-[13px] text-ink-muted">{ago(order.orderPlacedAt)}</p>
                </div>
            ),
        },
        {
            key: 'customer',
            header: t.customer,
            cell: order => {
                const phone = order.shippingAddress?.phoneNumber ?? order.customer?.customFields.phone;
                return (
                    <div className="min-w-0">
                        <p className="break-words">{order.shippingAddress?.fullName}</p>
                        {phone && (
                            <a
                                href={`tel:${phone}`}
                                className="inline-flex items-center gap-1 text-[13px] text-accent tabular-nums hover:underline"
                            >
                                <Phone className="size-3.5" aria-hidden />
                                {format.phone(phone)}
                            </a>
                        )}
                    </div>
                );
            },
        },
        {
            key: 'total',
            header: t.total,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: order => format.money(order.totalWithTax),
        },
    ];
    const mineColumns: Column<OrderRow>[] = [
        ...base,
        {
            key: 'actions',
            header: '',
            className: 'text-right',
            cell: order =>
                tasks?.canUnpick ? (
                    <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => void unpick(order.id)}
                    >
                        {t.unpick}
                    </Button>
                ) : null,
        },
    ];
    const freeColumns: Column<OrderRow>[] = [
        ...base,
        {
            key: 'actions',
            header: '',
            className: 'text-right',
            cell: order => (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void pick([order.id])}>
                    {t.pick}
                </Button>
            ),
        },
    ];
    const empty = (title: string, body: string) => (
        <EmptyState icon={<ListChecks className="size-6" aria-hidden />} title={title} body={body} />
    );
    return (
        <Page width="full">
            <PageHeader
                title={t.title}
                description={t.description}
                badges={
                    tasks && (
                        <span className="text-sm text-ink-muted" data-testid="pick-limit">
                            {t.holding(tasks.picked.totalItems, tasks.pickLimit)}
                        </span>
                    )
                }
                actions={
                    <>
                        <Link
                            to="/orders/confirm"
                            className="inline-flex min-h-11 items-center rounded-md border border-line-strong bg-surface px-4 text-sm font-medium hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-10"
                        >
                            {t.toQueue}
                        </Link>
                        {tab === 'free' && selected.size > 0 && (
                            <Button loading={busy} onClick={() => void pick([...selected])}>
                                {t.pickSelected(selected.size)}
                            </Button>
                        )}
                    </>
                }
            />
            {query.isError && (
                <div className="mb-4">
                    <Alert tone="error">{m.errors.generic}</Alert>
                </div>
            )}
            <Tabs
                className="mb-4"
                label={t.title}
                active={tab}
                onChange={key => {
                    setSelected(new Set());
                    setParams(key === 'mine' ? {} : { tab: key }, { replace: true });
                }}
                items={[
                    { key: 'mine', label: t.tabs.mine, count: tasks?.picked.totalItems },
                    { key: 'free', label: t.tabs.free, count: tasks?.unpicked.totalItems },
                ]}
            />
            {tab === 'mine' ? (
                <ListPage
                    rows={tasks?.picked.items ?? []}
                    rowId={order => order.id}
                    columns={mineColumns}
                    loading={query.isLoading}
                    empty={empty(t.mineEmptyTitle, t.mineEmptyBody)}
                />
            ) : (
                <ListPage
                    rows={tasks?.unpicked.items ?? []}
                    rowId={order => order.id}
                    columns={freeColumns}
                    loading={query.isLoading}
                    selection={{ selected, onChange: setSelected }}
                    pagination={{
                        page,
                        pageSize: PAGE_SIZE,
                        total: tasks?.unpicked.totalItems ?? 0,
                        onChange: setPage,
                    }}
                    empty={empty(t.freeEmptyTitle, t.freeEmptyBody)}
                />
            )}
        </Page>
    );
}
