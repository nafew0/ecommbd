import { CLAIM_STATUSES } from '@ecommbd/shared/returns';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, PackageX, Scale } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Field } from '../components/form/field';
import { TakaInput } from '../components/form/inputs';
import { type Column, ListPage } from '../components/list-page';
import { ActionMenu } from '../components/ui/action-menu';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Input, Select, Textarea } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, Badge, type BadgeTone, EmptyState, PageHeader, PageSkeleton } from '../components/ui/misc';
import { StatTile } from '../components/ui/stat';
import { Tabs } from '../components/ui/tabs';
import { ApiError, adminApi, adminUpload } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

const FORMATS = ['steadfast', 'pathao', 'redx', 'generic'] as const;
const KINDS = ['missing', 'short', 'over', 'unknown', 'duplicate', 'disputed'] as const;
const KIND_TONES: Record<string, BadgeTone> = {
    missing: 'amber',
    short: 'red',
    over: 'sky',
    unknown: 'slate',
    duplicate: 'slate',
    disputed: 'orange',
};

interface Discrepancy {
    key: string;
    kind: string;
    orderId: string | null;
    orderNumber: string | null;
    courier: string;
    consignmentId: string;
    expected: number | null;
    paidOut: number;
    difference: number | null;
    date: string;
    note: string;
    rowId: string | null;
}

interface Statement {
    id: string;
    format: string;
    fileName: string;
    createdAt: string;
    rowCount: number;
    matchedCount: number;
    unknownCount: number;
    duplicateCount: number;
    collected: number;
    charges: number;
    paidOut: number;
    postedAt: string | null;
}

interface Claim {
    id: string;
    orderId: string;
    orderNumber: string | null;
    courier: string;
    consignmentId: string;
    status: string;
    amount: number;
    notes: string;
    updatedAt: string;
}

const STATEMENT_FIELDS =
    'id format fileName createdAt rowCount matchedCount unknownCount duplicateCount collected charges paidOut postedAt';

function useApiError() {
    const { messages: m } = useI18n();
    const toast = useToast();
    return (error: unknown) => toast.error(error instanceof ApiError ? error.message : m.errors.generic);
}

function useAccounts(enabled: boolean) {
    return useQuery({
        queryKey: ['accountOptions'],
        enabled,
        queryFn: () =>
            adminApi<{ bdAccounts: { items: Array<{ id: string; name: string }> } }>(
                `{ bdAccounts(take: 100) { items { id name } } }`,
            ).then(result => result.bdAccounts.items),
    });
}

/**
 * COD reconciliation (roadmap phase 25): the discrepancies to chase, the courier statements that
 * were uploaded, and the lost-parcel claims.
 */
export function ReconciliationPage() {
    const { messages: m } = useI18n();
    const r = m.returns.recon;
    const { can } = useAuth();
    const manage = can('ManageReconciliation');
    const [searchParams, setSearchParams] = useSearchParams();
    const tab = searchParams.get('tab') ?? 'discrepancies';
    const [uploading, setUploading] = useState(false);
    const [claim, setClaim] = useState<Claim | { code: string } | null>(null);
    const navigate = useNavigate();
    const counts = useQuery({
        queryKey: ['discrepancies', 'counts'],
        queryFn: () =>
            adminApi<{ bdDiscrepancies: { counts: { total: number; openClaims: number } } }>(
                `{ bdDiscrepancies(kind: "none") { counts { total openClaims } } }`,
            ).then(d => d.bdDiscrepancies.counts),
    });
    return (
        <Page width="full">
            <PageHeader
                title={r.title}
                description={r.description}
                menu={[{ label: r.settingsLink, onSelect: () => navigate('/settings/reconciliation') }]}
                actions={
                    manage
                        ? [
                              ...(tab === 'claims'
                                  ? [
                                        <Button
                                            key="claim"
                                            variant="secondary"
                                            onClick={() => setClaim({ code: '' })}
                                        >
                                            {r.newClaim}
                                        </Button>,
                                    ]
                                  : []),
                              <Button key="upload" onClick={() => setUploading(true)}>
                                  {r.upload}
                              </Button>,
                          ]
                        : undefined
                }
            />
            <Tabs
                label={r.title}
                className="mb-4"
                active={tab}
                onChange={key =>
                    setSearchParams(key === 'discrepancies' ? {} : { tab: key }, { replace: true })
                }
                items={[
                    { key: 'discrepancies', label: r.tabs.discrepancies, count: counts.data?.total },
                    { key: 'statements', label: r.tabs.statements },
                    { key: 'claims', label: r.tabs.claims, count: counts.data?.openClaims },
                ]}
            />
            {tab === 'discrepancies' && (
                <Discrepancies manage={manage} onClaim={code => setClaim({ code })} />
            )}
            {tab === 'statements' && <Statements />}
            {tab === 'claims' && <Claims manage={manage} onEdit={setClaim} />}
            <UploadDialog open={uploading} onClose={() => setUploading(false)} />
            <ClaimDialog claim={claim} onClose={() => setClaim(null)} />
        </Page>
    );
}

