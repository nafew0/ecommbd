import { useMessages } from '../../lib/i18n';
import { BarList } from '../ui/bar-list';
import { Card, CardBody, CardHeader } from '../ui/misc';
import { StatTile } from '../ui/stat';
import { ReportHelp } from './report-help';
import { PAIR, ReportState, TILES, usePercent, useReport } from './report-parts';
import type { ReportTabProps } from './report-range';

interface Customers {
    customers: number;
    returning: number;
    new: number;
    repeatRate: number | null;
    incompleteStarted: number;
    incompleteRecovered: number;
    incompleteConverted: number;
    incompleteOpen: number;
    recoveryRate: number | null;
}

const QUERY = `query ($input: BdReportInput!) {
    bdReportCustomers(input: $input) {
        customers returning new repeatRate
        incompleteStarted incompleteRecovered incompleteConverted incompleteOpen recoveryRate
    }
}`;

/** Customers: new and returning customers, and incomplete orders won back. */
export function CustomersTab({ range }: ReportTabProps) {
    const m = useMessages();
    const r = m.reports;
    const c = r.customers;
    const n = m.common.number;
    const percent = usePercent();
    const query = useReport<Customers>('bdReportCustomers', QUERY, range);

    return (
        <ReportState query={query}>
            {data => {
                const share = (count: number, whole: number) => percent(whole > 0 ? count / whole : null);
                const row = (key: string, label: string, count: number, whole: number) => ({
                    key,
                    label,
                    value: count,
                    text: n(count),
                    secondary: share(count, whole),
                });
                return (
                    <>
                        <div className={TILES}>
                            <StatTile label={c.customers} value={n(data.customers)} />
                            <StatTile
                                label={c.returning}
                                value={n(data.returning)}
                                hint={c.repeatHint(percent(data.repeatRate))}
                            />
                            <StatTile label={c.new} value={n(data.new)} />
                            <StatTile
                                label={c.incompleteStarted}
                                value={n(data.incompleteStarted)}
                                hint={c.recoveryHint(percent(data.recoveryRate))}
                            />
                        </div>
                        <div className={PAIR}>
                            <Card>
                                <CardHeader title={c.whoOrdered} />
                                <CardBody>
                                    <BarList
                                        ordered
                                        title={c.whoOrdered}
                                        empty={c.empty}
                                        items={
                                            data.customers === 0
                                                ? []
                                                : [
                                                      row('new', c.new, data.new, data.customers),
                                                      row(
                                                          'returning',
                                                          c.returning,
                                                          data.returning,
                                                          data.customers,
                                                      ),
                                                  ]
                                        }
                                    />
                                </CardBody>
                            </Card>
                            <Card>
                                <CardHeader title={c.incomplete} />
                                <CardBody>
                                    <BarList
                                        ordered
                                        title={c.incomplete}
                                        empty={r.noData}
                                        items={
                                            data.incompleteStarted === 0
                                                ? []
                                                : [
                                                      row(
                                                          'recovered',
                                                          c.recovered,
                                                          data.incompleteRecovered,
                                                          data.incompleteStarted,
                                                      ),
                                                      row(
                                                          'converted',
                                                          c.converted,
                                                          data.incompleteConverted,
                                                          data.incompleteStarted,
                                                      ),
                                                      row(
                                                          'open',
                                                          c.open,
                                                          data.incompleteOpen,
                                                          data.incompleteStarted,
                                                      ),
                                                  ]
                                        }
                                    />
                                </CardBody>
                            </Card>
                        </div>
                        <ReportHelp text={r.help.customers} />
                    </>
                );
            }}
        </ReportState>
    );
}
