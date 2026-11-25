import {
    ALL_COURIERS,
    type AnyCourier,
    COURIER_CREDENTIAL_FIELDS,
    COURIER_LIMITS,
    COURIER_SERVICES,
    COURIERS,
    type Courier,
    type CourierMode,
    type CourierSettings,
    DEFAULT_COURIER_CHOICES,
    type DefaultCourierRule,
    isManualCourier,
    PATHAO_DELIVERY_TYPES,
    PATHAO_ITEM_TYPES,
} from '@ecommbd/shared/couriers';
import { SHIPPING_ZONES } from '@ecommbd/shared/shipping';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Field } from '../components/form/field';
import { usePlaces } from '../components/address/district-thana-picker';
import { TakaInput, useDigits } from '../components/form/inputs';
import { Button } from '../components/ui/button';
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

interface CredentialsView {
    courier: Courier;
    mode: CourierMode;
    complete: boolean;
    fields: Array<{ name: string; saved: boolean; value: string | null }>;
}

interface Setup {
    settings: CourierSettings;
    credentials: CredentialsView[];
    webhooks: Array<{ courier: Courier; url: string | null; secret: string | null }>;
    keyringConfigured: boolean;
    pathaoCities: number;
    redxDistricts: number;
}

const SETUP = `{
    bdCourierSetup {
        settings keyringConfigured pathaoCities redxDistricts
        credentials { courier mode complete fields { name saved value } }
        webhooks { courier url secret }
    }
}`;
const UPDATE = `mutation ($input: JSON!) { updateBdCourierSettings(input: $input) { settings errors { path code } } }`;
const SAVE = `mutation ($courier: String!, $mode: String!, $input: JSON!) {
    saveBdCourierCredentials(courier: $courier, mode: $mode, input: $input) { credentials { complete } errors { path code } }
}`;
const TEST = `mutation ($courier: String!, $mode: String!) { testBdCourierConnection(courier: $courier, mode: $mode) { ok message } }`;
const STORES = `{ bdPathaoStores { id name } }`;
const SYNC = `mutation ($courier: String!) { syncBdCourierLocations(courier: $courier) { cities zones } }`;
const BRANCHES = `{ bdBranches { id name } }`;

/**
 * Couriers (roadmap phases 19 and 25): Steadfast, Pathao and RedX on or off, Pathao's store and
 * mode, RedX's mode and areas, couriers booked by hand (your own, Forces Courier), each courier's
 * charges, how the default courier is picked (by delivery zone, with districts of their own), the
 * courier score lookups, credentials (write-only) with Test connection, and the webhook address to
 * paste into each courier's panel.
 */