function Discrepancies({ manage, onClaim }: { manage: boolean; onClaim(code: string): void }) {
    const { messages: m } = useI18n();
    const r = m.returns.recon;
    const format = useFormat();
    const [kind, setKind] = useState('all');
    const [deciding, setDeciding] = useState<{ item: Discrepancy; decision: string } | null>(null);
    const query = useQuery({
        queryKey: ['discrepancies', 'list'],
        queryFn: () =>
            adminApi<{ bdDiscrepancies: { items: Discrepancy[]; counts: Record<string, number> } }>(
                `{ bdDiscrepancies {
                    items { key kind orderId orderNumber courier consignmentId expected paidOut difference date note rowId }
                    counts { total missing short over unknown duplicate disputed }
                } }`,
            ).then(d => d.bdDiscrepancies),
    });
    const rows = (query.data?.items ?? []).filter(item => kind === 'all' || item.kind === kind);
    const columns: Column<Discrepancy>[] = [
        {
            key: 'kind',
            header: r.columnKind,
            cell: row => <Badge tone={KIND_TONES[row.kind]}>{r.kinds[row.kind]}</Badge>,
        },
        {
            key: 'order',
            header: r.columnOrder,
            cell: row =>
                row.orderId ? (
                    <Link to={`/orders/${row.orderId}`} className="font-semibold text-accent hover:underline">
                        {m.orders.number(row.orderNumber ?? '')}
                    </Link>
                ) : (
                    '—'
                ),
        },
        {
            key: 'parcel',
            header: r.columnParcel,
            cell: row => [row.courier, row.consignmentId].filter(Boolean).join(' · '),
        },
        {
            key: 'expected',
            header: r.columnExpected,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => (row.expected == null ? '—' : format.money(row.expected)),
        },
        {
            key: 'paid',
            header: r.columnPaid,
            className: 'text-right tabular-nums',
            hideOnMobile: true,
            cell: row => format.money(row.paidOut),
        },
        {
            key: 'difference',
            header: r.columnDifference,
            className: 'text-right tabular-nums font-semibold',
            cell: row => (row.difference == null ? '—' : format.money(row.difference)),
        },
        {
            key: 'date',
            header: r.columnDate,
            hideOnMobile: true,
            cell: row =>
                /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? format.date(`${row.date}T06:00:00Z`) : row.date,
        },
        { key: 'note', header: r.columnNote, hideOnMobile: true, cell: row => row.note },
        ...(manage
            ? [
                  {
                      key: 'actions',
                      header: '',
                      className: 'text-right',
                      cell: (row: Discrepancy) => (
                          <ActionMenu
                              size="sm"
                              items={
                                  row.orderId && row.kind !== 'duplicate' && row.kind !== 'unknown'
                                      ? [
                                            ...(row.kind === 'disputed'
                                                ? []
                                                : [
                                                      {
                                                          label: r.dispute,
                                                          onSelect: () =>
                                                              setDeciding({
                                                                  item: row,
                                                                  decision: 'disputed',
                                                              }),
                                                      },
                                                  ]),
                                            {
                                                label: r.resolve,
                                                onSelect: () =>
                                                    setDeciding({ item: row, decision: 'resolved' }),
                                            },
                                            {
                                                label: r.writeOff,
                                                onSelect: () =>
                                                    setDeciding({ item: row, decision: 'writtenOff' }),
                                            },
                                            ...(row.kind === 'missing'
                                                ? [
                                                      {
                                                          label: r.openClaim,
                                                          onSelect: () => onClaim(row.consignmentId),
                                                      },
                                                  ]
                                                : []),
                                        ]
                                      : [
                                            {
                                                label: r.dismiss,
                                                onSelect: () =>
                                                    setDeciding({ item: row, decision: 'dismiss' }),
                                            },
                                        ]
                              }
                          />
                      ),
                  },
              ]
            : []),
    ];
    return (
        <>
            <ListPage
                rows={rows}
                rowId={row => row.key}
                columns={columns}
                loading={query.isLoading}
                tabs={{
                    items: [
                        { key: 'all', label: r.kinds.all!, count: query.data?.counts.total },
                        ...KINDS.map(key => ({ key, label: r.kinds[key]!, count: query.data?.counts[key] })),
                    ],
                    active: kind,
                    onChange: setKind,
                    more: ['unknown', 'duplicate'],
                }}
                empty={
                    <EmptyState
                        icon={<Scale className="size-6" aria-hidden />}
                        title={r.emptyTitle}
                        body={r.emptyBody}
                    />
                }
            />
            <DecisionDialog deciding={deciding} onClose={() => setDeciding(null)} />
        </>
    );
}

