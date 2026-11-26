import { BD_ORDER_STATUSES, type BdOrderStatus } from '@ecommbd/shared/order-status';
import { CUSTOMER_TAGS } from '@ecommbd/shared/promotions';
import { PRINT_DOCUMENTS, type PrintDocument } from '@ecommbd/shared/print-settings';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Eye, Plus, Printer, ShoppingBag, Truck } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { usePlaces } from '../components/address/district-thana-picker';
import { BulkBookingProgress, type BulkRun, bulkStart } from '../components/couriers/bulk-booking';
import { DistrictName } from '../components/address/place-name';
import { type Column, ListPage, type ListTab } from '../components/list-page';
import { RiskBadge } from '../components/orders/risk-badge';
import { TagBadges, useTagLabel, useTags } from '../components/tags';
import { PaymentBadge, StatusBadge } from '../components/orders/status';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Input, Select } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, EmptyState, PageHeader } from '../components/ui/misc';
import { KeyValue } from '../components/ui/stat';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { ORDER_FIELDS, type OrderRow } from '../lib/orders';
import { openPrint } from '../lib/print';
import { useDebounced } from '../lib/use-debounced';
import { fetchSalesPages } from '../components/design/design-api';

const SORTS = ['newest', 'oldest', 'totalHigh', 'totalLow'] as const;
/** Rarely opened statuses share one "Others" tab menu. */
const MORE_TABS = ['awaitingPayment', 'partiallyDelivered', 'returned', 'cancelled'];

/** Up to 100 per page, so the packing desk can select a whole batch to print (phase 06). */
const PAGE_SIZES = [25, 50, 100];

const PROFITS = `
    query OrderProfits($ids: [ID!]!) {
        bdOrderProfits(orderIds: $ids) { orderId profit { amount known } }
    }
`;

const ORDERS = `
    query Orders($status: String, $search: String, $dateFrom: String, $dateTo: String, $districtId: String,
        $paymentType: String, $campaign: String, $salesPageId: ID, $tag: String, $customerTag: String,
        $addressCheck: Boolean, $sort: String, $skip: Int, $take: Int) {
        bdOrders(status: $status, search: $search, dateFrom: $dateFrom, dateTo: $dateTo, districtId: $districtId,
            paymentType: $paymentType, campaign: $campaign, salesPageId: $salesPageId, tag: $tag,
            customerTag: $customerTag, addressCheck: $addressCheck, sort: $sort, skip: $skip, take: $take) {
            totalItems
            items { ...BdOrderRow bdPrint { invoicePrintedAt slipPrintedAt stickerPrintedAt } }
        }
        bdOrderCounts(search: $search, dateFrom: $dateFrom, dateTo: $dateTo, districtId: $districtId,
            paymentType: $paymentType, campaign: $campaign, salesPageId: $salesPageId, tag: $tag,
            customerTag: $customerTag, addressCheck: $addressCheck) { status count }
    }
    ${ORDER_FIELDS}
`;

type Row = OrderRow & {
    bdPrint: {
        invoicePrintedAt: string | null;
        slipPrintedAt: string | null;
        stickerPrintedAt: string | null;
    };
};

interface OrdersData {
    bdOrders: { totalItems: number; items: Row[] };
    bdOrderCounts: Array<{ status: BdOrderStatus; count: number }>;
}

interface Filters {
    dateFrom: string;
    dateTo: string;
    districtId: string;
    paymentType: string;
    /** utm_campaign, exactly (phase 16). */
    campaign: string;
    salesPageId: string;
    /** An order tag, and a tag of the order's customer (phase 26). */
    tag: string;
    customerTag: string;
    /** '1': only addresses that need checking (phase 28). */
    addressCheck: string;
}

const NO_FILTERS: Filters = {
    dateFrom: '',
    dateTo: '',
    districtId: '',
    paymentType: '',
    campaign: '',
    salesPageId: '',
    tag: '',
    customerTag: '',
    addressCheck: '',
};

