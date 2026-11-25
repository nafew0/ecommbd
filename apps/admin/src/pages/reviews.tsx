import { REVIEW_LIMITS, REVIEW_STATUSES, type ReviewStatus } from '@ecommbd/shared/reviews';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, MessageSquareText, Plus, Star, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ProductPickerDialog, useProducts } from '../components/design/pickers';
import { Field } from '../components/form/field';
import { useDigits } from '../components/form/inputs';
import { type Column, ListPage } from '../components/list-page';
import { ActionMenu } from '../components/ui/action-menu';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { CollapsibleCard } from '../components/ui/disclosure';
import { Input, Select, Textarea } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Badge, EmptyState, PageHeader } from '../components/ui/misc';
import { Switch } from '../components/ui/switch';
import { adminApi } from '../lib/api';
import { cn } from '../lib/cn';
import { errorMap } from '../lib/form';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

interface Review {
    id: string;
    productId: string;
    productName: string;
    orderNumber: string | null;
    rating: number;
    text: string;
    name: string;
    /** Masked by the server for staff without ReadCustomerContact. */
    phone: string | null;
    verified: boolean;
    status: ReviewStatus;
    holdReasons: string[];
    source: 'sms' | 'staff' | 'import';
    reviewedAt: string;
    photos: Array<{ id: string; preview: string }>;
}

interface Settings {
    autoPublishVerified: boolean;
    blockedWords: string[];
    builtInWords: string[];
}

const PAGE_SIZE = 25;

const LIST = `
    query Reviews($status: String, $skip: Int, $take: Int) {
        bdReviews(status: $status, skip: $skip, take: $take) {
            totalItems
            items {
                id productId productName orderNumber rating text name phone verified status holdReasons
                source reviewedAt photos { id preview }
            }
        }
        bdReviewCounts { pending approved rejected spam }
    }
`;

/** Five stars, the rating's filled; read out as "4 of 5". */
function Rating({ rating, label }: { rating: number; label: string }) {
    return (
        <span role="img" aria-label={label} className="inline-flex gap-0.5 align-middle">
            {[1, 2, 3, 4, 5].map(n => (
                <Star
                    key={n}
                    aria-hidden
                    className={cn('size-4', n <= rating ? 'fill-current text-ink' : 'text-line-strong')}
                />
            ))}
        </span>
    );
}

/**
 * Products → Reviews (roadmap phase 26): the reviews waiting to be read first, then the approved,
 * rejected and spam ones. One main action per row (approve); the rest sit in its "More" menu. The
 * settings, which most stores set once, are a closed card under the list.
 */