function DecisionDialog({
    deciding,
    onClose,
}: {
    deciding: { item: Discrepancy; decision: string } | null;
    onClose(): void;
}) {
    const { messages: m } = useI18n();
    const r = m.returns.recon;
    const toast = useToast();
    const onError = useApiError();
    const queryClient = useQueryClient();
    const [note, setNote] = useState('');
    useEffect(() => setNote(''), [deciding]);
    const save = useMutation({
        mutationFn: () =>
            deciding!.decision === 'dismiss'
                ? adminApi(
                      `mutation ($rowId: ID!, $note: String!) { dismissBdPayoutRow(rowId: $rowId, note: $note) }`,
                      {
                          rowId: deciding!.item.rowId,
                          note,
                      },
                  )
                : adminApi(
                      `mutation ($input: BdReconciliationDecisionInput!) { setBdReconciliationDecision(input: $input) { decision } }`,
                      { input: { orderId: deciding!.item.orderId, decision: deciding!.decision, note } },
                  ),
        onSuccess: () => {
            toast.success(r.decisionSaved);
            void queryClient.invalidateQueries({ queryKey: ['discrepancies'] });
            onClose();
        },
        onError,
    });
    return (
        <Dialog
            open={!!deciding}
            onClose={onClose}
            dismissible={!save.isPending}
            title={deciding ? (r.decisionTitles[deciding.decision] ?? '') : ''}
            description={
                deciding
                    ? [deciding.item.orderNumber, deciding.item.consignmentId].filter(Boolean).join(' · ')
                    : undefined
            }
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
                        {m.common.cancel}
                    </Button>
                    <Button loading={save.isPending} disabled={!note.trim()} onClick={() => save.mutate()}>
                        {m.common.save}
                    </Button>
                </>
            }
        >
            <Field label={r.decisionNote} hint={r.decisionNoteHint}>
                {control => (
                    <Textarea
                        {...control}
                        rows={3}
                        maxLength={500}
                        autoFocus
                        value={note}
                        onChange={event => setNote(event.target.value)}
                    />
                )}
            </Field>
        </Dialog>
    );
}

