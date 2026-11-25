import type { CouponStatus } from '@ecommbd/shared/promotions';
import { useQuery } from '@tanstack/react-query';
import { Layers, Plus } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { useDigits } from '../components/form/inputs';
import { type Column, ListPage } from '../components/list-page';
import { Button } from '../components/ui/button';
import { Page } from '../components/ui/layout';
import { Badge, EmptyState, PageHeader } from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';

interface OfferRow {
    id: string;
    name: string;
    scope: 'product' | 'categories' | 'all';
    targets: Array<{ id: string; name: string }>;
    options: Array<{ quantity: number }>;
    startsAt: string | null;
    endsAt: string | null;
    status: CouponStatus;
}

const LIST = `{
    bdQuantityOffers {
        id name scope targets { id name } options { quantity } startsAt endsAt status
    }
}`;

const STATUS_TONE: Record<string, 'green' | 'sky' | 'slate'> = {
    active: 'green',
    scheduled: 'sky',
};

/**
 * Marketing → Quantity offers (roadmap phase 26): "1 piece / 2 pieces / 4 pieces" on the product
 * page, each with its price. A short list: a store has a handful of these.
 */
export function QuantityOffersPage() {
    const { messages: m } = useI18n();
    const q = m.quantityOffers;
    const format = useFormat();
    const digits = useDigits();
    const { can } = useAuth();
    const navigate = useNavigate();
    const query = useQuery({
        queryKey: ['quantityOffers', 'list'],
        queryFn: () =>
            adminApi<{ bdQuantityOffers: OfferRow[] }>(LIST).then(result => result.bdQuantityOffers),
    });
    const dates = (row: OfferRow) =>
        [
            row.startsAt && q.from(format.dateTime(row.startsAt)),
            row.endsAt && q.until(format.dateTime(row.endsAt)),
        ]
            .filter(Boolean)
            .join(' · ') || q.noDates;
    const columns: Column<OfferRow>[] = [
        {
            key: 'name',
            header: q.columns.name,
            cell: row => (
                <Link
                    to={`/marketing/quantity-offers/${row.id}`}
                    className="font-semibold text-accent underline-offset-2 hover:underline"
                >
                    {row.name}
                </Link>
            ),
        },
        {
            key: 'target',
            header: q.columns.target,
            cell: row =>
                row.scope === 'all' ? q.allProducts : row.targets.map(target => target.name).join(', '),
        },
        {
            key: 'options',
            header: q.columns.options,
            hideOnMobile: true,
            cell: row => row.options.map(option => q.pieces(digits(option.quantity))).join(' · '),
        },
        { key: 'dates', header: q.columns.dates, hideOnMobile: true, cell: row => dates(row) },
        {
            key: 'status',
            header: q.columns.status,
            cell: row => <Badge tone={STATUS_TONE[row.status] ?? 'slate'}>{q.statuses[row.status]}</Badge>,
        },
    ];
    return (
        <Page width="full">
            <PageHeader
                title={q.title}
                description={q.description}
                actions={
                    can('CreatePromotion') ? (
                        <Button onClick={() => navigate('/marketing/quantity-offers/new')}>
                            <Plus className="size-4" aria-hidden /> {q.add}
                        </Button>
                    ) : undefined
                }
            />
            <ListPage
                rows={query.data ?? []}
                rowId={row => row.id}
                columns={columns}
                loading={query.isPending}
                empty={
                    <EmptyState
                        icon={<Layers className="size-6" aria-hidden />}
                        title={q.empty}
                        body={q.emptyBody}
                    />
                }
            />
        </Page>
    );
}