export function ReviewsPage() {
    const { messages: m } = useI18n();
    const r = m.reviews;
    const format = useFormat();
    const digits = useDigits();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [params, setParams] = useSearchParams();
    const status = REVIEW_STATUSES.find(value => value === params.get('tab')) ?? 'pending';
    const [page, setPage] = useState(1);
    const [adding, setAdding] = useState(false);
    const query = useQuery({
        queryKey: ['reviews', 'list', status, page],
        queryFn: () =>
            adminApi<{
                bdReviews: { totalItems: number; items: Review[] };
                bdReviewCounts: Record<ReviewStatus, number>;
            }>(LIST, { status, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
        placeholderData: keepPreviousData,
    });
    const change = useMutation({
        mutationFn: (input: { id: string; status: ReviewStatus }) =>
            adminApi<{ setBdReviewStatus: number }>(
                'mutation ($ids: [ID!]!, $status: String!) { setBdReviewStatus(ids: $ids, status: $status) }',
                { ids: [input.id], status: input.status },
            ),
        onSuccess: (_, input) => {
            toast.success(r.changed[input.status] ?? '');
            void queryClient.invalidateQueries({ queryKey: ['reviews'] });
        },
        onError: () => toast.error(m.errors.generic),
    });
    const counts = query.data?.bdReviewCounts;
    const columns: Column<Review>[] = [
        {
            key: 'review',
            header: r.columns.review,
            cell: row => (
                <div className="max-w-xl space-y-1.5 whitespace-normal">
                    <div className="flex flex-wrap items-center gap-2">
                        <Rating rating={row.rating} label={r.rating(digits(row.rating))} />
                        {row.verified ? (
                            <Badge tone="green">{r.verified}</Badge>
                        ) : (
                            <Badge>{r.sources[row.source]}</Badge>
                        )}
                    </div>
                    {/* Plain text: React escapes it, and line breaks show through CSS. */}
                    <p className={cn('whitespace-pre-line break-words', !row.text && 'text-ink-muted')}>
                        {row.text || r.noText}
                    </p>
                    {row.photos.length > 0 && (
                        <ul className="flex flex-wrap gap-2">
                            {row.photos.map(photo => (
                                <li key={photo.id}>
                                    <a href={photo.preview} target="_blank" rel="noreferrer">
                                        <img
                                            src={`${photo.preview}?preset=thumb`}
                                            alt={r.photo}
                                            width={64}
                                            height={64}
                                            loading="lazy"
                                            className="size-16 rounded-md border border-line object-cover"
                                        />
                                    </a>
                                </li>
                            ))}
                        </ul>
                    )}
                    {row.holdReasons.length > 0 && (
                        <p className="text-sm text-warn">
                            {r.held}{' '}
                            {row.holdReasons.map(reason => r.holdReasons[reason] ?? reason).join(', ')}
                        </p>
                    )}
                    <p className="text-sm text-ink-muted md:hidden">{row.productName || r.productGone}</p>
                </div>
            ),
        },
        {
            key: 'product',
            header: r.columns.product,
            hideOnMobile: true,
            cell: row => <span className="whitespace-normal">{row.productName || r.productGone}</span>,
        },
        {
            key: 'customer',
            header: r.columns.customer,
            cell: row => (
                <div className="whitespace-normal text-sm">
                    <p className="font-medium break-words">{row.name}</p>
                    {row.phone && <p className="tabular-nums text-ink-muted">{format.phone(row.phone)}</p>}
                    {row.orderNumber && <p className="text-ink-muted">{r.order(row.orderNumber)}</p>}
                    <p className="text-ink-muted">{format.date(row.reviewedAt)}</p>
                </div>
            ),
        },
        {
            key: 'actions',
            header: r.columns.actions,
            cell: row => {
                const to = (next: ReviewStatus) => () => change.mutate({ id: row.id, status: next });
                const others = [
                    row.status !== 'rejected' && {
                        label: r.reject,
                        icon: <X className="size-4" aria-hidden />,
                        onSelect: to('rejected'),
                    },
                    row.status !== 'spam' && { label: r.spam, onSelect: to('spam') },
                    row.status !== 'pending' && { label: r.backToWaiting, onSelect: to('pending') },
                ].filter(item => !!item);
                return (
                    <div className="flex flex-wrap items-center gap-2">
                        {row.status !== 'approved' && (
                            <Button size="sm" disabled={change.isPending} onClick={to('approved')}>
                                <Check className="size-4" aria-hidden /> {r.approve}
                            </Button>
                        )}
                        <ActionMenu items={others} size="sm" />
                    </div>
                );
            },
        },
    ];
    return (
        <Page width="full">
            <PageHeader
                title={r.title}
                description={r.description}
                actions={
                    <Button variant="secondary" onClick={() => setAdding(true)}>
                        <Plus className="size-4" aria-hidden /> {r.add}
                    </Button>
                }
            />
            <ListPage
                rows={query.data?.bdReviews.items ?? []}
                rowId={row => row.id}
                columns={columns}
                loading={query.isPending}
                tabs={{
                    items: REVIEW_STATUSES.map(key => ({
                        key,
                        label: r.tabs[key],
                        count: key === 'pending' ? counts?.pending : undefined,
                    })),
                    active: status,
                    onChange: key => {
                        setParams(key === 'pending' ? {} : { tab: key });
                        setPage(1);
                    },
                }}
                pagination={{
                    page,
                    pageSize: PAGE_SIZE,
                    total: query.data?.bdReviews.totalItems ?? 0,
                    onChange: setPage,
                }}
                empty={
                    <EmptyState
                        icon={<MessageSquareText className="size-6" aria-hidden />}
                        title={r.empty[status]}
                        body={r.emptyBody}
                    />
                }
            />
            <div className="mt-4">
                <ReviewSettings />
            </div>
            {adding && <AddReviewDialog onClose={() => setAdding(false)} />}
        </Page>
    );
}

/** "Publish verified reviews automatically" and the store's own blocked words. */
function ReviewSettings() {
    const { messages: m } = useI18n();
    const s = m.reviews.settings;
    const digits = useDigits();
    const toast = useToast();
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ['reviews', 'settings'],
        queryFn: () =>
            adminApi<{ bdReviewSettings: Settings }>(
                '{ bdReviewSettings { autoPublishVerified blockedWords builtInWords } }',
            ).then(result => result.bdReviewSettings),
    });
    const [auto, setAuto] = useState(false);
    const [words, setWords] = useState('');
    const [error, setError] = useState<string>();
    useEffect(() => {
        if (!query.data) return;
        setAuto(query.data.autoPublishVerified);
        setWords(query.data.blockedWords.join('\n'));
    }, [query.data]);
    const save = useMutation({
        mutationFn: () =>
            adminApi<{
                updateBdReviewSettings: {
                    settings: Settings | null;
                    errors: Array<{ path: string; code: string }>;
                };
            }>(
                `mutation ($input: BdReviewSettingsInput!) {
                    updateBdReviewSettings(input: $input) {
                        settings { autoPublishVerified blockedWords builtInWords }
                        errors { path code }
                    }
                }`,
                {
                    input: {
                        autoPublishVerified: auto,
                        blockedWords: words
                            .split('\n')
                            .map(word => word.trim())
                            .filter(Boolean),
                    },
                },
            ).then(result => result.updateBdReviewSettings),
        onSuccess: result => {
            if (!result.settings) {
                // Too many words, or one that is too long.
                setError(result.errors[0]?.path === 'blockedWords' ? 'tooMany' : 'tooLong');
                toast.error(m.settings.fixErrors);
                return;
            }
            setError(undefined);
            queryClient.setQueryData(['reviews', 'settings'], result.settings);
            toast.success(s.saved);
        },
        onError: () => toast.error(m.errors.generic),
    });
    return (
        <CollapsibleCard title={s.title} summary={s.summary}>
            <form
                className="space-y-4"
                onSubmit={event => {
                    event.preventDefault();
                    save.mutate();
                }}
            >
                <Switch
                    label={s.autoPublish}
                    description={s.autoPublishHint}
                    checked={auto}
                    onChange={setAuto}
                />
                <Field label={s.blockedWords} hint={s.blockedWordsHint} error={error} optional>
                    {control => (
                        <Textarea
                            {...control}
                            rows={4}
                            value={words}
                            onChange={event => setWords(event.target.value)}
                        />
                    )}
                </Field>
                <p className="text-sm text-ink-muted">
                    {s.builtIn(digits(query.data?.builtInWords.length ?? 0))}
                </p>
                <Button type="submit" variant="secondary" loading={save.isPending} disabled={!query.data}>
                    {s.save}
                </Button>
            </form>
        </CollapsibleCard>
    );
}