function Statements() {
    const { messages: m } = useI18n();
    const r = m.returns.recon;
    const format = useFormat();
    const [page, setPage] = useState(1);
    const query = useQuery({
        queryKey: ['payoutStatements', page],
        queryFn: () =>
            adminApi<{ bdPayoutStatements: { items: Statement[]; totalItems: number } }>(
                `query ($skip: Int) { bdPayoutStatements(skip: $skip, take: 25) { totalItems items { ${STATEMENT_FIELDS} } } }`,
                { skip: (page - 1) * 25 },
            ).then(d => d.bdPayoutStatements),
    });
    const columns: Column<Statement>[] = [
        {
            key: 'file',
            header: r.columnFile,
            cell: row => (
                <div className="min-w-0">
                    <Link
                        to={`/accounts/reconciliation/statements/${row.id}`}
                        className="font-semibold break-all text-accent hover:underline"
                    >
                        {row.fileName}
                    </Link>
                    <p className="text-[13px] text-ink-muted">{r.formats[row.format] ?? row.format}</p>
                </div>
            ),
        },
        {
            key: 'uploaded',
            header: r.columnUploaded,
            hideOnMobile: true,
            cell: row => format.date(row.createdAt),
        },
        {
            key: 'matched',
            header: r.columnMatched,
            hideOnMobile: true,
            className: 'text-right tabular-nums',
            cell: row => `${row.matchedCount} / ${row.rowCount}`,
        },
        {
            key: 'problems',
            header: r.columnProblems,
            hideOnMobile: true,
            className: 'text-right tabular-nums',
            cell: row => String(row.unknownCount + row.duplicateCount),
        },
        {
            key: 'paid',
            header: r.paidOut,
            className: 'text-right tabular-nums',
            cell: row => format.money(row.paidOut),
        },
        {
            key: 'posted',
            header: r.columnPosted,
            cell: row => (
                <Badge tone={row.postedAt ? 'green' : 'slate'}>{row.postedAt ? r.posted : r.notPosted}</Badge>
            ),
        },
    ];
    return (
        <ListPage
            rows={query.data?.items ?? []}
            rowId={row => row.id}
            columns={columns}
            loading={query.isLoading}
            pagination={{ page, pageSize: 25, total: query.data?.totalItems ?? 0, onChange: setPage }}
            empty={
                <EmptyState
                    icon={<FileSpreadsheet className="size-6" aria-hidden />}
                    title={r.emptyStatementsTitle}
                    body={r.emptyStatementsBody}
                />
            }
        />
    );
}

function Claims({ manage, onEdit }: { manage: boolean; onEdit(claim: Claim): void }) {
    const { messages: m } = useI18n();
    const r = m.returns.recon;
    const format = useFormat();
    const query = useQuery({
        queryKey: ['courierClaims'],
        queryFn: () =>
            adminApi<{ bdCourierClaims: Claim[] }>(
                `{ bdCourierClaims { id orderId orderNumber courier consignmentId status amount notes updatedAt } }`,
            ).then(d => d.bdCourierClaims),
    });
    const tones: Record<string, BadgeTone> = {
        open: 'amber',
        claimed: 'sky',
        paid: 'green',
        rejected: 'red',
    };
    const columns: Column<Claim>[] = [
        {
            key: 'order',
            header: r.columnOrder,
            cell: row => (
                <Link to={`/orders/${row.orderId}`} className="font-semibold text-accent hover:underline">
                    {m.orders.number(row.orderNumber ?? '')}
                </Link>
            ),
        },
        {
            key: 'parcel',
            header: r.columnParcel,
            hideOnMobile: true,
            cell: row => [row.courier, row.consignmentId].filter(Boolean).join(' · '),
        },
        {
            key: 'status',
            header: r.columnStatus,
            cell: row => <Badge tone={tones[row.status]}>{r.claimStatuses[row.status]}</Badge>,
        },
        {
            key: 'amount',
            header: r.columnAmount,
            className: 'text-right tabular-nums',
            cell: row => format.money(row.amount),
        },
        { key: 'notes', header: r.claimNotes, hideOnMobile: true, cell: row => row.notes },
        {
            key: 'updated',
            header: r.columnUpdated,
            hideOnMobile: true,
            cell: row => format.date(row.updatedAt),
        },
        ...(manage
            ? [
                  {
                      key: 'edit',
                      header: '',
                      className: 'text-right',
                      cell: (row: Claim) => (
                          <Button size="sm" variant="secondary" onClick={() => onEdit(row)}>
                              {r.claimEdit}
                          </Button>
                      ),
                  },
              ]
            : []),
    ];
    return (
        <ListPage
            rows={query.data ?? []}
            rowId={row => row.id}
            columns={columns}
            loading={query.isLoading}
            empty={
                <EmptyState
                    icon={<PackageX className="size-6" aria-hidden />}
                    title={r.emptyClaimsTitle}
                    body={r.emptyClaimsBody}
                />
            }
        />
    );
}

