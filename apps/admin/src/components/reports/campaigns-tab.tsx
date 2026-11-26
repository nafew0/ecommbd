import { useState } from 'react';
import { useFormat } from '../../lib/format';
import { useMessages } from '../../lib/i18n';
import { type Column, ListPage } from '../list-page';
import { BarList } from '../ui/bar-list';
import { Card, CardBody, CardHeader } from '../ui/misc';
import { StatTile } from '../ui/stat';
import { ReportHelp } from './report-help';
import { CAMPAIGNS_BY, type CampaignsBy, useCampaignsBy } from './report-params';
import { ReportChoice, ReportEmpty, ReportState, TILES, usePercent, useReport } from './report-parts';
import type { ReportTabProps } from './report-range';

interface Row {
    label: string;
    orders: number;
    cancelled: number;
    finished: number;
    delivered: number;
    deliveryRate: number | null;
    value: number;
    deliveredRevenue: number;
}

interface Campaigns {
    by: CampaignsBy;
    orders: number;
    delivered: number;
    deliveredRevenue: number;
    rows: Row[];
}

const QUERY = `query ($input: BdReportInput!, $by: BdReportCampaignsBy) {
    bdReportCampaigns(input: $input, by: $by) {
        by orders delivered deliveredRevenue
        rows { label orders cancelled finished delivered deliveryRate value deliveredRevenue }
    }
}`;

const PAGE_SIZE = 20;

/** Campaigns: delivered revenue by campaign, sales page or first page visited. */
export function CampaignsTab({ range }: ReportTabProps) {
    const m = useMessages();
    const r = m.reports;
    const c = r.campaigns;
    const format = useFormat();
    const percent = usePercent();
    const n = m.common.number;
    const [by, setBy] = useCampaignsBy();
    const query = useReport<Campaigns>('bdReportCampaigns', QUERY, range, { by });
    const [page, setPage] = useState(1);
    const shown = query.data?.by ?? by;

    const columns: Column<Row>[] = [
        {
            key: 'label',
            header: c.column[shown],
            cell: row => <span className="block min-w-0 wrap-anywhere">{row.label}</span>,
        },
        { key: 'orders', header: c.orders, className: 'text-right tabular-nums', cell: row => n(row.orders) },
        {
            key: 'delivered',
            header: c.delivered,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => n(row.delivered),
        },
        {
            key: 'rate',
            header: c.deliveryRate,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => percent(row.deliveryRate),
        },
        {
            key: 'value',
            header: c.value,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => format.money(row.value),
        },
        {
            key: 'revenue',
            header: c.deliveredRevenue,
            className: 'text-right font-semibold tabular-nums',
            cell: row => format.money(row.deliveredRevenue),
        },
    ];

    return (
        <ReportState query={query}>
            {data => {
                const current = Math.min(page, Math.max(1, Math.ceil(data.rows.length / PAGE_SIZE)));
                return (
                    <>
                        <div className={TILES}>
                            <StatTile
                                label={c.deliveredRevenue}
                                value={format.money(data.deliveredRevenue)}
                            />
                            <StatTile label={c.orders} value={n(data.orders)} />
                            <StatTile label={c.delivered} value={n(data.delivered)} />
                        </div>
                        <Card>
                            <CardHeader
                                title={c.top}
                                actions={
                                    <ReportChoice
                                        label={r.showBy}
                                        value={by}
                                        options={CAMPAIGNS_BY.map(value => ({ value, label: c.by[value] }))}
                                        onChange={value => {
                                            setBy(value);
                                            setPage(1);
                                        }}
                                    />
                                }
                            />
                            <CardBody>
                                {data.rows.length === 0 ? (
                                    <ReportEmpty text={c.empty} />
                                ) : (
                                    <BarList
                                        ordered
                                        title={c.top}
                                        empty={c.empty}
                                        items={data.rows.slice(0, 10).map((row, index) => ({
                                            key: `${index}-${row.label}`,
                                            label: row.label,
                                            value: row.deliveredRevenue,
                                            text: format.money(row.deliveredRevenue),
                                            secondary: c.ordersCount(row.orders),
                                        }))}
                                    />
                                )}
                            </CardBody>
                        </Card>
                        {data.rows.length > 0 && (
                            <ListPage
                                rows={data.rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)}
                                rowId={row => `${data.rows.indexOf(row)}-${row.label}`}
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
                        <ReportHelp text={r.help.campaigns} />
                    </>
                );
            }}
        </ReportState>
    );
}
