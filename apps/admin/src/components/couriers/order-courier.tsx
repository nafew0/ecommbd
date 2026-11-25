import {
    COURIER_SERVICES,
    LIVE_BOOKING_STATUSES,
    outcomeMovesOn,
    type CourierOutcome,
} from '@ecommbd/shared/couriers';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { adminApi } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useConfirm } from '../../lib/confirm';
import { useFormat } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import { useAgo } from '../../lib/orders';
import { useToast } from '../../lib/toast';
import { Field } from '../form/field';
import { Button } from '../ui/button';
import { Input, Select } from '../ui/input';
import { Badge, type BadgeTone, Card, CardBody, CardHeader } from '../ui/misc';

interface Booking {
    id: string;
    courier: string;
    courierName: string | null;
    invoice: string | null;
    status: string;
    consignmentId: string | null;
    trackingCode: string | null;
    trackingUrl: string | null;
    codAmount: number;
    newCodAmount: number | null;
    waitingForCourier: boolean;
    deliveryFee: number | null;
    outcome: string;
    courierStatus: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    events: Array<{ at: string; source: string; status: string }>;
}

const FIELDS = `id courier courierName invoice status consignmentId trackingCode trackingUrl codAmount newCodAmount waitingForCourier deliveryFee outcome courierStatus errorCode errorMessage events { at source status }`;
const BOOKING = `query ($orderId: ID!) { bdCourierBooking(orderId: $orderId) { ${FIELDS} } }`;
const RESULT = `... on BdCourierBooking { ${FIELDS} } ... on BdCourierError { reason message detail }`;
const BOOK = `mutation ($orderId: ID!, $courier: String) { bookBdCourier(orderId: $orderId, courier: $courier) { ${RESULT} } }`;
const MANUAL = `mutation ($orderId: ID!, $courierName: String, $trackingCode: String!, $courier: String, $service: String) {
    markBdCourierBooked(orderId: $orderId, courierName: $courierName, trackingCode: $trackingCode, courier: $courier, service: $service) { ${RESULT} }
}`;
const MOVE = `mutation ($orderId: ID!, $outcome: String!) { setBdCourierManualStatus(orderId: $orderId, outcome: $outcome) { ${RESULT} } }`;
const OPTIONS = `query ($orderId: ID) { bdCourierOptions(orderId: $orderId) { defaultCourier couriers { code name manual } } }`;

interface CourierOptions {
    defaultCourier: string | null;
    couriers: Array<{ code: string; name: string | null; manual: boolean }>;
}

/** Couriers whose API cancels a parcel: "cancel" asks the courier instead of staff doing it in its panel. */
const CANCELS_BY_API = ['redx'];
const MOVES: CourierOutcome[] = ['pickedUp', 'delivered', 'returned'];
const CANCEL = `mutation ($orderId: ID!) { cancelBdCourierBooking(orderId: $orderId) { ${RESULT} } }`;
const CHECK = `mutation ($orderId: ID!) { checkBdCourierStatus(orderId: $orderId) { ${FIELDS} } }`;
const RESOLVE = `mutation ($orderId: ID!, $consignmentId: String) {
    resolveBdCourierBooking(orderId: $orderId, consignmentId: $consignmentId) { ${RESULT} }
}`;
const CONFIRM_COD = `mutation ($orderId: ID!) { confirmBdCourierCodUpdated(orderId: $orderId) { ${RESULT} } }`;

type Result = Booking | { reason: string; message: string; detail?: string | null };

const TONES: Record<string, BadgeTone> = {
    booked: 'amber',
    pickedUp: 'indigo',
    delivered: 'green',
    partiallyDelivered: 'teal',
    returned: 'orange',
    cancelled: 'slate',
    note: 'slate',
};

/** Couriers the server can ask about an order by its number after an unclear booking (Steadfast). */
const LOOKS_UP_BY_INVOICE = ['steadfast'];

