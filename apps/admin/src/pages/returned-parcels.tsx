import { RETURN_REASONS } from '@ecommbd/shared/returns';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PackageCheck } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Field } from '../components/form/field';
import { TakaInput } from '../components/form/inputs';
import { type Column, ListPage } from '../components/list-page';
import { Button } from '../components/ui/button';
import { MoreFields } from '../components/ui/disclosure';
import { Input, Select, Textarea } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, Badge, Card, CardBody, CardHeader, EmptyState, PageHeader } from '../components/ui/misc';
import { ApiError, adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

export const RETURN_FIELDS = `
    id returnNumber kind status reason note returnCharge refundDue createdAt receivedAt receivedBy
    order { orderId orderNumber status customerName courier consignmentId }
    lines { orderLineId name sku quantity restocked damaged }
`;

export interface ReturnRecord {
    id: string;
    returnNumber: string;
    kind: string;
    status: 'awaiting' | 'received';
    reason: string | null;
    note: string;
    returnCharge: number | null;
    refundDue: number;
    createdAt: string;
    receivedAt: string | null;
    receivedBy: string | null;
    order: {
        orderId: string;
        orderNumber: string;
        status: string | null;
        customerName: string;
        courier: string | null;
        consignmentId: string | null;
    };
    lines: Array<{
        orderLineId: string;
        name: string;
        sku: string;
        quantity: number;
        restocked: number;
        damaged: number;
    }>;
}

interface Lookup {
    state: 'awaiting' | 'received' | 'notReturned' | 'unknown';
    order: ReturnRecord['order'] | null;
    returns: ReturnRecord[];
}

const LOOKUP = `query ($code: String!) { bdReturnLookup(code: $code) { state order { orderId orderNumber status customerName courier consignmentId } returns { ${RETURN_FIELDS} } } }`;
const LIST = `query ($status: String) { bdReturnedParcels(status: $status) { ${RETURN_FIELDS} } }`;
const RECEIVE = `mutation ($input: BdReceiveReturnInput!) { receiveBdReturn(input: $input) { alreadyReceived return { ${RETURN_FIELDS} } } }`;
const MARK_RETURNED = `mutation ($id: ID!) { markBdOrderReturned(input: { orderId: $id }) { ... on Order { id } ... on BdOrderActionError { message } } }`;

/**
 * Returned parcels (roadmap phase 25): scan a parcel's sticker (a barcode scanner types the code
 * and presses Enter), then say per item how many are damaged; the rest goes back in stock.
 */
export function ReturnedParcelsPage() {
    const { messages: m } = useI18n();
    const r = m.returns.parcels;
    const format = useFormat();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [searchParams, setSearchParams] = useSearchParams();
    const [code, setCode] = useState(searchParams.get('code') ?? '');
    const [tab, setTab] = useState<'awaiting' | 'received'>('awaiting');
    const [found, setFound] = useState<{ code: string; result: Lookup } | null>(null);
    const [searching, setSearching] = useState(false);
    const scanBox = useRef<HTMLInputElement>(null);
    const list = useQuery({
        queryKey: ['returnedParcels', tab],
        queryFn: () =>
            adminApi<{ bdReturnedParcels: ReturnRecord[] }>(LIST, { status: tab }).then(
                d => d.bdReturnedParcels,
            ),
    });
    const lookup = async (value: string) => {
        const text = value.trim();
        if (!text) return;
        setSearching(true);
        try {
            const data = await adminApi<{ bdReturnLookup: Lookup }>(LOOKUP, { code: text });
            setFound({ code: text, result: data.bdReturnLookup });
        } catch (error) {
            toast.error(error instanceof ApiError ? error.message : m.errors.generic);
        } finally {
            setSearching(false);
        }
    };
    // A link from an order page opens with the code already scanned.
    useEffect(() => {
        const initial = searchParams.get('code');
        if (initial) {
            void lookup(initial);
            setSearchParams({}, { replace: true });
        }
    }, []);
    const done = () => {
        setFound(null);
        setCode('');
        void queryClient.invalidateQueries({ queryKey: ['returnedParcels'] });
        scanBox.current?.focus();
    };
    const markReturned = useMutation({
        mutationFn: (orderId: string) =>
            adminApi<{ markBdOrderReturned: { message?: string } }>(MARK_RETURNED, { id: orderId }),
        onSuccess: result => {
            if (result.markBdOrderReturned.message) toast.error(result.markBdOrderReturned.message);
            else if (found) void lookup(found.code);
            void queryClient.invalidateQueries({ queryKey: ['returnedParcels'] });
        },
        onError: error => toast.error(error instanceof ApiError ? error.message : m.errors.generic),
    });
    const columns: Column<ReturnRecord>[] = [
        {
            key: 'return',
            header: r.columnReturn,
            cell: row => (
                <div>
                    <span className="font-semibold">{row.returnNumber}</span>
                    <p className="text-[13px] text-ink-muted">{r.kinds[row.kind] ?? row.kind}</p>
                </div>
            ),
        },
        {
            key: 'order',
            header: r.columnOrder,
            cell: row => (
                <div>
                    <Link
                        to={`/orders/${row.order.orderId}`}
                        className="font-semibold text-accent hover:underline"
                    >
                        {m.orders.number(row.order.orderNumber)}
                    </Link>
                    <p className="text-[13px] text-ink-muted">{row.order.customerName}</p>
                </div>
            ),
        },
        {
            key: 'parcel',
            header: r.columnParcel,
            hideOnMobile: true,
            cell: row => [row.order.courier, row.order.consignmentId].filter(Boolean).join(' · '),
        },
        {
            key: 'items',
            header: r.columnItems,
            hideOnMobile: true,
            cell: row => r.items(row.lines.reduce((sum, line) => sum + line.quantity, 0)),
        },
        tab === 'awaiting'
            ? {
                  key: 'since',
                  header: r.columnSince,
                  hideOnMobile: true,
                  cell: row => format.date(row.createdAt),
              }
            : {
                  key: 'receivedBy',
                  header: r.columnReceivedBy,
                  hideOnMobile: true,
                  cell: row => [row.receivedBy, format.date(row.receivedAt)].filter(Boolean).join(' · '),
              },
        ...(tab === 'awaiting'
            ? [
                  {
                      key: 'open',
                      header: '',
                      className: 'text-right',
                      cell: (row: ReturnRecord) => (
                          <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                  setFound({
                                      code: row.returnNumber,
                                      result: { state: 'awaiting', order: row.order, returns: [row] },
                                  })
                              }
                          >
                              {r.open}
                          </Button>
                      ),
                  },
              ]
            : []),
    ];
    const result = found?.result;
    return (
        <Page width="wide">
            <PageHeader title={r.title} description={r.description} />
            <Card className="mb-4">
                <CardBody>
                    <form
                        className="flex flex-wrap items-end gap-2"
                        onSubmit={(event: FormEvent) => {
                            event.preventDefault();
                            void lookup(code);
                        }}
                    >
                        <div className="min-w-0 flex-1 basis-64">
                            <Field label={r.scan} hint={r.scanHint}>
                                {control => (
                                    <Input
                                        {...control}
                                        ref={scanBox}
                                        value={code}
                                        autoFocus
                                        autoComplete="off"
                                        enterKeyHint="search"
                                        onChange={event => setCode(event.target.value)}
                                    />
                                )}
                            </Field>
                        </div>
                        <Button type="submit" variant="secondary" loading={searching} className="mb-6">
                            {r.find}
                        </Button>
                    </form>
                    {found && result?.state === 'unknown' && (
                        <Alert tone="warning">{r.unknown(found.code)}</Alert>
                    )}
                    {result?.state === 'notReturned' && result.order && (
                        <Alert tone="warning">
                            <p>{r.notReturned(result.order.orderNumber)}</p>
                            {result.order.status === 'shipped' && (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    className="mt-2"
                                    loading={markReturned.isPending}
                                    onClick={() => markReturned.mutate(result.order!.orderId)}
                                >
                                    {r.markReturned}
                                </Button>
                            )}
                        </Alert>
                    )}
                    {result?.state === 'received' && result.returns[0] && (
                        <Alert>{r.alreadyReceived(result.returns[0].returnNumber)}</Alert>
                    )}
                </CardBody>
            </Card>
            {result?.state === 'awaiting' &&
                result.returns.map(record => <ReceiveForm key={record.id} record={record} onDone={done} />)}
            <ListPage
                rows={list.data ?? []}
                rowId={row => row.id}
                columns={columns}
                loading={list.isLoading}
                tabs={{
                    items: [
                        {
                            key: 'awaiting',
                            label: r.tabAwaiting,
                            count: tab === 'awaiting' ? list.data?.length : undefined,
                        },
                        { key: 'received', label: r.tabReceived },
                    ],
                    active: tab,
                    onChange: key => setTab(key as 'awaiting' | 'received'),
                }}
                empty={
                    <EmptyState
                        icon={<PackageCheck className="size-6" aria-hidden />}
                        title={tab === 'awaiting' ? r.emptyAwaitingTitle : r.emptyReceivedTitle}
                        body={tab === 'awaiting' ? r.emptyAwaitingBody : r.emptyReceivedBody}
                    />
                }
            />
        </Page>
    );
}

