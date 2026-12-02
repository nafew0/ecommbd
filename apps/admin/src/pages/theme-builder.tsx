import {
    defaultSystemLayout,
    PAGE_CONTENT,
    pick,
    SYSTEM_LAYOUTS,
    SYSTEM_PAGES,
    type SystemLayout,
} from '@ecommbd/sections';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import {
    CircleHelp,
    CreditCard,
    LayoutGrid,
    PanelBottom,
    PanelTop,
    PartyPopper,
    ShoppingBag,
    ShoppingCart,
    type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router';
import { type AdminLayout, fetchLayout, publishLayout, saveDraft } from '../components/design/design-api';
import { Page } from '../components/ui/layout';
import { Badge, PageHeader } from '../components/ui/misc';
import { useAuth } from '../lib/auth';
import { useConfirm } from '../lib/confirm';
import { useI18n } from '../lib/i18n';
import { m, rise } from '../lib/motion';
import { useToast } from '../lib/toast';

/**
 * Theme Builder (redesign R7): the parts every shop has, named as Elementor names them. The store
 * draws each part's main block itself (the header's logo and menu, the product, the cart…), so it
 * always works; the merchant designs around it in the page editor. A card per part says whether it
 * is still the store's own design or has been designed (and whether changes wait to be published),
 * and can put it back to the store default.
 */

const ICONS: Record<SystemLayout, LucideIcon> = {
    header: PanelTop,
    footer: PanelBottom,
    product: ShoppingBag,
    listing: LayoutGrid,
    cart: ShoppingCart,
    checkout: CreditCard,
    thanks: PartyPopper,
    notfound: CircleHelp,
};

export function ThemeBuilderPage() {
    const { messages, language } = useI18n();
    const t = messages.themeBuilder;
    const { can } = useAuth();
    const confirm = useConfirm();
    const toast = useToast();
    const queryClient = useQueryClient();
    const layouts = useQueries({
        queries: SYSTEM_LAYOUTS.map(type => ({
            queryKey: ['themeBuilderPart', type],
            queryFn: () => fetchLayout(type),
            enabled: can('EditStorefront'),
        })),
    });
    const digits = (n: number) =>
        language === 'bn' ? String(n).replace(/\d/g, digit => '০১২৩৪৫৬৭৮৯'[Number(digit)]!) : String(n);

    if (!can('EditStorefront')) {
        return <p className="p-10 text-center text-ink-muted">{messages.errors.forbidden}</p>;
    }

    /** Only the store's own block, live: the part looks as the store draws it. */
    const reset = async (type: SystemLayout, layout: AdminLayout) => {
        const name = pick(SYSTEM_PAGES[type].name, language);
        const ok = await confirm({
            title: t.resetTitle(name),
            body: t.resetBody,
            confirmLabel: t.reset,
            danger: true,
        });
        if (!ok) return;
        try {
            await saveDraft(layout.id, defaultSystemLayout(), layout.draftRevision, true);
            await publishLayout(layout.id, layout.publishedVersion, true);
            toast.success(t.resetDone(name));
        } catch {
            toast.error(messages.errors.generic);
        }
        void queryClient.invalidateQueries({ queryKey: ['themeBuilderPart', type] });
    };

    return (
        <Page width="wide">
            <PageHeader
                back={{ to: '/store', label: messages.nav.onlineStore }}
                title={t.title}
                description={t.description}
            />
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {SYSTEM_LAYOUTS.map((type, index) => {
                    const layout = layouts[index]?.data ?? null;
                    const Icon = ICONS[type];
                    // Published with something of the merchant's own around the store's block.
                    const designed =
                        !!layout &&
                        layout.publishedVersion > 0 &&
                        (layout.hasChanges ||
                            layout.draft.sections.some(section => section.type !== PAGE_CONTENT));
                    return (
                        <m.li
                            key={type}
                            {...rise}
                            transition={{ duration: 0.18, delay: index * 0.03 }}
                            className="flex flex-col rounded-lg border border-line bg-surface"
                            data-part={type}
                        >
                            <Link
                                to={`/store/design/${type}`}
                                className="group flex flex-1 flex-col gap-3 rounded-t-lg p-4 hover:bg-surface-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                            >
                                <span className="flex size-10 items-center justify-center rounded-md bg-accent-soft text-accent">
                                    <Icon className="size-5" aria-hidden />
                                </span>
                                <span>
                                    <span className="block font-semibold text-ink">
                                        {pick(SYSTEM_PAGES[type].name, language)}
                                    </span>
                                    <span className="mt-0.5 block text-sm text-ink-muted">
                                        {pick(SYSTEM_PAGES[type].description, language)}
                                    </span>
                                </span>
                                <span className="mt-auto flex flex-wrap gap-1.5">
                                    {layout === null ? (
                                        <span className="h-5 w-24 animate-pulse rounded bg-surface-muted" />
                                    ) : designed ? (
                                        <Badge tone="green">{t.live(digits(layout.publishedVersion))}</Badge>
                                    ) : (
                                        <Badge tone="slate">{t.storeDefault}</Badge>
                                    )}
                                    {layout?.hasChanges && layout.publishedVersion > 0 && (
                                        <Badge tone="amber">{t.draft}</Badge>
                                    )}
                                </span>
                            </Link>
                            <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2 text-sm">
                                <Link
                                    to={`/store/design/${type}`}
                                    className="font-medium text-accent underline-offset-2 hover:underline"
                                >
                                    {t.edit}
                                </Link>
                                {designed && layout && (
                                    <button
                                        type="button"
                                        onClick={() => void reset(type, layout)}
                                        className="text-ink-muted underline-offset-2 hover:text-danger hover:underline"
                                    >
                                        {t.reset}
                                    </button>
                                )}
                            </div>
                        </m.li>
                    );
                })}
            </ul>
            <p className="mt-6 text-sm text-ink-muted">{t.later}</p>
        </Page>
    );
}
