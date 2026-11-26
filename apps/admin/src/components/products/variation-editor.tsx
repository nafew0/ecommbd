import {
    CATALOG_LIMITS,
    combinationKey,
    optionKey,
    optionsLabel,
    type ProductForm,
    type ProductFormVariant,
} from '@ecommbd/shared/catalog';
import {
    addKind,
    addOption,
    type BulkScope,
    bulkSet,
    combinations,
    moveOption,
    type ProductKind,
    removeKind,
    removeOption,
    renameOption,
    setCombination,
    variantIndex,
} from '@ecommbd/shared/variations';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { Pencil, Plus, SlidersHorizontal, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { useConfirm } from '../../lib/confirm';
import { useI18n } from '../../lib/i18n';
import { useMediaQuery } from '../../lib/use-media-query';
import { Field } from '../form/field';
import { ImagePicker } from '../media/image-picker';
import { TakaInput, useDigits } from '../form/inputs';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Input, Select } from '../ui/input';
import { Badge } from '../ui/misc';
import { Switch } from '../ui/switch';

type Name = { bn: string; en: string };

/** A store kind as the kinds screen lists it (`bdVariationKinds`). */
export interface StoreKind {
    id: string;
    code: string;
    name: Name;
    options: Array<{ id: string; name: Name }>;
}

interface Props {
    draft: ProductForm;
    setDraft(next: ProductForm): void;
    storeKinds: StoreKind[];
    canEdit: boolean;
    canCost: boolean;
    /** "Same cost for every variation" is on: cost isn't asked per variation. */
    sameCost: boolean;
    errors: Record<string, string>;
    preview(id: string | null): string | null;
    keep(image: { id: string; preview: string }): void;
    branchLine(variantId: string | null): string | null;
    lowStockThreshold: number;
}

const typeOfCode = (code: string): ProductKind['type'] =>
    /size$/.test(code) ? 'size' : /colou?r$/.test(code) ? 'colour' : 'custom';

/**
 * The product's kinds of variation and the matrix of their combinations (roadmap phase 29): one
 * kind is a list; two are rows × columns (a table on wider screens, the first kind as sections on
 * a phone); three are sections of the first two. Each combination is switched on (a variation with
 * price and stock) or off; old price, SKU, photo and the rest are in its details.
 */
