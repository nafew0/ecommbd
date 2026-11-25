import { keptGoodsValue, RETURN_LIMITS, RETURN_REASONS } from '@ecommbd/shared/returns';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError, adminApi } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useFormat } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../lib/toast';
import { Field } from '../form/field';
import { TakaInput } from '../form/inputs';
import type { ActionItem } from '../ui/action-menu';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Input, Select, Textarea } from '../ui/input';
import { Alert, Badge, Card, CardBody, CardHeader } from '../ui/misc';
import { KeyValue } from '../ui/stat';
import { Switch } from '../ui/switch';
import { type PickedVariant, ProductPicker } from './product-picker';

const INFO = `
    query OrderReturnInfo($id: ID!) {
        bdOrderReturnInfo(orderId: $id) {
            returns { id returnNumber kind status refundDue receivedAt lines { quantity } }
            replacementOf { orderId orderNumber }
            replacements { orderId orderNumber }
            returnWindowDays
            returnWindowPassed
        }
    }
`;
const LINES = `
    query OrderReturnLines($id: ID!) {
        order(id: $id) {
            id
            totalWithTax
            lines {
                id
                quantity
                proratedLinePriceWithTax
                productVariant { name }
                customFields { returnedQuantity }
            }
            bd { paidAmount }
        }
        bdOrderSettings
    }
`;
const PAYOUT = `
    query OrderPayout($id: ID!) {
        bdOrderReconciliation(orderId: $id) { expected collected deliveryFee codFee returnFee paidOut netRevenue status decision }
    }
`;

interface ReturnInfo {
    returns: Array<{
        id: string;
        returnNumber: string;
        kind: string;
        status: string;
        refundDue: number;
        receivedAt: string | null;
        lines: Array<{ quantity: number }>;
    }>;
    replacementOf: { orderId: string; orderNumber: string } | null;
    replacements: Array<{ orderId: string; orderNumber: string }>;
    returnWindowDays: number;
    returnWindowPassed: boolean;
}

interface OrderLines {
    order: {
        id: string;
        totalWithTax: number;
        lines: Array<{
            id: string;
            quantity: number;
            proratedLinePriceWithTax: number;
            productVariant: { name: string };
            customFields: { returnedQuantity: number };
        }>;
        bd: { paidAmount: number };
    };
    bdOrderSettings: {
        returns: { exchangeDelivery: 'free' | 'normal' | 'fixed'; exchangeDeliveryFixed: number };
    };
}

type DialogName = 'partial' | 'return' | 'exchange';

const wholeNumber = (text: string, max: number) =>
    Math.min(Number(banglaToAsciiDigits(text).replace(/\D/g, '') || 0), max);

/**
 * Returns and exchanges on the order page (roadmap phase 25): the actions for its "More" menu
 * (partial delivery, return items, exchange), their dialogs, and a card with the order's return
 * records, exchange links and courier payout.
 */
