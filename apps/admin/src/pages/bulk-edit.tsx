import {
    BULK_EDIT_LIMITS,
    type BulkEditChange,
    type BulkEditField,
    type BulkEditValues,
    changedBulkEditFields,
    checkBulkEditChange,
} from '@ecommbd/shared/bulk-edit';
import { PRODUCT_STATUSES, type ProductStatus } from '@ecommbd/shared/product-settings';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Table2, Undo2 } from 'lucide-react';
import { type KeyboardEvent, useState } from 'react';
import { parseTakaInput } from '../components/form/values';
import { type Column, ListPage } from '../components/list-page';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Input, Select } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, EmptyState, PageHeader } from '../components/ui/misc';
import { SaveBar } from '../components/ui/save-bar';
import { adminApi, ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useDebounced } from '../lib/use-debounced';

const ROWS = `
    query BulkRows($search: String, $categoryId: ID, $skip: Int, $take: Int) {
        bdBulkRows(search: $search, categoryId: $categoryId, skip: $skip, take: $take) {
            totalItems
            items { variantId productId productName option sku price oldPrice stock status }
        }
        bdLastBulkEdit { id createdAt staffName cellCount undoneAt }
    }
`;
const APPLY = `
    mutation ApplyBulk($changes: [BdBulkChangeInput!]!) {
        applyBdBulkEdit(changes: $changes) { batch { id cellCount } errors { variantId field code } }
    }
`;
const UNDO = `
    mutation UndoBulk($id: ID!) { undoBdBulkEdit(id: $id) { restored skipped { variantId sku field } } }
`;

interface Row extends BulkEditValues {
    variantId: string;
    productId: string;
    productName: string;
    option: string;
    sku: string;
}

interface Batch {
    id: string;
    createdAt: string;
    staffName: string;
    cellCount: number;
    undoneAt: string | null;
}

/** What is typed in a row's cells, as text, until it is saved. */
type Typed = Partial<Record<BulkEditField, string>>;

const FIELDS: BulkEditField[] = ['price', 'oldPrice', 'stock', 'status'];

/** A typed cell → the value the server takes. `undefined`: the text isn't a value. */
function parseCell(field: BulkEditField, text: string): number | string | null | undefined {
    if (field === 'status') return text;
    if (field === 'stock') {
        const digits = banglaToAsciiDigits(text).replace(/[\s,]/g, '');
        return /^\d{1,7}$/.test(digits) ? Number(digits) : undefined;
    }
    const parsed = parseTakaInput(text);
    if (!parsed.ok) return undefined;
    if (parsed.minor === null) return field === 'oldPrice' ? null : undefined;
    return parsed.minor;
}

/**
 * Bulk edit (roadmap phase 26): a grid of price, old price, stock and status. Cells are plain
 * inputs (Enter and the up and down arrows move between rows); changed cells are highlighted and
 * one "Save" sends only the changes. The last save can be undone.
 */
