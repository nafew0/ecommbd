import { ArrowLeft, ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { cn } from '../lib/cn';
import { useI18n } from '../lib/i18n';
import { AnimatePresence, EASE, expand, m, SLIDE, useReducedMotion } from '../lib/motion';
import { activeLink, type Area, closestLink, type MenuGroup, type MenuLink } from './menu';

export type MenuCounts = Partial<Record<NonNullable<MenuLink['count']>, number | undefined>>;

interface SidebarProps {
    menu: MenuGroup[];
    area: Area;
    counts: MenuCounts;
    /** The tour opens a group to show what is inside it. */
    tourGroup?: string;
}

/** The current page: a white card with a hairline border and a soft edge. */
const card = 'border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.06)]';

/**
 * - `idle`: any other row
 * - `open`: the header of the open group
 * - `active`: the current page, on its own card
 * - `onCard`: the current page while the sliding card sits behind it (no colour of its own)
 */
type RowState = 'idle' | 'open' | 'active' | 'onCard';

const STATES: Record<RowState, string> = {
    idle: 'border-transparent text-ink-muted hover:bg-line/60 hover:text-ink',
    open: 'border-transparent font-semibold text-ink hover:bg-line/60',
    active: cn(card, 'font-semibold text-ink'),
    onCard: 'border-transparent font-semibold text-ink',
};

const SIZES = { base: 'min-h-10 text-sm', child: 'min-h-9 text-sm', back: 'mb-3 min-h-10 text-[13px]' };

/** A menu row. Each class is set once, since `cn` doesn't merge Tailwind classes. */
function row(state: RowState, size: keyof typeof SIZES = 'base') {
    return cn(
        // `relative` keeps the text above the sliding card as it passes.
        'relative flex w-full items-center gap-3 rounded-md border px-3 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        SIZES[size],
        STATES[state],
    );
}

/**
 * The left menu (design guide, section 3.2). Every screen keeps its place: groups open and close,
 * but nothing inside them hides or moves. The current page sits on a white card that slides to the
 * next page within the list. "Online store" and "Settings" replace it with their own list and a
 * "Back" link. The same component fills the phone drawer.
 */
export function Sidebar({ menu, area, counts, tourGroup }: SidebarProps) {
    const group = area === 'main' ? undefined : menu.find(item => item.area === area);
    return (
        <AnimatePresence mode="wait" initial={false}>
            <m.div
                key={group ? area : 'main'}
                initial={{ opacity: 0, x: group ? 12 : -12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: group ? 12 : -12 }}
                transition={{ duration: 0.14 }}
            >
                {group ? (
                    <AreaList group={group} />
                ) : (
                    <MainList menu={menu} counts={counts} tourGroup={tourGroup} />
                )}
            </m.div>
        </AnimatePresence>
    );
}

function MainList({ menu, counts, tourGroup }: Omit<SidebarProps, 'area'>) {
    const { messages: t } = useI18n();
    const { pathname } = useLocation();
    const navigate = useNavigate();
    const reduce = useReducedMotion();
    // Across all groups: /products/stock belongs to "Stock and purchases", not to "All products".
    const page = closestLink(menu, pathname);
    const current = menu.find(group => !group.area && page && group.children?.includes(page))?.label;
    const [openGroup, setOpenGroup] = useState(current);
    // The page a group click is on its way to. When it arrives, the group is already open (or the
    // merchant closed it again while the page loaded): don't open it a second time.
    const opening = useRef<string>(undefined);
    useEffect(() => {
        if (opening.current === pathname) {
            opening.current = undefined;
            return;
        }
        setOpenGroup(current);
    }, [pathname, current]);
    const shown = tourGroup ?? openGroup;
    const count = (link: MenuLink) => (link.count ? (counts[link.count] ?? 0) : 0);

    const firstArea = menu.findIndex(group => group.area);
    return (
        <ul className="space-y-0.5">
            {menu.map((group, index) => {
                const Icon = group.icon;
                const label = t.nav[group.label];
                const divider = index === firstArea && index > 0;
                const item = (content: ReactNode) => (
                    <li
                        key={group.label}
                        data-tour={group.label}
                        className={cn(divider && 'mt-3 border-t border-line pt-3')}
                    >
                        {content}
                    </li>
                );
                if (group.link) {
                    return item(
                        <NavLink
                            to={group.link.to}
                            end
                            className={({ isActive }) => row(isActive ? 'active' : 'idle')}
                        >
                            <Icon className="size-[18px] shrink-0" aria-hidden />
                            <span className="min-w-0 flex-1">{label}</span>
                        </NavLink>,
                    );
                }
                const children = group.children ?? [];
                const first = children[0];
                if (!first) return null;
                if (group.area) {
                    return item(
                        <Link to={first.to} className={row('idle')}>
                            <Icon className="size-[18px] shrink-0" aria-hidden />
                            <span className="min-w-0 flex-1">{label}</span>
                            <ChevronRight className="size-4 shrink-0 text-ink-faint" aria-hidden />
                        </Link>,
                    );
                }
                const active = page && children.includes(page) ? page : undefined;
                const open = shown === group.label;
                const total = children.reduce((sum, link) => sum + count(link), 0);
                return item(
                    <>
                        <button
                            type="button"
                            aria-expanded={open}
                            // Closed while it holds the page: the group itself shows where you are.
                            className={row(open ? 'open' : active ? 'active' : 'idle')}
                            onClick={() => {
                                // A second click on an open group closes it again.
                                if (open) {
                                    setOpenGroup(undefined);
                                    return;
                                }
                                setOpenGroup(group.label);
                                if (active) return;
                                opening.current = first.to;
                                void navigate(first.to);
                            }}
                        >
                            <Icon className="size-[18px] shrink-0" aria-hidden />
                            <span className="min-w-0 flex-1">{label}</span>
                            {!open && total > 0 && <Count value={total} />}
                            <ChevronDown
                                className={cn(
                                    'size-4 shrink-0 text-ink-faint transition-transform duration-200 ease-out',
                                    open && 'rotate-180',
                                )}
                                aria-hidden
                            />
                        </button>
                        <AnimatePresence initial={false}>
                            {open && (
                                <GroupLinks
                                    links={children}
                                    active={active}
                                    count={count}
                                    reduce={Boolean(reduce)}
                                />
                            )}
                        </AnimatePresence>
                    </>,
                );
            })}
        </ul>
    );
}

/**
 * An open group's screens, all of them, in their fixed order. A thin line joins them to the group,
 * and bends into the current page, which sits on the sliding card.
 */
function GroupLinks({
    links,
    active,
    count,
    reduce,
}: {
    links: MenuLink[];
    active?: MenuLink;
    count: (link: MenuLink) => number;
    reduce: boolean;
}) {
    const { messages: t } = useI18n();
    const list = useRef<HTMLUListElement>(null);
    const mark = useMark(list, active);
    return (
        <m.ul
            ref={list}
            {...expand}
            transition={reduce ? { duration: 0 } : EASE}
            // The line sits under the middle of the group's icon (12 px padding + half of 18 px).
            className="relative ml-[21px] overflow-hidden pl-3"
        >
            {/* The line draws downwards as the group opens. */}
            <m.span
                aria-hidden
                className="absolute top-0 bottom-1 left-0 w-px origin-top bg-line-strong"
                initial={{ scaleY: 0 }}
                animate={{ scaleY: 1 }}
                transition={{ ...EASE, duration: 0.26 }}
            />
            {mark && (
                <>
                    {/* The bend: from the top of the line down to the middle of the current page. */}
                    <m.span
                        aria-hidden
                        data-menu-bend
                        className="absolute top-0 left-0 w-3 rounded-bl-lg border-b-[1.5px] border-l-[1.5px] border-ink"
                        initial={false}
                        animate={{ height: mark.top + mark.height / 2 }}
                        transition={reduce ? { duration: 0 } : SLIDE}
                    />
                    <Card mark={mark} reduce={reduce} className="right-0 left-3" />
                </>
            )}
            {links.map(link => (
                <li key={link.to} className="pt-0.5">
                    <Link
                        to={link.to}
                        aria-current={link === active ? 'page' : undefined}
                        className={row(link !== active ? 'idle' : mark ? 'onCard' : 'active', 'child')}
                    >
                        <span className="min-w-0 flex-1">{t.nav[link.label]}</span>
                        {count(link) > 0 && <Count value={count(link)} />}
                    </Link>
                </li>
            ))}
        </m.ul>
    );
}

/** "Online store" or "Settings": a Back link, then that area's screens under their headings. */
function AreaList({ group }: { group: MenuGroup }) {
    const { messages: t } = useI18n();
    const { pathname } = useLocation();
    const reduce = Boolean(useReducedMotion());
    const Icon = group.icon;
    const active = activeLink(group, pathname);
    const box = useRef<HTMLDivElement>(null);
    const mark = useMark(box, active);
    const sections: Array<{ heading?: string; links: MenuLink[] }> = [];
    for (const link of group.children ?? []) {
        const heading = link.section ? t.nav[link.section] : undefined;
        const last = sections[sections.length - 1];
        if (last && last.heading === heading) last.links.push(link);
        else sections.push({ heading, links: [link] });
    }
    return (
        <div>
            <Link to="/" className={row('idle', 'back')}>
                <ArrowLeft className="size-4 shrink-0" aria-hidden />
                {t.nav.back}
            </Link>
            <p className="mb-2 flex items-center gap-3 px-3 font-semibold">
                <Icon className="size-[18px] shrink-0" aria-hidden />
                {t.nav[group.label]}
            </p>
            <div ref={box} className="relative">
                {mark && <Card mark={mark} reduce={reduce} className="inset-x-0" />}
                {sections.map((section, index) => (
                    <div key={section.heading ?? index} className="mb-3">
                        {section.heading && (
                            <p className="px-3 pt-2 pb-1 text-xs font-semibold text-ink-muted">
                                {section.heading}
                            </p>
                        )}
                        <ul className="space-y-0.5">
                            {section.links.map(link => (
                                <li key={link.to}>
                                    <Link
                                        to={link.to}
                                        aria-current={link === active ? 'page' : undefined}
                                        className={row(link !== active ? 'idle' : mark ? 'onCard' : 'active')}
                                    >
                                        {t.nav[link.label]}
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    </div>
                ))}
            </div>
        </div>
    );
}

interface Mark {
    top: number;
    height: number;
}

/**
 * Where the current page's row sits inside `box` (which must be `relative`), kept up to date as the
 * box changes size: a group opening, the language switching, a long Bangla name wrapping.
 */
function useMark(box: RefObject<HTMLElement | null>, active: MenuLink | undefined): Mark | undefined {
    const [mark, setMark] = useState<Mark>();
    useLayoutEffect(() => {
        const element = box.current;
        if (!element) return;
        const measure = () => {
            const current = element.querySelector<HTMLElement>('[aria-current="page"]');
            const next = current ? { top: current.offsetTop, height: current.offsetHeight } : undefined;
            setMark(last => (last?.top === next?.top && last?.height === next?.height ? last : next));
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [box, active]);
    return mark;
}

/** The white card behind the current page. It slides to the next page instead of jumping. */
function Card({ mark, reduce, className }: { mark: Mark; reduce: boolean; className: string }) {
    return (
        <m.span
            aria-hidden
            data-menu-card
            className={cn('absolute top-0 rounded-md border', card, className)}
            initial={false}
            animate={{ y: mark.top, height: mark.height }}
            transition={reduce ? { duration: 0 } : SLIDE}
        />
    );
}

function Count({ value }: { value: number }) {
    const { messages: t } = useI18n();
    return (
        <span className="rounded-md bg-warn-soft px-1.5 text-xs font-semibold text-warn tabular-nums">
            {t.common.number(value)}
        </span>
    );
}
