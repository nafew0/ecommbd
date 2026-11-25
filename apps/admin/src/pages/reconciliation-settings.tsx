import {
    type ReconciliationSettings,
    STATEMENT_FIELDS,
    STATEMENT_FORMATS,
} from '@ecommbd/shared/reconciliation';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Field } from '../components/form/field';
import { CollapsibleCard } from '../components/ui/disclosure';
import { Input } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, Card, CardBody, PageHeader, PageSkeleton } from '../components/ui/misc';
import { SaveBar } from '../components/ui/save-bar';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errorMap } from '../lib/form';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useDraft } from '../lib/use-draft';

const UPDATE = `
    mutation UpdateReconciliationSettings($input: JSON!) {
        updateBdReconciliationSettings(input: $input) { settings errors { path code } }
    }
`;

/**
 * Reconciliation settings (roadmap phase 25): after how many days a payout counts as missing, and
 * the column titles each courier's statement file is read by.
 */
export function ReconciliationSettingsPage() {
    const { messages: m } = useI18n();
    const s = m.returns.reconSettings;
    const { can } = useAuth();
    const toast = useToast();
    const queryClient = useQueryClient();
    const canEdit = can('ManageReconciliation');
    const query = useQuery({
        queryKey: ['reconciliationSettings'],
        queryFn: () =>
            adminApi<{ bdReconciliationSettings: ReconciliationSettings }>(
                '{ bdReconciliationSettings }',
            ).then(d => d.bdReconciliationSettings),
    });
    const { draft, setDraft, load, dirty, discard } = useDraft<ReconciliationSettings>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    useEffect(() => {
        if (query.data && !draft) load(query.data);
    }, [query.data, draft]);
    const save = useMutation({
        mutationFn: (input: ReconciliationSettings) =>
            adminApi<{
                updateBdReconciliationSettings: {
                    settings: ReconciliationSettings | null;
                    errors: Array<{ path: string; code: string }>;
                };
            }>(UPDATE, { input }).then(result => result.updateBdReconciliationSettings),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (result.settings) {
                load(result.settings);
                toast.success(s.saved);
                void queryClient.invalidateQueries({ queryKey: ['reconciliationSettings'] });
            } else {
                toast.error(m.settings.fixErrors);
            }
        },
        onError: () => toast.error(m.errors.generic),
    });
    if (!draft) return <PageSkeleton />;
    /** Titles are kept as typed while editing; spaces and empty ones are dropped when saving. */
    const cleaned = (): ReconciliationSettings => ({
        ...draft,
        columns: Object.fromEntries(
            STATEMENT_FORMATS.map(format => [
                format,
                Object.fromEntries(
                    STATEMENT_FIELDS.map(field => [
                        field,
                        draft.columns[format][field].map(title => title.trim()).filter(Boolean),
                    ]),
                ),
            ]),
        ) as ReconciliationSettings['columns'],
    });
    return (
        <Page width="narrow">
            <PageHeader title={s.title} description={s.description} />
            {!canEdit && (
                <div className="mb-4">
                    <Alert>{m.settings.readOnly}</Alert>
                </div>
            )}
            <form
                className="space-y-4"
                onSubmit={event => {
                    event.preventDefault();
                    save.mutate(cleaned());
                }}
            >
                <Card>
                    <CardBody>
                        <Field label={s.missingDays} hint={s.missingDaysHint} error={errors.missingAfterDays}>
                            {control => (
                                <Input
                                    {...control}
                                    inputMode="numeric"
                                    className="w-28"
                                    disabled={!canEdit}
                                    value={String(draft.missingAfterDays)}
                                    onChange={event =>
                                        setDraft({
                                            ...draft,
                                            missingAfterDays: Number(
                                                banglaToAsciiDigits(event.target.value.trim()) || 0,
                                            ),
                                        })
                                    }
                                />
                            )}
                        </Field>
                    </CardBody>
                </Card>
                {STATEMENT_FORMATS.map(format => (
                    <CollapsibleCard
                        key={format}
                        title={s.columnsTitle(m.returns.recon.formats[format] ?? format)}
                        summary=""
                    >
                        <p className="text-sm text-ink-muted">{s.columnsHint}</p>
                        <div className="grid gap-4 sm:grid-cols-2">
                            {STATEMENT_FIELDS.map(field => (
                                <Field
                                    key={field}
                                    label={s.fields[field] ?? field}
                                    error={
                                        Object.entries(errors).find(([path]) =>
                                            path.startsWith(`columns.${format}.${field}`),
                                        )?.[1]
                                    }
                                >
                                    {control => (
                                        <Input
                                            {...control}
                                            disabled={!canEdit}
                                            value={draft.columns[format][field].join(', ')}
                                            onChange={event =>
                                                setDraft({
                                                    ...draft,
                                                    columns: {
                                                        ...draft.columns,
                                                        [format]: {
                                                            ...draft.columns[format],
                                                            [field]: event.target.value
                                                                .split(',')
                                                                .map(title => title.trimStart()),
                                                        },
                                                    },
                                                })
                                            }
                                        />
                                    )}
                                </Field>
                            ))}
                        </div>
                    </CollapsibleCard>
                ))}
                {canEdit && (
                    <SaveBar
                        dirty={dirty}
                        saving={save.isPending}
                        saveLabel={m.settings.save}
                        onDiscard={discard}
                    />
                )}
            </form>
        </Page>
    );
}
