import {
    createSection,
    LANDING_CATEGORIES,
    LANDING_CATEGORY_NAMES,
    LANDING_TEMPLATES,
    type LayoutDocument,
    type LayoutType,
    type NodeData,
    PAGE_DESIGNS,
    pick,
    READY_CATEGORIES,
    READY_CATEGORY_NAMES,
    type ReadyCategory,
    readySectionsFor,
    type SectionData,
    sectionsFor,
    isSystemLayout,
    STARTER_INFO,
    starterLayout,
    STARTERS,
    STORE_DESIGNS,
    STORE_TYPE_NAMES,
    STORE_TYPES,
    type StoreType,
} from '@ecommbd/sections';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { type FocusEvent, type MouseEvent, type PointerEvent, useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import { fetchStoreLogo } from './design-api';
import { LandingTemplateCard } from './dialogs';
import { countTiles, ElementPicker, useElementTiles } from './element-picker';
import { IconButton } from './icon-button';
import { MyLibrary } from './my-library';
import { SectionIcon } from './section-icon';
import { libraryPicture, SectionThumbnail } from './section-thumbnail';

/**
 * The Add panel (redesign R3): everything that can go on a page, in three tabs. **Elements** are
 * layouts, single elements and ready-made blocks; **Sections** are ready sections, the store's own
 * library and the plain section kinds; **Pages** are whole designs. One search box looks in all
 * three and says how many each tab has. What is clicked goes to the target named under the search
 * box: between sections, or inside a section's column. An element added between sections gets a
 * section made around it, so nobody has to find a "free section" first.
 */

export type AddTab = 'elements' | 'sections' | 'pages';

interface AddPanelProps {
    document: LayoutDocument;
    layoutType: LayoutType;
    /** What the target is, in words ("the end of the page", "inside Column 2"). */
    targetText: string;
    /** The target is somewhere other than the end of the page: it can be reset. */
    targetSet: boolean;
    onResetTarget(): void;
    tab: AddTab;
    onTab(tab: AddTab): void;
    /** Section types not offered now (a system page's own part, when the page has it). */
    exclude: string[];
    onAddNode(node: NodeData): void;
    onAddSection(section: SectionData): void;
    onDesign(document: LayoutDocument, name: string): void;
    onLandingTemplate(id: string): void;
    onDragNew?(make: () => NodeData, event: PointerEvent<HTMLElement>, label: string): void;
}

export function AddPanel(props: AddPanelProps) {
    const { layoutType, tab, onTab } = props;
    const { messages, language } = useI18n();
    const d = messages.design;
    const a = d.add;
    const [search, setSearch] = useState('');
    const words = search.trim().toLowerCase();
    // Pointing at a card with a picture shows it larger beside the panel (redesign R6).
    const [peek, setPeek] = useState<{ src: string; name: string; top: number; left: number } | null>(null);
    const peekProps = (key: string, name: string) => {
        const src = libraryPicture(key);
        if (!src) return {};
        const show = (element: HTMLElement) => {
            if (!window.matchMedia('(hover: hover) and (min-width: 1024px)').matches) return;
            const box = element.getBoundingClientRect();
            const panel = element.closest('aside')?.getBoundingClientRect();
            setPeek({ src, name, top: box.top, left: (panel?.right ?? box.right) + 12 });
        };
        return {
            onMouseEnter: (event: MouseEvent<HTMLElement>) => show(event.currentTarget),
            onMouseLeave: () => setPeek(null),
            onFocus: (event: FocusEvent<HTMLElement>) => show(event.currentTarget),
            onBlur: () => setPeek(null),
        };
    };
    const landing = layoutType === 'landing';
    const withPages = !isSystemLayout(layoutType);
    const tiles = useElementTiles(landing);
    const store = useQuery({ queryKey: ['storeLogo'], queryFn: fetchStoreLogo, staleTime: 60_000 });
    const storeInfo = { name: store.data ? pick(store.data.storeName, language) : '', description: '' };

    const definitions = sectionsFor(layoutType).filter(
        definition => !props.exclude.includes(definition.type),
    );
    const allowed = useMemo(() => new Set(definitions.map(definition => definition.type)), [definitions]);
    const [storeType, setStoreType] = useState<StoreType | 'all'>('all');
    const [category, setCategory] = useState<ReadyCategory | 'all'>('all');
    const matches = (...texts: string[]) => !words || texts.join(' ').toLowerCase().includes(words);
    const ready = readySectionsFor(storeType, words ? 'all' : category)
        .map(item => ({ item, sample: item.build() }))
        .filter(({ sample }) => allowed.has(sample.type))
        .filter(({ item }) => matches(item.name.bn, item.name.en, item.description.bn, item.description.en));
    const plain = definitions.filter(definition =>
        matches(definition.name.bn, definition.name.en, definition.description.bn, definition.description.en),
    );

    const designs = landing
        ? []
        : (layoutType === 'page'
              ? PAGE_DESIGNS.map(design => ({
                    id: design.id,
                    name: pick(design.name, language),
                    description: pick(design.description, language),
                    words: `${design.name.bn} ${design.name.en}`,
                    build: () => design.build(storeInfo),
                }))
              : [
                    ...STORE_DESIGNS.map(design => ({
                        id: design.id,
                        name: pick(design.name, language),
                        description: pick(design.description, language),
                        words: `${design.name.bn} ${design.name.en}`,
                        build: () => design.build(storeInfo),
                    })),
                    ...STARTERS.map(name => ({
                        id: `starter-${name}`,
                        name: pick(STARTER_INFO[name].name, language),
                        description: pick(STARTER_INFO[name].description, language),
                        words: `${STARTER_INFO[name].name.bn} ${STARTER_INFO[name].name.en}`,
                        build: () => starterLayout(name),
                    })),
                ]
          ).filter(design => matches(design.words, design.description));
    const templates = landing
        ? LANDING_TEMPLATES.filter(template =>
              matches(
                  template.name.bn,
                  template.name.en,
                  template.description?.bn ?? '',
                  template.description?.en ?? '',
              ),
          )
        : [];

    const counts: Record<AddTab, number> = {
        elements: countTiles(tiles, words),
        sections: ready.length + plain.length,
        pages: designs.length + templates.length,
    };
    const tabs: AddTab[] = withPages ? ['elements', 'sections', 'pages'] : ['elements', 'sections'];
    const digits = (n: number) =>
        language === 'bn' ? String(n).replace(/\d/g, digit => '০১২৩৪৫৬৭৮৯'[Number(digit)]!) : String(n);
    const elsewhere = words
        ? tabs
              .filter(key => key !== tab && counts[key] > 0)
              .map(key => a.inOther(digits(counts[key]), a[key]))
        : [];

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {peek && (
                <div
                    aria-hidden
                    style={{
                        left: peek.left,
                        top: Math.max(64, Math.min(peek.top, window.innerHeight - 340)),
                    }}
                    className="pointer-events-none fixed z-40 w-[380px] overflow-hidden rounded-lg border border-line bg-surface shadow-xl"
                >
                    <img src={peek.src} alt="" className="max-h-[300px] w-full object-cover object-top" />
                    <p className="border-t border-line px-3 py-2 text-sm font-medium">{peek.name}</p>
                </div>
            )}
            <div className="shrink-0 space-y-2 border-b border-line px-3 pt-3 pb-2">
                <div
                    role="tablist"
                    aria-label={d.panel.addTitle}
                    className="grid grid-flow-col gap-1 rounded-md bg-surface-muted p-0.5"
                >
                    {tabs.map(key => (
                        <button
                            key={key}
                            type="button"
                            role="tab"
                            aria-selected={tab === key}
                            onClick={() => onTab(key)}
                            className={cn(
                                'flex h-8 items-center justify-center gap-1 rounded text-sm font-medium transition-colors',
                                tab === key
                                    ? 'bg-surface text-ink shadow-sm'
                                    : 'text-ink-muted hover:text-ink',
                            )}
                        >
                            {a[key]}
                            {words && (
                                <span className="text-xs tabular-nums opacity-70">{digits(counts[key])}</span>
                            )}
                        </button>
                    ))}
                </div>
                <input
                    type="search"
                    value={search}
                    onChange={event => setSearch(event.target.value)}
                    placeholder={a.search}
                    aria-label={a.search}
                    className="h-9 w-full rounded-md border border-line-strong bg-surface px-3 text-sm outline-none placeholder:text-ink-faint focus:border-accent"
                />
                <p
                    className="flex min-h-7 items-center gap-1 text-xs text-ink-muted"
                    aria-live="polite"
                    data-add-target
                >
                    <span className="min-w-0 flex-1 truncate">
                        {a.addsTo}: <span className="font-medium text-ink">{props.targetText}</span>
                    </span>
                    {props.targetSet && (
                        <IconButton
                            aria-label={a.reset}
                            title={a.reset}
                            onClick={props.onResetTarget}
                            className="size-7"
                        >
                            <X className="size-3.5" aria-hidden />
                        </IconButton>
                    )}
                </p>
            </div>
            {elsewhere.length > 0 && counts[tab] === 0 && (
                <p className="mx-3 mt-3 rounded-md bg-surface-muted px-3 py-2 text-sm text-ink-muted">
                    {a.noResults} {elsewhere.join(' · ')}
                </p>
            )}

            {tab === 'elements' && (
                <ElementPicker
                    variant="panel"
                    search={search}
                    landing={landing}
                    onPick={props.onAddNode}
                    onDragNew={props.onDragNew}
                />
            )}

            {tab === 'sections' && (
                <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3">
                    <MyLibrary
                        compact
                        only="sections"
                        search={search}
                        allowed={allowed}
                        pages={false}
                        onAdd={props.onAddSection}
                        onDesign={props.onDesign}
                        onClose={() => undefined}
                    />
                    <section aria-label={a.ready}>
                        <h3 className="mb-2 text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
                            {a.ready}
                        </h3>
                        {!words && (
                            <div className="mb-2 space-y-2">
                                <select
                                    value={storeType}
                                    aria-label={d.lib.storeType}
                                    onChange={event => setStoreType(event.target.value as StoreType | 'all')}
                                    className="h-9 w-full rounded-md border border-line-strong bg-surface px-2 text-sm outline-none focus:border-accent"
                                >
                                    <option value="all">{d.lib.allStoreTypes}</option>
                                    {STORE_TYPES.map(type => (
                                        <option key={type} value={type}>
                                            {pick(STORE_TYPE_NAMES[type], language)}
                                        </option>
                                    ))}
                                </select>
                                <div
                                    className="flex flex-wrap gap-1"
                                    role="radiogroup"
                                    aria-label={d.lib.category}
                                >
                                    {(['all', ...READY_CATEGORIES] as const).map(item => (
                                        <button
                                            key={item}
                                            type="button"
                                            role="radio"
                                            aria-checked={category === item}
                                            onClick={() => setCategory(item)}
                                            className={cn(
                                                'h-7 rounded px-2 text-xs font-medium transition-colors',
                                                category === item
                                                    ? 'bg-ink text-white'
                                                    : 'bg-surface-muted text-ink-muted hover:text-ink',
                                            )}
                                        >
                                            {item === 'all'
                                                ? d.lib.allCategories
                                                : pick(READY_CATEGORY_NAMES[item], language)}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        <ul className="grid grid-cols-2 gap-2">
                            {ready.map(({ item, sample }) => (
                                <li key={item.id}>
                                    <button
                                        type="button"
                                        onClick={() => props.onAddSection(item.build())}
                                        title={pick(item.description, language)}
                                        {...peekProps(`ready:${item.id}`, pick(item.name, language))}
                                        className="flex h-full w-full flex-col overflow-hidden rounded-md border border-line bg-surface text-left transition hover:border-ink focus-visible:outline-2 focus-visible:outline-accent"
                                    >
                                        <span className="block border-b border-line bg-surface-muted p-1.5">
                                            <SectionThumbnail
                                                type={sample.type}
                                                picture={`ready:${item.id}`}
                                                className="aspect-[16/10] w-full rounded-sm ring-1 ring-line"
                                            />
                                        </span>
                                        <span className="block p-2 text-xs leading-snug font-medium">
                                            {pick(item.name, language)}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                        {ready.length === 0 && (
                            <p className="py-4 text-center text-sm text-ink-muted">{d.lib.noneFound}</p>
                        )}
                    </section>
                    {plain.length > 0 && (
                        <section aria-label={a.plain}>
                            <h3 className="mb-1 text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
                                {a.plain}
                            </h3>
                            <ul>
                                {plain.map(definition => {
                                    const blank = definition.type === 'custom';
                                    return (
                                        <li key={definition.type}>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    props.onAddSection(
                                                        blank
                                                            ? { ...createSection('custom'), children: [] }
                                                            : createSection(definition.type),
                                                    )
                                                }
                                                className="flex min-h-11 w-full items-center gap-2.5 rounded px-2 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-accent"
                                            >
                                                <SectionIcon
                                                    type={definition.type}
                                                    className="size-4 shrink-0 text-ink-muted"
                                                />
                                                <span className="min-w-0">
                                                    <span className="block truncate text-sm font-medium">
                                                        {blank ? a.blank : pick(definition.name, language)}
                                                    </span>
                                                    <span className="block truncate text-xs text-ink-muted">
                                                        {blank
                                                            ? a.blankHint
                                                            : pick(definition.description, language)}
                                                    </span>
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </section>
                    )}
                </div>
            )}

            {tab === 'pages' && withPages && (
                <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3">
                    <p className="text-sm text-ink-muted">
                        {landing ? d.landingTemplatesDescription : a.pagesHint}
                    </p>
                    {!landing && (
                        <MyLibrary
                            compact
                            only="pages"
                            search={search}
                            allowed={allowed}
                            pages
                            onAdd={props.onAddSection}
                            onDesign={props.onDesign}
                            onClose={() => undefined}
                        />
                    )}
                    {landing &&
                        LANDING_CATEGORIES.map(group => {
                            const shown = templates.filter(template => template.category === group);
                            if (!shown.length) return null;
                            return (
                                <section key={group}>
                                    <h3 className="mb-2 text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
                                        {pick(LANDING_CATEGORY_NAMES[group], language)}
                                    </h3>
                                    <ul className="space-y-2">
                                        {shown.map(template => (
                                            <li
                                                key={template.id}
                                                {...peekProps(
                                                    `landing:${template.id}`,
                                                    pick(template.name, language),
                                                )}
                                            >
                                                <LandingTemplateCard
                                                    id={template.id}
                                                    onPick={() => props.onLandingTemplate(template.id)}
                                                />
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            );
                        })}
                    {!landing && (
                        <ul className="space-y-2">
                            {designs.map(design => {
                                const built = design.build();
                                const types = built.sections
                                    .filter(section => !section.hidden)
                                    .map(section => section.type);
                                return (
                                    <li key={design.id}>
                                        <button
                                            type="button"
                                            onClick={() => props.onDesign(design.build(), design.name)}
                                            {...peekProps(`design:${design.id}`, design.name)}
                                            className="group flex w-full gap-3 rounded-md border border-line bg-surface p-2.5 text-left transition hover:border-ink focus-visible:outline-2 focus-visible:outline-accent"
                                        >
                                            {libraryPicture(`design:${design.id}`) ? (
                                                <SectionThumbnail
                                                    type={types[0] ?? 'hero'}
                                                    picture={`design:${design.id}`}
                                                    className="aspect-[4/5] w-20 shrink-0 rounded-sm ring-1 ring-line"
                                                />
                                            ) : (
                                                <span className="flex w-20 shrink-0 flex-col gap-0.5 rounded-sm bg-surface-muted p-1 ring-1 ring-line">
                                                    {types.slice(0, 4).map((type, index) => (
                                                        <SectionThumbnail
                                                            key={`${type}-${index}`}
                                                            type={type}
                                                            className="w-full rounded-sm"
                                                        />
                                                    ))}
                                                </span>
                                            )}
                                            <span className="min-w-0">
                                                <span className="block text-sm font-medium">
                                                    {design.name}
                                                </span>
                                                <span className="mt-0.5 line-clamp-3 block text-xs text-ink-muted">
                                                    {design.description}
                                                </span>
                                                <span className="mt-1.5 inline-flex text-xs font-medium text-ink underline-offset-2 group-hover:underline">
                                                    {d.lib.tryDesign}
                                                </span>
                                            </span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </div>
            )}
        </div>
    );
}
