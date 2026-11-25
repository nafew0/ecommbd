import type { CouponStatus } from '@ecommbd/shared/promotions';
import {
    QUANTITY_OFFER_LIMITS,
    QUANTITY_OFFER_SCOPES,
    type QuantityOfferScope,
    type QuantityPriceType,
} from '@ecommbd/shared/quantity-offers';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import {
    collectionLabel,
    CollectionPickerDialog,
    ProductPickerDialog,
    useCollections,
    useProducts,
} from '../components/design/pickers';
import { Field } from '../components/form/field';
import { TakaInput, useDigits } from '../components/form/inputs';
import { Button } from '../components/ui/button';
import { MoreFields } from '../components/ui/disclosure';
import { Input, Select } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, PageSkeleton } from '../components/ui/misc';
import { SaveBar } from '../components/ui/save-bar';
import { Switch } from '../components/ui/switch';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useConfirm } from '../lib/confirm';
import { errorMap } from '../lib/form';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useDraft } from '../lib/use-draft';

const FIELDS = `
    id name scope priceType productIds collectionIds
    options { quantity value labelBn labelEn isDefault }
    enabled startsAtDhaka endsAtDhaka status
`;

interface Option {
    quantity: number;
    /** total: poisha for that many pieces. percent: the percentage off. */
    value: number;
    labelBn: string;
    labelEn: string;
    isDefault: boolean;
}

interface Offer {
    id: string | null;
    name: string;
    scope: QuantityOfferScope;
    priceType: QuantityPriceType;
    productIds: string[];
    collectionIds: string[];
    options: Option[];
    enabled: boolean;
    startsAtDhaka: string;
    endsAtDhaka: string;
    status: CouponStatus;
}

const option = (quantity: number, isDefault = false): Option => ({
    quantity,
    value: 0,
    labelBn: '',
    labelEn: '',
    isDefault,
});

const emptyOffer = (): Offer => ({
    id: null,
    name: '',
    scope: 'product',
    priceType: 'total',
    productIds: [],
    collectionIds: [],
    options: [option(1), option(2, true)],
    enabled: true,
    startsAtDhaka: '',
    endsAtDhaka: '',
    status: 'active',
});

/** A whole number typed in either digits; 0 when empty. */
const count = (text: string) => {
    const digits = text.replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit))).replace(/\D/g, '');
    return digits ? Math.min(Number(digits), QUANTITY_OFFER_LIMITS.maxQuantity) : 0;
};

/**
 * One quantity offer (roadmap phase 26). The essentials come first: its name, what it is for and
 * the options with their prices. The labels beside options and the dates are under "More", which
 * opens by itself when any of them is set.
 */
