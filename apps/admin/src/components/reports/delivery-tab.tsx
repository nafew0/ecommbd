import { useState } from 'react';
import { useMessages } from '../../lib/i18n';
import { type Column, ListPage } from '../list-page';
import { useDigits } from '../form/inputs';
import { BarChart } from '../ui/bar-chart';
import { BarList } from '../ui/bar-list';
import { Card, CardBody, CardHeader } from '../ui/misc';
import { StatTile } from '../ui/stat';
import { periodLabel } from './report-format';
import { ReportHelp } from './report-help';
import { useReportGrouping } from './report-params';
import { PAIR, ReportChoice, ReportEmpty, ReportState, TILES, usePercent, useReport } from './report-parts';
import type { ReportTabProps } from './report-range';

interface Row {
    key: string | null;
    name: string;
    finished: number;
    delivered: number;
    partial: number;
    returned: number;
    successRate: number | null;
}

interface Delivery {
    finished: number;
    delivered: number;
    partial: number;
    returned: number;
    successRate: number | null;
    returnRate: number | null;
    series: Array<{ from: string; to: string; finished: number; delivered: number; returned: number }>;
    districts: Row[];
    couriers: Row[];
    returnReasons: Array<{ key: string; count: number }>;
}

const QUERY = `query ($input: BdReportInput!) {
    bdReportDelivery(input: $input) {
        finished delivered partial returned successRate returnRate
        series { from to finished delivered returned }
        districts { key name finished delivered partial returned successRate }
        couriers { key name finished delivered partial returned successRate }
        returnReasons { key count }
    }
}`;

const PAGE_SIZE = 10;
const LIST_MAX = 8;

/** Delivery: success overall, per period, by district and by courier, and why parcels came back. */
export function DeliveryTab({ range }: ReportTabProps) {
    const m = useMessages();
    const r = m.reports;
    const d = r.delivery;
    const n = m.common.number;
    const digits = useDigits();
    const percent = usePercent();
    const { grouping, setGrouping, options } = useReportGrouping(range);
    const query = useReport<Delivery>('bdReportDelivery', QUERY, range, { groupBy: grouping });
    const [page, setPage] = useState(1);

    /** Rows as a ranked list: the bar is how many finished, the figure the success rate. */
    const successList = (rows: Row[], title: string) => {
        const rest = rows.slice(LIST_MAX);
        const restFinished = rest.reduce((sum, row) => sum + row.finished, 0);
        const restDelivered = rest.reduce((sum, row) => sum + row.delivered, 0);
        return (
            <BarList
                ordered
                title={title}
                empty={d.empty}
                max={LIST_MAX}
                items={rows.map(row => ({
                    key: row.key ?? '',
                    label: row.name,
                    value: row.finished,
                    text: percent(row.successRate),
                    secondary: d.deliveredOf(row.delivered, row.finished),
                }))}
                others={{
                    label: r.others,
                    text: () => percent(restFinished > 0 ? restDelivered / restFinished : null),
                    secondary: () => d.deliveredOf(restDelivered, restFinished),
                }}
            />
        );
    };

    const columns: Column<Row>[] = [
        { key: 'name', header: d.district, cell: row => <span className="break-words">{row.name}</span> },
        {
            key: 'finished',
            header: d.finished,
            className: 'text-right tabular-nums',
            cell: row => n(row.finished),
        },
        {
            key: 'delivered',
            header: d.delivered,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => n(row.delivered),
        },
        {
            key: 'returned',
            header: d.returned,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => n(row.returned),
        },
        {
            key: 'success',
            header: d.success,
            className: 'text-right tabular-nums',
            cell: row => percent(row.successRate),
        },
    ];

    return (
        <ReportState query={query}>
            {data => {
                const bars = data.series.map(point => ({
                    label: digits(periodLabel(point, grouping)),
                    value: point.finished,
                    text: d.finishedText(point.finished, point.delivered),
                }));
                const top = bars.reduce((best, bar) => (bar.value > best.value ? bar : best), {
                    value: -1,
                    text: '',
                });
                const current = Math.min(page, Math.max(1, Math.ceil(data.districts.length / PAGE_SIZE)));
                return (
                    <>
                        <div className={TILES}>
                            <StatTile label={d.success} value={percent(data.successRate)} />
                            <StatTile label={d.finished} value={n(data.finished)} />
                            <StatTile
                                label={d.delivered}
                                value={n(data.delivered)}
                                hint={data.partial > 0 ? d.partlyHint(data.partial) : undefined}
                            />
                            <StatTile
                                label={d.returned}
                                value={n(data.returned)}
                                hint={d.returnHint(percent(data.returnRate))}
                            />
                        </div>
                        <Card>
                            <CardHeader
                                title={d.chart[grouping]}
                                actions={
                                    <ReportChoice
                                        label={r.showBy}
                                        value={grouping}
                                        options={options.map(option => ({
                                            value: option,
                                            label: r.groupings[option],
                                        }))}
                                        onChange={setGrouping}
                                    />
                                }
                            />
                            <CardBody>
                                {data.finished === 0 ? (
                                    <ReportEmpty text={d.empty} />
                                ) : (
                                    <BarChart
                                        data={bars}
                                        title={d.chart[grouping]}
                                        maxLabel={r.highest(top.text)}
                                        hideTitle
                                    />
                                )}
                            </CardBody>
                        </Card>
                        <div className={PAIR}>
                            <Card>
                                <CardHeader title={d.byDistrict} />
                                <CardBody>{successList(data.districts, d.byDistrict)}</CardBody>
                            </Card>
                            <div className="space-y-4">
                                <Card>
                                    <CardHeader title={d.byCourier} />
                                    <CardBody>{successList(data.couriers, d.byCourier)}</CardBody>
                                </Card>
                                <Card>
                                    <CardHeader title={d.returnReasons} />
                                    <CardBody>
                                        <BarList
                                            title={d.returnReasons}
                                            empty={d.noReturns}
                                            items={data.returnReasons.map(row => ({
                                                key: row.key,
                                                label:
                                                    row.key === 'notReceived'
                                                        ? d.notReceived
                                                        : (m.returns.reasons[row.key] ?? row.key),
                                                value: row.count,
                                                text: n(row.count),
                                            }))}
                                        />
                                    </CardBody>
                                </Card>
                            </div>
                        </div>
                        {data.districts.length > LIST_MAX && (
                            <section className="space-y-2">
                                <h2 className="text-[15px] font-semibold">{d.allDistricts}</h2>
                                <ListPage
                                    rows={data.districts.slice(
                                        (current - 1) * PAGE_SIZE,
                                        current * PAGE_SIZE,
                                    )}
                                    rowId={row => row.key ?? row.name}
                                    columns={columns}
                                    pagination={{
                                        page: current,
                                        pageSize: PAGE_SIZE,
                                        total: data.districts.length,
                                        onChange: setPage,
                                    }}
                                    empty={null}
                                />
                            </section>
                        )}
                        <ReportHelp text={r.help.delivery} />
                    </>
                );
            }}
        </ReportState>
    );
}