export function CourierSettingsPage() {
    const { messages: m } = useI18n();
    const c = m.couriers.settings;
    const c2 = m.couriers2.settings;
    const { can } = useAuth();
    const toast = useToast();
    const digits = useDigits();
    const queryClient = useQueryClient();
    const canEdit = can('UpdateStoreSettings');
    const query = useQuery({
        queryKey: ['courierSetup'],
        queryFn: () => adminApi<{ bdCourierSetup: Setup }>(SETUP).then(r => r.bdCourierSetup),
    });
    const pathaoReady = !!query.data?.credentials.find(
        item => item.courier === 'pathao' && item.mode === query.data?.settings.pathao.mode,
    )?.complete;
    const stores = useQuery({
        queryKey: ['pathaoStores', query.data?.settings.pathao.mode],
        queryFn: () =>
            adminApi<{ bdPathaoStores: Array<{ id: string; name: string }> }>(STORES).then(
                r => r.bdPathaoStores,
            ),
        enabled: pathaoReady,
    });
    const { draft, setDraft, load, dirty, discard } = useDraft<CourierSettings>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    useEffect(() => {
        if (query.data && !draft) load(query.data.settings);
    }, [query.data, draft]);
    const save = useMutation({
        mutationFn: (input: CourierSettings) =>
            adminApi<{
                updateBdCourierSettings: {
                    settings: CourierSettings | null;
                    errors: Array<{ path: string; code: string }>;
                };
            }>(UPDATE, { input }).then(r => r.updateBdCourierSettings),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (result.settings) {
                load(result.settings);
                toast.success(c.settingsSaved);
                void queryClient.invalidateQueries({ queryKey: ['courierSetup'] });
            } else {
                toast.error(m.settings.fixErrors);
            }
        },
        onError: () => toast.error(m.errors.generic),
    });
    const sync = useMutation({
        mutationFn: (courier: 'pathao' | 'redx') =>
            adminApi<{ syncBdCourierLocations: { cities: number; zones: number } }>(SYNC, { courier }).then(
                r => ({ courier, ...r.syncBdCourierLocations }),
            ),
        onSuccess: result => {
            toast.success(
                result.courier === 'redx'
                    ? c2.syncedRedx(result.cities, result.zones)
                    : c.synced(result.cities, result.zones),
            );
            void queryClient.invalidateQueries({ queryKey: ['courierSetup'] });
        },
        onError: () => toast.error(m.errors.generic),
    });
    // The branches list needs ReadBranch; without it the pickup branch stays "where the order ships from".
    const branches = useQuery({
        queryKey: ['branchOptions'],
        queryFn: () =>
            adminApi<{ bdBranches: Array<{ id: string; name: string }> }>(BRANCHES).then(r => r.bdBranches),
        enabled: can('ReadBranch'),
        retry: false,
    });
    const districts = usePlaces('').districts.data ?? [];
    if (!draft || !query.data) return <PageSkeleton />;
    const setup = query.data;
    const name = (courier: string) =>
        courier === 'own' && draft.own.name.trim()
            ? draft.own.name.trim()
            : (m.couriers.names[courier] ?? courier);
    const redxReady = !!setup.credentials.find(
        item =>
            item.courier === 'redx' &&
            item.mode === draft.redx.mode &&
            item.mode === setup.settings.redx.mode,
    )?.complete;
    const enabledCouriers = ALL_COURIERS.filter(courier => draft[courier].enabled);
    const ruleOptions = (
        <>
            <option value="">{c.chooseEachTime}</option>
            {DEFAULT_COURIER_CHOICES.map(choice => (
                <option key={choice} value={choice}>
                    {c2.rules[choice]}
                </option>
            ))}
            {ALL_COURIERS.map(courier => (
                <option key={courier} value={courier}>
                    {name(courier)}
                </option>
            ))}
        </>
    );
    const districtRules = Object.entries(draft.defaultByDistrict);
    const setDistrictRules = (entries: Array<[string, DefaultCourierRule]>) =>
        setDraft({ ...draft, defaultByDistrict: Object.fromEntries(entries) });
    const freeDistricts = districts.filter(district => !(district.id in draft.defaultByDistrict));
    const branchSelect = (courier: 'own' | 'forces') => (
        <Field label={`${name(courier)}: ${c2.branch}`}>
            {control => (
                <Select
                    {...control}
                    value={draft[courier].branchId}
                    disabled={!canEdit}
                    onChange={event =>
                        setDraft({ ...draft, [courier]: { ...draft[courier], branchId: event.target.value } })
                    }
                >
                    <option value="">{c2.branchAny}</option>
                    {draft[courier].branchId &&
                        !branches.data?.some(branch => branch.id === draft[courier].branchId) && (
                            <option value={draft[courier].branchId}>{draft[courier].branchId}</option>
                        )}
                    {(branches.data ?? []).map(branch => (
                        <option key={branch.id} value={branch.id}>
                            {branch.name}
                        </option>
                    ))}
                </Select>
            )}
        </Field>
    );

    return (
        <Page width="narrow">
            <PageHeader title={c.title} description={c.description} />
            <div className="mb-4 space-y-2">
                {!canEdit && <Alert>{m.payments.settings.readOnly}</Alert>}
                {!setup.keyringConfigured && <Alert tone="warning">{c.noKeyring}</Alert>}
            </div>
            <form
                className="space-y-4"
                onSubmit={event => {
                    event.preventDefault();
                    save.mutate(draft);
                }}
            >
                <Card>
                    <CardHeader title={name('steadfast')} />
                    <CardBody>
                        <Switch
                            label={c.on(name('steadfast'))}
                            checked={draft.steadfast.enabled}
                            disabled={!canEdit}
                            onChange={checked => setDraft({ ...draft, steadfast: { enabled: checked } })}
                        />
                    </CardBody>
                </Card>
                <Card>
                    <CardHeader title={name('pathao')} />
                    <CardBody className="space-y-4">
                        <Switch
                            label={c.on(name('pathao'))}
                            checked={draft.pathao.enabled}
                            disabled={!canEdit}
                            onChange={checked =>
                                setDraft({ ...draft, pathao: { ...draft.pathao, enabled: checked } })
                            }
                        />
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label={c.mode} hint={c.modeHint}>
                                {control => (
                                    <Select
                                        {...control}
                                        value={draft.pathao.mode}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            setDraft({
                                                ...draft,
                                                pathao: {
                                                    ...draft.pathao,
                                                    mode: event.target.value as CourierMode,
                                                },
                                            })
                                        }
                                    >
                                        {(['sandbox', 'live'] as const).map(mode => (
                                            <option key={mode} value={mode}>
                                                {c.modes[mode]}
                                            </option>
                                        ))}
                                    </Select>
                                )}
                            </Field>
                            <Field
                                label={c.store}
                                hint={
                                    pathaoReady
                                        ? stores.data?.length === 0
                                            ? c.noStores
                                            : undefined
                                        : c.storeHint
                                }
                                error={errors['pathao.storeId']}
                            >
                                {control => (
                                    <Select
                                        {...control}
                                        value={draft.pathao.storeId}
                                        disabled={!canEdit || !pathaoReady}
                                        onChange={event =>
                                            setDraft({
                                                ...draft,
                                                pathao: { ...draft.pathao, storeId: event.target.value },
                                            })
                                        }
                                    >
                                        <option value="">—</option>
                                        {draft.pathao.storeId &&
                                            !stores.data?.some(
                                                store => store.id === draft.pathao.storeId,
                                            ) && (
                                                <option value={draft.pathao.storeId}>
                                                    {draft.pathao.storeId}
                                                </option>
                                            )}
                                        {(stores.data ?? []).map(store => (
                                            <option key={store.id} value={store.id}>
                                                {store.name}
                                            </option>
                                        ))}
                                    </Select>
                                )}
                            </Field>
                            <Field label={c.deliveryType}>
                                {control => (
                                    <Select
                                        {...control}
                                        value={draft.pathao.deliveryType}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            setDraft({
                                                ...draft,
                                                pathao: {
                                                    ...draft.pathao,
                                                    deliveryType: Number(event.target.value) as 48 | 12,
                                                },
                                            })
                                        }
                                    >
                                        {PATHAO_DELIVERY_TYPES.map(type => (
                                            <option key={type} value={type}>
                                                {c.deliveryTypes[type]}
                                            </option>
                                        ))}
                                    </Select>
                                )}
                            </Field>
                            <Field label={c.itemType}>
                                {control => (
                                    <Select
                                        {...control}
                                        value={draft.pathao.itemType}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            setDraft({
                                                ...draft,
                                                pathao: {
                                                    ...draft.pathao,
                                                    itemType: Number(event.target.value) as 2 | 1,
                                                },
                                            })
                                        }
                                    >
                                        {PATHAO_ITEM_TYPES.map(type => (
                                            <option key={type} value={type}>
                                                {c.itemTypes[type]}
                                            </option>
                                        ))}
                                    </Select>
                                )}
                            </Field>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                            <span className="text-sm text-ink-muted">
                                {c.pathaoPlaces(setup.pathaoCities)}
                            </span>
                            {canEdit && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    loading={sync.isPending}
                                    disabled={!pathaoReady}
                                    onClick={() => sync.mutate('pathao')}
                                >
                                    {c.syncPlaces}
                                </Button>
                            )}
                        </div>
                    </CardBody>
                </Card>
                <Card>
                    <CardHeader title={name('redx')} />
                    <CardBody className="space-y-4">
                        <Switch
                            label={c.on(name('redx'))}
                            checked={draft.redx.enabled}
                            disabled={!canEdit}
                            onChange={checked =>
                                setDraft({ ...draft, redx: { ...draft.redx, enabled: checked } })
                            }
                        />
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label={`${name('redx')}: ${c.mode}`} hint={c2.redxModeHint}>
                                {control => (
                                    <Select
                                        {...control}
                                        value={draft.redx.mode}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            setDraft({
                                                ...draft,
                                                redx: {
                                                    ...draft.redx,
                                                    mode: event.target.value as CourierMode,
                                                },
                                            })
                                        }
                                    >
                                        {(['sandbox', 'live'] as const).map(mode => (
                                            <option key={mode} value={mode}>
                                                {c.modes[mode]}
                                            </option>
                                        ))}
                                    </Select>
                                )}
                            </Field>
                            <Field
                                label={c2.redxStore}
                                hint={c2.redxStoreHint}
                                error={errors['redx.pickupStoreId']}
                            >
                                {control => (
                                    <Input
                                        {...control}
                                        inputMode="numeric"
                                        maxLength={COURIER_LIMITS.storeId}
                                        value={digits(draft.redx.pickupStoreId)}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            setDraft({
                                                ...draft,
                                                redx: {
                                                    ...draft.redx,
                                                    pickupStoreId: banglaToAsciiDigits(
                                                        event.target.value.trim(),
                                                    ),
                                                },
                                            })
                                        }
                                    />
                                )}
                            </Field>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                            <span className="text-sm text-ink-muted" data-testid="redx-places">
                                {c2.redxPlaces(setup.redxDistricts)}
                            </span>
                            {canEdit && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    loading={sync.isPending && sync.variables === 'redx'}
                                    disabled={!redxReady}
                                    onClick={() => sync.mutate('redx')}
                                >
                                    {c2.syncRedx}
                                </Button>
                            )}
                        </div>
                    </CardBody>
                </Card>
                <Card>
                    <CardHeader title={c2.manualTitle} description={c2.manualHint} />
                    <CardBody className="space-y-4">
                        <Switch
                            label={c.on(m.couriers.names.own ?? 'own')}
                            checked={draft.own.enabled}
                            disabled={!canEdit}
                            onChange={checked =>
                                setDraft({ ...draft, own: { ...draft.own, enabled: checked } })
                            }
                        />
                        {draft.own.enabled && (
                            <div className="grid gap-4 sm:grid-cols-2">
                                <Field label={c2.ownName} hint={c2.ownNameHint} error={errors['own.name']}>
                                    {control => (
                                        <Input
                                            {...control}
                                            maxLength={COURIER_LIMITS.ownName}
                                            value={draft.own.name}
                                            disabled={!canEdit}
                                            onChange={event =>
                                                setDraft({
                                                    ...draft,
                                                    own: { ...draft.own, name: event.target.value },
                                                })
                                            }
                                        />
                                    )}
                                </Field>
                                {branchSelect('own')}
                            </div>
                        )}
                        <Switch
                            label={c.on(m.couriers.names.forces ?? 'forces')}
                            description={c2.forcesHint}
                            checked={draft.forces.enabled}
                            disabled={!canEdit}
                            onChange={checked =>
                                setDraft({ ...draft, forces: { ...draft.forces, enabled: checked } })
                            }
                        />
                        {draft.forces.enabled && (
                            <div className="grid gap-4 sm:grid-cols-2">{branchSelect('forces')}</div>
                        )}
                    </CardBody>
                </Card>
                <CollapsibleCard title={c.defaults} forceOpen={Object.keys(errors).length > 0}>
                    <p className="text-[13px] text-ink-muted">{c.defaultsHint}</p>
                    <div className="grid gap-4 sm:grid-cols-2">
                        {SHIPPING_ZONES.map(zone => (
                            <Field key={zone} label={m.delivery.zones[zone]}>
                                {control => (
                                    <Select
                                        {...control}
                                        value={draft.defaultByZone[zone]}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            setDraft({
                                                ...draft,
                                                defaultByZone: {
                                                    ...draft.defaultByZone,
                                                    [zone]: event.target.value as DefaultCourierRule,
                                                },
                                            })
                                        }
                                    >
                                        {ruleOptions}
                                    </Select>
                                )}
                            </Field>
                        ))}
                        <Field label={c.weight} error={errors.defaultWeightGrams}>
                            {control => (
                                <div className="flex items-center gap-2">
                                    <div className="w-28 flex-none">
                                        <Input
                                            {...control}
                                            inputMode="numeric"
                                            value={digits(draft.defaultWeightGrams)}
                                            disabled={!canEdit}
                                            onChange={event =>
                                                setDraft({
                                                    ...draft,
                                                    defaultWeightGrams: Number(
                                                        banglaToAsciiDigits(event.target.value.trim()) || 0,
                                                    ),
                                                })
                                            }
                                        />
                                    </div>
                                    <span className="text-sm text-ink-muted">{c.grams}</span>
                                </div>
                            )}
                        </Field>
                    </div>
                    <p className="text-[13px] text-ink-muted">{c2.rulesHint}</p>
                    <div className="space-y-3 border-t border-line pt-4">
                        <h3 className="text-sm font-medium">{c2.districtRules}</h3>
                        {districtRules.map(([districtId, rule], index) => (
                            <div key={districtId} className="flex flex-wrap items-end gap-3">
                                <Field label={c2.district}>
                                    {control => (
                                        <Select
                                            {...control}
                                            className="w-48"
                                            value={districtId}
                                            disabled={!canEdit}
                                            onChange={event =>
                                                setDistrictRules(
                                                    districtRules.map((entry, at) =>
                                                        at === index ? [event.target.value, rule] : entry,
                                                    ),
                                                )
                                            }
                                        >
                                            {districts
                                                .filter(
                                                    district =>
                                                        district.id === districtId ||
                                                        !(district.id in draft.defaultByDistrict),
                                                )
                                                .map(district => (
                                                    <option key={district.id} value={district.id}>
                                                        {district.name}
                                                    </option>
                                                ))}
                                        </Select>
                                    )}
                                </Field>
                                <Field label={c2.districtRule}>
                                    {control => (
                                        <Select
                                            {...control}
                                            className="w-64"
                                            value={rule}
                                            disabled={!canEdit}
                                            onChange={event =>
                                                setDistrictRules(
                                                    districtRules.map((entry, at) =>
                                                        at === index
                                                            ? [
                                                                  districtId,
                                                                  event.target.value as DefaultCourierRule,
                                                              ]
                                                            : entry,
                                                    ),
                                                )
                                            }
                                        >
                                            {ruleOptions}
                                        </Select>
                                    )}
                                </Field>
                                {canEdit && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        onClick={() =>
                                            setDistrictRules(districtRules.filter((_, at) => at !== index))
                                        }
                                    >
                                        {c2.removeDistrict}
                                    </Button>
                                )}
                            </div>
                        ))}
                        {canEdit &&
                            freeDistricts.length > 0 &&
                            districtRules.length < COURIER_LIMITS.districtRules && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    onClick={() =>
                                        setDistrictRules([
                                            ...districtRules,
                                            [freeDistricts[0]!.id, 'cheapest'],
                                        ])
                                    }
                                >
                                    {c2.addDistrict}
                                </Button>
                            )}
                    </div>
                </CollapsibleCard>
                <CollapsibleCard
                    title={c2.charges}
                    forceOpen={Object.keys(errors).some(path => path.startsWith('charges'))}
                >
                    <p className="text-[13px] text-ink-muted">{c2.chargesHint}</p>
                    {enabledCouriers.length === 0 && (
                        <p className="text-sm text-ink-muted">{c2.chargesNone}</p>
                    )}
                    {enabledCouriers.map(courier => (
                        <ChargesGrid
                            key={courier}
                            courier={courier}
                            title={name(courier)}
                            draft={draft}
                            setDraft={setDraft}
                            disabled={!canEdit}
                        />
                    ))}
                </CollapsibleCard>
                <CollapsibleCard title={c2.scoreTitle}>
                    <p className="text-[13px] text-ink-muted">{c2.scoreHint}</p>
                    <div className="space-y-3">
                        {COURIERS.map(courier => (
                            <Switch
                                key={courier}
                                label={c2.scoreOn(name(courier))}
                                checked={draft.fraudCheck[courier]}
                                disabled={!canEdit}
                                onChange={checked =>
                                    setDraft({
                                        ...draft,
                                        fraudCheck: { ...draft.fraudCheck, [courier]: checked },
                                    })
                                }
                            />
                        ))}
                    </div>
                </CollapsibleCard>
                {canEdit && (
                    <SaveBar
                        dirty={dirty}
                        saving={save.isPending}
                        saveLabel={m.settings.save}
                        onDiscard={discard}
                    />
                )}
            </form>

            {canEdit && setup.keyringConfigured && (
                <div className="mt-6 space-y-4">
                    {setup.credentials.map(view => (
                        <CredentialsCard
                            key={`${view.courier}-${view.mode}`}
                            view={view}
                            onSaved={() => void queryClient.invalidateQueries({ queryKey: ['courierSetup'] })}
                        />
                    ))}
                    {setup.webhooks
                        .filter(hook => hook.url)
                        .map(hook => (
                            <Card key={hook.courier}>
                                <CardHeader
                                    title={c.webhook(name(hook.courier))}
                                    description={c.webhookHint(name(hook.courier))}
                                />
                                <CardBody className="space-y-2 text-sm">
                                    <p>
                                        {c.webhookUrl}:{' '}
                                        <span className="font-mono break-all">{hook.url}</span>
                                    </p>
                                    <p>
                                        {c.webhookSecret}:{' '}
                                        <span className="font-mono break-all">{hook.secret}</span>
                                    </p>
                                </CardBody>
                            </Card>
                        ))}
                </div>
            )}
        </Page>
    );
}