export function BulkEditPage() {
    const { messages: m } = useI18n();
    const b = m.merchandising.bulk;
    const format = useFormat();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [search, setSearch] = useState('');
    const [categoryId, setCategoryId] = useState('');
    const [page, setPage] = useState(1);
    const term = useDebounced(search.trim());
    const pageSize = BULK_EDIT_LIMITS.pageSize;
    const [typed, setTyped] = useState<Record<string, Typed>>({});
    /** Rows that have typed cells, kept when the page or the search changes. */
    const [known, setKnown] = useState<Record<string, Row>>({});
    const [cellErrors, setCellErrors] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [undoOpen, setUndoOpen] = useState(false);
    const [undoing, setUndoing] = useState(false);
    const [skipped, setSkipped] = useState<Array<{ sku: string; field: string }>>([]);

    const categories = useQuery({
        queryKey: ['categoryOptions'],
        queryFn: () =>
            adminApi<{ bdCategories: Array<{ id: string; name: { bn: string; en: string } }> }>(
                `{ bdCategories { id name { bn en } } }`,
            ).then(result => result.bdCategories),
    });
    const query = useQuery({
        queryKey: ['bulkRows', term, categoryId, page],
        queryFn: () =>
            adminApi<{ bdBulkRows: { totalItems: number; items: Row[] }; bdLastBulkEdit: Batch | null }>(
                ROWS,
                {
                    search: term || null,
                    categoryId: categoryId || null,
                    skip: (page - 1) * pageSize,
                    take: pageSize,
                },
            ),
        placeholderData: previous => previous,
    });
    const rows = query.data?.bdBulkRows.items ?? [];
    const last = query.data?.bdLastBulkEdit ?? null;

    /** The change a row's typed cells make, and what is wrong with it. */
    const changeOf = (row: Row) => {
        const cells = typed[row.variantId] ?? {};
        const change: BulkEditChange = {};
        const errors: Partial<Record<BulkEditField, string>> = {};
        for (const field of FIELDS) {
            const text = cells[field];
            if (text === undefined) continue;
            const value = parseCell(field, text);
            if (value === undefined)
                errors[field] = field === 'price' && text.trim() === '' ? 'required' : 'invalid';
            else (change as Record<string, unknown>)[field] = value;
        }
        const checked = checkBulkEditChange(row, change);
        for (const error of checked.errors) errors[error.field] = error.code;
        return { change, changed: changedBulkEditFields(row, change), errors };
    };
    const edited = Object.keys(typed)
        .map(id => known[id])
        .filter((row): row is Row => !!row)
        .map(row => ({ row, ...changeOf(row) }))
        .filter(item => item.changed.length > 0 || Object.keys(item.errors).length > 0);
    // Every cell that differs, and every cell that can't be read yet.
    const changeCount = edited.reduce(
        (sum, item) =>
            sum +
            item.changed.length +
            Object.keys(item.errors).filter(field => !item.changed.includes(field as BulkEditField)).length,
        0,
    );

    const type = (row: Row, field: BulkEditField, text: string) => {
        setKnown(current => ({ ...current, [row.variantId]: row }));
        setTyped(current => {
            const cells = { ...current[row.variantId], [field]: text };
            // A status belongs to the product: its other rows on screen follow.
            if (field !== 'status') return { ...current, [row.variantId]: cells };
            const next = { ...current, [row.variantId]: cells };
            for (const other of rows) {
                if (other.productId === row.productId && other.variantId !== row.variantId) {
                    next[other.variantId] = { ...next[other.variantId], status: text };
                }
            }
            return next;
        });
        if (field === 'status') {
            setKnown(current => ({
                ...current,
                ...Object.fromEntries(
                    rows.filter(o => o.productId === row.productId).map(o => [o.variantId, o]),
                ),
            }));
        }
        setCellErrors(current => {
            const next = { ...current };
            delete next[`${row.variantId}:${field}`];
            return next;
        });
    };

    const discard = () => {
        setTyped({});
        setKnown({});
        setCellErrors({});
    };

    const save = async () => {
        const local = edited.flatMap(item =>
            Object.entries(item.errors).map(
                ([field, code]) => [`${item.row.variantId}:${field}`, code] as const,
            ),
        );
        if (local.length) {
            setCellErrors(Object.fromEntries(local));
            toast.error(b.fixErrors);
            return;
        }
        const changes = edited.map(({ row, change, changed }) => ({
            variantId: row.variantId,
            ...(changed.includes('price') ? { price: change.price } : {}),
            ...(changed.includes('oldPrice')
                ? change.oldPrice === null
                    ? { clearOldPrice: true }
                    : { oldPrice: change.oldPrice }
                : {}),
            ...(changed.includes('stock') ? { stock: change.stock } : {}),
            ...(changed.includes('status') ? { status: change.status } : {}),
        }));
        setSaving(true);
        try {
            const result = await adminApi<{
                applyBdBulkEdit: {
                    batch: { id: string; cellCount: number } | null;
                    errors: Array<{ variantId: string; field: string; code: string }>;
                };
            }>(APPLY, { changes });
            const answer = result.applyBdBulkEdit;
            if (answer.errors.length) {
                setCellErrors(
                    Object.fromEntries(
                        answer.errors.map(error => [
                            `${error.variantId}:${error.field === 'row' ? 'price' : error.field}`,
                            error.code,
                        ]),
                    ),
                );
                toast.error(b.fixErrors);
                return;
            }
            discard();
            setSkipped([]);
            toast.success(answer.batch ? b.saved(answer.batch.cellCount) : b.nothingChanged);
            void queryClient.invalidateQueries({ queryKey: ['bulkRows'] });
            void queryClient.invalidateQueries({ queryKey: ['products'] });
            void queryClient.invalidateQueries({ queryKey: ['stock'] });
        } catch (error) {
            toast.error(error instanceof ApiError ? error.message : m.errors.generic);
        } finally {
            setSaving(false);
        }
    };

    const undo = async () => {
        if (!last) return;
        setUndoing(true);
        try {
            const result = await adminApi<{
                undoBdBulkEdit: { restored: number; skipped: Array<{ sku: string; field: string }> };
            }>(UNDO, { id: last.id });
            setSkipped(result.undoBdBulkEdit.skipped);
            toast.success(b.undone(result.undoBdBulkEdit.restored));
            setUndoOpen(false);
            discard();
            void queryClient.invalidateQueries({ queryKey: ['bulkRows'] });
            void queryClient.invalidateQueries({ queryKey: ['products'] });
            void queryClient.invalidateQueries({ queryKey: ['stock'] });
        } catch (error) {
            toast.error(error instanceof ApiError ? error.message : m.errors.generic);
        } finally {
            setUndoing(false);
        }
    };

    /** Enter and the arrows move to the same column of the next or previous row. */
    const move = (event: KeyboardEvent<HTMLInputElement>, index: number, field: BulkEditField) => {
        const step =
            event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' || event.key === 'Enter' ? 1 : 0;
        if (!step) return;
        const target = document.querySelector<HTMLInputElement>(
            `[data-bulk-cell="${index + step}:${field}"]`,
        );
        if (target) {
            event.preventDefault();
            target.focus();
            target.select();
        }
    };

    const nameOf = (row: Row) => (row.option ? `${row.productName} - ${row.option}` : row.productName);
    const original = (row: Row, field: BulkEditField) =>
        field === 'stock'
            ? String(row.stock)
            : field === 'status'
              ? row.status
              : row[field] === null
                ? ''
                : String((row[field] as number) / 100);

    const cell = (row: Row, index: number, field: Exclude<BulkEditField, 'status'>, label: string) => {
        const text = typed[row.variantId]?.[field];
        const { changed, errors } = changeOf(row);
        const error =
            cellErrors[`${row.variantId}:${field}`] ?? (text !== undefined ? errors[field] : undefined);
        const isChanged = changed.includes(field);
        return (
            <div>
                <Input
                    aria-label={label}
                    aria-invalid={error ? true : undefined}
                    data-bulk-cell={`${index}:${field}`}
                    data-changed={isChanged ? 'true' : undefined}
                    inputMode="numeric"
                    autoComplete="off"
                    className={cn(
                        'h-9 min-h-9 w-24 px-2 text-right',
                        isChanged && 'border-accent bg-accent-soft',
                        error && 'border-danger bg-danger-soft',
                    )}
                    value={text ?? original(row, field)}
                    onChange={event => type(row, field, event.target.value)}
                    onKeyDown={event => move(event, index, field)}
                    onFocus={event => event.target.select()}
                />
                {error && (
                    <p className="mt-1 max-w-36 text-xs text-danger">{b.errors[error] ?? b.errors.invalid}</p>
                )}
            </div>
        );
    };

    const columns: Column<Row>[] = [
        {
            key: 'product',
            header: b.columns.product,
            className: 'min-w-44',
            cell: row => (
                <div className="min-w-0">
                    <p className="font-medium">{nameOf(row)}</p>
                    <p className="text-[13px] text-ink-muted">{row.sku}</p>
                </div>
            ),
        },
        {
            key: 'price',
            header: b.columns.price,
            cell: row => cell(row, rows.indexOf(row), 'price', b.priceOf(nameOf(row))),
        },
        {
            key: 'oldPrice',
            header: b.columns.oldPrice,
            cell: row => cell(row, rows.indexOf(row), 'oldPrice', b.oldPriceOf(nameOf(row))),
        },
        {
            key: 'stock',
            header: b.columns.stock,
            cell: row => cell(row, rows.indexOf(row), 'stock', b.stockOf(nameOf(row))),
        },
        {
            key: 'status',
            header: b.columns.status,
            cell: row => {
                const value = (typed[row.variantId]?.status ?? row.status) as ProductStatus;
                const error = cellErrors[`${row.variantId}:status`];
                const isChanged = value !== row.status;
                return (
                    <div>
                        <Select
                            aria-label={b.statusOf(nameOf(row))}
                            data-changed={isChanged ? 'true' : undefined}
                            className={cn(
                                'h-9 min-h-9 w-32 py-0',
                                isChanged && 'border-accent bg-accent-soft',
                                error && 'border-danger bg-danger-soft',
                            )}
                            value={value}
                            onChange={event => type(row, 'status', event.target.value)}
                        >
                            {PRODUCT_STATUSES.map(status => (
                                <option key={status} value={status}>
                                    {b.statuses[status]}
                                </option>
                            ))}
                        </Select>
                        {error && (
                            <p className="mt-1 max-w-36 text-xs text-danger">
                                {b.errors[error] ?? b.errors.invalid}
                            </p>
                        )}
                    </div>
                );
            },
        },
    ];

    return (
        <Page width="full">
            <PageHeader
                title={b.title}
                description={b.description}
                actions={
                    last && !last.undoneAt ? (
                        <Button variant="secondary" onClick={() => setUndoOpen(true)}>
                            <Undo2 className="size-4" aria-hidden /> {b.undo}
                        </Button>
                    ) : undefined
                }
            />
            {skipped.length > 0 && (
                <div className="mb-4">
                    <Alert tone="warning">
                        {b.skipped(skipped.length)}{' '}
                        {skipped
                            .map(item => `${item.sku} (${b.fields[item.field] ?? item.field})`)
                            .join(', ')}
                    </Alert>
                </div>
            )}
            <p className="mb-3 text-sm text-ink-muted">{b.hint}</p>
            <ListPage
                rows={rows}
                rowId={row => row.variantId}
                columns={columns}
                loading={query.isPending}
                search={{
                    value: search,
                    onChange: value => {
                        setSearch(value);
                        setPage(1);
                    },
                    placeholder: b.search,
                }}
                filters={
                    <Select
                        value={categoryId}
                        aria-label={b.category}
                        onChange={event => {
                            setCategoryId(event.target.value);
                            setPage(1);
                        }}
                    >
                        <option value="">{b.allCategories}</option>
                        {categories.data?.map(category => (
                            <option key={category.id} value={category.id}>
                                {category.name.bn && category.name.en
                                    ? `${category.name.bn} / ${category.name.en}`
                                    : category.name.bn || category.name.en}
                            </option>
                        ))}
                    </Select>
                }
                pagination={{
                    page,
                    pageSize,
                    total: query.data?.bdBulkRows.totalItems ?? 0,
                    onChange: setPage,
                }}
                empty={
                    <EmptyState
                        icon={<Table2 className="size-6" aria-hidden />}
                        title={b.empty}
                        body={b.emptyBody}
                    />
                }
            />
            <SaveBar
                dirty={changeCount > 0}
                saving={saving}
                onSave={() => void save()}
                onDiscard={discard}
                saveLabel={b.saveChanges(changeCount)}
            />
            <Dialog
                open={undoOpen}
                onClose={() => setUndoOpen(false)}
                dismissible={!undoing}
                title={b.undoTitle}
                footer={
                    <>
                        <Button variant="secondary" onClick={() => setUndoOpen(false)} disabled={undoing}>
                            {m.common.cancel}
                        </Button>
                        <Button loading={undoing} onClick={() => void undo()}>
                            {b.undo}
                        </Button>
                    </>
                }
            >
                {last && (
                    <p className="text-sm">
                        {b.undoBody(last.staffName, last.cellCount, format.dateTime(last.createdAt))}
                    </p>
                )}
            </Dialog>
        </Page>
    );
}
