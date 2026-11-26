import type { ReactNode } from 'react';
import { vitalRating } from '@ecommbd/shared/reports';
import { useMessages } from '../../lib/i18n';
import { type Column, ListPage } from '../list-page';
import { useDigits } from '../form/inputs';
import { Card, CardBody, CardHeader } from '../ui/misc';
import { StatTile } from '../ui/stat';
import { overallVitals, VITAL_NAMES, type VitalName, vitalText } from './report-format';
import { ReportHelp } from './report-help';
import { ReportEmpty, ReportState, TILES, useReport } from './report-parts';
import type { ReportTabProps } from './report-range';

interface Vital {
    route: string;
    name: string;
    samples: number;
    p75: number;
    rating: string;
}

interface Speed {
    pages: Vital[];
}

const QUERY = `query ($input: BdReportInput!) {
    bdReportSpeed(input: $input) { pages { route name samples p75 rating } }
}`;

const TONES: Record<string, string> = { good: 'text-ok', needsWork: 'text-warn', poor: 'text-danger' };

interface PageRow {
    route: string;
    samples: number;
    vitals: Partial<Record<VitalName, Vital>>;
}

/** Speed: real shoppers' loading, tap response and layout jumps, rated good, needs work or poor. */
export function SpeedTab({ range }: ReportTabProps) {
    const m = useMessages();
    const r = m.reports;
    const s = r.speed;
    const n = m.common.number;
    const digits = useDigits();
    const query = useReport<Speed>('bdReportSpeed', QUERY, range);

    const value = (name: string, p75: number) => {
        const text = vitalText(name, p75);
        const shown = digits(text.value);
        return text.unit === 'seconds' ? s.seconds(shown) : text.unit === 'ms' ? s.ms(shown) : shown;
    };
    const ratingLabel = (rating: string) => (s.ratings as Record<string, string>)[rating] ?? rating;
    /** A figure in its rating's colour, with the rating in words (colour alone says nothing to some). */
    const rated = (name: string, p75: number, rating: string): ReactNode => (
        <span className={TONES[rating]}>
            <span className="font-semibold">{value(name, p75)}</span>
            <span className="block text-xs">{ratingLabel(rating)}</span>
        </span>
    );
    const routeLabel = (route: string) => (s.routes as Record<string, string>)[route] ?? route;

    const columns: Column<PageRow>[] = [
        { key: 'route', header: s.pageType, cell: row => routeLabel(row.route) },
        ...VITAL_NAMES.map((name): Column<PageRow> => ({
            key: name,
            header: name,
            className: 'text-right tabular-nums',
            hideOnMobile: name === 'CLS',
            cell: row => {
                const vital = row.vitals[name];
                return vital ? rated(name, vital.p75, vital.rating) : '—';
            },
        })),
        {
            key: 'samples',
            header: s.visits,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => n(row.samples),
        },
    ];

    return (
        <ReportState query={query}>
            {data => {
                const overall = overallVitals(data.pages);
                const rows = new Map<string, PageRow>();
                for (const vital of data.pages) {
                    const row = rows.get(vital.route) ?? { route: vital.route, samples: 0, vitals: {} };
                    row.vitals[vital.name as VitalName] = vital;
                    row.samples = Math.max(row.samples, vital.samples);
                    rows.set(vital.route, row);
                }
                return (
                    <>
                        <p className="max-w-prose text-sm text-ink-muted">{s.intro}</p>
                        {data.pages.length === 0 ? (
                            <Card>
                                <CardBody>
                                    <ReportEmpty text={s.empty} />
                                </CardBody>
                            </Card>
                        ) : (
                            <>
                                <div className={TILES}>
                                    {VITAL_NAMES.map(name => {
                                        const figure = overall.get(name);
                                        const rating = figure
                                            ? (vitalRating(name, figure.p75) ?? 'good')
                                            : null;
                                        return (
                                            <StatTile
                                                key={name}
                                                label={s.metrics[name]}
                                                value={
                                                    figure && rating ? (
                                                        <span className={TONES[rating]}>
                                                            {value(name, figure.p75)}
                                                        </span>
                                                    ) : (
                                                        '—'
                                                    )
                                                }
                                                hint={
                                                    figure && rating
                                                        ? `${ratingLabel(rating)} · ${s.visitsHint(figure.samples)}`
                                                        : undefined
                                                }
                                            />
                                        );
                                    })}
                                </div>
                                <section className="space-y-2">
                                    <h2 className="text-[15px] font-semibold">{s.byPage}</h2>
                                    <ListPage
                                        rows={[...rows.values()]}
                                        rowId={row => row.route}
                                        columns={columns}
                                        empty={null}
                                    />
                                </section>
                            </>
                        )}
                        <Card>
                            <CardHeader title={r.howCounted} />
                            <CardBody>
                                <dl className="space-y-2 text-sm">
                                    {VITAL_NAMES.map(name => (
                                        <div key={name}>
                                            <dt className="font-medium">{s.metrics[name]}</dt>
                                            <dd className="text-ink-muted">{s.explain[name]}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </CardBody>
                        </Card>
                        <ReportHelp text={r.help.speed} />
                    </>
                );
            }}
        </ReportState>
    );
}
