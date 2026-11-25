import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { type Column, ListPage } from '../components/list-page';
import { Button } from '../components/ui/button';
import { Page } from '../components/ui/layout';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader } from '../components/ui/misc';
import { adminApi, adminUpload, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

const FIELDS = `id fileName status total processed created updated skipped failed ignoredColumns
    lines(take: 200) { line sku name action errors }`;
const PREVIEW = `
    mutation PreviewImport($input: [BdCsvFileInput!]!) {
        previewBdProductImport(input: $input) { error line import { ${FIELDS} } }
    }
`;
const START = `mutation StartImport($id: ID!) { startBdProductImport(id: $id) { id status } }`;
const IMPORT = `query ProductImport($id: ID!) { bdProductImport(id: $id) { ${FIELDS} } }`;
const REPORT = `query ImportReport($id: ID!) { bdProductImportReportCsv(id: $id) }`;

type Action = 'create' | 'update' | 'skip' | 'error';

interface ImportLine {
    line: number;
    sku: string;
    name: string;
    action: Action;
    errors: string[];
}

interface ProductImport {
    id: string;
    fileName: string;
    status: 'preview' | 'queued' | 'running' | 'done' | 'failed';
    total: number;
    processed: number;
    created: number;
    updated: number;
    skipped: number;
    failed: number;
    ignoredColumns: string[];
    lines: ImportLine[];
}

const TONES: Record<Action, 'green' | 'sky' | 'slate' | 'red'> = {
    create: 'green',
    update: 'sky',
    skip: 'slate',
    error: 'red',
};

/** Saves text the server sent as a file. The byte-order mark makes Excel read Bangla as UTF-8. */
function download(csv: string, name: string) {
    const blob = new Blob(['\uFEFF', csv.replace(/^\uFEFF/, '')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
}

/**
 * Import and export (roadmap phase 26): products (and customers) as CSV for the owner, and the
 * product import: upload, a preview of what each line would do, then a background job with
 * progress and a result list.
 */
export function ImportExportPage() {
    const { messages: m } = useI18n();
    const t = m.merchandising.io;
    const { can } = useAuth();
    const toast = useToast();
    const queryClient = useQueryClient();
    const fileInput = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [fileError, setFileError] = useState<string | null>(null);
    const [importId, setImportId] = useState<string | null>(null);
    const [previewed, setPreviewed] = useState<ProductImport | null>(null);

    const live = useQuery({
        queryKey: ['productImport', importId],
        enabled: !!importId,
        queryFn: () =>
            adminApi<{ bdProductImport: ProductImport | null }>(IMPORT, { id: importId }).then(
                result => result.bdProductImport,
            ),
        // While the job runs, ask every second; a finished import is asked once more and then left.
        refetchInterval: query => {
            const status = query.state.data?.status;
            return status === 'queued' || status === 'running' ? 1000 : false;
        },
    });
    const current = live.data ?? previewed;
    const running = current?.status === 'queued' || current?.status === 'running';

    const exportFile = async (kind: 'products' | 'customers') => {
        setBusy(kind);
        try {
            const field = kind === 'products' ? 'bdProductsCsv' : 'bdCustomersCsv';
            const result = await adminApi<Record<string, string>>(`{ ${field} }`);
            download(result[field]!, `${kind}.csv`);
            toast.success(t.exported);
        } catch (error) {
            toast.error(
                error instanceof ApiError && error.code === 'FORBIDDEN'
                    ? m.errors.forbidden
                    : m.errors.generic,
            );
        } finally {
            setBusy(null);
        }
    };

    const upload = async (file: File) => {
        setBusy('upload');
        setFileError(null);
        try {
            const result = await adminUpload<{
                previewBdProductImport: {
                    error: string | null;
                    line: number | null;
                    import: ProductImport | null;
                };
            }>(PREVIEW, file);
            const answer = result.previewBdProductImport;
            if (answer.error || !answer.import) {
                const text = t.fileErrors[answer.error ?? ''] ?? m.errors.generic;
                setFileError(answer.line ? `${text} ${t.atLine(answer.line)}` : text);
                setPreviewed(null);
                setImportId(null);
            } else {
                setPreviewed(answer.import);
                setImportId(answer.import.id);
                queryClient.setQueryData(['productImport', answer.import.id], answer.import);
            }
        } catch (error) {
            toast.error(error instanceof ApiError ? error.message : m.errors.generic);
        } finally {
            setBusy(null);
            if (fileInput.current) fileInput.current.value = '';
        }
    };

    const start = async () => {
        if (!current) return;
        setBusy('start');
        try {
            await adminApi(START, { id: current.id });
            await live.refetch();
            void queryClient.invalidateQueries({ queryKey: ['products'] });
        } catch (error) {
            toast.error(error instanceof ApiError ? error.message : m.errors.generic);
        } finally {
            setBusy(null);
        }
    };

    const report = async () => {
        if (!current) return;
        try {
            const result = await adminApi<{ bdProductImportReportCsv: string }>(REPORT, { id: current.id });
            download(result.bdProductImportReportCsv, 'import-result.csv');
        } catch {
            toast.error(m.errors.generic);
        }
    };

    const reset = () => {
        setPreviewed(null);
        setImportId(null);
        setFileError(null);
    };

    /** `price:required` → "price: is needed". */
    const problem = (code: string) => {
        const [column, reason] = code.split(':');
        return `${column}: ${t.problems[reason ?? ''] ?? t.problems.invalid}`;
    };

    const columns: Column<ImportLine>[] = [
        { key: 'line', header: t.columns.line, cell: line => m.common.number(line.line) },
        { key: 'sku', header: t.columns.sku, cell: line => line.sku },
        { key: 'name', header: t.columns.name, cell: line => line.name },
        {
            key: 'action',
            header: t.columns.action,
            cell: line => (
                <Badge tone={TONES[line.action]} data-line-action={line.action}>
                    {t.counts[line.action]}
                </Badge>
            ),
        },
        {
            key: 'problems',
            header: t.columns.problems,
            cell: line => <span className="text-danger">{line.errors.map(problem).join('; ')}</span>,
        },
    ];

    return (
        <Page width="wide">
            <PageHeader title={t.title} description={t.description} />
            <div className="space-y-4">
                <Card>
                    <CardHeader title={t.exportTitle} description={t.exportHint} />
                    <CardBody>
                        {can('ExportData') ? (
                            <div className="flex flex-wrap gap-2">
                                <Button
                                    loading={busy === 'products'}
                                    onClick={() => void exportFile('products')}
                                >
                                    <Download className="size-4" aria-hidden /> {t.exportProducts}
                                </Button>
                                {can('ReadCustomer') && can('ReadCustomerContact') && (
                                    <Button
                                        variant="secondary"
                                        loading={busy === 'customers'}
                                        onClick={() => void exportFile('customers')}
                                    >
                                        <Download className="size-4" aria-hidden /> {t.exportCustomers}
                                    </Button>
                                )}
                            </div>
                        ) : (
                            <Alert>{t.exportOwnerOnly}</Alert>
                        )}
                        {can('ExportData') && (
                            <p className="text-sm text-ink-muted">{t.exportCustomersHint}</p>
                        )}
                    </CardBody>
                </Card>

                {can('ImportProducts') && (
                    <Card>
                        <CardHeader title={t.importTitle} description={t.importHint} />
                        <CardBody>
                            <p className="text-sm text-ink-muted">{t.importRules}</p>
                            <input
                                ref={fileInput}
                                type="file"
                                accept=".csv,text/csv"
                                className="sr-only"
                                aria-label={t.chooseFile}
                                data-testid="import-file"
                                onChange={event => {
                                    const file = event.target.files?.[0];
                                    if (file) void upload(file);
                                }}
                            />
                            {!current && (
                                <Button
                                    variant="secondary"
                                    loading={busy === 'upload'}
                                    onClick={() => fileInput.current?.click()}
                                >
                                    <Upload className="size-4" aria-hidden />{' '}
                                    {busy === 'upload' ? t.checking : t.chooseFile}
                                </Button>
                            )}
                            {fileError && <Alert tone="error">{fileError}</Alert>}
                        </CardBody>
                    </Card>
                )}

                {current && (
                    <Card>
                        <CardHeader
                            title={
                                current.status === 'preview'
                                    ? t.previewTitle(current.fileName)
                                    : t.resultTitle(current.fileName)
                            }
                            description={`${t.statuses[current.status]} · ${
                                running
                                    ? t.progress(current.processed, current.total)
                                    : t.total(current.total)
                            }`}
                        />
                        <CardBody>
                            <div className="flex flex-wrap gap-2" data-testid="import-counts">
                                {(
                                    [
                                        ['create', current.created],
                                        ['update', current.updated],
                                        ['skip', current.skipped],
                                        ['error', current.failed],
                                    ] as Array<[Action, number]>
                                ).map(([action, count]) => (
                                    <Badge key={action} tone={TONES[action]} data-count={action}>
                                        {t.counts[action]}: {m.common.number(count)}
                                    </Badge>
                                ))}
                            </div>
                            {running && (
                                <progress
                                    className="h-2 w-full accent-accent"
                                    max={Math.max(current.total, 1)}
                                    value={current.processed}
                                    aria-label={t.statuses.running}
                                />
                            )}
                            {current.status === 'done' && <Alert>{t.finished}</Alert>}
                            {current.status === 'failed' && <Alert tone="error">{t.failed}</Alert>}
                            {current.ignoredColumns.length > 0 && (
                                <p className="text-sm text-ink-muted">
                                    {t.ignored(current.ignoredColumns.join(', '))}
                                </p>
                            )}
                            {current.status === 'preview' && current.created + current.updated === 0 && (
                                <Alert tone="warning">{t.nothingToImport}</Alert>
                            )}
                            <div className="flex flex-wrap gap-2">
                                {current.status === 'preview' && current.created + current.updated > 0 && (
                                    <Button loading={busy === 'start'} onClick={() => void start()}>
                                        {t.start}
                                    </Button>
                                )}
                                {!running && (
                                    <Button variant="secondary" onClick={reset}>
                                        {t.another}
                                    </Button>
                                )}
                                <Button variant="ghost" onClick={() => void report()}>
                                    <Download className="size-4" aria-hidden /> {t.downloadReport}
                                </Button>
                            </div>
                            <ListPage
                                rows={current.lines}
                                rowId={line => String(line.line)}
                                columns={columns}
                                empty={<p className="p-4 text-sm text-ink-muted">{t.total(0)}</p>}
                            />
                            {current.total > current.lines.length && (
                                <p className="text-sm text-ink-muted">{t.moreLines(current.lines.length)}</p>
                            )}
                        </CardBody>
                    </Card>
                )}
            </div>
        </Page>
    );
}
