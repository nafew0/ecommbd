import { COUPON_TYPES, type CouponStatus, type CouponType } from '@ecommbd/shared/promotions';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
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
    id wooId code name automatic type value buyQuantity minimumOrder productIds collectionIds
    firstOrderOnly perPhoneLimit totalLimit used enabled startsAtDhaka endsAtDhaka status editable reviewNotes
`;

interface Coupon {
    id: string | null;
    wooId: string | null;
    code: string | null;
    name: string;
    automatic: boolean;
    type: CouponType;
    /** fixed and buyX: poisha. percent: the percentage. */
    value: number;
    buyQuantity: number;
    minimumOrder: number;
    productIds: string[];
    collectionIds: string[];
    firstOrderOnly: boolean;
    perPhoneLimit: number;
    totalLimit: number;
    used: number;
    enabled: boolean;
    startsAtDhaka: string;
    endsAtDhaka: string;
    status: CouponStatus;
    editable: boolean;
    reviewNotes: string[];
}

const emptyCoupon = (automatic: boolean): Coupon => ({
    id: null,
    wooId: null,
    code: '',
    name: '',
    automatic,
    type: 'fixed',
    value: 0,
    buyQuantity: 2,
    minimumOrder: 0,
    productIds: [],
    collectionIds: [],
    firstOrderOnly: false,
    perPhoneLimit: 0,
    totalLimit: 0,
    used: 0,
    enabled: true,
    startsAtDhaka: '',
    endsAtDhaka: '',
    status: 'active',
    editable: true,
    reviewNotes: [],
});

/** A whole number typed in either digits; 0 when empty. */
const count = (text: string) => {
    const digits = text.replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit))).replace(/\D/g, '');
    return digits ? Math.min(Number(digits), 1_000_000) : 0;
};

/**
 * One coupon or automatic offer (roadmap phase 26). The essentials come first: the code, what it
 * gives and whether it is on. Conditions, limits and dates are under "More options", which opens
 * by itself when any of them is set.
 */
export function CouponPage() {
    const { id } = useParams();
    const [params] = useSearchParams();
    const wooId = params.get('woo');
    const isNew = !id || id === 'new';
    const { messages: m } = useI18n();
    const c = m.coupons;
    const f = c.form;
    const digits = useDigits();
    const { can } = useAuth();
    const toast = useToast();
    const confirm = useConfirm();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const canEdit = can(isNew ? 'CreatePromotion' : 'UpdatePromotion');
    const query = useQuery({
        queryKey: ['coupons', 'one', id, wooId],
        enabled: !isNew || !!wooId,
        queryFn: () =>
            isNew
                ? adminApi<{ bdWooCoupon: Coupon | null }>(
                      `query ($wooId: ID!) { bdWooCoupon(wooId: $wooId) { ${FIELDS} } }`,
                      { wooId },
                  ).then(result => result.bdWooCoupon)
                : adminApi<{ bdCoupon: Coupon | null }>(
                      `query ($id: ID!) { bdCoupon(id: $id) { ${FIELDS} } }`,
                      {
                          id,
                      },
                  ).then(result => result.bdCoupon),
    });
    const { draft, setDraft, load, dirty, discard } = useDraft<Coupon>(
        isNew && !wooId ? emptyCoupon(params.get('automatic') === '1') : null,
    );
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [picking, setPicking] = useState<'products' | 'collections' | null>(null);
    useEffect(() => {
        if (query.data && !draft) load(query.data);
    }, [query.data, draft]);
    const products = useProducts(draft?.productIds ?? []);
    const collections = useCollections();
    const save = useMutation({
        mutationFn: (coupon: Coupon) =>
            adminApi<{
                saveBdCoupon: { coupon: Coupon | null; errors: Array<{ path: string; code: string }> };
            }>(
                `mutation ($input: BdCouponInput!) { saveBdCoupon(input: $input) { coupon { ${FIELDS} } errors { path code } } }`,
                {
                    input: {
                        id: coupon.id,
                        wooId: coupon.id ? null : coupon.wooId,
                        automatic: coupon.automatic,
                        code: coupon.automatic ? null : coupon.code,
                        name: coupon.name,
                        type: coupon.type,
                        value: coupon.type === 'freeDelivery' ? 0 : coupon.value,
                        buyQuantity: coupon.buyQuantity,
                        minimumOrder: coupon.minimumOrder,
                        productIds: coupon.productIds,
                        collectionIds: coupon.collectionIds,
                        firstOrderOnly: coupon.firstOrderOnly,
                        perPhoneLimit: coupon.perPhoneLimit,
                        totalLimit: coupon.totalLimit,
                        enabled: coupon.enabled,
                        startsAtDhaka: coupon.startsAtDhaka,
                        endsAtDhaka: coupon.endsAtDhaka,
                    },
                },
            ).then(result => result.saveBdCoupon),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (!result.coupon) {
                toast.error(m.settings.fixErrors);
                return;
            }
            load(result.coupon);
            toast.success(f.saved);
            void queryClient.invalidateQueries({ queryKey: ['coupons'] });
            if (isNew) navigate(`/marketing/coupons/${result.coupon.id}`, { replace: true });
        },
        onError: () => toast.error(m.errors.generic),
    });
    const back = { to: `/marketing/coupons${draft?.automatic ? '?kind=automatic' : ''}`, label: c.back };
    if ((!isNew || wooId) && query.data === null) {
        return (
            <Page width="narrow">
                <PageHeader back={back} title={c.title} />
                <Alert>{c.notFound}</Alert>
            </Page>
        );
    }
    if (!draft) return <PageSkeleton />;
    const set = (patch: Partial<Coupon>) => setDraft({ ...draft, ...patch });
    const error = (path: string) => (errors[path] ? (c.errors[errors[path]] ?? c.errors.invalid) : undefined);
    const shown = draft.automatic ? draft.name : (draft.code ?? '');
    const remove = async () => {
        if (!draft.id) return;
        const ok = await confirm({
            title: f.deleteTitle(shown),
            body: f.deleteBody,
            confirmLabel: m.common.delete,
            danger: true,
        });
        if (!ok) return;
        await adminApi('mutation ($id: ID!) { deleteBdCoupon(id: $id) }', { id: draft.id }).then(
            () => {
                toast.success(f.deleted);
                void queryClient.invalidateQueries({ queryKey: ['coupons'] });
                navigate(back.to);
            },
            () => toast.error(m.errors.generic),
        );
    };
    const editable = canEdit && draft.editable;
    const conditionsSet =
        draft.minimumOrder > 0 ||
        draft.productIds.length > 0 ||
        draft.collectionIds.length > 0 ||
        draft.firstOrderOnly ||
        draft.perPhoneLimit > 0 ||
        draft.totalLimit > 0 ||
        !!draft.startsAtDhaka ||
        !!draft.endsAtDhaka;
    const conditionError = [
        'minimumOrder',
        'productIds',
        'collectionIds',
        'perPhoneLimit',
        'totalLimit',
        'startsAtDhaka',
        'endsAtDhaka',
    ].some(path => errors[path]);
    const productNames = draft.productIds.map(productId => products.data?.get(productId)?.name ?? '…');
    const collectionNames = draft.collectionIds.map(collectionId => {
        const found = collections.data?.find(collection => collection.id === collectionId);
        return found ? collectionLabel(found) : '…';
    });
    return (
        <Page width="narrow">
            <PageHeader
                back={back}
                title={isNew ? (draft.automatic ? f.newAutomatic : f.newCoupon) : shown}
                description={draft.id ? f.usedTimes(String(draft.used)) : undefined}
                badges={draft.id ? <Badge>{c.statuses[draft.status]}</Badge> : undefined}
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
            <div className="mb-4 space-y-2">
                {!canEdit && <Alert>{m.settings.readOnly}</Alert>}
                {!draft.editable && <Alert tone="warning">{f.notEditable}</Alert>}
                {!draft.id && draft.wooId && (
                    <Alert tone="warning">
                        <strong className="block">{f.reviewTitle}</strong>
                        {f.reviewBody}
                        {draft.reviewNotes.length > 0 && (
                            <span className="mt-1 block">
                                {f.reviewNotes}{' '}
                                {draft.reviewNotes.map(note => f.reviewNote[note] ?? note).join(', ')}
                            </span>
                        )}
                    </Alert>
                )}
            </div>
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
                        {isNew && !draft.wooId && (
                            <Field label={f.kind} hint={f.kindFixedHint}>
                                {control => (
                                    <Select
                                        {...control}
                                        value={draft.automatic ? 'automatic' : 'coupon'}
                                        onChange={event =>
                                            set({ automatic: event.target.value === 'automatic' })
                                        }
                                    >
                                        <option value="coupon">{f.kindCoupon}</option>
                                        <option value="automatic">{f.kindAutomatic}</option>
                                    </Select>
                                )}
                            </Field>
                        )}
                        {!draft.automatic && (
                            <Field label={f.code} hint={f.codeHint} errorMessage={error('code')}>
                                {control => (
                                    <Input
                                        {...control}
                                        maxLength={40}
                                        autoCapitalize="characters"
                                        autoComplete="off"
                                        value={draft.code ?? ''}
                                        disabled={!editable}
                                        onChange={event => set({ code: event.target.value.toUpperCase() })}
                                    />
                                )}
                            </Field>
                        )}
                        {draft.automatic && (
                            <Field label={f.name} hint={f.nameHint} errorMessage={error('name')}>
                                {control => (
                                    <Input
                                        {...control}
                                        maxLength={80}
                                        value={draft.name}
                                        disabled={!editable}
                                        onChange={event => set({ name: event.target.value })}
                                    />
                                )}
                            </Field>
                        )}
                        <Field label={f.type} errorMessage={error('type')}>
                            {control => (
                                <Select
                                    {...control}
                                    value={draft.type}
                                    disabled={!editable}
                                    onChange={event =>
                                        set({ type: event.target.value as CouponType, value: 0 })
                                    }
                                >
                                    {COUPON_TYPES.map(type => (
                                        <option key={type} value={type}>
                                            {c.types[type]}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </Field>
                        {draft.type === 'buyX' && (
                            <Field label={f.buyQuantity} hint={f.buyHint} errorMessage={error('buyQuantity')}>
                                {control => (
                                    <Input
                                        {...control}
                                        inputMode="numeric"
                                        className="w-28"
                                        value={draft.buyQuantity ? digits(draft.buyQuantity) : ''}
                                        disabled={!editable}
                                        onChange={event =>
                                            set({ buyQuantity: Math.min(count(event.target.value), 1000) })
                                        }
                                    />
                                )}
                            </Field>
                        )}
                        {(draft.type === 'fixed' || draft.type === 'buyX') && (
                            <Field label={f.amount} errorMessage={error('value')}>
                                {control => (
                                    <TakaInput
                                        {...control}
                                        value={draft.value || null}
                                        disabled={!editable}
                                        onChange={value => set({ value: value ?? 0 })}
                                    />
                                )}
                            </Field>
                        )}
                        {draft.type === 'percent' && (
                            <Field label={f.percent} hint={f.percentHint} errorMessage={error('value')}>
                                {control => (
                                    <Input
                                        {...control}
                                        type="number"
                                        min={0}
                                        max={100}
                                        step="0.01"
                                        inputMode="decimal"
                                        className="w-28"
                                        value={draft.value || ''}
                                        disabled={!editable}
                                        onChange={event => set({ value: Number(event.target.value) || 0 })}
                                    />
                                )}
                            </Field>
                        )}
                        <Switch
                            label={f.enabled}
                            description={f.enabledHint}
                            checked={draft.enabled}
                            disabled={!canEdit}
                            onChange={enabled => set({ enabled })}
                        />
                        <MoreFields
                            label={f.more}
                            summary={f.moreSummary}
                            forceOpen={conditionsSet || conditionError}
                        >
                            <Field
                                label={f.minimumOrder}
                                hint={f.minimumHint}
                                errorMessage={error('minimumOrder')}
                                optional
                            >
                                {control => (
                                    <TakaInput
                                        {...control}
                                        value={draft.minimumOrder || null}
                                        disabled={!editable}
                                        onChange={value => set({ minimumOrder: value ?? 0 })}
                                    />
                                )}
                            </Field>
                            <Field label={f.products} errorMessage={error('productIds')} optional>
                                {() => (
                                    <div className="space-y-2">
                                        <p className="text-sm text-ink-muted">
                                            {productNames.length ? productNames.join(', ') : f.allProducts}
                                        </p>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            disabled={!editable}
                                            onClick={() => setPicking('products')}
                                        >
                                            {f.chooseProducts}
                                        </Button>
                                    </div>
                                )}
                            </Field>
                            <Field label={f.collections} errorMessage={error('collectionIds')} optional>
                                {() => (
                                    <div className="space-y-2">
                                        {collectionNames.length > 0 && (
                                            <p className="text-sm text-ink-muted">
                                                {collectionNames.join(', ')}
                                            </p>
                                        )}
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            disabled={!editable}
                                            onClick={() => setPicking('collections')}
                                        >
                                            {f.chooseCollections}
                                        </Button>
                                    </div>
                                )}
                            </Field>
                            <Switch
                                label={f.firstOrderOnly}
                                description={f.firstOrderHint}
                                checked={draft.firstOrderOnly}
                                disabled={!editable}
                                onChange={firstOrderOnly => set({ firstOrderOnly })}
                            />
                            <div className="grid gap-4 sm:grid-cols-2">
                                <Field
                                    label={f.perPhoneLimit}
                                    hint={f.perPhoneHint}
                                    errorMessage={error('perPhoneLimit')}
                                    optional
                                >
                                    {control => (
                                        <Input
                                            {...control}
                                            inputMode="numeric"
                                            value={draft.perPhoneLimit ? digits(draft.perPhoneLimit) : ''}
                                            disabled={!editable}
                                            onChange={event =>
                                                set({ perPhoneLimit: count(event.target.value) })
                                            }
                                        />
                                    )}
                                </Field>
                                <Field
                                    label={f.totalLimit}
                                    hint={f.totalHint}
                                    errorMessage={error('totalLimit')}
                                    optional
                                >
                                    {control => (
                                        <Input
                                            {...control}
                                            inputMode="numeric"
                                            value={draft.totalLimit ? digits(draft.totalLimit) : ''}
                                            disabled={!editable}
                                            onChange={event => set({ totalLimit: count(event.target.value) })}
                                        />
                                    )}
                                </Field>
                                <Field
                                    label={f.startsAt}
                                    hint={f.datesHint}
                                    errorMessage={error('startsAtDhaka')}
                                    optional
                                >
                                    {control => (
                                        <Input
                                            {...control}
                                            type="datetime-local"
                                            value={draft.startsAtDhaka}
                                            disabled={!editable}
                                            onChange={event => set({ startsAtDhaka: event.target.value })}
                                        />
                                    )}
                                </Field>
                                <Field
                                    label={f.endsAt}
                                    hint={f.datesHint}
                                    errorMessage={error('endsAtDhaka')}
                                    optional
                                >
                                    {control => (
                                        <Input
                                            {...control}
                                            type="datetime-local"
                                            value={draft.endsAtDhaka}
                                            disabled={!editable}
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
            {picking === 'products' && (
                <ProductPickerDialog
                    open
                    onClose={() => setPicking(null)}
                    selected={draft.productIds}
                    max={100}
                    onDone={productIds => {
                        set({ productIds });
                        setPicking(null);
                    }}
                />
            )}
            {picking === 'collections' && (
                <CollectionPickerDialog
                    open
                    onClose={() => setPicking(null)}
                    selected={draft.collectionIds}
                    max={100}
                    onDone={collectionIds => {
                        set({ collectionIds });
                        setPicking(null);
                    }}
                />
            )}
        </Page>
    );
}
