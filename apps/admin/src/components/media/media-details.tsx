import { MEDIA_LIMITS } from '@ecommbd/shared/media';
import { SYSTEM_PAGES, type SystemLayout } from '@ecommbd/sections';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { adminApi } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useConfirm } from '../../lib/confirm';
import { useFormat } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../lib/toast';
import { Field } from '../form/field';
import { useDigits } from '../form/inputs';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Input } from '../ui/input';
import { Skeleton } from '../ui/misc';
import { KeyValue } from '../ui/stat';
import {
    DELETE_MEDIA,
    fileSize,
    type MediaDeleteResult,
    type MediaItem,
    type MediaUse,
    SET_ALT,
    useMediaDetails,
} from './media-api';

const LOGOS = ['storeLogo', 'favicon', 'invoiceLogo'];

/** Where a use links to in the admin; null when there is no screen for it (a saved section). */
function hrefOf(use: MediaUse): string | null {
    switch (use.kind) {
        case 'product':
            return `/products/${use.ref}`;
        case 'category':
            return '/products/categories';
        case 'brand':
            return `/products/brands/${use.ref}`;
        case 'review':
            return '/products/reviews?tab=approved';
        case 'home':
            return '/store/design/home';
        case 'page':
            return `/store/design/page/${use.ref}`;
        case 'salesPage':
            return `/store/design/landing/${use.ref}`;
        case 'systemPage':
            return `/store/design/${use.name}`;
        case 'storeLogo':
        case 'favicon':
            return '/settings/store';
        case 'invoiceLogo':
            return '/settings/invoice';
        default:
            return null;
    }
}

