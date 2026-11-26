import { CATALOG_LIMITS } from '@ecommbd/shared/catalog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Layers, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Field } from '../components/form/field';
import { ActionMenu } from '../components/ui/action-menu';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import {
    Alert,
    Badge,
    Card,
    CardBody,
    CardHeader,
    EmptyState,
    PageHeader,
    PageSkeleton,
} from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useConfirm } from '../lib/confirm';
import { errorMap } from '../lib/form';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

type Name = { bn: string; en: string };

interface Kind {
    id: string;
    code: string;
    name: Name;
    productCount: number;
    builtIn: boolean;
    options: Array<{ id: string; name: Name; variantCount: number }>;
}

interface Draft {
    id: string | null;
    name: Name;
    options: Array<{ id: string | null; name: Name; variantCount: number; key: string }>;
}

const FIELDS = `id code name { bn en } productCount builtIn options { id name { bn en } variantCount }`;
const KINDS = `{ bdVariationKinds { ${FIELDS} } }`;
const SAVE = `mutation ($input: BdVariationKindInput!) {
    saveBdVariationKind(input: $input) { kind { ${FIELDS} } errors { path code } }
}`;
const DELETE = `mutation ($id: ID!) { deleteBdVariationKind(id: $id) { deleted productCount } }`;

let nextKey = 0;

/**
 * The store's kinds of variation (roadmap phase 29): Size, Colour and the shop's own, each with its
 * options in the order shoppers see them. Products choose which options they come in. A kind or
 * option that products use can't be deleted (the server refuses too).
 */