/** One parcel: damaged per item (the rest is restocked), why it came back, the courier's charge. */
function ReceiveForm({ record, onDone }: { record: ReturnRecord; onDone(): void }) {
    const { messages: m } = useI18n();
    const r = m.returns.parcels;
    const { can } = useAuth();
    const toast = useToast();
    const [damaged, setDamaged] = useState<Record<string, number>>({});
    const [reason, setReason] = useState(record.reason ?? 'refused');
    const [charge, setCharge] = useState<number | null>(null);
    const [note, setNote] = useState('');
    const [branchId, setBranchId] = useState('');
    const branches = useQuery({
        queryKey: ['branchOptions'],
        enabled: can('ReadBranch'),
        queryFn: () =>
            adminApi<{ bdBranches: Array<{ id: string; name: string }> }>('{ bdBranches { id name } }').then(
                d => d.bdBranches,
            ),
    });
    const receive = useMutation({
        mutationFn: () =>
            adminApi<{ receiveBdReturn: { alreadyReceived: boolean; return: ReturnRecord } }>(RECEIVE, {
                input: {
                    returnId: record.id,
                    reason,
                    returnCharge: charge,
                    note,
                    lines: record.lines.map(line => {
                        const bad = Math.min(damaged[line.orderLineId] ?? 0, line.quantity);
                        return {
                            orderLineId: line.orderLineId,
                            restock: line.quantity - bad,
                            damaged: bad,
                            branchId: branchId || null,
                        };
                    }),
                },
            }).then(d => d.receiveBdReturn),
        onSuccess: result => {
            const restocked = result.return.lines.reduce((sum, line) => sum + line.restocked, 0);
            const bad = result.return.lines.reduce((sum, line) => sum + line.damaged, 0);
            toast.success(
                result.alreadyReceived
                    ? r.alreadyReceived(result.return.returnNumber)
                    : r.received(result.return.returnNumber, restocked, bad),
            );
            onDone();
        },
        onError: error => toast.error(error instanceof ApiError ? error.message : m.errors.generic),
    });
    return (
        <Card className="mb-4">
            <CardHeader title={r.receiveTitle(record.returnNumber, record.order.orderNumber)} />
            <CardBody>
                <form
                    className="space-y-4"
                    onSubmit={event => {
                        event.preventDefault();
                        receive.mutate();
                    }}
                >
                    <p className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
                        <Badge tone="orange">{r.kinds[record.kind] ?? record.kind}</Badge>
                        {[record.order.customerName, record.order.courier, record.order.consignmentId]
                            .filter(Boolean)
                            .join(' · ')}
                    </p>
                    <ul className="divide-y divide-line rounded-md border border-line">
                        {record.lines.map(line => {
                            const bad = Math.min(damaged[line.orderLineId] ?? 0, line.quantity);
                            return (
                                <li
                                    key={line.orderLineId}
                                    className="flex flex-wrap items-end justify-between gap-3 p-3"
                                >
                                    <div className="min-w-0 flex-1 basis-48">
                                        <p className="font-medium break-words">{line.name}</p>
                                        <p className="text-[13px] text-ink-muted">
                                            {r.cameBack(line.quantity)} · {r.toStock(line.quantity - bad)}
                                        </p>
                                    </div>
                                    <div className="w-28">
                                        <Field label={r.damaged}>
                                            {control => (
                                                <Input
                                                    {...control}
                                                    inputMode="numeric"
                                                    value={String(bad)}
                                                    onFocus={event => event.target.select()}
                                                    onChange={event => {
                                                        const typed = Number(
                                                            banglaToAsciiDigits(event.target.value).replace(
                                                                /\D/g,
                                                                '',
                                                            ) || 0,
                                                        );
                                                        setDamaged({
                                                            ...damaged,
                                                            [line.orderLineId]: Math.min(
                                                                typed,
                                                                line.quantity,
                                                            ),
                                                        });
                                                    }}
                                                />
                                            )}
                                        </Field>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label={r.reason}>
                            {control => (
                                <Select
                                    {...control}
                                    value={reason}
                                    onChange={event => setReason(event.target.value)}
                                >
                                    {RETURN_REASONS.map(key => (
                                        <option key={key} value={key}>
                                            {m.returns.reasons[key]}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </Field>
                        <Field label={r.returnCharge} hint={r.returnChargeHint} optional>
                            {control => <TakaInput {...control} value={charge} onChange={setCharge} />}
                        </Field>
                    </div>
                    <MoreFields>
                        {(branches.data?.length ?? 0) > 1 && (
                            <Field label={r.branch}>
                                {control => (
                                    <Select
                                        {...control}
                                        value={branchId}
                                        onChange={event => setBranchId(event.target.value)}
                                    >
                                        <option value="">{r.branchDefault}</option>
                                        {branches.data!.map(branch => (
                                            <option key={branch.id} value={branch.id}>
                                                {branch.name}
                                            </option>
                                        ))}
                                    </Select>
                                )}
                            </Field>
                        )}
                        <Field label={r.note} optional>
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
                    </MoreFields>
                    <div className="flex justify-end">
                        <Button type="submit" loading={receive.isPending}>
                            {r.receive}
                        </Button>
                    </div>
                </form>
            </CardBody>
        </Card>
    );
}