export function VariationEditor(props: Props) {
    const { draft, setDraft, storeKinds, canEdit, errors } = props;
    const { messages: m, language } = useI18n();
    const f = m.productForm;
    const k = m.productForm.kinds;
    const confirm = useConfirm();
    const wide = useMediaQuery('(min-width: 640px)');
    const [adding, setAdding] = useState(false);
    const [optionFor, setOptionFor] = useState<number | null>(null);
    const [editing, setEditing] = useState<{ kind: number; key: string } | null>(null);
    const [bulk, setBulk] = useState<BulkScope | undefined>(undefined);
    const [details, setDetails] = useState<string | null>(null);
    const name = (value: Name) => value[language] || value.bn || value.en;
    const byKey = variantIndex(draft.variants);
    const first = draft.variants.find(variant => variant.enabled) ?? draft.variants[0];
    const template = first
        ? {
              price: first.price,
              oldPrice: first.oldPrice,
              unitCost: first.unitCost,
              weightGrams: first.weightGrams,
          }
        : undefined;
    const combos = combinations(draft.kinds);
    const tooMany = (next: number) => next > CATALOG_LIMITS.variants;

    /** Turns on every combination with this option that isn't there yet (new options start on). */
    const withOptionOn = (form: ProductForm, kindIndex: number, option: Name) =>
        combinations(form.kinds)
            .filter(combo => optionKey(combo[kindIndex]!) === optionKey(option))
            .filter(combo => !variantIndex(form.variants).has(combinationKey(combo)))
            .reduce((next, combo) => setCombination(next, combo, true, template), form);

    const removeKindAsked = async (index: number) => {
        const kind = draft.kinds[index]!;
        const { form, removed } = removeKind(draft, index);
        const saved = draft.variants.filter(
            variant => variant.id && !form.variants.some(v => v.id === variant.id),
        );
        if (
            saved.length > 0 &&
            !(await confirm({
                title: k.removeKindTitle(name(kind.name)),
                body: k.removeKindBody(removed),
                confirmLabel: k.removeKind,
                danger: true,
            }))
        )
            return;
        setDraft(form);
    };

    const removeOptionAsked = async (kindIndex: number, key: string, label: string) => {
        const gone = draft.variants.filter(
            variant => variant.id && optionKey(variant.options[kindIndex] ?? { bn: '', en: '' }) === key,
        );
        if (draft.kinds[kindIndex]!.options.length === 1) {
            await removeKindAsked(kindIndex);
            return;
        }
        if (
            gone.length > 0 &&
            !(await confirm({
                title: k.removeOptionTitle(label),
                body: k.removeOptionBody(gone.length),
                confirmLabel: k.removeOption,
                danger: true,
            }))
        )
            return;
        setDraft(removeOption(draft, kindIndex, key));
    };

    const cellProps = (combo: Name[]) => {
        const index = byKey.get(combinationKey(combo));
        return {
            combo,
            label: optionsLabel(combo, language),
            variant: index === undefined ? undefined : draft.variants[index],
            index,
        };
    };

    const setVariant = (index: number, patch: Partial<ProductFormVariant>) =>
        setDraft({
            ...draft,
            variants: draft.variants.map((v, i) => (i === index ? { ...v, ...patch } : v)),
        });

    const toggle = (combo: Name[], on: boolean) => {
        if (on && tooMany(draft.variants.filter(v => v.enabled || v.id).length + 1)) return;
        setDraft(setCombination(draft, combo, on, template));
    };

    const detailsCell = details
        ? cellProps(combos.find(combo => combinationKey(combo) === details) ?? [])
        : null;

    return (
        <div className="space-y-4">
            {draft.kinds.length === 0 && <p className="text-sm text-ink-muted">{k.none}</p>}

            {draft.kinds.map((kind, kindIndex) => (
                <div
                    key={kind.kindId ?? `new-${kindIndex}`}
                    className="space-y-3 rounded-md border border-line p-3"
                >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                            <h3 className="font-semibold break-words">{name(kind.name)}</h3>
                            <Badge tone={kind.shared ? 'teal' : 'slate'}>
                                {kind.shared ? k.storeList : k.ownList}
                            </Badge>
                        </div>
                        {canEdit && (
                            <Button
                                variant="ghost"
                                size="sm"
                                className="text-danger"
                                onClick={() => void removeKindAsked(kindIndex)}
                            >
                                <X className="size-4" aria-hidden /> {k.removeKind}
                            </Button>
                        )}
                    </div>
                    <ul className="flex flex-wrap gap-2" aria-label={k.optionsOf(name(kind.name))}>
                        {kind.options.map(option => (
                            <li
                                key={optionKey(option.name)}
                                className="flex max-w-full items-center gap-1 rounded-md border border-line-strong bg-surface pl-3 text-sm"
                            >
                                <span className="min-w-0 py-1.5 break-words">{name(option.name)}</span>
                                {canEdit && !kind.shared && (
                                    <button
                                        type="button"
                                        className="rounded p-2 text-ink-muted hover:bg-surface-muted hover:text-ink"
                                        aria-label={k.editOptionOf(name(option.name))}
                                        onClick={() =>
                                            setEditing({ kind: kindIndex, key: optionKey(option.name) })
                                        }
                                    >
                                        <Pencil className="size-4" aria-hidden />
                                    </button>
                                )}
                                {canEdit && kind.shared && (
                                    <button
                                        type="button"
                                        className="rounded p-2 text-ink-muted hover:bg-surface-muted hover:text-ink"
                                        aria-label={k.removeOptionOf(name(option.name))}
                                        onClick={() =>
                                            void removeOptionAsked(
                                                kindIndex,
                                                optionKey(option.name),
                                                name(option.name),
                                            )
                                        }
                                    >
                                        <X className="size-4" aria-hidden />
                                    </button>
                                )}
                            </li>
                        ))}
                        {canEdit && (
                            <li>
                                <Button variant="secondary" size="sm" onClick={() => setOptionFor(kindIndex)}>
                                    <Plus className="size-4" aria-hidden /> {k.addOption}
                                </Button>
                            </li>
                        )}
                    </ul>
                    {errors[`kinds.${kindIndex}.options`] && (
                        <p className="text-sm text-danger">{k.needsOption}</p>
                    )}
                </div>
            ))}

            {canEdit && draft.kinds.length < CATALOG_LIMITS.kinds && (
                <Button variant="secondary" onClick={() => setAdding(true)}>
                    <Plus className="size-4" aria-hidden /> {draft.kinds.length ? k.addAnother : k.add}
                </Button>
            )}

            {draft.kinds.length > 0 && (
                <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-semibold">{k.matrixTitle}</h3>
                        {canEdit && (
                            <Button variant="secondary" size="sm" onClick={() => setBulk(null)}>
                                <SlidersHorizontal className="size-4" aria-hidden /> {k.bulk}
                            </Button>
                        )}
                    </div>
                    <p className="text-[13px] text-ink-muted">{k.matrixHint}</p>
                    {draft.kinds.length === 2 && wide ? (
                        <MatrixTable
                            {...props}
                            cell={cellProps}
                            onToggle={toggle}
                            onBulk={setBulk}
                            onDetails={setDetails}
                            setVariant={setVariant}
                        />
                    ) : (
                        <MatrixList
                            {...props}
                            cell={cellProps}
                            onToggle={toggle}
                            onBulk={setBulk}
                            onDetails={setDetails}
                            setVariant={setVariant}
                        />
                    )}
                    {tooMany(combos.length) && (
                        <p className="text-sm text-warn">{k.tooMany(CATALOG_LIMITS.variants)}</p>
                    )}
                    {(errors.variants ||
                        Object.keys(errors).some(key => /^(variants|kinds)\./.test(key))) && (
                        <p className="text-sm text-danger">{f.variantsInvalid}</p>
                    )}
                </div>
            )}

            {adding && (
                <AddKindDialog
                    draft={draft}
                    storeKinds={storeKinds}
                    onClose={() => setAdding(false)}
                    onAdd={(kind, pick) => {
                        let next = addKind(draft, kind, pick);
                        // Every new combination starts on, priced like the first variation.
                        for (const option of kind.options)
                            next = withOptionOn(next, next.kinds.length - 1, option.name);
                        setDraft(next);
                        setAdding(false);
                    }}
                />
            )}
            {optionFor !== null && (
                <AddOptionDialog
                    kind={draft.kinds[optionFor]!}
                    storeKind={storeKinds.find(item => item.id === draft.kinds[optionFor]!.kindId)}
                    onClose={() => setOptionFor(null)}
                    onAdd={options => {
                        let next = draft;
                        for (const option of options) {
                            next = addOption(next, optionFor, option);
                            next = withOptionOn(next, optionFor, option.name);
                        }
                        setDraft(next);
                        setOptionFor(null);
                    }}
                />
            )}
            {editing && (
                <EditOptionDialog
                    kind={draft.kinds[editing.kind]!}
                    optionKeyValue={editing.key}
                    onClose={() => setEditing(null)}
                    onSave={next => {
                        setDraft(renameOption(draft, editing.kind, editing.key, next));
                        setEditing(null);
                    }}
                    onMove={by => {
                        const at = draft.kinds[editing.kind]!.options.findIndex(
                            o => optionKey(o.name) === editing.key,
                        );
                        setDraft(moveOption(draft, editing.kind, at, by));
                    }}
                    onRemove={() => {
                        const option = draft.kinds[editing.kind]!.options.find(
                            o => optionKey(o.name) === editing.key,
                        );
                        setEditing(null);
                        void removeOptionAsked(editing.kind, editing.key, option ? name(option.name) : '');
                    }}
                />
            )}
            {bulk !== undefined && (
                <BulkDialog
                    draft={draft}
                    initialScope={bulk}
                    onClose={() => setBulk(undefined)}
                    onApply={(scope, change) => {
                        setDraft(bulkSet(draft, scope, change));
                        setBulk(undefined);
                    }}
                />
            )}
            {detailsCell?.variant && detailsCell.index !== undefined && (
                <DetailsDialog
                    {...props}
                    label={detailsCell.label}
                    variant={detailsCell.variant}
                    onClose={() => setDetails(null)}
                    onChange={patch => setVariant(detailsCell.index!, patch)}
                    onShowFirst={() =>
                        setDraft({
                            ...draft,
                            variants: draft.variants.map((v, i) => ({
                                ...v,
                                isDefault: i === detailsCell.index,
                            })),
                        })
                    }
                />
            )}
        </div>
    );
}

