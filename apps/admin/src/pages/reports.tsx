import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, RefreshCw } from 'lucide-react';
import type { ComponentType } from 'react';
import { Link } from 'react-router';
import { CampaignsTab } from '../components/reports/campaigns-tab';
import { CustomersTab } from '../components/reports/customers-tab';
import { DateRangeBar, useReportRange } from '../components/reports/date-range-bar';
import { DeliveryTab } from '../components/reports/delivery-tab';
import { FinanceTab } from '../components/reports/finance-tab';
import { OrdersTab } from '../components/reports/orders-tab';
import { ProductsTab } from '../components/reports/products-tab';
import { csvFileName } from '../components/reports/report-format';
import {
    REPORT_TABS,
    type ReportTab,
    useCampaignsBy,
    useProductsBy,
    useReportGrouping,
    useReportTab,
} from '../components/reports/report-params';
import { REPORT_QUERY, reportErrorText, reportInput } from '../components/reports/report-parts';
import type { ReportTabProps } from '../components/reports/report-range';
import { SalesTab } from '../components/reports/sales-tab';
import { SpeedTab } from '../components/reports/speed-tab';
import { UsageTab } from '../components/reports/usage-tab';
import { Button } from '../components/ui/button';
import { Page } from '../components/ui/layout';
import { Card, CardBody, CardHeader, PageHeader } from '../components/ui/misc';
import { Tabs } from '../components/ui/tabs';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

const TAB_BODIES: Record<ReportTab, ComponentType<ReportTabProps>> = {
    sales: SalesTab,
    products: ProductsTab,
    orders: OrdersTab,
    delivery: DeliveryTab,
    campaigns: CampaignsTab,
    customers: CustomersTab,
    usage: UsageTab,
    speed: SpeedTab,
    finance: FinanceTab,
};

/** The reports whose CSV has one row per day, week or month: exported as grouped on screen. */
const GROUPED: readonly ReportTab[] = ['sales', 'delivery', 'usage'];

interface ReportStatus {
    /** Orders whose summary row is missing or out of date. */
    pending: number;
    lastRefreshAt: string | null;
    /** The store has imported WooCommerce orders (shows the switch). */
    hasLegacyOrders: boolean;
}

const STATUS = 'pending lastRefreshAt hasLegacyOrders';
const STATUS_KEY = ['reportStatus'];

/**
 * Reports (roadmap phase 30): sales, products, orders, delivery, campaigns, customers, SMS usage,
 * site speed and COD money for a range of Dhaka days, from the summary tables the worker refreshes
 * every 5 minutes. Needs ReadReports (the menu and the shell check it; the server checks every
 * query). Finance also needs ReadFinance, and Export CSV needs ExportData.
 */