export function useOrderReturns(
    order: { id: string; number: string; status: string | null } | null,
    onChanged: () => void,
) {
    const { messages: m } = useI18n();
    const o = m.returns.order;
    const { can } = useAuth();
    const format = useFormat();
    const [dialog, setDialog] = useState<DialogName | null>(null);
    const id = order?.id ?? '';
    const info = useQuery({
        // The status is part of the key: marking the order returned makes a new record to show.
        queryKey: ['orderReturns', id, order?.status ?? ''],
        enabled: !!id,
        queryFn: () =>
            adminApi<{ bdOrderReturnInfo: ReturnInfo }>(INFO, { id }).then(d => d.bdOrderReturnInfo),
    });
    const payout = useQuery({
        queryKey: ['orderPayout', id],
        enabled: !!id && can('ReadFinance'),
        queryFn: () =>
            adminApi<{
                bdOrderReconciliation: {
                    expected: number;
                    collected: number;
                    deliveryFee: number;
                    codFee: number;
                    returnFee: number;
                    paidOut: number;
                    netRevenue: number;
                    status: string;
                    decision: string;
                } | null;
            }>(PAYOUT, { id }).then(d => d.bdOrderReconciliation),
    });
    if (!order) return { items: [] as ActionItem[], dialogs: null as ReactNode, card: null as ReactNode };
    const status = order.status ?? '';
    const delivered = status === 'delivered' || status === 'partiallyDelivered';
    const items: ActionItem[] = [
        ...(status === 'shipped' && can('UpdateOrder')
            ? [{ label: o.partialAction, onSelect: () => setDialog('partial') }]
            : []),
        ...(delivered && can('UpdateOrder')
            ? [{ label: o.returnAction, onSelect: () => setDialog('return') }]
            : []),
        ...((delivered || status === 'returned') && can('CreateManualOrder')
            ? [{ label: o.exchangeAction, onSelect: () => setDialog('exchange') }]
            : []),
    ];
    const changed = () => {
        setDialog(null);
        void info.refetch();
        onChanged();
    };
    const data = info.data;
    const paid = payout.data;
    const hasCard =
        !!data && (data.returns.length > 0 || !!data.replacementOf || data.replacements.length > 0);
    const card = (
        <>
            {hasCard && (
                <Card>
                    <CardHeader title={o.cardTitle} />
                    <CardBody>
                        <ul className="space-y-2 text-sm">
                            {data.replacementOf && (
                                <li>
                                    <Link
                                        className="font-semibold text-accent hover:underline"
                                        to={`/orders/${data.replacementOf.orderId}`}
                                    >
                                        {o.replaces(data.replacementOf.orderNumber)}
                                    </Link>
                                </li>
                            )}
                            {data.replacements.map(other => (
                                <li key={other.orderId}>
                                    <Link
                                        className="font-semibold text-accent hover:underline"
                                        to={`/orders/${other.orderId}`}
                                    >
                                        {o.replacedBy(other.orderNumber)}
                                    </Link>
                                </li>
                            ))}
                            {data.returns.map(record => (
                                <li
                                    key={record.id}
                                    className="flex flex-wrap items-center justify-between gap-2"
                                >
                                    <span className="min-w-0">
                                        <span className="font-semibold">{record.returnNumber}</span>{' '}
                                        <span className="text-ink-muted">
                                            {m.returns.parcels.kinds[record.kind] ?? record.kind} ·{' '}
                                            {m.returns.parcels.items(
                                                record.lines.reduce((sum, line) => sum + line.quantity, 0),
                                            )}
                                        </span>
                                        {record.refundDue > 0 && (
                                            <span className="block text-[13px] text-ink-muted">
                                                {o.refundDue(format.money(record.refundDue))}
                                            </span>
                                        )}
                                    </span>
                                    {record.status === 'awaiting' ? (
                                        <span className="flex items-center gap-2">
                                            <Badge tone="amber">{o.waiting}</Badge>
                                            {can('UpdateOrder') && (
                                                <Link
                                                    className="font-semibold text-accent hover:underline"
                                                    to={`/orders/returns?code=${encodeURIComponent(record.returnNumber)}`}
                                                >
                                                    {o.receiveLink}
                                                </Link>
                                            )}
                                        </span>
                                    ) : (
                                        <Badge tone="green">
                                            {o.receivedOn(format.date(record.receivedAt))}
                                        </Badge>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </CardBody>
                </Card>
            )}
            {paid && (
                <Card>
                    <CardHeader title={o.payoutTitle} />
                    <CardBody>
                        <div className="mb-2">
                            <Badge
                                tone={
                                    paid.status === 'matched'
                                        ? 'green'
                                        : paid.status === 'unpaid'
                                          ? 'slate'
                                          : 'red'
                                }
                            >
                                {m.returns.recon.kinds[
                                    paid.decision === 'disputed' ? 'disputed' : paid.status
                                ] ?? m.returns.recon.matches.matched}
                            </Badge>
                        </div>
                        <KeyValue
                            rows={[
                                { label: o.payoutExpected, value: format.money(paid.expected) },
                                { label: o.payoutCollected, value: format.money(paid.collected) },
                                {
                                    label: o.payoutCharges,
                                    value: format.money(paid.deliveryFee + paid.codFee + paid.returnFee),
                                },
                                { label: o.payoutPaid, value: format.money(paid.paidOut) },
                                { label: o.payoutNet, value: format.money(paid.netRevenue) },
                            ]}
                        />
                    </CardBody>
                </Card>
            )}
        </>
    );
    const dialogs = (
        <>
            <PartialDeliveryDialog
                open={dialog === 'partial'}
                order={order}
                onClose={() => setDialog(null)}
                onDone={changed}
            />
            <ReturnItemsDialog
                open={dialog === 'return'}
                order={order}
                late={data?.returnWindowPassed ? data.returnWindowDays : null}
                onClose={() => setDialog(null)}
                onDone={changed}
            />
            <ExchangeDialog open={dialog === 'exchange'} order={order} onClose={() => setDialog(null)} />
        </>
    );
    return { items, dialogs, card };
}

interface DialogProps {
    open: boolean;
    order: { id: string; number: string };
    onClose(): void;
}

function useOrderLines(orderId: string, open: boolean) {
    return useQuery({
        queryKey: ['orderReturnLines', orderId],
        enabled: open,
        gcTime: 0,
        queryFn: () => adminApi<OrderLines>(LINES, { id: orderId }),
    });
}

function useErrorToast() {
    const { messages: m } = useI18n();
    const toast = useToast();
    return (error: unknown) => toast.error(error instanceof ApiError ? error.message : m.errors.generic);
}

/** What the customer kept, per item, and the amount the courier collected. */
function PartialDeliveryDialog({ open, order, onClose, onDone }: DialogProps & { onDone(): void }) {
    const { messages: m } = useI18n();
    const o = m.returns.order;
    const format = useFormat();
    const toast = useToast();
    const onError = useErrorToast();
    const query = useOrderLines(order.id, open);
    const lines = (query.data?.order.lines ?? []).filter(line => line.quantity > 0);
    const [kept, setKept] = useState<Record<string, number>>({});
    const [collected, setCollected] = useState<number | null>(null);
    const [touched, setTouched] = useState(false);
    useEffect(() => {
        if (open) {
            setKept({});
            setCollected(null);
            setTouched(false);
        }
    }, [open]);
    const keptOf = (line: { id: string; quantity: number }) => kept[line.id] ?? line.quantity;
    const total = query.data?.order.totalWithTax ?? 0;
    const goods = lines.reduce((sum, line) => sum + line.proratedLinePriceWithTax, 0);
    const keptGoods = keptGoodsValue(lines.map(line => ({ ...line, delivered: keptOf(line) })));
    // What was kept, plus delivery and any COD fee, less what the customer already paid.
    const due = Math.max(0, total - (goods - keptGoods) - (query.data?.order.bd.paidAmount ?? 0));
    const amount = touched ? collected : due;
    const keptUnits = lines.reduce((sum, line) => sum + keptOf(line), 0);
    const allUnits = lines.reduce((sum, line) => sum + line.quantity, 0);
    const save = useMutation({
        mutationFn: () =>
            adminApi(
                `mutation ($input: BdPartialDeliveryInput!) { recordBdPartialDelivery(input: $input) { id } }`,
                {
                    input: {
                        orderId: order.id,
                        collected: amount ?? 0,
                        lines: lines.map(line => ({ orderLineId: line.id, delivered: keptOf(line) })),
                    },
                },
            ),
        onSuccess: () => {
            toast.success(o.partialDone);
            onDone();
        },
        onError,
    });
    return (
        <Dialog
            open={open}
            onClose={onClose}
            dismissible={!save.isPending}
            title={o.partialTitle(order.number)}
            description={o.partialHelp}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
                        {m.common.cancel}
                    </Button>
                    <Button
                        loading={save.isPending}
                        disabled={
                            !lines.length || keptUnits === 0 || keptUnits === allUnits || amount == null
                        }
                        onClick={() => save.mutate()}
                    >
                        {o.partialSubmit}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                <ul className="divide-y divide-line rounded-md border border-line">
                    {lines.map(line => (
                        <li key={line.id} className="flex items-end justify-between gap-3 p-3">
                            <p className="min-w-0 flex-1 font-medium break-words">
                                {line.productVariant.name}
                            </p>
                            <div className="w-28">
                                <Field label={o.kept} hint={o.ofSent(line.quantity)}>
                                    {control => (
                                        <Input
                                            {...control}
                                            inputMode="numeric"
                                            value={String(keptOf(line))}
                                            onFocus={event => event.target.select()}
                                            onChange={event =>
                                                setKept({
                                                    ...kept,
                                                    [line.id]: wholeNumber(event.target.value, line.quantity),
                                                })
                                            }
                                        />
                                    )}
                                </Field>
                            </div>
                        </li>
                    ))}
                </ul>
                <Field label={o.collected} hint={o.collectedHint(format.money(due))}>
                    {control => (
                        <TakaInput
                            {...control}
                            value={amount}
                            onChange={value => {
                                setTouched(true);
                                setCollected(value);
                            }}
                        />
                    )}
                </Field>
            </div>
        </Dialog>
    );
}

/** Goods that came back after delivery: which items, the refund due, why. Staff confirm. */
function ReturnItemsDialog({
    open,
    order,
    late,
    onClose,
    onDone,
}: DialogProps & { late: number | null; onDone(): void }) {
    const { messages: m } = useI18n();
    const o = m.returns.order;
    const format = useFormat();
    const toast = useToast();
    const onError = useErrorToast();
    const query = useOrderLines(order.id, open);
    const lines = (query.data?.order.lines ?? [])
        .map(line => ({ ...line, keptNow: line.quantity - (line.customFields.returnedQuantity ?? 0) }))
        .filter(line => line.keptNow > 0);
    const paid = query.data?.order.bd.paidAmount ?? 0;
    const [back, setBack] = useState<Record<string, number>>({});
    const [refund, setRefund] = useState<number | null>(null);
    const [touched, setTouched] = useState(false);
    const [reason, setReason] = useState('changedMind');
    const [note, setNote] = useState('');
    const [lateReason, setLateReason] = useState('');
    const [confirmed, setConfirmed] = useState(false);
    useEffect(() => {
        if (open) {
            setBack({});
            setRefund(null);
            setTouched(false);
            setReason('changedMind');
            setNote('');
            setLateReason('');
            setConfirmed(false);
        }
    }, [open]);
    const backOf = (line: { id: string; keptNow: number }) => back[line.id] ?? line.keptNow;
    const value = keptGoodsValue(lines.map(line => ({ ...line, delivered: backOf(line) })));
    const suggested = Math.min(paid, value);
    const amount = touched ? refund : suggested;
    const units = lines.reduce((sum, line) => sum + backOf(line), 0);
    const save = useMutation({
        mutationFn: () =>
            adminApi(`mutation ($input: BdReturnItemsInput!) { returnBdOrderItems(input: $input) { id } }`, {
                input: {
                    orderId: order.id,
                    lines: lines.map(line => ({ orderLineId: line.id, quantity: backOf(line) })),
                    refundAmount: amount ?? 0,
                    reason,
                    note,
                    confirm: confirmed,
                    confirmLate: late != null,
                    // Past the return window, the reason is required (phase 27).
                    lateReason: late != null ? lateReason : null,
                },
            }),
        onSuccess: () => {
            toast.success(o.returnDone);
            onDone();
        },
        onError,
    });
    return (
        <Dialog
            open={open}
            onClose={onClose}
            dismissible={!save.isPending}
            title={o.returnTitle(order.number)}
            description={o.returnHelp}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
                        {m.common.cancel}
                    </Button>
                    <Button
                        loading={save.isPending}
                        disabled={
                            !confirmed ||
                            units === 0 ||
                            amount == null ||
                            (late != null && !lateReason.trim())
                        }
                        onClick={() => save.mutate()}
                    >
                        {o.returnSubmit}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                {late != null && (
                    <>
                        <Alert tone="warning">{o.lateWarning(late)}</Alert>
                        <Field
                            label={m.storeControls.returns.lateReason}
                            hint={m.storeControls.returns.lateReasonHint}
                        >
                            {control => (
                                <Input
                                    {...control}
                                    maxLength={RETURN_LIMITS.lateReason}
                                    value={lateReason}
                                    onChange={event => setLateReason(event.target.value)}
                                />
                            )}
                        </Field>
                    </>
                )}
                <ul className="divide-y divide-line rounded-md border border-line">
                    {lines.map(line => (
                        <li key={line.id} className="flex items-end justify-between gap-3 p-3">
                            <p className="min-w-0 flex-1 font-medium break-words">
                                {line.productVariant.name}
                            </p>
                            <div className="w-32">
                                <Field label={o.returning} hint={o.ofKept(line.keptNow)}>
                                    {control => (
                                        <Input
                                            {...control}
                                            inputMode="numeric"
                                            value={String(backOf(line))}
                                            onFocus={event => event.target.select()}
                                            onChange={event =>
                                                setBack({
                                                    ...back,
                                                    [line.id]: wholeNumber(event.target.value, line.keptNow),
                                                })
                                            }
                                        />
                                    )}
                                </Field>
                            </div>
                        </li>
                    ))}
                </ul>
                <Field label={m.returns.parcels.reason}>
                    {control => (
                        <Select {...control} value={reason} onChange={event => setReason(event.target.value)}>
                            {RETURN_REASONS.map(key => (
                                <option key={key} value={key}>
                                    {m.returns.reasons[key]}
                                </option>
                            ))}
                        </Select>
                    )}
                </Field>
                <Field label={o.refund} hint={o.refundHint(format.money(paid))}>
                    {control => (
                        <TakaInput
                            {...control}
                            value={amount}
                            onChange={next => {
                                setTouched(true);
                                setRefund(next);
                            }}
                        />
                    )}
                </Field>
                <Field label={m.returns.parcels.note} optional>
                    {control => (
                        <Textarea
                            {...control}
                            rows={2}
                            maxLength={500}
                            value={note}
                            onChange={event => setNote(event.target.value)}
                        />
                    )}
                </Field>
                <Switch label={o.confirmCameBack} checked={confirmed} onChange={setConfirmed} />
            </div>
        </Dialog>
    );
}

/** A new order for the same customer and address, with the products to send. */
function ExchangeDialog({ open, order, onClose }: DialogProps) {
    const { messages: m } = useI18n();
    const o = m.returns.order;
    const format = useFormat();
    const toast = useToast();
    const onError = useErrorToast();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const query = useOrderLines(order.id, open);
    const [picked, setPicked] = useState<Array<PickedVariant & { quantity: number }>>([]);
    const [note, setNote] = useState('');
    useEffect(() => {
        if (open) {
            setPicked([]);
            setNote('');
        }
    }, [open]);
    const rule = query.data?.bdOrderSettings.returns;
    const save = useMutation({
        mutationFn: () =>
            adminApi<{
                createBdExchangeOrder: {
                    error: string | null;
                    message: string | null;
                    details: string[];
                    order: { id: string; customFields: { orderNumber: string | null } } | null;
                };
            }>(
                `mutation ($input: BdExchangeInput!) {
                    createBdExchangeOrder(input: $input) { error message details order { id customFields { orderNumber } } }
                }`,
                {
                    input: {
                        orderId: order.id,
                        note,
                        lines: picked.map(line => ({ variantId: line.variantId, quantity: line.quantity })),
                    },
                },
            ).then(d => d.createBdExchangeOrder),
        onSuccess: result => {
            if (!result.order) {
                toast.error(result.message ?? o.exchangeFailed);
                return;
            }
            toast.success(o.exchangeDone(result.order.customFields.orderNumber ?? ''));
            void queryClient.invalidateQueries({ queryKey: ['orderReturns'] });
            onClose();
            navigate(`/orders/${result.order.id}`);
        },
        onError,
    });
    return (
        <Dialog
            open={open}
            onClose={onClose}
            dismissible={!save.isPending}
            title={o.exchangeTitle(order.number)}
            description={o.exchangeHelp}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
                        {m.common.cancel}
                    </Button>
                    <Button loading={save.isPending} disabled={!picked.length} onClick={() => save.mutate()}>
                        {o.exchangeSubmit}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                <div>
                    <p className="mb-1.5 font-medium">{o.exchangeProducts}</p>
                    <ProductPicker
                        onPick={variant =>
                            setPicked(current =>
                                current.some(line => line.variantId === variant.variantId)
                                    ? current
                                    : [...current, { ...variant, quantity: 1 }],
                            )
                        }
                    />
                </div>
                {picked.length === 0 ? (
                    <p className="text-sm text-ink-muted">{o.exchangeEmpty}</p>
                ) : (
                    <ul className="divide-y divide-line rounded-md border border-line">
                        {picked.map(line => (
                            <li
                                key={line.variantId}
                                className="flex flex-wrap items-end justify-between gap-3 p-3"
                            >
                                <div className="min-w-0 flex-1 basis-40">
                                    <p className="font-medium break-words">{line.name}</p>
                                    <p className="text-[13px] text-ink-muted">{format.money(line.price)}</p>
                                </div>
                                <div className="w-24">
                                    <Field label={o.quantity}>
                                        {control => (
                                            <Input
                                                {...control}
                                                inputMode="numeric"
                                                value={String(line.quantity)}
                                                onFocus={event => event.target.select()}
                                                onChange={event =>
                                                    setPicked(current =>
                                                        current.map(item =>
                                                            item.variantId === line.variantId
                                                                ? {
                                                                      ...item,
                                                                      quantity: Math.max(
                                                                          1,
                                                                          wholeNumber(
                                                                              event.target.value,
                                                                              1000,
                                                                          ),
                                                                      ),
                                                                  }
                                                                : item,
                                                        ),
                                                    )
                                                }
                                            />
                                        )}
                                    </Field>
                                </div>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() =>
                                        setPicked(current =>
                                            current.filter(item => item.variantId !== line.variantId),
                                        )
                                    }
                                >
                                    {o.remove}
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
                {rule && (
                    <p className="text-sm text-ink-muted">
                        {rule.exchangeDelivery === 'fixed'
                            ? o.deliveryRules.fixed(format.money(rule.exchangeDeliveryFixed))
                            : o.deliveryRules[rule.exchangeDelivery]}
                    </p>
                )}
                <Field label={m.returns.parcels.note} optional>
                    {control => (
                        <Textarea
                            {...control}
                            rows={2}
                            maxLength={500}
                            value={note}
                            onChange={event => setNote(event.target.value)}
                        />
                    )}
                </Field>
            </div>
        </Dialog>
    );
}