/** The places a picture is used, each a link to where it can be changed. */
export function MediaUses({ uses }: { uses: MediaUse[] }) {
    const { messages: m, language } = useI18n();
    const t = m.media;
    if (uses.length === 0) return <p className="text-sm text-ink-muted">{t.notUsed}</p>;
    return (
        <ul className="divide-y divide-line rounded-md border border-line" data-testid="media-uses">
            {uses.map(use => {
                const href = hrefOf(use);
                const name =
                    use.kind === 'systemPage'
                        ? (SYSTEM_PAGES[use.name as SystemLayout]?.name[language] ?? use.name)
                        : use.name;
                const text = (
                    <>
                        <span className="text-ink-muted">{t.kinds[use.kind] ?? use.kind}</span>
                        {name && <span className="min-w-0 break-words text-ink">{name}</span>}
                    </>
                );
                return (
                    <li key={`${use.kind}:${use.ref ?? use.name}`}>
                        {href ? (
                            <Link
                                to={href}
                                className="flex min-h-11 flex-wrap items-center gap-x-2 px-3 py-2 text-sm hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-accent"
                            >
                                {text}
                            </Link>
                        ) : (
                            <span className="flex min-h-11 flex-wrap items-center gap-x-2 px-3 py-2 text-sm">
                                {text}
                            </span>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}

/**
 * A picture's details (roadmap phase 29): the picture, its file, its description in Bangla and
 * English, where it is used, and Delete (which asks first, and lists the places when it is used).
 */
export function MediaDetailsDialog({ id, onClose }: { id: string | null; onClose(): void }) {
    const { messages: m } = useI18n();
    const t = m.media;
    const { can } = useAuth();
    const format = useFormat();
    const digits = useDigits();
    const toast = useToast();
    const confirm = useConfirm();
    const queryClient = useQueryClient();
    const details = useMediaDetails(id);
    const item = details.data?.item;
    const uses = details.data?.uses ?? [];
    const [alt, setAlt] = useState({ bn: '', en: '' });
    const [blocked, setBlocked] = useState<{ kind: 'inUse' | 'logo'; uses: MediaUse[] } | null>(null);
    useEffect(() => {
        if (item) setAlt(item.alt);
    }, [item]);
    const canDescribe = can('UpdateAsset') || can('UpdateCatalog') || can('EditStorefront');
    const canDelete = can('DeleteAsset') || can('DeleteCatalog');

    const refresh = () => queryClient.invalidateQueries({ queryKey: ['media'] });
    const saveAlt = useMutation({
        mutationFn: () =>
            adminApi<{ updateBdMediaAlt: MediaItem | null }>(SET_ALT, { id, alt }).then(
                r => r.updateBdMediaAlt,
            ),
        onSuccess: saved => {
            if (saved) setAlt(saved.alt);
            toast.success(t.descriptionSaved);
            void refresh();
        },
        onError: () => toast.error(m.errors.generic),
    });
    const remove = useMutation({
        mutationFn: (confirmed: boolean) =>
            adminApi<{ deleteBdMedia: MediaDeleteResult }>(DELETE_MEDIA, { id, confirm: confirmed }).then(
                r => r.deleteBdMedia,
            ),
        onSuccess: result => {
            if (result.deleted) {
                toast.success(t.deleted);
                setBlocked(null);
                void refresh();
                onClose();
            } else if (result.error === 'LOGO') {
                setBlocked({ kind: 'logo', uses: result.uses });
            } else if (result.error === 'IN_USE') {
                setBlocked({ kind: 'inUse', uses: result.uses });
            } else {
                void refresh();
                onClose();
            }
        },
        onError: () => toast.error(m.errors.generic),
    });

    const startDelete = async () => {
        if (uses.some(use => LOGOS.includes(use.kind))) {
            setBlocked({ kind: 'logo', uses });
        } else if (uses.length > 0) {
            setBlocked({ kind: 'inUse', uses });
        } else if (
            await confirm({ title: t.deleteTitle, body: t.deleteBody, confirmLabel: t.delete, danger: true })
        ) {
            remove.mutate(false);
        }
    };
    const dirty = !!item && (alt.bn !== item.alt.bn || alt.en !== item.alt.en);

    return (
        <>
            <Dialog
                open={id !== null}
                onClose={onClose}
                title={t.details}
                size="wide"
                footer={
                    <>
                        {canDelete && item && (
                            <Button
                                variant="danger"
                                className="mr-auto"
                                loading={remove.isPending}
                                onClick={() => void startDelete()}
                            >
                                {t.delete}
                            </Button>
                        )}
                        <Button variant="secondary" onClick={onClose}>
                            {m.common.close}
                        </Button>
                    </>
                }
            >
                {!item ? (
                    <div className="space-y-3">
                        <Skeleton className="aspect-video w-full" />
                        <Skeleton className="h-5 w-2/3" />
                    </div>
                ) : (
                    <div className="grid gap-5 md:grid-cols-2">
                        <div className="space-y-3">
                            <div className="flex h-56 items-center sm:h-64 justify-center overflow-hidden rounded-md border border-line bg-surface-muted">
                                <img
                                    src={`${item.preview}?preset=medium`}
                                    alt={item.alt.bn || item.alt.en}
                                    className="size-full object-contain"
                                />
                            </div>
                            <a
                                href={item.preview}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-sm text-accent underline"
                            >
                                {t.openFull}
                                <ExternalLink className="size-3.5" aria-hidden />
                            </a>
                            <KeyValue
                                rows={[
                                    {
                                        label: t.fileName,
                                        value: <span className="break-all">{item.name}</span>,
                                    },
                                    { label: t.fileSize, value: digits(fileSize(item.fileSize)) },
                                    { label: t.dimensions, value: t.pixels(item.width, item.height) },
                                    { label: t.uploadedAt, value: format.dateTime(item.createdAt) },
                                ]}
                            />
                        </div>
                        <div className="space-y-5">
                            <form
                                className="space-y-3"
                                onSubmit={event => {
                                    event.preventDefault();
                                    saveAlt.mutate();
                                }}
                            >
                                <div>
                                    <h3 className="text-[15px] font-semibold">{t.descriptionTitle}</h3>
                                    <p className="text-[13px] text-ink-muted">
                                        {canDescribe ? t.descriptionHint : t.descriptionReadOnly}
                                    </p>
                                </div>
                                <Field label={t.descriptionBn} optional>
                                    {control => (
                                        <Input
                                            {...control}
                                            value={alt.bn}
                                            maxLength={MEDIA_LIMITS.altMax}
                                            disabled={!canDescribe}
                                            onChange={event => setAlt({ ...alt, bn: event.target.value })}
                                        />
                                    )}
                                </Field>
                                <Field label={t.descriptionEn} optional>
                                    {control => (
                                        <Input
                                            {...control}
                                            value={alt.en}
                                            maxLength={MEDIA_LIMITS.altMax}
                                            disabled={!canDescribe}
                                            onChange={event => setAlt({ ...alt, en: event.target.value })}
                                        />
                                    )}
                                </Field>
                                {canDescribe && (
                                    <Button
                                        type="submit"
                                        variant="secondary"
                                        disabled={!dirty}
                                        loading={saveAlt.isPending}
                                    >
                                        {t.saveDescription}
                                    </Button>
                                )}
                            </form>
                            <div className="space-y-2">
                                <h3 className="text-[15px] font-semibold">{t.whereUsed}</h3>
                                <MediaUses uses={uses} />
                            </div>
                        </div>
                    </div>
                )}
            </Dialog>
            <Dialog
                open={blocked !== null}
                onClose={() => setBlocked(null)}
                title={blocked?.kind === 'logo' ? t.logoTitle : t.inUseTitle}
                description={blocked?.kind === 'logo' ? t.logoBody : t.inUseBody(blocked?.uses.length ?? 0)}
                footer={
                    <>
                        <Button variant="secondary" onClick={() => setBlocked(null)}>
                            {m.common.cancel}
                        </Button>
                        {blocked?.kind === 'inUse' && (
                            <Button
                                variant="danger"
                                loading={remove.isPending}
                                onClick={() => remove.mutate(true)}
                            >
                                {t.inUseConfirm}
                            </Button>
                        )}
                    </>
                }
            >
                <MediaUses uses={blocked?.uses ?? []} />
            </Dialog>
        </>
    );
}