export function ReportsPage() {
    const { messages: m } = useI18n();
    const r = m.reports;
    const { can } = useAuth();
    const format = useFormat();
    const toast = useToast();
    const queryClient = useQueryClient();

    const status = useQuery({
        queryKey: STATUS_KEY,
        queryFn: () =>
            adminApi<{ bdReportStatus: ReportStatus }>(`{ bdReportStatus { ${STATUS} } }`).then(
                result => result.bdReportStatus,
            ),
        // While orders wait for their summary rows, look again every 30 seconds.
        refetchInterval: query => ((query.state.data?.pending ?? 0) > 0 ? 30_000 : false),
    });
    const tabs = REPORT_TABS.filter(key => key !== 'finance' || can('ReadFinance'));
    const [tab, setTab] = useReportTab(tabs);
    const range = useReportRange({ legacyAvailable: status.data?.hasLegacyOrders });
    const { grouping } = useReportGrouping({ days: range.range?.days ?? 30 });
    const [productsBy] = useProductsBy();
    const [campaignsBy] = useCampaignsBy();

    const refresh = useMutation({
        mutationFn: () =>
            adminApi<{ refreshBdReports: ReportStatus }>(`mutation { refreshBdReports { ${STATUS} } }`).then(
                result => result.refreshBdReports,
            ),
        onSuccess: async result => {
            queryClient.setQueryData(STATUS_KEY, result);
            await queryClient.invalidateQueries({ queryKey: [REPORT_QUERY] });
            if (result.pending > 0) toast.info(r.stillUpdating(result.pending));
            else toast.success(r.updated);
        },
        onError: error => toast.error(reportErrorText(m, error)),
    });

    const exportCsv = async () => {
        if (!range.range) return;
        try {
            const result = await adminApi<{ bdReportCsv: string }>(
                `query ($report: BdReportKind!, $input: BdReportInput!, $productsBy: BdReportProductsBy, $campaignsBy: BdReportCampaignsBy) {
                    bdReportCsv(report: $report, input: $input, productsBy: $productsBy, campaignsBy: $campaignsBy)
                }`,
                {
                    report: tab.toUpperCase(),
                    input: reportInput(range.range, GROUPED.includes(tab) ? grouping : undefined),
                    productsBy,
                    campaignsBy,
                },
            );
            // The byte-order mark makes Excel read Bangla as UTF-8.
            const blob = new Blob(['\uFEFF', result.bdReportCsv.replace(/^\uFEFF/, '')], {
                type: 'text/csv;charset=utf-8',
            });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = csvFileName(tab, range.range.dateFrom, range.range.dateTo);
            link.click();
            URL.revokeObjectURL(url);
            toast.success(r.exported);
        } catch (error) {
            toast.error(reportErrorText(m, error));
        }
    };

    const pending = status.data?.pending ?? 0;
    const statusLine =
        pending > 0
            ? r.status.updating(pending)
            : [
                  r.status.fresh,
                  status.data?.lastRefreshAt &&
                      r.status.lastUpdated(format.dateTime(status.data.lastRefreshAt)),
              ]
                  .filter(Boolean)
                  .join(' ');
    const Body = TAB_BODIES[tab];
    const links = [
        can('ReadStaffReport') && {
            to: '/orders/staff-report',
            title: r.more.staffReport,
            hint: r.more.staffReportHint,
        },
        can('ManageAccounts') && {
            to: '/accounts/profit',
            title: r.more.profitAndLoss,
            hint: r.more.profitAndLossHint,
        },
    ].filter(link => link !== false);

    return (
        <Page width="full">
            <PageHeader
                title={r.title}
                description={statusLine}
                menu={
                    can('ExportData')
                        ? [{ label: r.exportCsv, onSelect: () => void exportCsv(), disabled: !range.range }]
                        : undefined
                }
                actions={
                    <Button variant="secondary" loading={refresh.isPending} onClick={() => refresh.mutate()}>
                        {!refresh.isPending && <RefreshCw className="size-4" aria-hidden />}
                        {r.updateNow}
                    </Button>
                }
            />
            <DateRangeBar state={range} legacyAvailable={status.data?.hasLegacyOrders} />
            <Tabs
                label={r.tabsLabel}
                active={tab}
                onChange={key => setTab(key as ReportTab)}
                items={tabs.map(key => ({ key, label: r.tabs[key] }))}
            />
            <div role="tabpanel" aria-label={r.tabs[tab]} className="mt-4 space-y-4">
                {range.range && <Body range={range.range} />}
            </div>
            {links.length > 0 && (
                <Card className="mt-6">
                    <CardHeader title={r.more.title} />
                    <CardBody>
                        <ul className="-my-1 divide-y divide-line text-sm">
                            {links.map(link => (
                                <li key={link.to}>
                                    <Link
                                        to={link.to}
                                        className="group flex min-h-11 items-center gap-3 rounded-md py-2 hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
                                    >
                                        <span className="min-w-0 flex-1">
                                            <span className="block font-medium">{link.title}</span>
                                            <span className="block text-[13px] text-ink-muted">
                                                {link.hint}
                                            </span>
                                        </span>
                                        <ArrowRight
                                            className="size-4 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                                            aria-hidden
                                        />
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    </CardBody>
                </Card>
            )}
        </Page>
    );
}
