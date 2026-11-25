import { visibleEmail } from '@ecommbd/shared/placeholder-email';
import { CUSTOMER_TAGS } from '@ecommbd/shared/promotions';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { type Column, ListPage } from '../components/list-page';
import { TagBadges, useTagLabel, useTags } from '../components/tags';
import { Select } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { EmptyState, PageHeader } from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useDebounced } from '../lib/use-debounced';

const PAGE_SIZE = 20;

const CUSTOMERS = `
    query Customers($search: String, $tag: String, $skip: Int, $take: Int) {
        bdCustomers(search: $search, tag: $tag, skip: $skip, take: $take) {
            totalItems
            items {
                id
                firstName
                lastName
                emailAddress
                customFields {
                    phone
                    tags
                    orderCount
                    deliveredCount
                    returnedCount
                    totalSpent
                    lastOrderAt
                }
            }
        }
    }
`;

export interface CustomerRow {
    id: string;
    firstName: string;
    lastName: string;
    emailAddress: string;
    customFields: {
        phone: string | null;
        tags: string[] | null;
        orderCount: number;
        deliveredCount: number;
        returnedCount: number;
        totalSpent: number;
        lastOrderAt: string | null;
    };
}

/** The customer list (roadmap phase 03): keyed by phone, searchable by the last digits. */
export function CustomersPage() {
    const { messages: m } = useI18n();
    const format = useFormat();
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const [tag, setTag] = useState('');
    const tags = useTags();
    const tagLabel = useTagLabel();
    const tagOptions = [...new Set([...CUSTOMER_TAGS, ...(tags.data?.customer ?? [])])];
    const term = useDebounced(search.trim());
    const query = useQuery({
        queryKey: ['customers', term, tag, page],
        queryFn: () =>
            adminApi<{ bdCustomers: { totalItems: number; items: CustomerRow[] } }>(CUSTOMERS, {
                search: term || null,
                tag: tag || null,
                skip: (page - 1) * PAGE_SIZE,
                take: PAGE_SIZE,
            }).then(result => result.bdCustomers),
        placeholderData: keepPreviousData,
    });
    const c = m.customers.columns;
    const n = m.common.number;
    const columns: Column<CustomerRow>[] = [
        {
            key: 'name',
            header: c.name,
            cell: row => (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                    <Link
                        to={`/customers/${row.id}`}
                        className="font-medium text-accent underline-offset-2 hover:underline"
                    >
                        {`${row.firstName} ${row.lastName}`.trim() || m.customers.noName}
                    </Link>
                    <TagBadges tags={row.customFields.tags} />
                </span>
            ),
        },
        {
            key: 'phone',
            header: c.phone,
            cell: row =>
                row.customFields.phone ? (
                    <a href={`tel:${row.customFields.phone}`} className="whitespace-nowrap tabular-nums">
                        {format.phone(row.customFields.phone)}
                    </a>
                ) : (
                    <span className="text-ink-muted">{visibleEmail(row.emailAddress) ?? ''}</span>
                ),
        },
        { key: 'orders', header: c.orders, cell: row => n(row.customFields.orderCount) },
        {
            key: 'delivered',
            header: c.delivered,
            cell: row => n(row.customFields.deliveredCount),
            hideOnMobile: true,
        },
        {
            key: 'returned',
            header: c.returned,
            cell: row => n(row.customFields.returnedCount),
            hideOnMobile: true,
        },
        {
            key: 'spent',
            header: c.spent,
            cell: row => format.money(row.customFields.totalSpent),
            hideOnMobile: true,
        },
        {
            key: 'lastOrder',
            header: c.lastOrder,
            cell: row => format.date(row.customFields.lastOrderAt),
            hideOnMobile: true,
        },
    ];
    return (
        <Page width="full">
            <PageHeader title={m.customers.title} description={m.customers.description} />
            <ListPage
                rows={query.data?.items ?? []}
                rowId={row => row.id}
                columns={columns}
                loading={query.isPending}
                search={{
                    value: search,
                    onChange: value => {
                        setSearch(value);
                        setPage(1);
                    },
                    placeholder: m.customers.searchPlaceholder,
                }}
                filters={
                    <div className="w-44 shrink-0">
                        <Select
                            aria-label={m.coupons.tags.filterCustomer}
                            value={tag}
                            onChange={event => {
                                setTag(event.target.value);
                                setPage(1);
                            }}
                        >
                            <option value="">{m.coupons.tags.any}</option>
                            {tagOptions.map(option => (
                                <option key={option} value={option}>
                                    {tagLabel(option)}
                                </option>
                            ))}
                        </Select>
                    </div>
                }
                pagination={{
                    page,
                    pageSize: PAGE_SIZE,
                    total: query.data?.totalItems ?? 0,
                    onChange: setPage,
                }}
                empty={
                    term || tag ? (
                        <p className="px-6 py-10 text-center text-ink-muted">{m.list.noResults}</p>
                    ) : (
                        <EmptyState
                            icon={<Users className="size-6" aria-hidden />}
                            title={m.customers.emptyTitle}
                            body={m.customers.emptyBody}
                        />
                    )
                }
            />
        </Page>
    );
}