function ClaimDialog({ claim, onClose }: { claim: Claim | { code: string } | null; onClose(): void }) {
    const { messages: m } = useI18n();
    const r = m.returns.recon;
    const toast = useToast();
    const onError = useApiError();
    const queryClient = useQueryClient();
    const existing = claim && 'id' in claim ? claim : null;
    const [code, setCode] = useState('');
    const [status, setStatus] = useState('open');
    const [amount, setAmount] = useState<number | null>(0);
    const [notes, setNotes] = useState('');
    useEffect(() => {
        if (!claim) return;
        setCode('id' in claim ? '' : claim.code);
        setStatus(existing?.status ?? 'open');
        setAmount(existing?.amount ?? 0);
        setNotes(existing?.notes ?? '');
    }, [claim]);
    const save = useMutation({
        mutationFn: () =>
            adminApi(`mutation ($input: BdCourierClaimInput!) { saveBdCourierClaim(input: $input) { id } }`, {
                input: { ...(existing ? { id: existing.id } : { code }), status, amount: amount ?? 0, notes },
            }),
        onSuccess: () => {
            toast.success(r.claimSaved);
            void queryClient.invalidateQueries({ queryKey: ['courierClaims'] });
            void queryClient.invalidateQueries({ queryKey: ['discrepancies'] });
            onClose();
        },
        onError,
    });
    return (
        <Dialog
            open={!!claim}
            onClose={onClose}
            dismissible={!save.isPending}
            title={r.claimTitle}
            description={
                existing
                    ? [existing.orderNumber, existing.consignmentId].filter(Boolean).join(' · ')
                    : undefined
            }
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
                        {m.common.cancel}
                    </Button>
                    <Button
                        loading={save.isPending}
                        disabled={(!existing && !code.trim()) || amount == null}
                        onClick={() => save.mutate()}
                    >
                        {r.claimSave}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                {!existing && (
                    <Field label={r.claimCode}>
                        {control => (
                            <Input
                                {...control}
                                value={code}
                                autoFocus
                                onChange={event => setCode(event.target.value)}
                            />
                        )}
                    </Field>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label={r.claimStatus}>
                        {control => (
                            <Select
                                {...control}
                                value={status}
                                onChange={event => setStatus(event.target.value)}
                            >
                                {CLAIM_STATUSES.map(key => (
                                    <option key={key} value={key}>
                                        {r.claimStatuses[key]}
                                    </option>
                                ))}
                            </Select>
                        )}
                    </Field>
                    <Field label={r.claimAmount}>
                        {control => <TakaInput {...control} value={amount} onChange={setAmount} />}
                    </Field>
                </div>
                <Field label={r.claimNotes} optional>
                    {control => (
                        <Textarea
                            {...control}
                            rows={3}
                            maxLength={1000}
                            value={notes}
                            onChange={event => setNotes(event.target.value)}
                        />
                    )}
                </Field>
            </div>
        </Dialog>
    );
}

function UploadDialog({ open, onClose }: { open: boolean; onClose(): void }) {
    const { messages: m } = useI18n();
    const r = m.returns.recon;
    const { can } = useAuth();
    const toast = useToast();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const accounts = useAccounts(open && can('ManageAccounts'));
    const fileInput = useRef<HTMLInputElement>(null);
    const [format, setFormat] = useState<string>('steadfast');
    const [accountId, setAccountId] = useState('');
    const [file, setFile] = useState<File | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    useEffect(() => {
        if (open) {
            setFile(null);
            setProblem(null);
            setAccountId('');
        }
    }, [open]);
    const upload = useMutation({
        mutationFn: () =>
            adminUpload<{
                importBdPayoutStatement: {
                    alreadyImported: boolean;
                    error: { code: string; line: number | null } | null;
                    statement: Statement | null;
                };
            }>(
                `mutation ImportStatement($input: [BdStatementFileInput!]!, $format: String!, $accountId: ID) {
                    importBdPayoutStatement(input: $input, format: $format, accountId: $accountId) {
                        alreadyImported
                        error { code line }
                        statement { ${STATEMENT_FIELDS} }
                    }
                }`,
                file!,
                undefined,
                { format, accountId: accountId || null },
            ).then(d => d.importBdPayoutStatement),
        onSuccess: result => {
            if (result.error || !result.statement) {
                const code = result.error?.code ?? 'BAD_ROW';
                setProblem(
                    `${r.errors[code] ?? r.errors.BAD_ROW}${result.error?.line ? r.errorLine(result.error.line) : ''}`,
                );
                return;
            }
            const statement = result.statement;
            if (result.alreadyImported) toast.success(r.alreadyImported);
            else
                toast.success(
                    r.uploaded(statement.matchedCount, statement.unknownCount + statement.duplicateCount),
                );
            void queryClient.invalidateQueries({ queryKey: ['discrepancies'] });
            void queryClient.invalidateQueries({ queryKey: ['payoutStatements'] });
            onClose();
            navigate(`/accounts/reconciliation/statements/${statement.id}`);
        },
        onError: error => setProblem(error instanceof ApiError ? error.message : m.errors.generic),
    });
    return (
        <Dialog
            open={open}
            onClose={onClose}
            dismissible={!upload.isPending}
            title={r.uploadTitle}
            description={r.uploadHelp}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={upload.isPending}>
                        {m.common.cancel}
                    </Button>
                    <Button loading={upload.isPending} disabled={!file} onClick={() => upload.mutate()}>
                        {r.uploadSubmit}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                {problem && <Alert tone="error">{problem}</Alert>}
                <Field label={r.format}>
                    {control => (
                        <Select {...control} value={format} onChange={event => setFormat(event.target.value)}>
                            {FORMATS.map(key => (
                                <option key={key} value={key}>
                                    {r.formats[key]}
                                </option>
                            ))}
                        </Select>
                    )}
                </Field>
                <Field label={r.file}>
                    {control => (
                        <Input
                            {...control}
                            ref={fileInput}
                            type="file"
                            accept=".csv,text/csv"
                            onChange={event => {
                                setFile(event.target.files?.[0] ?? null);
                                setProblem(null);
                            }}
                        />
                    )}
                </Field>
                {can('ManageAccounts') && (
                    <Field label={r.postTo} hint={r.postHint} optional>
                        {control => (
                            <Select
                                {...control}
                                value={accountId}
                                onChange={event => setAccountId(event.target.value)}
                            >
                                <option value="">{r.postLater}</option>
                                {(accounts.data ?? []).map(account => (
                                    <option key={account.id} value={account.id}>
                                        {account.name}
                                    </option>
                                ))}
                            </Select>
                        )}
                    </Field>
                )}
            </div>
        </Dialog>
    );
}

interface StatementRow {
    id: string;
    line: number;
    consignmentId: string;
    match: string;
    orderId: string | null;
    orderNumber: string | null;
    collected: number;
    deliveryFee: number;
    codFee: number;
    returnFee: number;
    paidOut: number;
    payoutDate: string;
}

/** One uploaded statement: its totals, its lines, and posting it to the accounts. */
export function PayoutStatementPage() {
    const { id = '' } = useParams();
    const { messages: m } = useI18n();
    const r = m.returns.recon;
    const { can } = useAuth();
    const format = useFormat();
    const toast = useToast();
    const onError = useApiError();
    const [posting, setPosting] = useState(false);
    const [accountId, setAccountId] = useState('');
    const accounts = useAccounts(posting);
    const query = useQuery({
        queryKey: ['payoutStatements', 'detail', id],
        queryFn: () =>
            adminApi<{ bdPayoutStatement: (Statement & { rows: StatementRow[] }) | null }>(
                `query ($id: ID!) {
                    bdPayoutStatement(id: $id) {
                        ${STATEMENT_FIELDS}
                        rows { id line consignmentId match orderId orderNumber collected deliveryFee codFee returnFee paidOut payoutDate }
                    }
                }`,
                { id },
            ).then(d => d.bdPayoutStatement),
    });
    const post = useMutation({
        mutationFn: () =>
            adminApi(
                `mutation ($id: ID!, $accountId: ID!) { postBdPayoutStatement(id: $id, accountId: $accountId) { id } }`,
                {
                    id,
                    accountId,
                },
            ),
        onSuccess: () => {
            toast.success(r.postDone);
            setPosting(false);
            void query.refetch();
        },
        onError,
    });
    if (query.isPending) return <PageSkeleton />;
    const statement = query.data;
    const back = { to: '/accounts/reconciliation?tab=statements', label: r.statementBack };
    if (!statement) {
        return (
            <Page width="full">
                <PageHeader back={back} title={r.title} />
                <Alert tone="warning">{m.errors.generic}</Alert>
            </Page>
        );
    }
    const tones: Record<string, BadgeTone> = { matched: 'green', unknown: 'amber', duplicate: 'slate' };
    const columns: Column<StatementRow>[] = [
        {
            key: 'line',
            header: r.columnLine,
            hideOnMobile: true,
            className: 'tabular-nums',
            cell: row => String(row.line),
        },
        {
            key: 'consignment',
            header: r.columnConsignment,
            cell: row => <span className="break-all">{row.consignmentId}</span>,
        },
        {
            key: 'match',
            header: r.columnKind,
            cell: row => <Badge tone={tones[row.match]}>{r.matches[row.match]}</Badge>,
        },
        {
            key: 'order',
            header: r.columnOrder,
            hideOnMobile: true,
            cell: row =>
                row.orderId ? (
                    <Link to={`/orders/${row.orderId}`} className="font-semibold text-accent hover:underline">
                        {m.orders.number(row.orderNumber ?? '')}
                    </Link>
                ) : (
                    '—'
                ),
        },
        {
            key: 'collected',
            header: r.columnCollected,
            hideOnMobile: true,
            className: 'text-right tabular-nums',
            cell: row => format.money(row.collected),
        },
        {
            key: 'charges',
            header: r.columnCharges,
            hideOnMobile: true,
            className: 'text-right tabular-nums',
            cell: row => format.money(row.deliveryFee + row.codFee + row.returnFee),
        },
        {
            key: 'paid',
            header: r.columnPaid,
            className: 'text-right tabular-nums',
            cell: row => format.money(row.paidOut),
        },
    ];
    return (
        <Page width="full">
            <PageHeader
                back={back}
                title={statement.fileName}
                description={`${r.formats[statement.format] ?? statement.format} · ${format.dateTime(statement.createdAt)} · ${r.statementSummary(
                    statement.rowCount,
                    statement.matchedCount,
                    statement.unknownCount,
                    statement.duplicateCount,
                )}`}
                badges={
                    <Badge tone={statement.postedAt ? 'green' : 'slate'}>
                        {statement.postedAt ? r.posted : r.notPosted}
                    </Badge>
                }
                actions={
                    !statement.postedAt && can('ManageAccounts') && can('ManageReconciliation')
                        ? [
                              <Button key="post" onClick={() => setPosting(true)}>
                                  {r.post}
                              </Button>,
                          ]
                        : undefined
                }
            />
            <div className="mb-4 grid gap-3 sm:grid-cols-3">
                <StatTile label={r.collected} value={format.money(statement.collected)} />
                <StatTile label={r.charges} value={format.money(statement.charges)} />
                <StatTile label={r.paidOut} value={format.money(statement.paidOut)} />
            </div>
            <ListPage
                rows={statement.rows}
                rowId={row => row.id}
                columns={columns}
                empty={
                    <EmptyState
                        icon={<FileSpreadsheet className="size-6" aria-hidden />}
                        title={r.emptyStatementsTitle}
                        body=""
                    />
                }
            />
            <Dialog
                open={posting}
                onClose={() => setPosting(false)}
                dismissible={!post.isPending}
                title={r.postTitle}
                description={r.postHint}
                footer={
                    <>
                        <Button
                            variant="secondary"
                            onClick={() => setPosting(false)}
                            disabled={post.isPending}
                        >
                            {m.common.cancel}
                        </Button>
                        <Button loading={post.isPending} disabled={!accountId} onClick={() => post.mutate()}>
                            {r.post}
                        </Button>
                    </>
                }
            >
                <Field label={r.postTo}>
                    {control => (
                        <Select
                            {...control}
                            value={accountId}
                            onChange={event => setAccountId(event.target.value)}
                        >
                            <option value="" />
                            {(accounts.data ?? []).map(account => (
                                <option key={account.id} value={account.id}>
                                    {account.name}
                                </option>
                            ))}
                        </Select>
                    )}
                </Field>
            </Dialog>
        </Page>
    );
}
