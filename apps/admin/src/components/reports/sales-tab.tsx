import { useState } from 'react';
import { useFormat } from '../../lib/format';
import { useMessages } from '../../lib/i18n';
import { type Column, ListPage } from '../list-page';
import { useDigits } from '../form/inputs';
import { BarChart } from '../ui/bar-chart';
import { Card, CardBody, CardHeader } from '../ui/misc';
import { StatTile } from '../ui/stat';
import { periodLabel } from './report-format';
import { useReportGrouping } from './report-params';
import { ReportChoice, ReportEmpty, ReportState, TILES, usePercent, useReport } from './report-parts';
import { ReportHelp } from './report-help';
import type { ReportTabProps } from './report-range';

interface Point {
    from: string;
    to: string;
    orders: number;
    items: number;
    value: number;
}

interface Sales {
    groupBy: 'DAY' | 'WEEK' | 'MONTH';
    orders: number;
    items: number;
    value: number;
    averageOrder: number | null;
    cod: { orders: number; value: number };
    prepaid: { orders: number; value: number };
    series: Point[];
}

const QUERY = `query ($input: BdReportInput!) {
    bdReportSales(input: $input) {
        groupBy orders items value averageOrder
        cod { orders value }
        prepaid { orders value }
        series { from to orders items value }
    }
}`;

const PAGE_SIZE = 10;

/** Sales: order value, orders, items and the average order, COD or prepaid, per day, week or month. */
export function SalesTab({ range }: ReportTabProps) {
    const m = useMessages();
    const r = m.reports;
    const format = useFormat();
    const digits = useDigits();
    const percent = usePercent();
    const n = m.common.number;
    const { grouping, setGrouping, options } = useReportGrouping(range);
    const query = useReport<Sales>('bdReportSales', QUERY, range, { groupBy: grouping });
    const [page, setPage] = useState(1);
    // The grouping the figures on screen were made with (the next one may still be loading).
    const shown = (query.data?.groupBy.toLowerCase() ?? grouping) as typeof grouping;

    const columns: Column<Point>[] = [
        {
            key: 'period',
            header: r.range.period,
            cell: point => <span className="tabular-nums">{digits(periodLabel(point, shown))}</span>,
        },
        {
            key: 'orders',
            header: m.dashboard.orders,
            className: 'text-right tabular-nums',
            cell: p => n(p.orders),
        },
        {
            key: 'items',
            header: m.dashboard.items,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: point => n(point.items),
        },
        {
            key: 'value',
            header: m.dashboard.sales,
            className: 'text-right tabular-nums',
            cell: point => format.money(point.value),
        },
    ];

    return (
        <ReportState query={query}>
            {data => {
                const bars = data.series.map(point => ({
                    label: digits(periodLabel(point, shown)),
                    value: point.value,
                    text: format.money(point.value),
                }));
                const top = bars.reduce((best, bar) => (bar.value > best.value ? bar : best), {
                    value: -1,
                    text: '',
                });
                const newest = [...data.series].reverse();
                const current = Math.min(page, Math.max(1, Math.ceil(newest.length / PAGE_SIZE)));
                const share = (orders: number) => percent(data.orders > 0 ? orders / data.orders : null);
                return (
                    <>
                        <div className={TILES}>
                            <StatTile label={m.dashboard.sales} value={format.money(data.value)} />
                            <StatTile label={m.dashboard.orders} value={n(data.orders)} />
                            <StatTile label={m.dashboard.items} value={n(data.items)} />
                            <StatTile
                                label={m.dashboard.averageOrder}
                                value={data.averageOrder === null ? '—' : format.money(data.averageOrder)}
                            />
                            <StatTile
                                label={r.sales.cod}
                                value={format.money(data.cod.value)}
                                hint={r.sales.split(data.cod.orders, share(data.cod.orders))}
                            />
                            <StatTile
                                label={r.sales.prepaid}
                                value={format.money(data.prepaid.value)}
                                hint={r.sales.split(data.prepaid.orders, share(data.prepaid.orders))}
                            />
                        </div>
                        <Card>
                            <CardHeader
                                title={r.sales.chart[shown]}
                                actions={
                                    <ReportChoice
                                        label={r.showBy}
                                        value={grouping}
                                        options={options.map(option => ({
                                            value: option,
                                            label: r.groupings[option],
                                        }))}
                                        onChange={value => {
                                            setGrouping(value);
                                            setPage(1);
                                        }}
                                    />
                                }
                            />
                            <CardBody>
                                {data.orders === 0 ? (
                                    <ReportEmpty text={r.sales.empty} />
                                ) : (
                                    <BarChart
                                        data={bars}
                                        title={r.sales.chart[shown]}
                                        maxLabel={r.highest(top.text)}
                                        hideTitle
                                    />
                                )}
                            </CardBody>
                        </Card>
                        {data.orders > 0 && (
                            <ListPage
                                rows={newest.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)}
                                rowId={point => point.from}
                                columns={columns}
                                pagination={{
                                    page: current,
                                    pageSize: PAGE_SIZE,
                                    total: newest.length,
                                    onChange: setPage,
                                }}
                                empty={null}
                            />
                        )}
                        <ReportHelp text={r.help.sales} />
                    </>
                );
            }}
        </ReportState>
    );
}
