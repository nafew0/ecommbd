import { useQuery } from '@tanstack/react-query';
import { adminApi } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import type { OrderRisk } from '../../lib/orders';
import { useDigits } from '../form/inputs';
import { RiskBadge } from '../orders/risk-badge';
import { Card, CardBody, CardHeader, Skeleton } from '../ui/misc';

interface CourierRow {
    courier: string;
    status: string;
    total: number;
    delivered: number;
    rate: number | null;
}

interface Score {
    own: { total: number; delivered: number; returned: number; cancelled: number; rate: number | null };
    couriers: CourierRow[];
    total: number;
    delivered: number;
    rate: number | null;
    pending: boolean;
    risk: OrderRisk | null;
}

const SCORE = `query ($orderId: ID!) {
    bdCourierScore(orderId: $orderId) {
        own { total delivered returned cancelled rate }
        couriers { courier status total delivered rate }
        total delivered rate pending
        risk { score level reasons { code count } }
    }
}`;

/** While a courier is still being asked, look again every 2 seconds, for half a minute at most. */
const MAX_LOOKS = 15;

function useCourierScore(orderId: string) {
    const { can } = useAuth();
    return useQuery({
        queryKey: ['courierScore', orderId],
        queryFn: () =>
            adminApi<{ bdCourierScore: Score | null }>(SCORE, { orderId }).then(r => r.bdCourierScore),
        // The server refuses without ReadRisk; don't ask.
        enabled: can('ReadRisk'),
        staleTime: 5 * 60_000,
        refetchInterval: query =>
            query.state.data?.pending && query.state.dataUpdateCount < MAX_LOOKS ? 2_000 : false,
    });
}

/** A courier reason in the combined risk means courier history changed the order's own score. */
const changedByCouriers = (risk: OrderRisk | null) =>
    !!risk?.reasons.some(reason => reason.code === 'courierReturns' || reason.code === 'courierDelivered');

/**
 * The courier score card on the order page (roadmap phase 25): for the order's phone, the delivery
 * rate over its parcels here and at the couriers, this store's own history, what each courier with
 * a lookup turned on says, and the risk score with courier history on top. Couriers are asked in
 * the background: a slow or failing one shows as "checking" or "couldn't check" and never holds
 * the page. Only staff with ReadRisk see it (the server checks).
 */
export function CourierScoreCard({ orderId }: { orderId: string }) {
    const { messages: m } = useI18n();
    const s = m.couriers2.score;
    const digits = useDigits();
    const { can } = useAuth();
    const query = useCourierScore(orderId);
    if (!can('ReadRisk') || query.isError) return null;
    const score = query.data;
    return (
        <Card data-testid="courier-score">
            <CardHeader title={s.title} />
            <CardBody className="space-y-3 text-sm">
                {!score ? (
                    <Skeleton className="h-16 w-full" />
                ) : (
                    <>
                        {score.rate === null ? (
                            <p className="text-ink-muted">{s.noHistory}</p>
                        ) : (
                            <div>
                                <p className="text-2xl leading-tight font-semibold tabular-nums">
                                    {s.rate(digits(score.rate))}
                                </p>
                                <p className="text-[13px] text-ink-muted">{s.parcels(digits(score.total))}</p>
                            </div>
                        )}
                        <dl className="space-y-2 border-t border-line pt-3">
                            <div>
                                <dt className="text-[13px] text-ink-muted">{s.ownStore}</dt>
                                <dd>
                                    {score.own.total === 0
                                        ? s.ownNone
                                        : s.own(
                                              digits(score.own.total),
                                              digits(score.own.delivered),
                                              digits(score.own.returned),
                                              digits(score.own.cancelled),
                                          )}
                                </dd>
                            </div>
                            {score.couriers.map(row => (
                                <div key={row.courier} data-testid={`courier-score-${row.courier}`}>
                                    <dt className="text-[13px] text-ink-muted">
                                        {m.couriers.names[row.courier] ?? row.courier}
                                    </dt>
                                    <dd className={row.status === 'error' ? 'text-ink-muted' : undefined}>
                                        {row.status === 'ok'
                                            ? s.courier(
                                                  digits(row.delivered),
                                                  digits(row.total),
                                                  digits(row.rate ?? 0),
                                              )
                                            : (s.statuses[row.status] ?? row.status)}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                        {score.couriers.length === 0 && (
                            <p className="text-[13px] text-ink-muted">{s.noLookups}</p>
                        )}
                        {changedByCouriers(score.risk) && score.risk && (
                            <div className="space-y-1 border-t border-line pt-3">
                                <p className="text-[13px] text-ink-muted">
                                    {s.combinedRisk(digits(score.risk.score))}
                                </p>
                                <RiskBadge risk={score.risk} />
                            </div>
                        )}
                    </>
                )}
            </CardBody>
        </Card>
    );
}

/**
 * The same numbers as one risk panel on a confirmation queue card: the delivery rate, this store's
 * and each courier's share, and, when courier history changes it, the combined risk score with its
 * reasons. Shows nothing until there is something to say.
 */
export function CourierScorePanel({ orderId }: { orderId: string }) {
    const { messages: m } = useI18n();
    const s = m.couriers2.score;
    const digits = useDigits();
    const query = useCourierScore(orderId);
    const score = query.data;
    if (!score) return null;
    const rows = score.couriers.filter(row => row.status === 'ok' || row.status === 'pending');
    if (score.rate === null && rows.length === 0) return null;
    return (
        <div
            className="mt-3 space-y-1 rounded-md bg-surface-muted px-3 py-2 text-sm"
            data-testid="courier-score-panel"
        >
            <p className="flex flex-wrap gap-x-3 gap-y-1">
                {score.rate !== null && (
                    <span className="font-medium">{s.compact(digits(score.rate), digits(score.total))}</span>
                )}
                {score.own.delivered + score.own.returned > 0 && (
                    <span className="text-ink-muted">
                        {s.ownStore}: {digits(score.own.delivered)}/
                        {digits(score.own.delivered + score.own.returned)}
                    </span>
                )}
                {rows.map(row => (
                    <span key={row.courier} className="text-ink-muted">
                        {m.couriers.names[row.courier] ?? row.courier}:{' '}
                        {row.status === 'ok'
                            ? `${digits(row.delivered)}/${digits(row.total)}`
                            : s.statuses.pending}
                    </span>
                ))}
            </p>
            {changedByCouriers(score.risk) && score.risk && (
                <p className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] text-ink-muted">
                        {s.combinedRisk(digits(score.risk.score))}
                    </span>
                    <RiskBadge risk={score.risk} />
                </p>
            )}
        </div>
    );
}
