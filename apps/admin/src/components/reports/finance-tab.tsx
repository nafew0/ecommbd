import { useFormat } from '../../lib/format';
import { useMessages } from '../../lib/i18n';
import { type Column, ListPage } from '../list-page';
import { BarList } from '../ui/bar-list';
import { Card, CardBody, CardHeader } from '../ui/misc';
import { StatTile } from '../ui/stat';
import { ReportHelp } from './report-help';
import { ReportState, TILES, useReport } from './report-parts';
import type { ReportTabProps } from './report-range';

interface Row {
    courier: string | null;
    name: string;
    orders: number;
    reconciled: number;
    notReconciled: number;
    codCollected: number;
    deliveryCharges: number;
    codCharges: number;
    returnCharges: number;
    netCod: number;
}

interface Finance {
    totals: Row;
    couriers: Row[];
}

const FIELDS =
    'courier name orders reconciled notReconciled codCollected deliveryCharges codCharges returnCharges netCod';
const QUERY = `query ($input: BdReportInput!) {
    bdReportFinance(input: $input) { totals { ${FIELDS} } couriers { ${FIELDS} } }
}`;

/** Finance (ReadFinance): COD collected, courier charges and net COD of the orders that finished. */
export function FinanceTab({ range }: ReportTabProps) {
    const m = useMessages();
    const r = m.reports;
    const f = r.finance;
    const format = useFormat();
    const n = m.common.number;
    const query = useReport<Finance>('bdReportFinance', QUERY, range);
    const charges = (row: Row) => row.deliveryCharges + row.codCharges + row.returnCharges;

    const columns: Column<Row>[] = [
        { key: 'courier', header: f.courier, cell: row => row.name },
        {
            key: 'orders',
            header: f.orders,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => n(row.orders),
        },
        {
            key: 'collected',
            header: f.codCollected,
            className: 'text-right tabular-nums',
            cell: row => format.money(row.codCollected),
        },
        {
            key: 'charges',
            header: f.charges,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => format.money(charges(row)),
        },
        {
            key: 'net',
            header: f.netCod,
            className: 'text-right font-semibold tabular-nums',
            cell: row => format.money(row.netCod),
        },
        {
            key: 'open',
            header: f.notReconciled,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => n(row.notReconciled),
        },
    ];

    return (
        <ReportState query={query}>
            {data => (
                <>
                    <div className={TILES}>
                        <StatTile label={f.codCollected} value={format.money(data.totals.codCollected)} />
                        <StatTile
                            label={f.charges}
                            value={format.money(charges(data.totals))}
                            hint={f.chargesHint(
                                format.money(data.totals.deliveryCharges),
                                format.money(data.totals.codCharges),
                                format.money(data.totals.returnCharges),
                            )}
                        />
                        <StatTile label={f.netCod} value={format.money(data.totals.netCod)} />
                        <StatTile
                            label={f.notReconciled}
                            value={n(data.totals.notReconciled)}
                            hint={f.notReconciledHint(data.totals.orders)}
                            tone={data.totals.notReconciled > 0 ? 'attention' : 'plain'}
                        />
                    </div>
                    <Card>
                        <CardHeader title={f.byCourier} />
                        <CardBody>
                            <BarList
                                title={f.byCourier}
                                empty={f.empty}
                                items={data.couriers.map(row => ({
                                    key: row.courier ?? row.name,
                                    label: row.name,
                                    value: row.netCod,
                                    text: format.money(row.netCod),
                                    secondary: r.campaigns.ordersCount(row.orders),
                                }))}
                            />
                        </CardBody>
                    </Card>
                    {data.couriers.length > 0 && (
                        <ListPage
                            rows={data.couriers}
                            rowId={row => row.courier ?? row.name}
                            columns={columns}
                            empty={null}
                        />
                    )}
                    <ReportHelp text={r.help.finance} />
                </>
            )}
        </ReportState>
    );
}