/** A review a customer gave by phone or Messenger, typed in by staff. Never "verified". */
function AddReviewDialog({ onClose }: { onClose(): void }) {
    const { messages: m } = useI18n();
    const f = m.reviews.form;
    const digits = useDigits();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [productId, setProductId] = useState<string | null>(null);
    const [picking, setPicking] = useState(false);
    const [name, setName] = useState('');
    const [rating, setRating] = useState(5);
    const [text, setText] = useState('');
    const [date, setDate] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const products = useProducts(productId ? [productId] : []);
    const productName = productId ? (products.data?.get(productId)?.name ?? '…') : null;
    const save = useMutation({
        mutationFn: () =>
            adminApi<{
                createBdReview: {
                    review: { id: string } | null;
                    errors: Array<{ path: string; code: string }>;
                };
            }>(
                `mutation ($input: BdStaffReviewInput!) {
                    createBdReview(input: $input) { review { id } errors { path code } }
                }`,
                { input: { productId: productId ?? '0', rating, name, text, reviewedAtDhaka: date } },
            ).then(result => result.createBdReview),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (!result.review) return;
            toast.success(f.saved);
            void queryClient.invalidateQueries({ queryKey: ['reviews'] });
            onClose();
        },
        onError: () => toast.error(m.errors.generic),
    });
    if (picking) {
        return (
            <ProductPickerDialog
                open
                onClose={() => setPicking(false)}
                selected={productId ? [productId] : []}
                max={1}
                onDone={ids => {
                    setProductId(ids[0] ?? null);
                    setPicking(false);
                }}
            />
        );
    }
    return (
        <Dialog
            open
            onClose={onClose}
            title={f.title}
            description={f.description}
            dismissible={!save.isPending}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose}>
                        {m.common.cancel}
                    </Button>
                    <Button loading={save.isPending} onClick={() => save.mutate()}>
                        {f.save}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                <Field label={f.product} error={errors.productId && 'chooseProduct'}>
                    {() => (
                        <div className="space-y-2">
                            <p className="text-sm text-ink-muted">{productName ?? f.noProduct}</p>
                            <Button variant="secondary" size="sm" onClick={() => setPicking(true)}>
                                {productName ? f.changeProduct : f.chooseProduct}
                            </Button>
                        </div>
                    )}
                </Field>
                <Field label={f.name} error={errors.name}>
                    {control => (
                        <Input
                            {...control}
                            maxLength={REVIEW_LIMITS.name}
                            value={name}
                            onChange={event => setName(event.target.value)}
                        />
                    )}
                </Field>
                <Field label={f.rating} error={errors.rating}>
                    {control => (
                        <Select
                            {...control}
                            className="w-28"
                            value={rating}
                            onChange={event => setRating(Number(event.target.value))}
                        >
                            {[5, 4, 3, 2, 1].map(value => (
                                <option key={value} value={value}>
                                    {m.reviews.rating(digits(value))}
                                </option>
                            ))}
                        </Select>
                    )}
                </Field>
                <Field label={f.text} optional>
                    {control => (
                        <Textarea
                            {...control}
                            rows={3}
                            maxLength={REVIEW_LIMITS.text}
                            value={text}
                            onChange={event => setText(event.target.value)}
                        />
                    )}
                </Field>
                <Field label={f.date} hint={f.dateHint} error={errors.reviewedAtDhaka} optional>
                    {control => (
                        <Input
                            {...control}
                            type="datetime-local"
                            value={date}
                            onChange={event => setDate(event.target.value)}
                        />
                    )}
                </Field>
            </div>
        </Dialog>
    );
}
