import { useState } from 'react';
import { useFormat } from '../../lib/format';
import { useMessages } from '../../lib/i18n';
import { type Column, ListPage } from '../list-page';
import { BarList } from '../ui/bar-list';
import { Card, CardBody, CardHeader } from '../ui/misc';
import { StatTile } from '../ui/stat';
import { ReportHelp } from './report-help';
import { PRODUCTS_BY, useProductsBy } from './report-params';
import { ReportChoice, ReportEmpty, ReportState, TILES, useReport } from './report-parts';
import type { ReportTabProps } from './report-range';

interface Row {
    id: string;
    productId: string | null;
    name: string;
    variantName: string | null;
    sku: string | null;
    quantity: number;
    orders: number;
    value: number;
}

interface Products {
    by: string;
    quantity: number;
    value: number;
    rows: Row[];
}

const QUERY = `query ($input: BdReportInput!, $by: BdReportProductsBy) {
    bdReportProducts(input: $input, by: $by) {
        by quantity value
        rows { id productId name variantName sku quantity orders value }
    }
}`;

/** The server lists at most this many rows; the totals cover the rest. */
const MAX_ROWS = 200;
const PAGE_SIZE = 20;

/** Products: what sold and for how much, by product, variation or category. */
export function ProductsTab({ range }: ReportTabProps) {
    const m = useMessages();
    const r = m.reports;
    const p = r.products;
    const format = useFormat();
    const n = m.common.number;
    const [by, setBy] = useProductsBy();
    const query = useReport<Products>('bdReportProducts', QUERY, range, { by });
    const [page, setPage] = useState(1);
    const shown = (query.data?.by ?? by) as (typeof PRODUCTS_BY)[number];
    const nameOf = (row: Row) => (row.variantName ? `${row.name} – ${row.variantName}` : row.name);

    const columns: Column<Row>[] = [
        {
            key: 'name',
            header: p.name,
            cell: row => (
                <span className="block min-w-0 break-words">
                    {nameOf(row)}
                    {row.sku && <span className="block text-[13px] text-ink-muted">{p.sku(row.sku)}</span>}
                </span>
            ),
        },
        {
            key: 'quantity',
            header: p.quantity,
            className: 'text-right tabular-nums',
            cell: row => n(row.quantity),
        },
        {
            key: 'orders',
            header: p.orders,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => n(row.orders),
        },
        {
            key: 'value',
            header: p.value,
            className: 'text-right tabular-nums',
            cell: row => format.money(row.value),
        },
    ];

    return (
        <ReportState query={query}>
            {data => {
                const current = Math.min(page, Math.max(1, Math.ceil(data.rows.length / PAGE_SIZE)));
                return (
                    <>
                        <div className={TILES}>
                            <StatTile label={p.value} value={format.money(data.value)} />
                            <StatTile label={p.quantity} value={n(data.quantity)} />
                            <StatTile
                                label={p.count[shown]}
                                value={
                                    data.rows.length >= MAX_ROWS ? p.atLeast(MAX_ROWS) : n(data.rows.length)
                                }
                            />
                        </div>
                        <Card>
                            <CardHeader
                                title={p.top}
                                actions={
                                    <ReportChoice
                                        label={r.showBy}
                                        value={by}
                                        options={PRODUCTS_BY.map(value => ({ value, label: p.by[value] }))}
                                        onChange={value => {
                                            setBy(value);
                                            setPage(1);
                                        }}
                                    />
                                }
                            />
                            <CardBody>
                                {data.rows.length === 0 ? (
                                    <ReportEmpty text={p.empty} />
                                ) : (
                                    <BarList
                                        title={p.top}
                                        empty={p.empty}
                                        items={data.rows.slice(0, 10).map(row => ({
                                            key: row.id,
                                            label: nameOf(row),
                                            value: row.value,
                                            text: format.money(row.value),
                                            secondary: p.pieces(row.quantity),
                                        }))}
                                    />
                                )}
                            </CardBody>
                        </Card>
                        {data.rows.length > 0 && (
                            <ListPage
                                rows={data.rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)}
                                rowId={row => row.id}
                                columns={columns}
                                pagination={{
                                    page: current,
                                    pageSize: PAGE_SIZE,
                                    total: data.rows.length,
                                    onChange: setPage,
                                }}
                                empty={null}
                            />
                        )}
                        <ReportHelp text={r.help.products} />
                    </>
                );
            }}
        </ReportState>
    );
}