/** All orders (roadmap phase 04): status tabs with counts, search, Dhaka-date and other filters. */
export function OrdersPage() {
    const { messages: m } = useI18n();
    const format = useFormat();
    const [params, setParams] = useSearchParams();
    const navigate = useNavigate();
    const { can } = useAuth();
    const status = (params.get('status') as BdOrderStatus | null) ?? 'all';
    const [search, setSearch] = useState('');
    // A sales page's order count and the campaign view link here with their filter set.
    const [filters, setFilters] = useState<Filters>(() => ({
        ...NO_FILTERS,
        campaign: params.get('campaign') ?? '',
        salesPageId: params.get('salesPageId') ?? '',
        addressCheck: params.get('addressCheck') === '1' ? '1' : '',
    }));
    const tags = useTags();
    const tagLabel = useTagLabel();
    const customerTagOptions = [...new Set([...CUSTOMER_TAGS, ...(tags.data?.customer ?? [])])];
    const salesPages = useQuery({
        queryKey: ['salesPages', 'filter'],
        queryFn: () => fetchSalesPages('', 0, 100),
        enabled: can('EditStorefront'),
        staleTime: 60_000,
    });
    const [page, setPage] = useState(1);
    const [sort, setSort] = useState<(typeof SORTS)[number]>('newest');
    const [preview, setPreview] = useState<Row | null>(null);
    const [pageSize, setPageSize] = useState(PAGE_SIZES[0]!);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [printDocument, setPrintDocument] = useState<PrintDocument>('invoice');
    const [booking, setBooking] = useState(false);
    const [bulk, setBulk] = useState<BulkRun | null>(null);
    const [bulkCourier, setBulkCourier] = useState('');
    // The couriers that are on and have an API (the others are booked by hand, one order at a time).
    const courierOptions = useQuery({
        queryKey: ['courierOptions'],
        queryFn: () =>
            adminApi<{ bdCourierOptions: { couriers: Array<{ code: string; manual: boolean }> } }>(
                '{ bdCourierOptions { couriers { code manual } } }',
            ).then(r => r.bdCourierOptions.couriers.filter(courier => !courier.manual)),
        enabled: can('BookCourier'),
        staleTime: 5 * 60_000,
    });
    const toast = useToast();
    // Bulk booking (phase 19): each order is booked in the background with its default courier;
    // the progress card shows each answer, and why an order wasn't booked.
    const bookSelected = async () => {
        setBooking(true);
        try {
            const orderIds = [...selected];
            const before = await bulkStart(orderIds);
            const result = await adminApi<{ bookBdCouriers: number }>(
                'mutation ($orderIds: [ID!]!, $courier: String) { bookBdCouriers(orderIds: $orderIds, courier: $courier) }',
                { orderIds, courier: bulkCourier || null },
            );
            toast.success(m.couriers.bulk.queued(result.bookBdCouriers));
            setBulk({ orderIds, before });
            setSelected(new Set());
        } catch {
            toast.error(m.errors.generic);
        } finally {
            setBooking(false);
        }
    };
    const term = useDebounced(search.trim());
    const { districts } = usePlaces('');
    const query = useQuery({
        queryKey: ['orders', 'list', status, term, filters, sort, page, pageSize],
        queryFn: () =>
            adminApi<OrdersData>(ORDERS, {
                status: status === 'all' ? null : status,
                search: term || null,
                dateFrom: filters.dateFrom || null,
                dateTo: filters.dateTo || null,
                districtId: filters.districtId || null,
                paymentType: filters.paymentType || null,
                campaign: filters.campaign.trim() || null,
                salesPageId: filters.salesPageId || null,
                tag: filters.tag || null,
                customerTag: filters.customerTag || null,
                addressCheck: filters.addressCheck === '1' || null,
                sort,
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
        placeholderData: keepPreviousData,
        refetchInterval: 60_000,
    });
    const counts = new Map(query.data?.bdOrderCounts.map(row => [row.status, row.count]));
    const tabs: ListTab[] = [
        {
            key: 'all',
            label: m.orders.all,
            count: [...counts.values()].reduce((sum, count) => sum + count, 0),
        },
        ...BD_ORDER_STATUSES.filter(key => key !== 'partiallyDelivered' || (counts.get(key) ?? 0) > 0).map(
            key => ({
                key,
                label: m.orders.statuses[key],
                count: counts.get(key) ?? 0,
            }),
        ),
    ];
    const setFilter = (key: keyof Filters, value: string) => {
        setFilters(current => ({ ...current, [key]: value }));
        setPage(1);
    };
    const orderIds = (query.data?.bdOrders.items ?? []).map(row => row.id);
    const profits = useQuery({
        queryKey: ['orderProfits', orderIds],
        enabled: can('ReadCost') && orderIds.length > 0,
        queryFn: () =>
            adminApi<{
                bdOrderProfits: Array<{ orderId: string; profit: { amount: number | null; known: boolean } }>;
            }>(PROFITS, { ids: orderIds }).then(result => result.bdOrderProfits),
    });
    const profitOf = (id: string) => profits.data?.find(row => row.orderId === id)?.profit;
    const c = m.orders.columns;
    const columns: Column<Row>[] = [
        {
            key: 'number',
            header: c.number,
            cell: row => (
                <Link
                    to={`/orders/${row.id}`}
                    className="font-semibold text-accent underline-offset-2 hover:underline"
                >
                    {m.orders.number(row.customFields.orderNumber ?? row.code)}
                    {(row.bdPrint.invoicePrintedAt || row.bdPrint.stickerPrintedAt) && (
                        <Printer
                            className="ml-1 inline size-3.5 text-ink-muted"
                            aria-label={m.print.printed}
                        />
                    )}
                </Link>
            ),
        },
        {
            key: 'customer',
            header: c.customer,
            cell: row => (
                <span className="inline-flex flex-wrap items-center gap-1.5 break-words">
                    {row.shippingAddress?.fullName ?? row.customer?.firstName}
                    <TagBadges tags={row.customer?.customFields.tags} />
                </span>
            ),
        },
        {
            key: 'phone',
            header: c.phone,
            cell: row => {
                const phone = row.shippingAddress?.phoneNumber ?? row.customer?.customFields.phone;
                return phone ? (
                    <a href={`tel:${phone}`} className="whitespace-nowrap tabular-nums">
                        {format.phone(phone)}
                    </a>
                ) : null;
            },
        },
        {
            key: 'district',
            header: c.district,
            hideOnMobile: true,
            cell: row => <DistrictName districtId={row.shippingAddress?.customFields?.districtId} />,
        },
        {
            key: 'status',
            header: c.status,
            cell: row => (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                    <StatusBadge status={row.bd.status} />
                    <RiskBadge risk={row.bdRisk} otpStatus={row.bdOtpStatus} />
                    <TagBadges tags={row.customFields.tags} />
                </span>
            ),
        },
        {
            key: 'payment',
            header: c.payment,
            hideOnMobile: true,
            cell: row => <PaymentBadge type={row.bd.paymentType} />,
        },
        {
            key: 'total',
            header: c.total,
            className: 'text-right tabular-nums',
            cell: row => format.money(row.totalWithTax),
        },
        ...(can('ReadCost')
            ? [
                  {
                      key: 'profit',
                      header: c.profit,
                      hideOnMobile: true,
                      className: 'text-right tabular-nums',
                      cell: (row: Row) => {
                          const part = profitOf(row.id);
                          if (!part) return null;
                          return part.known && part.amount != null ? (
                              <span className={part.amount < 0 ? 'text-warn' : undefined}>
                                  {format.money(part.amount)}
                              </span>
                          ) : (
                              <span className="text-ink-muted">{m.cost.unknown}</span>
                          );
                      },
                  } satisfies Column<Row>,
              ]
            : []),
        { key: 'date', header: c.date, hideOnMobile: true, cell: row => format.dateTime(row.orderPlacedAt) },
        {
            key: 'preview',
            header: m.orders.preview.column,
            className: 'w-10 text-right',
            hideOnMobile: true,
            cell: row => (
                <button
                    type="button"
                    aria-label={m.orders.preview.open(row.customFields.orderNumber ?? row.code)}
                    title={m.orders.preview.column}
                    onClick={() => setPreview(row)}
                    className="inline-flex size-8 items-center justify-center rounded-md text-ink-muted hover:bg-surface-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                >
                    <Eye className="size-4" aria-hidden />
                </button>
            ),
        },
    ];
    const wooOrders = useQuery({
        queryKey: ['woo', 'history', 'count'],
        staleTime: 300_000,
        queryFn: () =>
            adminApi<{ wooLegacyOrders: { totalItems: number } }>('{wooLegacyOrders(take:1)}').then(
                r => r.wooLegacyOrders.totalItems,
            ),
    });
    const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
    return (
        <Page width="full">
            <PageHeader
                title={m.orders.title}
                description={m.orders.description}
                actions={
                    can('CreateManualOrder') && (
                        <Button onClick={() => void navigate('/orders/phone')}>
                            <Plus className="size-4" aria-hidden />
                            {m.finder.createOrder}
                        </Button>
                    )
                }
                menu={
                    can('CreateManualOrder')
                        ? [{ label: m.coupons.drafts.open, onSelect: () => void navigate('/orders/drafts') }]
                        : undefined
                }
            />
            {/* Orders imported from WooCommerce are history kept on their own page: say where. */}
            {!!wooOrders.data && (
                <Alert>
                    {m.migration.flow.ordersBanner(m.common.number(wooOrders.data))}{' '}
                    <Link className="font-medium underline" to="/orders/woocommerce">
                        {m.migration.flow.ordersBannerLink}
                    </Link>
                </Alert>
            )}
            {bulk && (
                <BulkBookingProgress
                    run={bulk}
                    onClose={() => {
                        setBulk(null);
                        void query.refetch();
                    }}
                />
            )}
            <ListPage
                rows={query.data?.bdOrders.items ?? []}
                rowId={row => row.id}
                columns={columns}
                loading={query.isPending}
                tabs={{
                    items: tabs,
                    more: MORE_TABS,
                    active: status,
                    onChange: key => {
                        setParams(key === 'all' ? {} : { status: key });
                        setPage(1);
                    },
                }}
                search={{
                    value: search,
                    onChange: value => {
                        setSearch(value);
                        setPage(1);
                    },
                    placeholder: m.orders.searchPlaceholder,
                }}
                columnPicker={{ storageKey: 'ecommbd-admin-orders-columns', locked: ['number'] }}
                filters={
                    <div className="w-44 shrink-0">
                        <Select
                            aria-label={m.orders.sort.label}
                            value={sort}
                            onChange={event => {
                                setSort(event.target.value as (typeof SORTS)[number]);
                                setPage(1);
                            }}
                        >
                            {SORTS.map(key => (
                                <option key={key} value={key}>
                                    {m.orders.sort[key]}
                                </option>
                            ))}
                        </Select>
                    </div>
                }
                moreFilters={{
                    active: Object.values(filters).filter(Boolean).length,
                    content: (
                        <div className="flex w-full flex-wrap items-end gap-2">
                            <label className="text-sm">
                                <span className="block text-ink-muted">{m.orders.filters.from}</span>
                                <Input
                                    type="date"
                                    value={filters.dateFrom}
                                    onChange={event => setFilter('dateFrom', event.target.value)}
                                    className="w-40"
                                />
                            </label>
                            <label className="text-sm">
                                <span className="block text-ink-muted">{m.orders.filters.to}</span>
                                <Input
                                    type="date"
                                    value={filters.dateTo}
                                    onChange={event => setFilter('dateTo', event.target.value)}
                                    className="w-40"
                                />
                            </label>
                            <label className="text-sm">
                                <span className="block text-ink-muted">{m.orders.filters.district}</span>
                                <Select
                                    value={filters.districtId}
                                    onChange={event => setFilter('districtId', event.target.value)}
                                    className="w-44"
                                >
                                    <option value="">{m.orders.filters.anyDistrict}</option>
                                    {districts.data?.map(district => (
                                        <option key={district.id} value={district.id}>
                                            {district.name}
                                        </option>
                                    ))}
                                </Select>
                            </label>
                            <label className="text-sm">
                                <span className="block text-ink-muted">{m.orders.filters.payment}</span>
                                <Select
                                    value={filters.paymentType}
                                    onChange={event => setFilter('paymentType', event.target.value)}
                                    className="w-44"
                                >
                                    <option value="">{m.orders.filters.anyPayment}</option>
                                    {(['cod', 'advance', 'prepaid'] as const).map(type => (
                                        <option key={type} value={type}>
                                            {m.orders.paymentTypes[type]}
                                        </option>
                                    ))}
                                </Select>
                            </label>
                            <label className="text-sm">
                                <span className="block text-ink-muted">{m.orders.filters.campaign}</span>
                                <Input
                                    value={filters.campaign}
                                    onChange={event => setFilter('campaign', event.target.value)}
                                    placeholder="utm_campaign"
                                    className="w-44"
                                />
                            </label>
                            {(salesPages.data?.items.length ?? 0) > 0 && (
                                <label className="text-sm">
                                    <span className="block text-ink-muted">{m.orders.filters.salesPage}</span>
                                    <Select
                                        value={filters.salesPageId}
                                        onChange={event => setFilter('salesPageId', event.target.value)}
                                        className="w-48"
                                    >
                                        <option value="">{m.orders.filters.anySalesPage}</option>
                                        {salesPages.data!.items.map(item => (
                                            <option key={item.id} value={item.id}>
                                                {item.title}
                                            </option>
                                        ))}
                                    </Select>
                                </label>
                            )}
                            <label className="flex min-h-10 items-center gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    className="size-4 accent-accent"
                                    checked={filters.addressCheck === '1'}
                                    onChange={event =>
                                        setFilter('addressCheck', event.target.checked ? '1' : '')
                                    }
                                />
                                {m.orderConfirmation.address.filter}
                            </label>
                            <label className="text-sm">
                                <span className="block text-ink-muted">{m.coupons.tags.filterCustomer}</span>
                                <Select
                                    value={filters.customerTag}
                                    onChange={event => setFilter('customerTag', event.target.value)}
                                    className="w-40"
                                >
                                    <option value="">{m.coupons.tags.any}</option>
                                    {customerTagOptions.map(option => (
                                        <option key={option} value={option}>
                                            {tagLabel(option)}
                                        </option>
                                    ))}
                                </Select>
                            </label>
                            {(tags.data?.order.length ?? 0) > 0 && (
                                <label className="text-sm">
                                    <span className="block text-ink-muted">{m.coupons.tags.filterOrder}</span>
                                    <Select
                                        value={filters.tag}
                                        onChange={event => setFilter('tag', event.target.value)}
                                        className="w-40"
                                    >
                                        <option value="">{m.coupons.tags.any}</option>
                                        {tags.data!.order.map(option => (
                                            <option key={option} value={option}>
                                                {option}
                                            </option>
                                        ))}
                                    </Select>
                                </label>
                            )}
                            {filtered && (
                                <Button variant="ghost" size="sm" onClick={() => setFilters(NO_FILTERS)}>
                                    {m.orders.filters.clear}
                                </Button>
                            )}
                        </div>
                    ),
                }}
                selection={
                    can('PrintOrders') || can('BookCourier')
                        ? {
                              selected,
                              onChange: setSelected,
                              actions: (
                                  <span className="flex flex-wrap items-center gap-2">
                                      {can('BookCourier') && (courierOptions.data?.length ?? 0) > 1 && (
                                          <Select
                                              aria-label={m.couriers2.bulk.courier}
                                              value={bulkCourier}
                                              onChange={event => setBulkCourier(event.target.value)}
                                              className="min-h-9 w-44 py-1 text-sm"
                                          >
                                              <option value="">{m.couriers.bulk.defaultCourier}</option>
                                              {(courierOptions.data ?? []).map(courier => (
                                                  <option key={courier.code} value={courier.code}>
                                                      {m.couriers.names[courier.code] ?? courier.code}
                                                  </option>
                                              ))}
                                          </Select>
                                      )}
                                      {can('BookCourier') && (
                                          <Button
                                              size="sm"
                                              variant="secondary"
                                              loading={booking}
                                              onClick={() => void bookSelected()}
                                          >
                                              <Truck className="size-4" aria-hidden />
                                              {m.couriers.bulk.button}
                                          </Button>
                                      )}
                                      {can('PrintOrders') && (
                                          <>
                                              <Select
                                                  aria-label={m.print.choose}
                                                  value={printDocument}
                                                  onChange={event =>
                                                      setPrintDocument(event.target.value as PrintDocument)
                                                  }
                                                  className="min-h-9 w-48 py-1 text-sm"
                                              >
                                                  {PRINT_DOCUMENTS.map(document => (
                                                      <option key={document} value={document}>
                                                          {m.print.documents[document]}
                                                      </option>
                                                  ))}
                                              </Select>
                                              <Button
                                                  size="sm"
                                                  onClick={() => openPrint(printDocument, [...selected])}
                                              >
                                                  <Printer className="size-4" aria-hidden />
                                                  {m.print.selectedPrint}
                                              </Button>
                                          </>
                                      )}
                                  </span>
                              ),
                          }
                        : undefined
                }
                pagination={{
                    page,
                    pageSize,
                    total: query.data?.bdOrders.totalItems ?? 0,
                    onChange: setPage,
                    sizes: PAGE_SIZES,
                    onSizeChange: size => {
                        setPageSize(size);
                        setPage(1);
                    },
                }}
                empty={
                    term || filtered || status !== 'all' ? (
                        <p className="px-6 py-10 text-center text-ink-muted">{m.list.noResults}</p>
                    ) : (
                        <EmptyState
                            icon={<ShoppingBag className="size-6" aria-hidden />}
                            title={m.orders.emptyTitle}
                            body={m.orders.emptyBody}
                        />
                    )
                }
            />
            <Dialog
                open={preview !== null}
                onClose={() => setPreview(null)}
                title={preview ? m.orders.number(preview.customFields.orderNumber ?? preview.code) : ''}
                footer={
                    preview && (
                        <Button onClick={() => void navigate(`/orders/${preview.id}`)}>
                            {m.orders.preview.openOrder}
                        </Button>
                    )
                }
            >
                {preview && (
                    <div className="space-y-4 text-sm">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge status={preview.bd.status} />
                            <PaymentBadge type={preview.bd.paymentType} />
                            <RiskBadge risk={preview.bdRisk} otpStatus={preview.bdOtpStatus} />
                        </div>
                        <ul className="divide-y divide-line">
                            {preview.lines
                                .filter(line => line.quantity > 0)
                                .map(line => (
                                    <li key={line.id} className="flex justify-between gap-3 py-2">
                                        <span className="min-w-0 break-words">
                                            {line.productVariant.name}{' '}
                                            <span className="text-ink-muted">
                                                {m.orders.quantity(line.quantity)}
                                            </span>
                                        </span>
                                        <span className="tabular-nums">
                                            {format.money(line.linePriceWithTax)}
                                        </span>
                                    </li>
                                ))}
                        </ul>
                        <KeyValue
                            rows={[
                                { label: m.orders.total, value: format.money(preview.totalWithTax) },
                                { label: m.orders.codDue, value: format.money(preview.bd.codDue) },
                                { label: m.orders.customer, value: preview.shippingAddress?.fullName ?? '—' },
                                {
                                    label: c.phone,
                                    value: format.phone(
                                        preview.shippingAddress?.phoneNumber ??
                                            preview.customer?.customFields.phone,
                                    ),
                                },
                                {
                                    label: m.orders.address,
                                    value: preview.shippingAddress?.streetLine1 ?? '—',
                                },
                            ]}
                        />
                    </div>
                )}
            </Dialog>
        </Page>
    );
}
