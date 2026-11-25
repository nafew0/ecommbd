import { useQuery } from '@tanstack/react-query';
import { Settings } from 'lucide-react';
import { Link } from 'react-router';
import { Dashboard } from '../components/dashboard';
import { Page } from '../components/ui/layout';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '../components/ui/misc';
import { StatTile } from '../components/ui/stat';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';

const STATS = `
    query HomeStats {
        bdOrderStats { dayStart todayOrders todayOrderValue waitingConfirmation confirmedNotPacked }
    }
`;

interface Stats {
    dayStart: string;
    todayOrders: number;
    /** Null without the ReadSalesFigures permission. */
    todayOrderValue: number | null;
    waitingConfirmation: number;
    confirmedNotPacked: number;
}

export function HomePage() {
    const { messages: m } = useI18n();
    const { user, can } = useAuth();
    return (
        <Page width="full">
            <PageHeader title={m.home.greeting(user?.name ?? '')} description={m.home.intro} />
            {can('ReadSettings') && <StoreStatusNotice />}
            {can('ReadOrder') && <OrderWidgets />}
            {can('ReadOrder') && <CourierWidgets />}
            {(can('ReadProduct') || can('ReadCatalog')) && <LowStockWidget />}
            {can('ReadOrder') && <Dashboard />}
            {can('ReadSettings') && (
                <Card className="max-w-xl">
                    <CardHeader title={m.home.setupTitle} />
                    <CardBody>
                        <p className="text-sm text-ink-muted">{m.home.setupBody}</p>
                        <Link
                            to="/settings/store"
                            className="inline-flex min-h-10 items-center gap-2 rounded-md border border-line-strong bg-surface px-4 text-sm font-semibold hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-accent"
                        >
                            <Settings className="size-4" aria-hidden />
                            {m.home.openSettings}
                        </Link>
                    </CardBody>
                </Card>
            )}
        </Page>
    );
}

/**
 * Store controls (roadmap phase 27): a warning while the store is closed for maintenance or hidden
 * from search engines, so nobody forgets to switch it back. Nothing at all otherwise.
 */
function StoreStatusNotice() {
    const { messages: m } = useI18n();
    const t = m.storeControls.home;
    const query = useQuery({
        queryKey: ['storeStatus', 'home'],
        queryFn: () =>
            adminApi<{
                bdStoreStatus: { settings: { maintenance: { enabled: boolean }; hideFromSearch: boolean } };
            }>('{ bdStoreStatus { settings } }').then(result => result.bdStoreStatus.settings),
        refetchInterval: 5 * 60_000,
    });
    const status = query.data;
    if (!status || (!status.maintenance.enabled && !status.hideFromSearch)) return null;
    return (
        <div className="mb-6 max-w-3xl" data-testid="store-status-notice">
            <Alert tone="warning">
                {status.maintenance.enabled && <p className="font-semibold">{t.closed}</p>}
                {status.hideFromSearch && <p className="font-semibold">{t.hidden}</p>}
                <Link to="/store/status" className="mt-1 inline-block font-semibold underline">
                    {t.manage}
                </Link>
            </Alert>
        </div>
    );
}

/** Today's numbers (the Dhaka day) and the work waiting (roadmap phase 04). Sales need ReadSalesFigures. */
function OrderWidgets() {
    const { messages: m } = useI18n();
    const format = useFormat();
    const query = useQuery({
        queryKey: ['orders', 'stats'],
        queryFn: () => adminApi<{ bdOrderStats: Stats }>(STATS).then(result => result.bdOrderStats),
        refetchInterval: 60_000,
    });
    const stats = query.data;
    const n = m.common.number;
    return (
        <section className="mb-6" aria-label={m.nav.orders}>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatTile label={m.home.todayOrders} loading={!stats} value={stats && n(stats.todayOrders)} />
                {stats?.todayOrderValue !== null && (
                    <StatTile
                        label={m.home.todayOrderValue}
                        hint={m.home.orderValueHint}
                        loading={!stats}
                        value={stats && format.money(stats.todayOrderValue ?? 0)}
                    />
                )}
                <StatTile
                    label={m.home.waiting}
                    loading={!stats}
                    to="/orders/confirm"
                    tone={stats?.waitingConfirmation ? 'attention' : 'plain'}
                    value={stats && n(stats.waitingConfirmation)}
                />
                <StatTile
                    label={m.home.confirmedNotPacked}
                    loading={!stats}
                    to="/orders?status=confirmed"
                    tone={stats?.confirmedNotPacked ? 'attention' : 'plain'}
                    value={stats && n(stats.confirmedNotPacked)}
                />
            </div>
            {stats && (
                <p className="mt-2 text-[13px] text-ink-muted">
                    {m.home.dhakaDay(format.date(stats.dayStart))}
                </p>
            )}
        </section>
    );
}