export function VariationKindsPage() {
    const { messages: m, language } = useI18n();
    const s = m.variationKinds;
    const { can } = useAuth();
    const toast = useToast();
    const confirm = useConfirm();
    const queryClient = useQueryClient();
    const canEdit = can('UpdateProduct') || can('UpdateCatalog');
    const [editing, setEditing] = useState<Draft | null>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const kinds = useQuery({
        queryKey: ['variationKinds'],
        queryFn: () => adminApi<{ bdVariationKinds: Kind[] }>(KINDS).then(result => result.bdVariationKinds),
    });
    const name = (value: Name) => value[language] || value.bn || value.en;
    const save = useMutation({
        mutationFn: (draft: Draft) =>
            adminApi<{
                saveBdVariationKind: { kind: Kind | null; errors: Array<{ path: string; code: string }> };
            }>(SAVE, {
                input: {
                    id: draft.id,
                    name: draft.name,
                    options: draft.options.map(option => ({ id: option.id, name: option.name })),
                },
            }).then(result => result.saveBdVariationKind),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (result.kind) {
                toast.success(s.saved);
                setEditing(null);
                void queryClient.invalidateQueries({ queryKey: ['variationKinds'] });
            } else {
                toast.error(m.settings.fixErrors);
            }
        },
        onError: () => toast.error(m.errors.generic),
    });
    const remove = useMutation({
        mutationFn: (kind: Kind) =>
            adminApi<{ deleteBdVariationKind: { deleted: boolean; productCount: number } }>(DELETE, {
                id: kind.id,
            }).then(result => result.deleteBdVariationKind),
        onSuccess: result => {
            if (result.deleted) toast.success(s.deleted);
            else toast.error(s.inUse(result.productCount));
            void queryClient.invalidateQueries({ queryKey: ['variationKinds'] });
        },
        onError: () => toast.error(m.errors.generic),
    });

    if (!kinds.data) return <PageSkeleton />;
    const open = (kind: Kind | null) => {
        setErrors({});
        setEditing(
            kind
                ? {
                      id: kind.id,
                      name: { ...kind.name },
                      options: kind.options.map(option => ({ ...option, key: `o${nextKey++}` })),
                  }
                : { id: null, name: { bn: '', en: '' }, options: [] },
        );
    };

    return (
        <Page width="narrow">
            <PageHeader
                title={s.title}
                description={s.description}
                actions={
                    canEdit && (
                        <Button onClick={() => open(null)}>
                            <Plus className="size-4" aria-hidden /> {s.add}
                        </Button>
                    )
                }
            />
            {!canEdit && (
                <div className="mb-4">
                    <Alert>{m.settings.readOnly}</Alert>
                </div>
            )}
            {kinds.data.length === 0 ? (
                <Card>
                    <EmptyState
                        icon={<Layers className="size-6" aria-hidden />}
                        title={s.title}
                        body={s.empty}
                    />
                </Card>
            ) : (
                <div className="space-y-4">
                    {kinds.data.map(kind => (
                        <Card key={kind.id}>
                            <CardHeader
                                title={
                                    <span className="flex flex-wrap items-center gap-2 break-words">
                                        {name(kind.name)}
                                        {kind.builtIn && <Badge>{s.builtIn}</Badge>}
                                    </span>
                                }
                                description={s.products(kind.productCount)}
                                actions={
                                    canEdit && (
                                        <div className="flex items-center gap-2">
                                            <Button variant="secondary" size="sm" onClick={() => open(kind)}>
                                                {s.edit}
                                            </Button>
                                            <ActionMenu
                                                size="sm"
                                                items={[
                                                    {
                                                        label: s.delete,
                                                        tone: 'danger',
                                                        onSelect: async () => {
                                                            if (kind.productCount > 0) {
                                                                toast.error(s.inUse(kind.productCount));
                                                                return;
                                                            }
                                                            if (
                                                                await confirm({
                                                                    title: s.deleteTitle(name(kind.name)),
                                                                    body: s.deleteBody,
                                                                    confirmLabel: s.delete,
                                                                    danger: true,
                                                                })
                                                            )
                                                                remove.mutate(kind);
                                                        },
                                                    },
                                                ]}
                                            />
                                        </div>
                                    )
                                }
                            />
                            <CardBody>
                                {kind.options.length === 0 ? (
                                    <p className="text-sm text-ink-muted">{s.noOptions}</p>
                                ) : (
                                    <ul className="flex flex-wrap gap-2">
                                        {kind.options.map(option => (
                                            <li
                                                key={option.id}
                                                className="max-w-full rounded-md border border-line px-3 py-1 text-sm break-words"
                                            >
                                                {name(option.name)}
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </CardBody>
                        </Card>
                    ))}
                </div>
            )}
            {editing && (
                <KindDialog
                    draft={editing}
                    errors={errors}
                    saving={save.isPending}
                    onChange={setEditing}
                    onClose={() => setEditing(null)}
                    onSave={() => save.mutate(editing)}
                />
            )}
        </Page>
    );
}

function KindDialog({
    draft,
    errors,
    saving,
    onChange,
    onClose,
    onSave,
}: {
    draft: Draft;
    errors: Record<string, string>;
    saving: boolean;
    onChange(next: Draft): void;
    onClose(): void;
    onSave(): void;
}) {
    const { messages: m, language } = useI18n();
    const s = m.variationKinds;
    const name = (value: Name) => value[language] || value.bn || value.en || '…';
    const setOption = (index: number, value: Name) =>
        onChange({
            ...draft,
            options: draft.options.map((o, i) => (i === index ? { ...o, name: value } : o)),
        });
    const move = (index: number, by: -1 | 1) => {
        const options = [...draft.options];
        [options[index], options[index + by]] = [options[index + by]!, options[index]!];
        onChange({ ...draft, options });
    };
    return (
        <Dialog
            open
            onClose={onClose}
            dismissible={!saving}
            title={draft.id ? s.editTitle(name(draft.name)) : s.addTitle}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={saving}>
                        {m.common.cancel}
                    </Button>
                    <Button loading={saving} onClick={onSave}>
                        {m.common.save}
                    </Button>
                </>
            }
        >
            <form
                className="space-y-4"
                onSubmit={event => {
                    event.preventDefault();
                    onSave();
                }}
            >
                <div className="grid gap-3 sm:grid-cols-2">
                    {(['bn', 'en'] as const).map(lang => (
                        <Field
                            key={lang}
                            label={lang === 'bn' ? s.nameBn : s.nameEn}
                            optional={lang === 'en'}
                            error={errors[`name.${lang}`]}
                            errorMessage={errors[`name.${lang}`] === 'taken' ? s.nameTaken : undefined}
                        >
                            {control => (
                                <Input
                                    {...control}
                                    maxLength={CATALOG_LIMITS.option}
                                    value={draft.name[lang]}
                                    onChange={event =>
                                        onChange({
                                            ...draft,
                                            name: { ...draft.name, [lang]: event.target.value },
                                        })
                                    }
                                />
                            )}
                        </Field>
                    ))}
                </div>
                <fieldset className="space-y-3">
                    <legend className="font-medium">{s.options}</legend>
                    {errors.options === 'inUse' && <Alert tone="warning">{s.inUseHint}</Alert>}
                    <ol className="space-y-3">
                        {draft.options.map((option, index) => (
                            <li key={option.key} className="rounded-md border border-line p-3">
                                <div className="grid gap-3 sm:grid-cols-2">
                                    {(['bn', 'en'] as const).map(lang => (
                                        <Field
                                            key={lang}
                                            label={lang === 'bn' ? s.optionBn : s.optionEn}
                                            optional={lang === 'en'}
                                            error={errors[`options.${index}.name.${lang}`]}
                                        >
                                            {control => (
                                                <Input
                                                    {...control}
                                                    maxLength={CATALOG_LIMITS.option}
                                                    value={option.name[lang]}
                                                    onChange={event =>
                                                        setOption(index, {
                                                            ...option.name,
                                                            [lang]: event.target.value,
                                                        })
                                                    }
                                                />
                                            )}
                                        </Field>
                                    ))}
                                </div>
                                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-[13px] text-ink-muted">
                                        {option.variantCount > 0 ? s.usedBy(option.variantCount) : ''}
                                    </span>
                                    <div className="flex items-center gap-1">
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            aria-label={s.moveUp(name(option.name))}
                                            disabled={index === 0}
                                            onClick={() => move(index, -1)}
                                        >
                                            <ArrowUp className="size-4" aria-hidden />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            aria-label={s.moveDown(name(option.name))}
                                            disabled={index === draft.options.length - 1}
                                            onClick={() => move(index, 1)}
                                        >
                                            <ArrowDown className="size-4" aria-hidden />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="text-danger"
                                            aria-label={s.removeOption(name(option.name))}
                                            disabled={option.variantCount > 0}
                                            title={option.variantCount > 0 ? s.inUseHint : undefined}
                                            onClick={() =>
                                                onChange({
                                                    ...draft,
                                                    options: draft.options.filter((_, i) => i !== index),
                                                })
                                            }
                                        >
                                            <X className="size-4" aria-hidden />
                                        </Button>
                                    </div>
                                </div>
                            </li>
                        ))}
                    </ol>
                    {draft.options.length < CATALOG_LIMITS.kindOptions && (
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={() =>
                                onChange({
                                    ...draft,
                                    options: [
                                        ...draft.options,
                                        {
                                            id: null,
                                            name: { bn: '', en: '' },
                                            variantCount: 0,
                                            key: `o${nextKey++}`,
                                        },
                                    ],
                                })
                            }
                        >
                            <Plus className="size-4" aria-hidden /> {s.addOption}
                        </Button>
                    )}
                </fieldset>
            </form>
        </Dialog>
    );
}
