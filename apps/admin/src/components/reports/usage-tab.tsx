import { useMessages } from '../../lib/i18n';
import { useDigits } from '../form/inputs';
import { BarChart } from '../ui/bar-chart';
import { BarList } from '../ui/bar-list';
import { Card, CardBody, CardHeader } from '../ui/misc';
import { StatTile } from '../ui/stat';
import { periodLabel } from './report-format';
import { ReportHelp } from './report-help';
import { useReportGrouping } from './report-params';
import { ReportChoice, ReportEmpty, ReportState, TILES, useReport } from './report-parts';
import type { ReportTabProps } from './report-range';

interface Usage {
    messages: number;
    segments: number;
    series: Array<{ from: string; to: string; messages: number; segments: number }>;
    types: Array<{ event: string; messages: number; segments: number }>;
}

const QUERY = `query ($input: BdReportInput!) {
    bdReportUsage(input: $input) {
        messages segments
        series { from to messages segments }
        types { event messages segments }
    }
}`;

/** Usage: SMS sent per day, week or month, and by kind of message. */
export function UsageTab({ range }: ReportTabProps) {
    const m = useMessages();
    const r = m.reports;
    const u = r.usage;
    const n = m.common.number;
    const digits = useDigits();
    const { grouping, setGrouping, options } = useReportGrouping(range);
    const query = useReport<Usage>('bdReportUsage', QUERY, range, { groupBy: grouping });
    const eventLabel = (event: string) => (m.sms.events as Record<string, string>)[event] ?? event;

    return (
        <ReportState query={query}>
            {data => {
                const bars = data.series.map(point => ({
                    label: digits(periodLabel(point, grouping)),
                    value: point.messages,
                    text: u.line(point.messages, point.segments),
                }));
                const top = bars.reduce((best, bar) => (bar.value > best.value ? bar : best), {
                    value: -1,
                    text: '',
                });
                return (
                    <>
                        <div className={TILES}>
                            <StatTile label={u.messages} value={n(data.messages)} />
                            <StatTile label={u.segments} value={n(data.segments)} hint={u.segmentsHint} />
                        </div>
                        <Card>
                            <CardHeader
                                title={u.chart[grouping]}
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
                                {data.messages === 0 ? (
                                    <ReportEmpty text={u.empty} />
                                ) : (
                                    <BarChart
                                        data={bars}
                                        title={u.chart[grouping]}
                                        maxLabel={r.highest(top.text)}
                                        hideTitle
                                    />
                                )}
                            </CardBody>
                        </Card>
                        <Card>
                            <CardHeader title={u.byType} />
                            <CardBody>
                                <BarList
                                    title={u.byType}
                                    empty={u.empty}
                                    items={data.types.map(type => ({
                                        key: type.event,
                                        label: eventLabel(type.event),
                                        value: type.messages,
                                        text: u.sms(type.messages),
                                        secondary: u.parts(type.segments),
                                    }))}
                                />
                            </CardBody>
                        </Card>
                        <ReportHelp text={r.help.usage} />
                    </>
                );
            }}
        </ReportState>
    );
}
