import { BD_ORDER_STATUSES, type BdOrderStatus } from '@ecommbd/shared/order-status';
import { useMessages } from '../../lib/i18n';
import { BarList } from '../ui/bar-list';
import { Card, CardBody, CardHeader } from '../ui/misc';
import { StatTile } from '../ui/stat';
import { ReportHelp } from './report-help';
import { PAIR, ReportState, TILES, usePercent, useReport } from './report-parts';
import type { ReportTabProps } from './report-range';

interface Count {
    key: string;
    count: number;
}

interface Orders {
    placed: number;
    statuses: Count[];
    cancelled: number;
    cancelReasons: Count[];
    fake: number;
    fakeRate: number | null;
}

const QUERY = `query ($input: BdReportInput!) {
    bdReportOrders(input: $input) {
        placed cancelled fake fakeRate
        statuses { key count }
        cancelReasons { key count }
    }
}`;

/** Orders: the orders placed in the range by their status now, why they were cancelled, and the fake-order rate. */
export function OrdersTab({ range }: ReportTabProps) {
    const m = useMessages();
    const r = m.reports;
    const o = r.orders;
    const n = m.common.number;
    const percent = usePercent();
    const query = useReport<Orders>('bdReportOrders', QUERY, range);
    const statusLabel = (key: string) =>
        (BD_ORDER_STATUSES as readonly string[]).includes(key)
            ? m.orders.statuses[key as BdOrderStatus]
            : o.other;
    const reasonLabel = (key: string) =>
        (m.orders.cancelReasons as Record<string, string>)[key] ?? m.orders.cancelReasons.other;

    return (
        <ReportState query={query}>
            {data => {
                const share = (count: number, whole: number) => percent(whole > 0 ? count / whole : null);
                return (
                    <>
                        <div className={TILES}>
                            <StatTile label={o.placed} value={n(data.placed)} />
                            <StatTile
                                label={o.cancelled}
                                value={n(data.cancelled)}
                                hint={o.cancelledHint(share(data.cancelled, data.placed))}
                            />
                            <StatTile
                                label={o.fakeRate}
                                value={percent(data.fakeRate)}
                                hint={o.fakeHint(data.fake)}
                            />
                        </div>
                        <div className={PAIR}>
                            <Card>
                                <CardHeader title={o.byStatus} />
                                <CardBody>
                                    <BarList
                                        ordered
                                        title={o.byStatus}
                                        empty={r.noData}
                                        items={
                                            data.placed === 0
                                                ? []
                                                : data.statuses
                                                      // Imported statuses only when there are any.
                                                      .filter(row => row.key !== 'other' || row.count > 0)
                                                      .map(row => ({
                                                          key: row.key,
                                                          label: statusLabel(row.key),
                                                          value: row.count,
                                                          text: n(row.count),
                                                          secondary: share(row.count, data.placed),
                                                      }))
                                        }
                                    />
                                </CardBody>
                            </Card>
                            <Card>
                                <CardHeader title={o.cancelReasons} />
                                <CardBody>
                                    <BarList
                                        title={o.cancelReasons}
                                        empty={o.noCancellations}
                                        items={data.cancelReasons.map(row => ({
                                            key: row.key,
                                            label: reasonLabel(row.key),
                                            value: row.count,
                                            text: n(row.count),
                                            secondary: share(
                                                row.count,
                                                data.cancelReasons.reduce((sum, item) => sum + item.count, 0),
                                            ),
                                        }))}
                                    />
                                </CardBody>
                            </Card>
                        </div>
                        <ReportHelp text={r.help.orders} />
                    </>
                );
            }}
        </ReportState>
    );
}