export function QuantityOfferPage() {
    const { id } = useParams();
    const isNew = !id || id === 'new';
    const { messages: m } = useI18n();
    const q = m.quantityOffers;
    const f = q.form;
    const digits = useDigits();
    const { can } = useAuth();
    const toast = useToast();
    const confirm = useConfirm();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const canEdit = can(isNew ? 'CreatePromotion' : 'UpdatePromotion');
    const query = useQuery({
        queryKey: ['quantityOffers', 'one', id],
        enabled: !isNew,
        queryFn: () =>
            adminApi<{ bdQuantityOffer: Offer | null }>(
                `query ($id: ID!) { bdQuantityOffer(id: $id) { ${FIELDS} } }`,
                { id },
            ).then(result => result.bdQuantityOffer),
    });
    const { draft, setDraft, load, dirty, discard } = useDraft<Offer>(isNew ? emptyOffer() : null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [picking, setPicking] = useState<'product' | 'categories' | null>(null);
    useEffect(() => {
        if (query.data && !draft) load(query.data);
    }, [query.data, draft]);
    const products = useProducts(draft?.productIds ?? []);
    const collections = useCollections();
    const save = useMutation({
        mutationFn: (offer: Offer) =>
            adminApi<{
                saveBdQuantityOffer: { offer: Offer | null; errors: Array<{ path: string; code: string }> };
            }>(
                `mutation ($input: BdQuantityOfferInput!) { saveBdQuantityOffer(input: $input) { offer { ${FIELDS} } errors { path code } } }`,
                {
                    input: {
                        id: offer.id,
                        name: offer.name,
                        scope: offer.scope,
                        priceType: offer.priceType,
                        productIds: offer.scope === 'product' ? offer.productIds : [],
                        collectionIds: offer.scope === 'categories' ? offer.collectionIds : [],
                        options: offer.options,
                        enabled: offer.enabled,
                        startsAtDhaka: offer.startsAtDhaka,
                        endsAtDhaka: offer.endsAtDhaka,
                    },
                },
            ).then(result => result.saveBdQuantityOffer),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (!result.offer) {
                toast.error(m.settings.fixErrors);
                return;
            }
            load(result.offer);
            toast.success(f.saved);
            void queryClient.invalidateQueries({ queryKey: ['quantityOffers'] });
            if (isNew) navigate(`/marketing/quantity-offers/${result.offer.id}`, { replace: true });
        },
        onError: () => toast.error(m.errors.generic),
    });
    const back = { to: '/marketing/quantity-offers', label: q.back };
    if (!isNew && query.data === null) {
        return (
            <Page width="narrow">
                <PageHeader back={back} title={q.title} />
                <Alert>{q.notFound}</Alert>
            </Page>
        );
    }
    if (!draft) return <PageSkeleton />;
    const set = (patch: Partial<Offer>) => setDraft({ ...draft, ...patch });
    const setOption = (index: number, patch: Partial<Option>) =>
        set({ options: draft.options.map((item, at) => (at === index ? { ...item, ...patch } : item)) });
    const remove = async () => {
        if (!draft.id) return;
        const ok = await confirm({
            title: f.deleteTitle(draft.name),
            body: f.deleteBody,
            confirmLabel: m.common.delete,
            danger: true,
        });
        if (!ok) return;
        await adminApi('mutation ($id: ID!) { deleteBdQuantityOffer(id: $id) }', { id: draft.id }).then(
            () => {
                toast.success(f.deleted);
                void queryClient.invalidateQueries({ queryKey: ['quantityOffers'] });
                navigate(back.to);
            },
            () => toast.error(m.errors.generic),
        );
    };
    const productName = draft.productIds[0] ? (products.data?.get(draft.productIds[0])?.name ?? '…') : null;
    const collectionNames = draft.collectionIds.map(collectionId => {
        const found = collections.data?.find(collection => collection.id === collectionId);
        return found ? collectionLabel(found) : '…';
    });
    const moreSet =
        !!draft.startsAtDhaka ||
        !!draft.endsAtDhaka ||
        draft.options.some(item => item.labelBn || item.labelEn);
    const moreError = ['startsAtDhaka', 'endsAtDhaka'].some(path => errors[path]);
    const nextQuantity = Math.max(0, ...draft.options.map(item => item.quantity)) + 1;
    return (
        <Page width="narrow">
            <PageHeader
                back={back}
                title={isNew ? f.newTitle : draft.name}
                badges={draft.id ? <Badge>{q.statuses[draft.status]}</Badge> : undefined}
                menu={
                    draft.id && can('DeletePromotion')
                        ? [
                              {
                                  label: m.common.delete,
                                  icon: <Trash2 className="size-4" aria-hidden />,
                                  tone: 'danger',
                                  onSelect: () => void remove(),
                              },
                          ]
                        : undefined
                }
            />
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
                    <CardHeader title={f.basics} />
                    <CardBody>
                        <Field label={f.name} hint={f.nameHint} error={errors.name}>
                            {control => (
                                <Input
                                    {...control}
                                    maxLength={QUANTITY_OFFER_LIMITS.name}
                                    value={draft.name}
                                    disabled={!canEdit}
                                    onChange={event => set({ name: event.target.value })}
                                />
                            )}
                        </Field>
                        <Field label={f.scope} error={errors.scope}>
                            {control => (
                                <Select
                                    {...control}
                                    value={draft.scope}
                                    disabled={!canEdit}
                                    onChange={event => {
                                        const scope = event.target.value as QuantityOfferScope;
                                        // A price for the pieces together only fits one product.
                                        const priceType = scope === 'product' ? draft.priceType : 'percent';
                                        set({
                                            scope,
                                            priceType,
                                            options:
                                                priceType === draft.priceType
                                                    ? draft.options
                                                    : draft.options.map(item => ({ ...item, value: 0 })),
                                        });
                                    }}
                                >
                                    {QUANTITY_OFFER_SCOPES.map(scope => (
                                        <option key={scope} value={scope}>
                                            {f.scopes[scope]}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </Field>
                        {draft.scope === 'product' && (
                            <Field label={f.product} error={errors.productIds}>
                                {() => (
                                    <div className="space-y-2">
                                        <p className="text-sm text-ink-muted">{productName ?? f.noProduct}</p>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            disabled={!canEdit}
                                            onClick={() => setPicking('product')}
                                        >
                                            {productName ? f.changeProduct : f.chooseProduct}
                                        </Button>
                                    </div>
                                )}
                            </Field>
                        )}
                        {draft.scope === 'categories' && (
                            <Field label={f.categories} error={errors.collectionIds}>
                                {() => (
                                    <div className="space-y-2">
                                        <p className="text-sm text-ink-muted">
                                            {collectionNames.length
                                                ? collectionNames.join(', ')
                                                : f.noCategories}
                                        </p>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            disabled={!canEdit}
                                            onClick={() => setPicking('categories')}
                                        >
                                            {f.chooseCategories}
                                        </Button>
                                    </div>
                                )}
                            </Field>
                        )}
                        {draft.scope === 'product' ? (
                            <Field
                                label={f.priceType}
                                hint={draft.priceType === 'total' ? f.totalHint : undefined}
                                error={errors.priceType}
                            >
                                {control => (
                                    <Select
                                        {...control}
                                        value={draft.priceType}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            set({
                                                priceType: event.target.value as QuantityPriceType,
                                                options: draft.options.map(item => ({ ...item, value: 0 })),
                                            })
                                        }
                                    >
                                        <option value="total">{f.priceTypes.total}</option>
                                        <option value="percent">{f.priceTypes.percent}</option>
                                    </Select>
                                )}
                            </Field>
                        ) : (
                            <p className="text-sm text-ink-muted">{f.percentOnly}</p>
                        )}
                        <Switch
                            label={f.enabled}
                            description={f.enabledHint}
                            checked={draft.enabled}
                            disabled={!canEdit}
                            onChange={enabled => set({ enabled })}
                        />
                    </CardBody>
                </Card>
                <Card>
                    <CardHeader title={f.options} description={f.optionsHint} />
                    <CardBody>
                        {errors.options && (
                            <Alert tone="error">
                                {(m.errors as Record<string, string>)[errors.options] ?? m.errors.invalid}
                            </Alert>
                        )}
                        {draft.options.map((item, index) => (
                            <fieldset
                                key={index}
                                className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-start gap-3 border-t border-line pt-4 first:border-t-0 first:pt-0"
                            >
                                <legend className="sr-only">{f.option(digits(index + 1))}</legend>
                                <Field label={f.quantity} error={errors[`options.${index}.quantity`]}>
                                    {control => (
                                        <Input
                                            {...control}
                                            inputMode="numeric"
                                            value={item.quantity ? digits(item.quantity) : ''}
                                            disabled={!canEdit}
                                            onChange={event =>
                                                setOption(index, { quantity: count(event.target.value) })
                                            }
                                        />
                                    )}
                                </Field>
                                {draft.priceType === 'total' ? (
                                    <Field label={f.price} error={errors[`options.${index}.value`]}>
                                        {control => (
                                            <TakaInput
                                                {...control}
                                                value={item.value || null}
                                                disabled={!canEdit}
                                                onChange={value => setOption(index, { value: value ?? 0 })}
                                            />
                                        )}
                                    </Field>
                                ) : (
                                    <Field label={f.percent} error={errors[`options.${index}.value`]}>
                                        {control => (
                                            <Input
                                                {...control}
                                                type="number"
                                                min={0}
                                                max={99}
                                                step="0.01"
                                                inputMode="decimal"
                                                value={item.value || ''}
                                                disabled={!canEdit}
                                                onChange={event =>
                                                    setOption(index, {
                                                        value: Number(event.target.value) || 0,
                                                    })
                                                }
                                            />
                                        )}
                                    </Field>
                                )}
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="mt-7"
                                    aria-label={`${f.removeOption}: ${f.option(digits(index + 1))}`}
                                    disabled={!canEdit || draft.options.length <= 1}
                                    onClick={() =>
                                        set({ options: draft.options.filter((_, at) => at !== index) })
                                    }
                                >
                                    <Trash2 className="size-4" aria-hidden />
                                </Button>
                                <label className="col-span-3 flex min-h-8 items-center gap-2 text-sm">
                                    <input
                                        type="radio"
                                        name="default-option"
                                        className="size-4 accent-accent"
                                        checked={item.isDefault}
                                        disabled={!canEdit}
                                        onChange={() =>
                                            set({
                                                options: draft.options.map((other, at) => ({
                                                    ...other,
                                                    isDefault: at === index,
                                                })),
                                            })
                                        }
                                    />
                                    {f.isDefault}
                                </label>
                            </fieldset>
                        ))}
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={!canEdit || draft.options.length >= QUANTITY_OFFER_LIMITS.options}
                            onClick={() => set({ options: [...draft.options, option(nextQuantity)] })}
                        >
                            <Plus className="size-4" aria-hidden /> {f.addOption}
                        </Button>
                        <MoreFields label={f.more} summary={f.moreSummary} forceOpen={moreSet || moreError}>
                            <div>
                                <p className="font-medium">{f.labels}</p>
                                <p className="text-sm text-ink-muted">{f.labelsHint}</p>
                            </div>
                            {draft.options.map((item, index) => {
                                const pieces = q.pieces(digits(item.quantity));
                                return (
                                    <div key={index} className="grid gap-4 sm:grid-cols-2">
                                        <Field label={f.labelBn(pieces)} optional>
                                            {control => (
                                                <Input
                                                    {...control}
                                                    maxLength={QUANTITY_OFFER_LIMITS.label}
                                                    value={item.labelBn}
                                                    disabled={!canEdit}
                                                    onChange={event =>
                                                        setOption(index, { labelBn: event.target.value })
                                                    }
                                                />
                                            )}
                                        </Field>
                                        <Field label={f.labelEn(pieces)} optional>
                                            {control => (
                                                <Input
                                                    {...control}
                                                    maxLength={QUANTITY_OFFER_LIMITS.label}
                                                    value={item.labelEn}
                                                    disabled={!canEdit}
                                                    onChange={event =>
                                                        setOption(index, { labelEn: event.target.value })
                                                    }
                                                />
                                            )}
                                        </Field>
                                    </div>
                                );
                            })}
                            <div className="grid gap-4 sm:grid-cols-2">
                                <Field
                                    label={f.startsAt}
                                    hint={f.datesHint}
                                    error={errors.startsAtDhaka}
                                    optional
                                >
                                    {control => (
                                        <Input
                                            {...control}
                                            type="datetime-local"
                                            value={draft.startsAtDhaka}
                                            disabled={!canEdit}
                                            onChange={event => set({ startsAtDhaka: event.target.value })}
                                        />
                                    )}
                                </Field>
                                <Field
                                    label={f.endsAt}
                                    hint={f.datesHint}
                                    error={errors.endsAtDhaka}
                                    optional
                                >
                                    {control => (
                                        <Input
                                            {...control}
                                            type="datetime-local"
                                            value={draft.endsAtDhaka}
                                            disabled={!canEdit}
                                            onChange={event => set({ endsAtDhaka: event.target.value })}
                                        />
                                    )}
                                </Field>
                            </div>
                        </MoreFields>
                    </CardBody>
                </Card>
                {canEdit && (
                    <SaveBar
                        dirty={dirty || isNew}
                        saving={save.isPending}
                        onDiscard={isNew ? undefined : discard}
                    />
                )}
            </form>
            {picking === 'product' && (
                <ProductPickerDialog
                    open
                    onClose={() => setPicking(null)}
                    selected={draft.productIds}
                    max={1}
                    onDone={productIds => {
                        set({ productIds: productIds.slice(-1) });
                        setPicking(null);
                    }}
                />
            )}
            {picking === 'categories' && (
                <CollectionPickerDialog
                    open
                    onClose={() => setPicking(null)}
                    selected={draft.collectionIds}
                    max={QUANTITY_OFFER_LIMITS.targets}
                    onDone={collectionIds => {
                        set({ collectionIds });
                        setPicking(null);
                    }}
                />
            )}
        </Page>
    );
}
