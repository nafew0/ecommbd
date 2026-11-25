import type { CouponStatus, CouponType } from '@ecommbd/shared/promotions';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Plus, TicketPercent } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useDigits } from '../components/form/inputs';
import { type Column, ListPage } from '../components/list-page';
import { Button } from '../components/ui/button';
import { Page } from '../components/ui/layout';
import { Badge, EmptyState, PageHeader } from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useDebounced } from '../lib/use-debounced';

export interface CouponRow {
    id: string | null;
    wooId: string | null;
    code: string | null;
    name: string;
    automatic: boolean;
    type: CouponType;
    value: number;
    buyQuantity: number;
    used: number;
    totalLimit: number;
    enabled: boolean;
    startsAt: string | null;
    endsAt: string | null;
    status: CouponStatus;
}

const PAGE_SIZE = 25;
const KINDS = ['coupon', 'automatic'] as const;
type Kind = (typeof KINDS)[number];

const LIST = `
    query Coupons($search: String, $kind: String, $skip: Int, $take: Int) {
        bdCoupons(search: $search, kind: $kind, skip: $skip, take: $take) {
            totalItems
            items { id wooId code name automatic type value buyQuantity used totalLimit enabled startsAt endsAt status }
        }
    }
`;

const STATUS_TONE: Record<CouponStatus, 'green' | 'sky' | 'slate' | 'amber'> = {
    active: 'green',
    scheduled: 'sky',
    expired: 'slate',
    usedUp: 'slate',
    off: 'slate',
    needsReview: 'amber',
};

/** What a coupon gives, in a few words: "৳50 off", "15% off", "Buy 3, get ৳100 off". */
export function useCouponSummary() {
    const { messages: m } = useI18n();
    const format = useFormat();
    const digits = useDigits();
    return (coupon: Pick<CouponRow, 'type' | 'value' | 'buyQuantity'>) => {
        const s = m.coupons.summary;
        switch (coupon.type) {
            case 'percent':
                return s.percent(String(coupon.value));
            case 'freeDelivery':
                return s.freeDelivery;
            case 'buyX':
                return s.buyX(digits(coupon.buyQuantity), format.money(coupon.value));
            default:
                return s.fixed(format.money(coupon.value));
        }
    };
}

/**
 * Marketing → Coupons (roadmap phase 26): coupon codes and automatic offers in one screen, with a
 * switch between the two. WooCommerce coupons that need review come first in the coupon list.
 */
export function CouponsPage() {
    const { messages: m } = useI18n();
    const c = m.coupons;
    const format = useFormat();
    const digits = useDigits();
    const summary = useCouponSummary();
    const { can } = useAuth();
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const kind: Kind = params.get('kind') === 'automatic' ? 'automatic' : 'coupon';
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const term = useDebounced(search.trim());
    const query = useQuery({
        queryKey: ['coupons', 'list', kind, term, page],
        queryFn: () =>
            adminApi<{ bdCoupons: { totalItems: number; items: CouponRow[] } }>(LIST, {
                search: term || null,
                kind,
                skip: (page - 1) * PAGE_SIZE,
                take: PAGE_SIZE,
            }).then(result => result.bdCoupons),
        placeholderData: keepPreviousData,
    });
    const to = (row: CouponRow) =>
        row.id ? `/marketing/coupons/${row.id}` : `/marketing/coupons/new?woo=${row.wooId}`;
    const dates = (row: CouponRow) =>
        [
            row.startsAt && c.from(format.dateTime(row.startsAt)),
            row.endsAt && c.until(format.dateTime(row.endsAt)),
        ]
            .filter(Boolean)
            .join(' · ') || c.noDates;
    const columns: Column<CouponRow>[] = [
        {
            key: 'code',
            header: kind === 'coupon' ? c.columns.code : c.columns.name,
            cell: row => (
                <Link to={to(row)} className="font-semibold text-accent underline-offset-2 hover:underline">
                    {row.automatic ? row.name : row.code}
                </Link>
            ),
        },
        { key: 'type', header: c.columns.type, cell: row => summary(row) },
        {
            key: 'used',
            header: c.columns.used,
            hideOnMobile: true,
            className: 'tabular-nums',
            cell: row => c.used(digits(row.used), row.totalLimit ? digits(row.totalLimit) : null),
        },
        { key: 'dates', header: c.columns.dates, hideOnMobile: true, cell: row => dates(row) },
        {
            key: 'status',
            header: c.columns.status,
            cell: row => <Badge tone={STATUS_TONE[row.status]}>{c.statuses[row.status]}</Badge>,
        },
    ];
    return (
        <Page width="full">
            <PageHeader
                title={c.title}
                description={c.description}
                actions={
                    can('CreatePromotion') ? (
                        <Button
                            onClick={() =>
                                navigate(
                                    `/marketing/coupons/new${kind === 'automatic' ? '?automatic=1' : ''}`,
                                )
                            }
                        >
                            <Plus className="size-4" aria-hidden />{' '}
                            {kind === 'automatic' ? c.addAutomatic : c.add}
                        </Button>
                    ) : undefined
                }
            />
            <ListPage
                rows={query.data?.items ?? []}
                rowId={row => row.id ?? `woo-${row.wooId}`}
                columns={columns}
                loading={query.isPending}
                tabs={{
                    items: KINDS.map(key => ({ key, label: c.tabs[key] })),
                    active: kind,
                    onChange: key => {
                        setParams(key === 'automatic' ? { kind: 'automatic' } : {});
                        setPage(1);
                    },
                }}
                search={{
                    value: search,
                    onChange: value => {
                        setSearch(value);
                        setPage(1);
                    },
                    placeholder: c.search,
                }}
                pagination={{
                    page,
                    pageSize: PAGE_SIZE,
                    total: query.data?.totalItems ?? 0,
                    onChange: setPage,
                }}
                empty={
                    term ? (
                        <p className="px-6 py-10 text-center text-ink-muted">{m.list.noResults}</p>
                    ) : (
                        <EmptyState
                            icon={<TicketPercent className="size-6" aria-hidden />}
                            title={kind === 'automatic' ? c.emptyAutomatic : c.empty}
                            body={kind === 'automatic' ? c.emptyAutomaticBody : c.emptyBody}
                        />
                    )
                }
            />
        </Page>
    );
}
