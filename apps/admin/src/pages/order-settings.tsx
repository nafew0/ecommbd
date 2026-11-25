import type { OrderSettings } from '@ecommbd/shared/order-settings';
import { COD_SETTLE_RULES, EXCHANGE_DELIVERY_RULES } from '@ecommbd/shared/returns';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Field } from '../components/form/field';
import { TakaInput } from '../components/form/inputs';
import { MoreFields } from '../components/ui/disclosure';
import { Input, Select } from '../components/ui/input';
import { SaveBar } from '../components/ui/save-bar';
import { CollapsibleCard } from '../components/ui/disclosure';
import { Page } from '../components/ui/layout';
import { Alert, Card, CardBody, CardHeader, PageHeader, PageSkeleton } from '../components/ui/misc';
import { Switch } from '../components/ui/switch';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errorMap } from '../lib/form';
import { useDraft } from '../lib/use-draft';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

const UPDATE = `
    mutation UpdateOrderSettings($input: JSON!) {
        updateBdOrderSettings(input: $input) { settings errors { path code } }
    }
`;

/** Order settings (roadmap phase 04): number prefix, packing prepaid orders, unanswered orders. */
export function OrderSettingsPage() {
    const { messages: m } = useI18n();
    const { can } = useAuth();
    const toast = useToast();
    const queryClient = useQueryClient();
    const canEdit = can('UpdateStoreSettings');
    const query = useQuery({
        queryKey: ['orderSettings'],
        queryFn: () =>
            adminApi<{ bdOrderSettings: OrderSettings }>('{ bdOrderSettings }').then(r => r.bdOrderSettings),
    });
    const { draft, setDraft, load, dirty, discard } = useDraft<OrderSettings>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    useEffect(() => {
        if (query.data && !draft) load(query.data);
    }, [query.data, draft]);
    const save = useMutation({
        mutationFn: (input: OrderSettings) =>
            adminApi<{
                updateBdOrderSettings: {
                    settings: OrderSettings | null;
                    errors: Array<{ path: string; code: string }>;
                };
            }>(UPDATE, { input }).then(result => result.updateBdOrderSettings),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (result.settings) {
                load(result.settings);
                toast.success(m.orderSettings.saved);
                void queryClient.invalidateQueries({ queryKey: ['orderSettings'] });
            } else {
                toast.error(m.settings.fixErrors);
            }
        },
        onError: () => toast.error(m.errors.generic),
    });
    if (!draft) return <PageSkeleton />;
    const s = m.orderSettings;
    const autoCancel = (patch: Partial<OrderSettings['autoCancel']>) =>
        setDraft({ ...draft, autoCancel: { ...draft.autoCancel, ...patch } });
    const rt = m.returns.settings;
    const returns = (patch: Partial<OrderSettings['returns']>) =>
        setDraft({ ...draft, returns: { ...draft.returns, ...patch } });
    /** Bangla digits are fine; anything else is refused by the server's check. */
    const number = (value: string) => Number(banglaToAsciiDigits(value.trim()) || 0);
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
                    save.mutate(draft);
                }}
            >
                <Card>
                    <CardHeader title={s.numbers} />
                    <CardBody>
                        <Field label={s.prefix} hint={s.prefixHint} error={errors.orderNumberPrefix} optional>
                            {control => (
                                <Input
                                    {...control}
                                    value={draft.orderNumberPrefix}
                                    maxLength={6}
                                    disabled={!canEdit}
                                    className="w-40 uppercase"
                                    onChange={event =>
                                        setDraft({ ...draft, orderNumberPrefix: event.target.value })
                                    }
                                />
                            )}
                        </Field>
                    </CardBody>
                </Card>
                <Card>
                    <CardHeader title={s.packing} />
                    <CardBody>
                        <Switch
                            label={s.skipConfirmation}
                            checked={draft.skipConfirmationForPrepaid}
                            disabled={!canEdit}
                            onChange={checked => setDraft({ ...draft, skipConfirmationForPrepaid: checked })}
                        />
                    </CardBody>
                </Card>
                <CollapsibleCard
                    title={s.unanswered}
                    summary={
                        draft.autoCancel.suggest || draft.autoCancel.cancelAutomatically
                            ? m.common.on
                            : m.common.off
                    }
                    forceOpen={draft.autoCancel.suggest || draft.autoCancel.cancelAutomatically}
                >
                    <Switch
                        label={s.suggest}
                        checked={draft.autoCancel.suggest}
                        disabled={!canEdit}
                        onChange={checked => autoCancel({ suggest: checked })}
                    />
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label={s.afterDays} error={errors['autoCancel.afterDays']}>
                            {control => (
                                <Input
                                    {...control}
                                    inputMode="numeric"
                                    value={String(draft.autoCancel.afterDays)}
                                    disabled={!canEdit}
                                    onChange={event => autoCancel({ afterDays: number(event.target.value) })}
                                />
                            )}
                        </Field>
                        <Field label={s.minFailedCalls} error={errors['autoCancel.minFailedCalls']}>
                            {control => (
                                <Input
                                    {...control}
                                    inputMode="numeric"
                                    value={String(draft.autoCancel.minFailedCalls)}
                                    disabled={!canEdit}
                                    onChange={event =>
                                        autoCancel({ minFailedCalls: number(event.target.value) })
                                    }
                                />
                            )}
                        </Field>
                    </div>
                    <Switch
                        label={s.cancelAutomatically}
                        description={s.cancelAutomaticallyHint}
                        checked={draft.autoCancel.cancelAutomatically}
                        disabled={!canEdit}
                        onChange={checked => autoCancel({ cancelAutomatically: checked })}
                    />
                </CollapsibleCard>
                <CollapsibleCard
                    title={m.staff.tasks.settings}
                    summary={m.staff.tasks.settingsSummary(draft.callQueue.pickLimit)}
                    forceOpen={
                        Boolean(errors['callQueue.pickLimit']) ||
                        draft.callQueue.pickLimit !== 20 ||
                        !draft.callQueue.allowUnpick
                    }
                >
                    <Field
                        label={m.staff.tasks.pickLimit}
                        hint={m.staff.tasks.pickLimitHint}
                        error={errors['callQueue.pickLimit']}
                    >
                        {control => (
                            <Input
                                {...control}
                                inputMode="numeric"
                                className="w-32"
                                value={String(draft.callQueue.pickLimit || '')}
                                disabled={!canEdit}
                                onChange={event =>
                                    setDraft({
                                        ...draft,
                                        callQueue: {
                                            ...draft.callQueue,
                                            pickLimit: number(event.target.value),
                                        },
                                    })
                                }
                            />
                        )}
                    </Field>
                    <Switch
                        label={m.staff.tasks.allowUnpick}
                        description={m.staff.tasks.allowUnpickHint}
                        checked={draft.callQueue.allowUnpick}
                        disabled={!canEdit}
                        onChange={checked =>
                            setDraft({ ...draft, callQueue: { ...draft.callQueue, allowUnpick: checked } })
                        }
                    />
                </CollapsibleCard>
                <Card>
                    <CardHeader title={rt.title} />
                    <CardBody>
                        <div className="space-y-4">
                            <Field
                                label={rt.window}
                                hint={rt.windowHint}
                                error={errors['returns.returnWindowDays']}
                            >
                                {control => (
                                    <Input
                                        {...control}
                                        inputMode="numeric"
                                        className="w-28"
                                        value={String(draft.returns.returnWindowDays)}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            returns({ returnWindowDays: number(event.target.value) })
                                        }
                                    />
                                )}
                            </Field>
                            <div className="grid gap-4 sm:grid-cols-2">
                                <Field label={rt.exchangeDelivery}>
                                    {control => (
                                        <Select
                                            {...control}
                                            value={draft.returns.exchangeDelivery}
                                            disabled={!canEdit}
                                            onChange={event =>
                                                returns({
                                                    exchangeDelivery: event.target
                                                        .value as OrderSettings['returns']['exchangeDelivery'],
                                                })
                                            }
                                        >
                                            {EXCHANGE_DELIVERY_RULES.map(rule => (
                                                <option key={rule} value={rule}>
                                                    {rt.exchangeRules[rule]}
                                                </option>
                                            ))}
                                        </Select>
                                    )}
                                </Field>
                                {draft.returns.exchangeDelivery === 'fixed' && (
                                    <Field
                                        label={rt.exchangeFixed}
                                        error={errors['returns.exchangeDeliveryFixed']}
                                    >
                                        {control => (
                                            <TakaInput
                                                {...control}
                                                value={draft.returns.exchangeDeliveryFixed}
                                                disabled={!canEdit}
                                                onChange={value =>
                                                    returns({ exchangeDeliveryFixed: value ?? 0 })
                                                }
                                            />
                                        )}
                                    </Field>
                                )}
                            </div>
                            <Field label={rt.codSettle} hint={rt.codSettleHint}>
                                {control => (
                                    <Select
                                        {...control}
                                        value={draft.returns.codSettle}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            returns({
                                                codSettle: event.target
                                                    .value as OrderSettings['returns']['codSettle'],
                                            })
                                        }
                                    >
                                        {COD_SETTLE_RULES.map(rule => (
                                            <option key={rule} value={rule}>
                                                {rt.codSettleRules[rule]}
                                            </option>
                                        ))}
                                    </Select>
                                )}
                            </Field>
                            <MoreFields
                                forceOpen={
                                    Boolean(errors['returns.returnNumberPrefix']) ||
                                    Boolean(errors['returns.replacementNumberPrefix'])
                                }
                            >
                                <div className="grid gap-4 sm:grid-cols-2">
                                    <Field
                                        label={rt.returnPrefix}
                                        hint={rt.returnPrefixHint}
                                        error={errors['returns.returnNumberPrefix']}
                                        optional
                                    >
                                        {control => (
                                            <Input
                                                {...control}
                                                value={draft.returns.returnNumberPrefix}
                                                maxLength={6}
                                                disabled={!canEdit}
                                                className="w-40 uppercase"
                                                onChange={event =>
                                                    returns({ returnNumberPrefix: event.target.value })
                                                }
                                            />
                                        )}
                                    </Field>
                                    <Field
                                        label={rt.replacementPrefix}
                                        hint={rt.replacementPrefixHint}
                                        error={errors['returns.replacementNumberPrefix']}
                                        optional
                                    >
                                        {control => (
                                            <Input
                                                {...control}
                                                value={draft.returns.replacementNumberPrefix}
                                                maxLength={6}
                                                disabled={!canEdit}
                                                className="w-40 uppercase"
                                                onChange={event =>
                                                    returns({ replacementNumberPrefix: event.target.value })
                                                }
                                            />
                                        )}
                                    </Field>
                                </div>
                            </MoreFields>
                        </div>
                    </CardBody>
                </Card>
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