interface CellInfo {
    combo: Name[];
    label: string;
    variant: ProductFormVariant | undefined;
    index: number | undefined;
}

interface MatrixProps extends Props {
    cell(combo: Name[]): CellInfo;
    onToggle(combo: Name[], on: boolean): void;
    onBulk(scope: BulkScope): void;
    onDetails(key: string): void;
    setVariant(index: number, patch: Partial<ProductFormVariant>): void;
}

/** Two kinds on a wider screen: rows × columns, the first column stays while the table scrolls. */
function MatrixTable(props: MatrixProps) {
    const { draft, canEdit, cell, onBulk } = props;
    const { messages: m, language } = useI18n();
    const k = m.productForm.kinds;
    const name = (value: Name) => value[language] || value.bn || value.en;
    const [rows, columns] = [draft.kinds[0]!, draft.kinds[1]!];
    return (
        <div className="overflow-x-auto rounded-md border border-line">
            <table className="w-full border-collapse text-sm">
                <thead>
                    <tr className="bg-surface-muted">
                        <th
                            scope="col"
                            className="sticky left-0 z-10 w-32 min-w-28 border-b border-r border-line bg-surface-muted p-2 text-left align-bottom text-[13px] font-medium text-ink-muted"
                        >
                            {name(rows.name)} / {name(columns.name)}
                        </th>
                        {columns.options.map(column => (
                            <th
                                key={optionKey(column.name)}
                                scope="col"
                                className="min-w-40 border-b border-line p-2 text-left align-bottom font-semibold"
                            >
                                <div className="flex items-start justify-between gap-1">
                                    <span className="min-w-0 break-words">{name(column.name)}</span>
                                    {canEdit && (
                                        <BulkButton
                                            label={k.bulkFor(name(column.name))}
                                            onClick={() =>
                                                onBulk({ kind: 1, option: optionKey(column.name) })
                                            }
                                        />
                                    )}
                                </div>
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.options.map(row => (
                        <tr key={optionKey(row.name)} className="border-b border-line last:border-b-0">
                            <th
                                scope="row"
                                className="sticky left-0 z-10 w-32 min-w-28 border-r border-line bg-surface p-2 text-left align-top font-semibold"
                            >
                                <div className="flex items-start justify-between gap-1">
                                    <span className="min-w-0 break-words">{name(row.name)}</span>
                                    {canEdit && (
                                        <BulkButton
                                            label={k.bulkFor(name(row.name))}
                                            onClick={() => onBulk({ kind: 0, option: optionKey(row.name) })}
                                        />
                                    )}
                                </div>
                            </th>
                            {columns.options.map(column => (
                                <td key={optionKey(column.name)} className="p-2 align-top">
                                    <Cell {...props} info={cell([row.name, column.name])} compact />
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/**
 * One kind as a list; two (on a phone) or three as sections: every option of the earlier kinds is a
 * heading, the last kind's options a list under it.
 */
function MatrixList(props: MatrixProps) {
    const { draft, canEdit, cell, onBulk } = props;
    const { messages: m, language } = useI18n();
    const k = m.productForm.kinds;
    const name = (value: Name) => value[language] || value.bn || value.en;
    const last = draft.kinds[draft.kinds.length - 1]!;
    const sections = combinations(draft.kinds.slice(0, -1));
    return (
        <div className="space-y-4">
            {sections.map(prefix => {
                const title = optionsLabel(prefix, language);
                return (
                    <section key={combinationKey(prefix)} className="space-y-2">
                        {prefix.length > 0 && (
                            <div className="flex items-start justify-between gap-2 border-b border-line pb-1">
                                <h4 className="min-w-0 font-semibold break-words">{title}</h4>
                                {canEdit && prefix.length === 1 && (
                                    <BulkButton
                                        label={k.bulkFor(title)}
                                        onClick={() => onBulk({ kind: 0, option: optionKey(prefix[0]!) })}
                                    />
                                )}
                            </div>
                        )}
                        <ul className="grid gap-2 sm:grid-cols-2">
                            {last.options.map(option => (
                                <li
                                    key={optionKey(option.name)}
                                    className="rounded-md border border-line p-3"
                                >
                                    <p className="mb-2 font-medium break-words">{name(option.name)}</p>
                                    <Cell {...props} info={cell([...prefix, option.name])} />
                                </li>
                            ))}
                        </ul>
                    </section>
                );
            })}
        </div>
    );
}

function BulkButton({ label, onClick }: { label: string; onClick(): void }) {
    return (
        <button
            type="button"
            className="-m-1 shrink-0 rounded p-1.5 text-ink-muted hover:bg-line/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            aria-label={label}
            title={label}
            onClick={onClick}
        >
            <SlidersHorizontal className="size-4" aria-hidden />
        </button>
    );
}

/** One combination: on or off, and when on its price and stock. */
function Cell({
    info,
    canEdit,
    errors,
    onToggle,
    onDetails,
    setVariant,
    compact,
}: MatrixProps & { info: CellInfo; compact?: boolean }) {
    const { messages: m } = useI18n();
    const f = m.productForm;
    const k = m.productForm.kinds;
    const digits = useDigits();
    const on = !!info.variant?.enabled;
    const index = info.index;
    const hasError =
        index !== undefined && Object.keys(errors).some(key => key.startsWith(`variants.${index}.`));
    return (
        <div className={cn('space-y-2', hasError && 'rounded-md outline-2 outline-offset-4 outline-danger')}>
            <label className="flex min-h-9 items-center gap-2 text-sm">
                <input
                    type="checkbox"
                    className="size-4 accent-accent"
                    checked={on}
                    disabled={!canEdit}
                    aria-label={k.sell(info.label)}
                    onChange={event => onToggle(info.combo, event.target.checked)}
                />
                <span aria-hidden className={on ? 'text-ink' : 'text-ink-muted'}>
                    {on ? k.on : info.variant?.id ? k.offKept : k.off}
                </span>
            </label>
            {on && index !== undefined && (
                <>
                    <div className={cn('grid gap-2', compact ? 'grid-cols-1' : 'grid-cols-2')}>
                        {/* The visible word is short; the field's name says which combination it is. */}
                        <div className="space-y-1">
                            <span aria-hidden className="block text-xs text-ink-muted">
                                {f.price}
                            </span>
                            <TakaInput
                                aria-label={k.priceOf(info.label)}
                                value={info.variant!.price || null}
                                disabled={!canEdit}
                                onChange={value => setVariant(index, { price: value ?? 0 })}
                            />
                        </div>
                        <div className="space-y-1">
                            <span aria-hidden className="block text-xs text-ink-muted">
                                {f.stock}
                            </span>
                            <Input
                                aria-label={k.stockOf(info.label)}
                                inputMode="numeric"
                                value={digits(info.variant!.stock)}
                                disabled={!canEdit}
                                onChange={event => {
                                    const text = banglaToAsciiDigits(event.target.value.trim());
                                    setVariant(index, {
                                        stock: text && /^\d+$/.test(text) ? Number(text) : 0,
                                    });
                                }}
                            />
                        </div>
                    </div>
                    <button
                        type="button"
                        className="text-sm text-accent underline-offset-2 hover:underline"
                        aria-label={k.detailsOf(info.label)}
                        onClick={() => onDetails(combinationKey(info.combo))}
                    >
                        {k.details}
                        {info.variant!.isDefault && <span className="text-ink-muted"> · {f.isDefault}</span>}
                    </button>
                </>
            )}
        </div>
    );
}

/** Choose a store kind (or one for this product only), its options, and what existing variations become. */
function AddKindDialog({
    draft,
    storeKinds,
    onClose,
    onAdd,
}: {
    draft: ProductForm;
    storeKinds: StoreKind[];
    onClose(): void;
    onAdd(kind: ProductKind, pick: Name): void;
}) {
    const { messages: m, language } = useI18n();
    const k = m.productForm.kinds;
    const name = (value: Name) => value[language] || value.bn || value.en;
    const available = storeKinds.filter(kind => !draft.kinds.some(used => used.kindId === kind.id));
    const [choice, setChoice] = useState<string>(available[0]?.id ?? 'own');
    const [ownName, setOwnName] = useState<Name>({ bn: '', en: '' });
    const [chosen, setChosen] = useState<Array<{ optionId: string | null; name: Name }>>([]);
    const [pick, setPick] = useState<string>('');
    const store = available.find(kind => kind.id === choice);
    const existing = draft.variants.filter(variant => variant.id || draft.kinds.length > 0).length;
    const ready = chosen.length > 0 && (store || ownName.bn || ownName.en);
    const kind: ProductKind = store
        ? { kindId: store.id, shared: true, type: typeOfCode(store.code), name: store.name, options: chosen }
        : { kindId: null, shared: false, type: 'custom', name: ownName, options: chosen };
    const picked = chosen.find(option => optionKey(option.name) === pick) ?? chosen[0];
    return (
        <Dialog
            open
            onClose={onClose}
            title={k.addTitle}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose}>
                        {m.common.cancel}
                    </Button>
                    <Button disabled={!ready} onClick={() => picked && onAdd(kind, picked.name)}>
                        {k.add}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                <Field label={k.which}>
                    {control => (
                        <Select
                            {...control}
                            value={choice}
                            onChange={event => {
                                setChoice(event.target.value);
                                setChosen([]);
                            }}
                        >
                            {available.map(item => (
                                <option key={item.id} value={item.id}>
                                    {name(item.name)}
                                </option>
                            ))}
                            <option value="own">{k.own}</option>
                        </Select>
                    )}
                </Field>
                {!store && (
                    <NameFields value={ownName} onChange={setOwnName} labels={[k.ownNameBn, k.ownNameEn]} />
                )}
                <OptionPicker storeKind={store} chosen={chosen} onChange={setChosen} />
                {existing > 0 && chosen.length > 1 && (
                    <Field label={k.existingBecome(existing)} hint={k.existingHint}>
                        {control => (
                            <Select
                                {...control}
                                value={picked ? optionKey(picked.name) : ''}
                                onChange={event => setPick(event.target.value)}
                            >
                                {chosen.map(option => (
                                    <option key={optionKey(option.name)} value={optionKey(option.name)}>
                                        {name(option.name)}
                                    </option>
                                ))}
                            </Select>
                        )}
                    </Field>
                )}
                <p className="text-sm">
                    <Link
                        to="/products/variation-kinds"
                        className="text-accent underline-offset-2 hover:underline"
                    >
                        {k.manage}
                    </Link>
                </p>
            </div>
        </Dialog>
    );
}

/** More options for a kind: the store kind's others, or new ones (added to the store kind on save). */
function AddOptionDialog({
    kind,
    storeKind,
    onClose,
    onAdd,
}: {
    kind: ProductKind;
    storeKind: StoreKind | undefined;
    onClose(): void;
    onAdd(options: Array<{ optionId: string | null; name: Name }>): void;
}) {
    const { messages: m, language } = useI18n();
    const k = m.productForm.kinds;
    const [chosen, setChosen] = useState<Array<{ optionId: string | null; name: Name }>>([]);
    const name = (value: Name) => value[language] || value.bn || value.en;
    const remaining = storeKind
        ? {
              ...storeKind,
              options: storeKind.options.filter(
                  o => !kind.options.some(u => optionKey(u.name) === optionKey(o.name)),
              ),
          }
        : undefined;
    return (
        <Dialog
            open
            onClose={onClose}
            title={k.addOptionTo(name(kind.name))}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose}>
                        {m.common.cancel}
                    </Button>
                    <Button disabled={!chosen.length} onClick={() => onAdd(chosen)}>
                        {k.addOption}
                    </Button>
                </>
            }
        >
            <OptionPicker
                storeKind={remaining}
                chosen={chosen}
                onChange={setChosen}
                taken={kind.options.map(o => o.name)}
            />
        </Dialog>
    );
}

/** Ticks for a store kind's options, plus new ones typed in Bangla and English. */
function OptionPicker({
    storeKind,
    chosen,
    onChange,
    taken = [],
}: {
    storeKind: StoreKind | undefined;
    chosen: Array<{ optionId: string | null; name: Name }>;
    onChange(next: Array<{ optionId: string | null; name: Name }>): void;
    taken?: Name[];
}) {
    const { messages: m, language } = useI18n();
    const k = m.productForm.kinds;
    const name = (value: Name) => value[language] || value.bn || value.en;
    const [fresh, setFresh] = useState<Name>({ bn: '', en: '' });
    const has = (value: Name) => chosen.some(option => optionKey(option.name) === optionKey(value));
    const clash =
        !!optionKey(fresh) &&
        [...chosen.map(o => o.name), ...taken].some(o => optionKey(o) === optionKey(fresh));
    return (
        <div className="space-y-3">
            {storeKind && (
                <fieldset className="space-y-2">
                    <legend className="font-medium">{k.chooseOptions}</legend>
                    {storeKind.options.length === 0 && (
                        <p className="text-sm text-ink-muted">{k.noOptionsYet}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                        {storeKind.options.map(option => (
                            <label
                                key={option.id}
                                className={cn(
                                    'flex min-h-10 max-w-full cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm',
                                    has(option.name) ? 'border-ink bg-surface-muted' : 'border-line-strong',
                                )}
                            >
                                <input
                                    type="checkbox"
                                    className="size-4 accent-accent"
                                    checked={has(option.name)}
                                    onChange={event =>
                                        onChange(
                                            event.target.checked
                                                ? [...chosen, { optionId: option.id, name: option.name }]
                                                : chosen.filter(
                                                      o => optionKey(o.name) !== optionKey(option.name),
                                                  ),
                                        )
                                    }
                                />
                                <span className="min-w-0 break-words">{name(option.name)}</span>
                            </label>
                        ))}
                    </div>
                </fieldset>
            )}
            {chosen.some(option => !option.optionId) && (
                <ul className="flex flex-wrap gap-2">
                    {chosen
                        .filter(option => !option.optionId)
                        .map(option => (
                            <li
                                key={optionKey(option.name)}
                                className="flex max-w-full items-center gap-1 rounded-md border border-ink bg-surface-muted pl-3 text-sm"
                            >
                                <span className="min-w-0 break-words">{name(option.name)}</span>
                                <button
                                    type="button"
                                    className="rounded p-2 text-ink-muted hover:text-ink"
                                    aria-label={k.removeOptionOf(name(option.name))}
                                    onClick={() => onChange(chosen.filter(o => o !== option))}
                                >
                                    <X className="size-4" aria-hidden />
                                </button>
                            </li>
                        ))}
                </ul>
            )}
            <div className="space-y-2 rounded-md bg-surface-muted p-3">
                <p className="font-medium">{storeKind ? k.newOptionStore : k.newOption}</p>
                <NameFields value={fresh} onChange={setFresh} labels={[k.newOptionBn, k.newOptionEn]} />
                {clash && <p className="text-sm text-danger">{m.errors.duplicate}</p>}
                <Button
                    variant="secondary"
                    size="sm"
                    disabled={!optionKey(fresh) || clash}
                    onClick={() => {
                        onChange([
                            ...chosen,
                            { optionId: null, name: { bn: fresh.bn.trim(), en: fresh.en.trim() } },
                        ]);
                        setFresh({ bn: '', en: '' });
                    }}
                >
                    <Plus className="size-4" aria-hidden /> {k.addThisOption}
                </Button>
            </div>
        </div>
    );
}

function NameFields({
    value,
    onChange,
    labels,
}: {
    value: Name;
    onChange(next: Name): void;
    labels: [string, string];
}) {
    return (
        <div className="grid gap-3 sm:grid-cols-2">
            {(['bn', 'en'] as const).map((language, index) => (
                <Field key={language} label={labels[index]!} optional={language === 'en'}>
                    {control => (
                        <Input
                            {...control}
                            maxLength={CATALOG_LIMITS.option}
                            value={value[language]}
                            onChange={event => onChange({ ...value, [language]: event.target.value })}
                        />
                    )}
                </Field>
            ))}
        </div>
    );
}

/** Rename, move or remove one of the product's own options. */
function EditOptionDialog({
    kind,
    optionKeyValue,
    onClose,
    onSave,
    onMove,
    onRemove,
}: {
    kind: ProductKind;
    optionKeyValue: string;
    onClose(): void;
    onSave(next: Name): void;
    onMove(by: -1 | 1): void;
    onRemove(): void;
}) {
    const { messages: m } = useI18n();
    const k = m.productForm.kinds;
    const at = kind.options.findIndex(option => optionKey(option.name) === optionKeyValue);
    const option = kind.options[at];
    const [value, setValue] = useState<Name>(option?.name ?? { bn: '', en: '' });
    if (!option) return null;
    const clash = kind.options.some((o, i) => i !== at && optionKey(o.name) === optionKey(value));
    return (
        <Dialog
            open
            onClose={onClose}
            title={k.editOption}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose}>
                        {m.common.cancel}
                    </Button>
                    <Button disabled={!optionKey(value) || clash} onClick={() => onSave(value)}>
                        {m.common.save}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                <NameFields value={value} onChange={setValue} labels={[k.optionBn, k.optionEn]} />
                {clash && <p className="text-sm text-danger">{m.errors.duplicate}</p>}
                <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" size="sm" disabled={at === 0} onClick={() => onMove(-1)}>
                        {k.moveEarlier}
                    </Button>
                    <Button
                        variant="secondary"
                        size="sm"
                        disabled={at === kind.options.length - 1}
                        onClick={() => onMove(1)}
                    >
                        {k.moveLater}
                    </Button>
                    <Button variant="ghost" size="sm" className="text-danger" onClick={onRemove}>
                        <X className="size-4" aria-hidden /> {k.removeOption}
                    </Button>
                </div>
            </div>
        </Dialog>
    );
}

/** Price, old price and/or stock for every variation that is on, or for one row or column. */
function BulkDialog({
    draft,
    initialScope,
    onClose,
    onApply,
}: {
    draft: ProductForm;
    initialScope: BulkScope;
    onClose(): void;
    onApply(scope: BulkScope, change: { price?: number; oldPrice?: number | null; stock?: number }): void;
}) {
    const { messages: m, language } = useI18n();
    const f = m.productForm;
    const k = m.productForm.kinds;
    const name = (value: Name) => value[language] || value.bn || value.en;
    const [scope, setScope] = useState(initialScope ? `${initialScope.kind}:${initialScope.option}` : 'all');
    const [price, setPrice] = useState<number | null>(null);
    const [oldPrice, setOldPrice] = useState<number | null>(null);
    const [stock, setStock] = useState('');
    const stockNumber = /^\d+$/.test(banglaToAsciiDigits(stock.trim()))
        ? Number(banglaToAsciiDigits(stock.trim()))
        : null;
    const parsedScope: BulkScope =
        scope === 'all'
            ? null
            : { kind: Number(scope.split(':')[0]), option: scope.slice(scope.indexOf(':') + 1) };
    const change = {
        ...(price ? { price } : {}),
        ...(oldPrice ? { oldPrice } : {}),
        ...(stockNumber !== null ? { stock: stockNumber } : {}),
    };
    return (
        <Dialog
            open
            onClose={onClose}
            title={k.bulk}
            description={k.bulkHint}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose}>
                        {m.common.cancel}
                    </Button>
                    <Button
                        disabled={Object.keys(change).length === 0}
                        onClick={() => onApply(parsedScope, change)}
                    >
                        {k.apply}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                <Field label={k.scope}>
                    {control => (
                        <Select {...control} value={scope} onChange={event => setScope(event.target.value)}>
                            <option value="all">{k.scopeAll}</option>
                            {draft.kinds.map((kind, kindIndex) => (
                                <optgroup key={kindIndex} label={name(kind.name)}>
                                    {kind.options.map(option => (
                                        <option
                                            key={optionKey(option.name)}
                                            value={`${kindIndex}:${optionKey(option.name)}`}
                                        >
                                            {name(option.name)}
                                        </option>
                                    ))}
                                </optgroup>
                            ))}
                        </Select>
                    )}
                </Field>
                <div className="grid gap-3 sm:grid-cols-3">
                    <Field label={f.price} optional>
                        {control => <TakaInput {...control} value={price} onChange={setPrice} />}
                    </Field>
                    <Field label={f.oldPrice} optional>
                        {control => <TakaInput {...control} value={oldPrice} onChange={setOldPrice} />}
                    </Field>
                    <Field label={f.stock} optional>
                        {control => (
                            <Input
                                {...control}
                                inputMode="numeric"
                                value={stock}
                                onChange={event => setStock(event.target.value)}
                            />
                        )}
                    </Field>
                </div>
            </div>
        </Dialog>
    );
}

/** Everything else about one variation: old price, SKU, photo, cost, weight, size, alerts. */
function DetailsDialog({
    label,
    variant,
    onClose,
    onChange,
    onShowFirst,
    canEdit,
    canCost,
    sameCost,
    errors,
    draft,
    preview,
    keep,
    branchLine,
    lowStockThreshold,
}: Props & {
    label: string;
    variant: ProductFormVariant;
    onClose(): void;
    onChange(patch: Partial<ProductFormVariant>): void;
    onShowFirst(): void;
}) {
    const { messages: m } = useI18n();
    const f = m.productForm;
    const digits = useDigits();
    const index = draft.variants.indexOf(variant);
    const error = (field: string) => errors[`variants.${index}.${field}`];
    const number = (value: string) => {
        const text = banglaToAsciiDigits(value.trim());
        return text && /^\d+$/.test(text) ? Number(text) : null;
    };
    const branches = branchLine(variant.id);
    return (
        <Dialog
            open
            onClose={onClose}
            title={label}
            footer={<Button onClick={onClose}>{m.common.close}</Button>}
        >
            <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={f.oldPrice} hint={f.oldPriceHint} error={error('oldPrice')} optional>
                        {control => (
                            <TakaInput
                                {...control}
                                value={variant.oldPrice}
                                disabled={!canEdit}
                                onChange={oldPrice => onChange({ oldPrice })}
                            />
                        )}
                    </Field>
                    <Field label={f.sku} error={error('sku')} optional>
                        {control => (
                            <Input
                                {...control}
                                maxLength={64}
                                value={variant.sku}
                                disabled={!canEdit}
                                onChange={event => onChange({ sku: event.target.value })}
                            />
                        )}
                    </Field>
                    {canCost && !sameCost && (
                        <Field label={f.cost} hint={f.costHint} error={error('unitCost')} optional>
                            {control => (
                                <TakaInput
                                    {...control}
                                    value={variant.unitCost}
                                    disabled={!canEdit}
                                    onChange={unitCost => onChange({ unitCost })}
                                />
                            )}
                        </Field>
                    )}
                    <Field label={f.weight} error={error('weightGrams')} optional>
                        {control => (
                            <Input
                                {...control}
                                inputMode="numeric"
                                value={variant.weightGrams === null ? '' : digits(variant.weightGrams)}
                                disabled={!canEdit}
                                onChange={event => onChange({ weightGrams: number(event.target.value) })}
                            />
                        )}
                    </Field>
                </div>
                {branches && <p className="text-sm text-ink-muted">{branches}</p>}
                <Field label={f.variantImage} optional>
                    {control => (
                        <ImagePicker
                            {...control}
                            maxMegabytes={15}
                            disabled={!canEdit}
                            value={
                                variant.assetId
                                    ? { id: variant.assetId, preview: preview(variant.assetId) ?? '' }
                                    : null
                            }
                            onChange={image => {
                                if (image) keep(image);
                                onChange({ assetId: image?.id ?? null });
                            }}
                        />
                    )}
                </Field>
                <Switch
                    label={f.isDefault}
                    checked={variant.isDefault}
                    disabled={!canEdit || variant.isDefault}
                    onChange={() => onShowFirst()}
                />
                <Switch
                    label={f.backorder}
                    description={m.merchandising.stockAlerts.continueSellingHint}
                    checked={variant.allowBackorder}
                    disabled={!canEdit}
                    onChange={allowBackorder => onChange({ allowBackorder })}
                />
                <Field
                    label={m.merchandising.stockAlerts.formLabel}
                    hint={m.merchandising.stockAlerts.formHint(digits(lowStockThreshold))}
                    error={error('stockAlert')}
                    optional
                >
                    {control => (
                        <Input
                            {...control}
                            inputMode="numeric"
                            value={variant.stockAlert == null ? '' : digits(variant.stockAlert)}
                            disabled={!canEdit}
                            onChange={event => onChange({ stockAlert: number(event.target.value) })}
                        />
                    )}
                </Field>
                <div className="grid grid-cols-3 gap-3">
                    {(['lengthCm', 'widthCm', 'heightCm'] as const).map(side => (
                        <Field key={side} label={f.size[side]} error={error(side)} optional>
                            {control => (
                                <Input
                                    {...control}
                                    inputMode="numeric"
                                    value={variant[side] === null ? '' : digits(variant[side])}
                                    disabled={!canEdit}
                                    onChange={event => onChange({ [side]: number(event.target.value) })}
                                />
                            )}
                        </Field>
                    ))}
                </div>
            </div>
        </Dialog>
    );
}