/**
 * One courier's charges by delivery zone. A courier with an API has one charge per zone; a courier
 * booked by hand also has an express charge.
 */
function ChargesGrid({
    courier,
    title,
    draft,
    setDraft,
    disabled,
}: {
    courier: AnyCourier;
    title: string;
    draft: CourierSettings;
    setDraft(next: CourierSettings): void;
    disabled: boolean;
}) {
    const { messages: m } = useI18n();
    const c2 = m.couriers2.settings;
    const services = isManualCourier(courier) ? COURIER_SERVICES : (['regular'] as const);
    return (
        <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{title}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
                {SHIPPING_ZONES.flatMap(zone =>
                    services.map(service => (
                        <Field
                            key={`${zone}-${service}`}
                            label={
                                services.length > 1
                                    ? `${m.delivery.zones[zone]} (${c2[service]})`
                                    : m.delivery.zones[zone]
                            }
                        >
                            {control => (
                                <TakaInput
                                    {...control}
                                    aria-label={c2.chargeLabel(title, m.delivery.zones[zone], c2[service])}
                                    value={draft.charges[courier][zone][service] || null}
                                    disabled={disabled}
                                    onChange={value =>
                                        setDraft({
                                            ...draft,
                                            charges: {
                                                ...draft.charges,
                                                [courier]: {
                                                    ...draft.charges[courier],
                                                    [zone]: {
                                                        ...draft.charges[courier][zone],
                                                        [service]: value ?? 0,
                                                    },
                                                },
                                            },
                                        })
                                    }
                                />
                            )}
                        </Field>
                    )),
                )}
            </div>
        </fieldset>
    );
}