const COURIER_COUNTS = `{ bdCourierCounts { inTransit deliveredToday returnedThisWeek } }`;

/** Parcels with couriers (roadmap phase 19): in transit, delivered today (Dhaka), returned this week. */
function CourierWidgets() {
    const { messages: m } = useI18n();
    const h = m.couriers.home;
    const query = useQuery({
        queryKey: ['courierCounts'],
        queryFn: () =>
            adminApi<{
                bdCourierCounts: { inTransit: number; deliveredToday: number; returnedThisWeek: number };
            }>(COURIER_COUNTS).then(result => result.bdCourierCounts),
        refetchInterval: 60_000,
    });
    const counts = query.data;
    // Nothing to show until the store books with couriers.
    if (counts && counts.inTransit + counts.deliveredToday + counts.returnedThisWeek === 0) return null;
    const n = m.common.number;
    return (
        <section className="mb-6" aria-label={m.couriers.order.title}>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatTile
                    label={h.inTransit}
                    loading={!counts}
                    to="/orders?status=shipped"
                    value={counts && n(counts.inTransit)}
                />
                <StatTile
                    label={h.deliveredToday}
                    loading={!counts}
                    value={counts && n(counts.deliveredToday)}
                />
                <StatTile
                    label={h.returnedThisWeek}
                    loading={!counts}
                    value={counts && n(counts.returnedThisWeek)}
                />
            </div>
        </section>
    );
}

const LOW_STOCK = `{ bdLowStock(take: 5) { total items { variantId productId name sku available } } }`;

/** Low stock (roadmap phase 26): how many products are low, and the lowest five. Needs ReadProduct. */
function LowStockWidget() {
    const { messages: m } = useI18n();
    const a = m.merchandising.stockAlerts;
    const query = useQuery({
        queryKey: ['lowStock'],
        queryFn: () =>
            adminApi<{
                bdLowStock: {
                    total: number;
                    items: Array<{
                        variantId: string;
                        productId: string;
                        name: string;
                        sku: string;
                        available: number;
                    }>;
                };
            }>(LOW_STOCK).then(result => result.bdLowStock),
        refetchInterval: 5 * 60_000,
    });
    const low = query.data;
    // Nothing low: no card at all, like the courier tiles before a store books a courier.
    if (!low || low.total === 0) return null;
    return (
        <Card className="mb-6 max-w-xl" data-testid="low-stock-widget">
            <CardHeader title={a.widgetTitle} description={a.widgetCount(low.total)} />
            <CardBody>
                <ul className="divide-y divide-line">
                    {low.items.map(item => (
                        <li
                            key={item.variantId}
                            className="flex items-center justify-between gap-3 py-2 text-sm"
                        >
                            <Link
                                to={`/products/${item.productId}`}
                                className="min-w-0 truncate font-medium text-accent hover:underline"
                            >
                                {item.name}
                            </Link>
                            <span
                                className={
                                    item.available <= 0
                                        ? 'shrink-0 font-semibold text-danger'
                                        : 'shrink-0 text-ink-muted'
                                }
                            >
                                {a.left(m.common.number(item.available))}
                            </span>
                        </li>
                    ))}
                </ul>
                <Link to="/products/stock" className="text-sm font-semibold text-accent hover:underline">
                    {a.seeAll}
                </Link>
            </CardBody>
        </Card>
    );
}