/**
 * The order's courier (roadmap phase 19): book it (Confirmed or Packed), its consignment and status,
 * the courier's tracking page, "Check status now", cancel before pickup, and a booking made by hand
 * when a courier's system is down. Phase 25: RedX; the courier the store's rules suggest is chosen
 * to start with; the store's own courier and Forces Courier are booked by hand with a reference
 * number, and staff move such a parcel (picked up, delivered, returned). A booking with no clear answer from the courier stays live
 * ("not confirmed yet"): checked again with the courier, or (Pathao) staff look in its panel and
 * say. When the cash to collect changes after booking, staff are asked to change it at the courier.
 * The server checks BookCourier; buttons only follow it.
 */
export function OrderCourier({
    orderId,
    status,
    onChanged,
}: {
    orderId: string;
    status: string | null;
    onChanged(): void;
}) {
    const { messages: m } = useI18n();
    const o = m.couriers.order;
    const format = useFormat();
    const ago = useAgo();
    const toast = useToast();
    const confirm = useConfirm();
    const { can } = useAuth();
    const canBook = can('BookCourier');
    const [courier, setCourier] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    const [manual, setManual] = useState<{ name: string; code: string } | null>(null);
    const [found, setFound] = useState('');
    const [byHand, setByHand] = useState<{ code: string; service: string }>({ code: '', service: 'regular' });
    const o2 = m.couriers2.order;
    const options = useQuery({
        queryKey: ['courierOptions', orderId],
        queryFn: () =>
            adminApi<{ bdCourierOptions: CourierOptions }>(OPTIONS, { orderId }).then(
                r => r.bdCourierOptions,
            ),
        enabled: canBook && (status === 'confirmed' || status === 'packed'),
    });
    // The store's default courier rules pick one to start with; staff can still choose another.
    const suggested = options.data?.defaultCourier ?? null;
    useEffect(() => {
        if (suggested) setCourier(current => current || suggested);
    }, [suggested]);
    const query = useQuery({
        queryKey: ['courierBooking', orderId],
        queryFn: () =>
            adminApi<{ bdCourierBooking: Booking | null }>(BOOKING, { orderId }).then(
                r => r.bdCourierBooking,
            ),
    });
    const booking = query.data;
    const live = !!booking && (LIVE_BOOKING_STATUSES as readonly string[]).includes(booking.status);
    const bookable = !live && (status === 'confirmed' || status === 'packed');
    const name = (value: string) =>
        options.data?.couriers.find(item => item.code === value)?.name ?? m.couriers.names[value] ?? value;
    const chosenByHand = !!options.data?.couriers.find(item => item.code === courier)?.manual;
    const courierLabel = booking ? (booking.courierName ?? name(booking.courier)) : '';
    const unconfirmed = booking?.status === 'unconfirmed';
    // No clear answer and the courier can't be asked by order number: staff look in its panel.
    const askStaff =
        unconfirmed && booking.errorCode !== 'COURIER_BUSY' && !LOOKS_UP_BY_INVOICE.includes(booking.courier);

    const run = async (
        key: string,
        document: string,
        variables: Record<string, unknown>,
        field: string,
        success: string,
    ) => {
        setBusy(key);
        try {
            const data = await adminApi<Record<string, Result | null>>(document, variables);
            const result = data[field];
            if (result && 'reason' in result) {
                toast.error(m.couriers.errors[result.reason] ?? result.message);
            } else {
                toast.success(success);
                setManual(null);
                setFound('');
            }
            await query.refetch();
            onChanged();
        } catch {
            toast.error(m.errors.generic);
        } finally {
            setBusy(null);
        }
    };

    if (!booking && !bookable) return null;
    return (
        <Card>
            <CardHeader title={o.title} />
            <CardBody className="space-y-3">
                {booking && (live || booking.status === 'failed' || booking.status === 'cancelled') && (
                    <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{courierLabel}</span>
                            <Badge
                                tone={
                                    booking.status === 'failed'
                                        ? 'red'
                                        : unconfirmed
                                          ? 'amber'
                                          : (TONES[booking.outcome] ?? 'slate')
                                }
                            >
                                {booking.status === 'booked'
                                    ? (o.outcomes[booking.outcome] ?? booking.outcome)
                                    : (o.statuses[booking.status] ?? booking.status)}
                            </Badge>
                            {booking.courierStatus && (
                                <span className="text-sm text-ink-muted">{booking.courierStatus}</span>
                            )}
                        </div>
                        {booking.status === 'failed' && (
                            <p className="text-sm text-danger">
                                {o.failed(
                                    m.couriers.errors[booking.errorCode ?? ''] ?? booking.errorCode ?? '',
                                )}
                                {booking.errorMessage && ` (${booking.errorMessage})`}
                            </p>
                        )}
                        {booking.waitingForCourier && (
                            <p className="text-sm text-warn">{o.waiting(courierLabel)}</p>
                        )}
                        {unconfirmed && !booking.waitingForCourier && (
                            <p className="text-sm text-warn">
                                {booking.errorCode === 'COURIER_BUSY'
                                    ? o.busy(courierLabel)
                                    : askStaff
                                      ? o.checkPanel(courierLabel, booking.invoice ?? '')
                                      : o.unclear(courierLabel)}
                            </p>
                        )}
                        {unconfirmed && canBook && !askStaff && (
                            <Button
                                size="sm"
                                variant="secondary"
                                loading={busy === 'retry'}
                                onClick={() =>
                                    void run('retry', BOOK, { orderId }, 'bookBdCourier', o.booked)
                                }
                            >
                                {booking.errorCode === 'COURIER_BUSY' ? o.retry : o.checkAgain}
                            </Button>
                        )}
                        {askStaff && canBook && (
                            <div className="flex flex-wrap items-end gap-2">
                                <Field label={o.foundId}>
                                    {control => (
                                        <Input
                                            {...control}
                                            maxLength={60}
                                            value={found}
                                            onChange={event => setFound(event.target.value)}
                                            className="w-56"
                                        />
                                    )}
                                </Field>
                                <Button
                                    size="sm"
                                    disabled={!found.trim()}
                                    loading={busy === 'link'}
                                    onClick={() =>
                                        void run(
                                            'link',
                                            RESOLVE,
                                            { orderId, consignmentId: found.trim() },
                                            'resolveBdCourierBooking',
                                            o.linked,
                                        )
                                    }
                                >
                                    {o.linkParcel}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    loading={busy === 'notThere'}
                                    onClick={async () => {
                                        if (await confirm({ title: o.notThere, body: o.notThereConfirm })) {
                                            void run(
                                                'notThere',
                                                RESOLVE,
                                                { orderId, consignmentId: null },
                                                'resolveBdCourierBooking',
                                                o.statuses.failed ?? '',
                                            );
                                        }
                                    }}
                                >
                                    {o.notThere}
                                </Button>
                            </div>
                        )}
                        {live && booking.newCodAmount !== null && (
                            <div className="space-y-2 rounded-md border border-warn/30 bg-warn-soft p-3 text-sm">
                                <p className="text-warn">
                                    {o.codChanged(
                                        format.money(booking.codAmount),
                                        format.money(booking.newCodAmount),
                                    )}
                                </p>
                                {canBook && (
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        loading={busy === 'cod'}
                                        onClick={() =>
                                            void run(
                                                'cod',
                                                CONFIRM_COD,
                                                { orderId },
                                                'confirmBdCourierCodUpdated',
                                                o.codConfirmed,
                                            )
                                        }
                                    >
                                        {o.codUpdated}
                                    </Button>
                                )}
                            </div>
                        )}
                        {booking.status === 'failed' && booking.errorCode === 'UNMAPPED_ADDRESS' && (
                            <Link to="/orders/unmapped-addresses" className="text-sm text-accent underline">
                                {o.mapAddress}
                            </Link>
                        )}
                        {booking.consignmentId && (
                            <dl className="grid gap-2 text-sm sm:grid-cols-3">
                                <div>
                                    <dt className="text-ink-muted">{o.consignment}</dt>
                                    <dd className="font-mono break-all">{booking.consignmentId}</dd>
                                </div>
                                {live && (
                                    <div>
                                        <dt className="text-ink-muted">{o.cod}</dt>
                                        <dd className="tabular-nums">{format.money(booking.codAmount)}</dd>
                                    </div>
                                )}
                                {booking.deliveryFee !== null && (
                                    <div>
                                        <dt className="text-ink-muted">{o.fee}</dt>
                                        <dd className="tabular-nums">{format.money(booking.deliveryFee)}</dd>
                                    </div>
                                )}
                            </dl>
                        )}
                        <div className="flex flex-wrap gap-2">
                            {booking.trackingUrl && (
                                <a
                                    className="text-sm text-accent underline"
                                    href={booking.trackingUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    {o.trackLink}
                                </a>
                            )}
                            {booking.status === 'booked' && can('UpdateOrder') && (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    loading={busy === 'check'}
                                    onClick={() =>
                                        void run(
                                            'check',
                                            CHECK,
                                            { orderId },
                                            'checkBdCourierStatus',
                                            o.checked,
                                        )
                                    }
                                >
                                    {o.checkNow}
                                </Button>
                            )}
                            {live && !unconfirmed && booking.outcome === 'booked' && canBook && (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    loading={busy === 'cancel'}
                                    onClick={async () => {
                                        const byApi =
                                            booking.status === 'booked' &&
                                            CANCELS_BY_API.includes(booking.courier);
                                        if (
                                            await confirm(
                                                byApi
                                                    ? {
                                                          title: o2.cancelAtCourier,
                                                          body: o2.cancelAtCourierConfirm,
                                                      }
                                                    : { title: o.cancelBooking, body: o.cancelConfirm },
                                            )
                                        ) {
                                            void run(
                                                'cancel',
                                                CANCEL,
                                                { orderId },
                                                'cancelBdCourierBooking',
                                                o.cancelled,
                                            );
                                        }
                                    }}
                                >
                                    {booking.status === 'booked' && CANCELS_BY_API.includes(booking.courier)
                                        ? o2.cancelAtCourier
                                        : o.cancelBooking}
                                </Button>
                            )}
                        </div>
                        {booking.status === 'manual' && live && can('UpdateOrder') && (
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm text-ink-muted">{o2.moveTitle}:</span>
                                {MOVES.filter(move =>
                                    outcomeMovesOn(booking.outcome as CourierOutcome, move),
                                ).map(move => (
                                    <Button
                                        key={move}
                                        size="sm"
                                        variant="secondary"
                                        loading={busy === move}
                                        onClick={async () => {
                                            if (
                                                await confirm({
                                                    title: o2.moveConfirm(o2.move[move] ?? move),
                                                })
                                            ) {
                                                void run(
                                                    move,
                                                    MOVE,
                                                    { orderId, outcome: move },
                                                    'setBdCourierManualStatus',
                                                    o2.moved,
                                                );
                                            }
                                        }}
                                    >
                                        {o2.move[move]}
                                    </Button>
                                ))}
                            </div>
                        )}
                        {booking.events.length > 0 && (
                            <details className="text-sm">
                                <summary className="cursor-pointer text-ink-muted">{o.history}</summary>
                                <ul className="mt-2 space-y-1">
                                    {[...booking.events].reverse().map(event => (
                                        <li
                                            key={`${event.at}-${event.status}`}
                                            className="flex flex-wrap justify-between gap-2"
                                        >
                                            <span>
                                                {event.status}{' '}
                                                <span className="text-ink-muted">
                                                    ({o.sources[event.source] ?? event.source})
                                                </span>
                                            </span>
                                            <span className="text-ink-muted">{ago(event.at)}</span>
                                        </li>
                                    ))}
                                </ul>
                            </details>
                        )}
                    </div>
                )}
                {!booking && bookable && <p className="text-sm text-ink-muted">{o.notBooked}</p>}
                {bookable && canBook && (
                    <div className="flex flex-wrap items-end gap-2">
                        <Field label={o.bookWith}>
                            {control => (
                                <Select
                                    {...control}
                                    value={courier}
                                    onChange={event => setCourier(event.target.value)}
                                    className="min-h-10 w-48"
                                >
                                    <option value="">{m.couriers.bulk.defaultCourier}</option>
                                    {(options.data?.couriers ?? []).map(item => (
                                        <option key={item.code} value={item.code}>
                                            {name(item.code)}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </Field>
                        {chosenByHand && (
                            <>
                                <Field label={o2.reference}>
                                    {control => (
                                        <Input
                                            {...control}
                                            maxLength={60}
                                            className="w-56"
                                            value={byHand.code}
                                            onChange={event =>
                                                setByHand({ ...byHand, code: event.target.value })
                                            }
                                        />
                                    )}
                                </Field>
                                <Field label={o2.service}>
                                    {control => (
                                        <Select
                                            {...control}
                                            className="min-h-10 w-36"
                                            value={byHand.service}
                                            onChange={event =>
                                                setByHand({ ...byHand, service: event.target.value })
                                            }
                                        >
                                            {COURIER_SERVICES.map(service => (
                                                <option key={service} value={service}>
                                                    {o2.services[service]}
                                                </option>
                                            ))}
                                        </Select>
                                    )}
                                </Field>
                            </>
                        )}
                        <Button
                            disabled={chosenByHand && !byHand.code.trim()}
                            loading={busy === 'book'}
                            onClick={() =>
                                chosenByHand
                                    ? void run(
                                          'book',
                                          MANUAL,
                                          {
                                              orderId,
                                              courier,
                                              trackingCode: byHand.code.trim(),
                                              service: byHand.service,
                                          },
                                          'markBdCourierBooked',
                                          o.booked,
                                      )
                                    : void run(
                                          'book',
                                          BOOK,
                                          { orderId, courier: courier || null },
                                          'bookBdCourier',
                                          o.booked,
                                      )
                            }
                        >
                            {chosenByHand ? o2.saveByHand : booking?.status === 'failed' ? o.retry : o.book}
                        </Button>
                        {!manual && (
                            <Button variant="ghost" onClick={() => setManual({ name: '', code: '' })}>
                                {o.manual}
                            </Button>
                        )}
                    </div>
                )}
                {bookable && canBook && chosenByHand && (
                    <p className="text-sm text-ink-muted">{o2.byHandHint(name(courier))}</p>
                )}
                {bookable && canBook && suggested && !chosenByHand && (
                    <p className="text-[13px] text-ink-muted" data-testid="courier-suggested">
                        {o2.suggested(name(suggested))}
                    </p>
                )}
                {manual && bookable && (
                    <form
                        className="space-y-3 rounded-md border border-line p-3"
                        onSubmit={event => {
                            event.preventDefault();
                            void run(
                                'manual',
                                MANUAL,
                                { orderId, courierName: manual.name, trackingCode: manual.code },
                                'markBdCourierBooked',
                                o.booked,
                            );
                        }}
                    >
                        <p className="text-sm text-ink-muted">{o.manualHint}</p>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Field label={o.courierName}>
                                {control => (
                                    <Input
                                        {...control}
                                        maxLength={40}
                                        value={manual.name}
                                        onChange={event => setManual({ ...manual, name: event.target.value })}
                                    />
                                )}
                            </Field>
                            <Field label={o.manualCode}>
                                {control => (
                                    <Input
                                        {...control}
                                        maxLength={60}
                                        value={manual.code}
                                        onChange={event => setManual({ ...manual, code: event.target.value })}
                                    />
                                )}
                            </Field>
                        </div>
                        <div className="flex gap-2">
                            <Button
                                type="submit"
                                loading={busy === 'manual'}
                                disabled={!manual.name.trim() || !manual.code.trim()}
                            >
                                {o.saveManual}
                            </Button>
                            <Button type="button" variant="ghost" onClick={() => setManual(null)}>
                                {m.common.cancel}
                            </Button>
                        </div>
                    </form>
                )}
            </CardBody>
        </Card>
    );
}