function CredentialsCard({ view, onSaved }: { view: CredentialsView; onSaved(): void }) {
    const { messages: m } = useI18n();
    const c = m.couriers.settings;
    const toast = useToast();
    const [values, setValues] = useState<Record<string, string>>({});
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [tested, setTested] = useState<{ ok: boolean; message: string | null } | null>(null);
    const save = useMutation({
        mutationFn: () =>
            adminApi<{
                saveBdCourierCredentials: {
                    credentials: { complete: boolean } | null;
                    errors: Array<{ path: string; code: string }>;
                };
            }>(SAVE, { courier: view.courier, mode: view.mode, input: values }).then(
                r => r.saveBdCourierCredentials,
            ),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (result.credentials) {
                setValues({});
                setTested(null);
                toast.success(c.credentialsSaved);
                onSaved();
            } else {
                toast.error(m.settings.fixErrors);
            }
        },
        onError: () => toast.error(m.errors.generic),
    });
    const test = useMutation({
        mutationFn: () =>
            adminApi<{ testBdCourierConnection: { ok: boolean; message: string | null } }>(TEST, {
                courier: view.courier,
                mode: view.mode,
            }).then(r => r.testBdCourierConnection),
        onSuccess: setTested,
        onError: () => toast.error(m.errors.generic),
    });
    const courierName = m.couriers.names[view.courier] ?? view.courier;
    return (
        <Card>
            <CardHeader
                title={c.credentials(courierName, c.modes[view.mode] ?? view.mode)}
                description={c.credentialsHint}
            />
            <CardBody>
                <form
                    className="space-y-4"
                    onSubmit={event => {
                        event.preventDefault();
                        save.mutate();
                    }}
                >
                    <div className="grid gap-4 sm:grid-cols-2">
                        {COURIER_CREDENTIAL_FIELDS[view.courier].map(field => {
                            const saved = view.fields.find(item => item.name === field);
                            const secret = saved?.value === null || saved?.value === undefined;
                            return (
                                <Field
                                    key={field}
                                    label={c.fields[field] ?? field}
                                    hint={
                                        saved?.saved
                                            ? saved.value
                                                ? `${c.saved}: ${saved.value}`
                                                : c.saved
                                            : c.notSaved
                                    }
                                    error={errors[field]}
                                >
                                    {control => (
                                        <Input
                                            {...control}
                                            type={secret ? 'password' : 'text'}
                                            autoComplete="off"
                                            value={values[field] ?? ''}
                                            onChange={event =>
                                                setValues({ ...values, [field]: event.target.value })
                                            }
                                        />
                                    )}
                                </Field>
                            );
                        })}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button type="submit" loading={save.isPending}>
                            {c.saveCredentials}
                        </Button>
                        <Button
                            type="button"
                            variant="secondary"
                            loading={test.isPending}
                            disabled={!view.complete}
                            onClick={() => test.mutate()}
                        >
                            {c.test}
                        </Button>
                    </div>
                    {tested && (
                        <Alert tone={tested.ok ? 'info' : 'error'}>
                            {tested.ok ? c.testOk : c.testFailed(tested.message ?? '')}
                        </Alert>
                    )}
                </form>
            </CardBody>
        </Card>
    );
}
