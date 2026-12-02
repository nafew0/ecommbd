import { findNode, type LayoutDocument, PAGE_CONTENT, type SectionData } from '@ecommbd/sections';
import { ArrowDown, ArrowUp, Bookmark, CornerLeftUp } from 'lucide-react';
import { type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../lib/toast';
import {
    duplicateNode,
    duplicateSection,
    moveNode,
    moveSection,
    nodeName,
    nodePath,
    removeNode,
    removeSection,
    sectionLabel,
    setHidden,
    updateNode,
} from './document-ops';
import { ElementIcon } from './element-icon';
import { IconButton } from './icon-button';
import { SectionIcon } from './section-icon';
import { RowMenu } from './section-list';

/**
 * The editor's one panel (redesign R2). With nothing selected it is the Add panel; with a section
 * or an element selected, the same panel shows that item: this header (the way back to Add, its
 * name, its actions and where it sits), then its settings. On a computer it is the left column;
 * on a phone it is a sheet that slides up from the bottom.
 */

interface EditHeaderProps {
    document: LayoutDocument;
    section: SectionData;
    /** The element chosen inside the section, if any. */
    nodeUid: string | null;
    onBack(): void;
    onSelect(sectionUid: string, nodeUid: string | null): void;
    onChange(document: LayoutDocument): void;
    onSaveForReuse(section: SectionData): void;
    onRemoved(): void;
}

export function EditHeader(props: EditHeaderProps) {
    const { document, section, nodeUid, onSelect, onChange } = props;
    const { messages, language: ui } = useI18n();
    const d = messages.design;
    const p = d.panel;
    const toast = useToast();
    const tree = section.children ?? [];
    const found = nodeUid ? findNode(tree, nodeUid) : null;
    const node = found?.node ?? null;
    const sectionName = sectionLabel(section, ui).name;
    const name = node ? nodeName(node, ui) : sectionName;
    const path = node ? nodePath(tree, node.uid) : [];
    const hidden = node ? !!node.hidden : !!section.hidden;
    const sectionIndex = document.sections.indexOf(section);
    const siblings = found ? (found.parent?.children ?? tree) : document.sections;
    const index = node ? siblings.indexOf(node as never) : sectionIndex;
    const own = section.type === PAGE_CONTENT;

    const toggleHidden = () =>
        onChange(
            node
                ? updateNode(document, section.uid, node.uid, item => ({ ...item, hidden: !item.hidden }))
                : setHidden(document, section.uid, !section.hidden),
        );
    const duplicate = () => {
        if (node) {
            const result = duplicateNode(document, section.uid, node.uid);
            if (result.refused) return toast.error(d.tree.refused[result.refused] ?? result.refused);
            onChange(result.document);
            if (result.copy) onSelect(section.uid, result.copy.uid);
            return;
        }
        const result = duplicateSection(document, section.uid);
        if (!result.copy) return toast.error(d.tooMany(String(document.sections.length)));
        onChange(result.document);
        onSelect(result.copy.uid, null);
    };
    const remove = () => {
        if (node) {
            onChange(removeNode(document, section.uid, node.uid));
            onSelect(section.uid, found?.parent?.uid ?? null);
            return;
        }
        onChange(removeSection(document, section.uid));
        props.onRemoved();
    };
    const move = (by: -1 | 1) =>
        onChange(
            node
                ? moveNode(document, section.uid, node.uid, by)
                : moveSection(document, sectionIndex, sectionIndex + by),
        );

    return (
        <div className="shrink-0 border-b border-line bg-surface">
            <div className="flex h-12 items-center gap-1.5 px-2">
                <IconButton aria-label={p.backToAdd} title={`${p.backToAdd} (Esc)`} onClick={props.onBack}>
                    <ElementIcon name="back" className="size-4" />
                </IconButton>
                <span className="flex size-7 shrink-0 items-center justify-center rounded bg-accent text-white">
                    {node ? (
                        <ElementIcon name={node.type} className="size-4" />
                    ) : (
                        <SectionIcon type={section.type} className="size-4" />
                    )}
                </span>
                <h2 className={cn('min-w-0 flex-1 truncate font-semibold', hidden && 'text-ink-faint')}>
                    {name}
                </h2>
                <IconButton
                    aria-label={hidden ? d.show : d.hide}
                    title={hidden ? d.show : d.hide}
                    onClick={toggleHidden}
                >
                    <ElementIcon name={hidden ? 'eye-off' : 'eye'} className="size-4" />
                </IconButton>
                <IconButton
                    aria-label={d.duplicate}
                    title={`${d.duplicate} (Ctrl+D)`}
                    disabled={own}
                    onClick={duplicate}
                >
                    <ElementIcon name="copy" className="size-4" />
                </IconButton>
                <IconButton
                    tone="danger"
                    aria-label={d.remove}
                    title={`${d.remove} (Delete)`}
                    onClick={remove}
                >
                    <ElementIcon name="trash" className="size-4" />
                </IconButton>
                <RowMenu
                    label={p.actions(name)}
                    items={[
                        { label: d.moveUp, icon: ArrowUp, disabled: index <= 0, run: () => move(-1) },
                        {
                            label: d.moveDown,
                            icon: ArrowDown,
                            disabled: index < 0 || index >= siblings.length - 1,
                            run: () => move(1),
                        },
                        ...(node
                            ? [
                                  {
                                      label: p.selectParent,
                                      icon: CornerLeftUp,
                                      run: () => onSelect(section.uid, found?.parent?.uid ?? null),
                                  },
                              ]
                            : [
                                  {
                                      label: d.saveForReuse,
                                      icon: Bookmark,
                                      disabled: own,
                                      run: () => props.onSaveForReuse(section),
                                  },
                              ]),
                    ]}
                />
            </div>
            {node && (
                <nav
                    aria-label={p.path}
                    className="flex flex-wrap items-center gap-x-1 gap-y-0.5 px-3 pb-2 text-xs text-ink-muted"
                >
                    <button
                        type="button"
                        onClick={() => onSelect(section.uid, null)}
                        className="min-h-7 max-w-36 truncate rounded px-0.5 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                    >
                        {sectionName}
                    </button>
                    {path.slice(0, -1).map(parent => (
                        <span key={parent.uid} className="flex items-center gap-1">
                            <span aria-hidden>›</span>
                            <button
                                type="button"
                                onClick={() => onSelect(section.uid, parent.uid)}
                                className="min-h-7 max-w-28 truncate rounded px-0.5 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                            >
                                {nodeName(parent, ui)}
                            </button>
                        </span>
                    ))}
                    <span aria-hidden>›</span>
                    <span className="font-medium text-ink" aria-current="true">
                        {name}
                    </span>
                </nav>
            )}
        </div>
    );
}

type SheetHeight = 'half' | 'full';

/**
 * The panel on a phone (redesign R2): a sheet over the bottom of the page. Its handle drags it up
 * to nearly full height, or down to close it; the page stays in view above it.
 */
export function BottomSheet({
    open,
    onClose,
    label,
    children,
}: {
    open: boolean;
    onClose(): void;
    label: string;
    children: ReactNode;
}) {
    const { messages } = useI18n();
    const p = messages.design.panel;
    const [height, setHeight] = useState<SheetHeight>('half');
    const [offset, setOffset] = useState(0);
    const start = useRef<number | null>(null);
    const down = (event: PointerEvent<HTMLButtonElement>) => {
        start.current = event.clientY;
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    const moveTo = (event: PointerEvent<HTMLButtonElement>) => {
        if (start.current !== null) setOffset(event.clientY - start.current);
    };
    const up = () => {
        const moved = offset;
        start.current = null;
        setOffset(0);
        if (Math.abs(moved) < 8) {
            setHeight(height === 'half' ? 'full' : 'half');
        } else if (moved < -60) {
            setHeight('full');
        } else if (moved > 60) {
            if (height === 'full') setHeight('half');
            else onClose();
        }
    };
    if (!open) return null;
    return (
        <section
            aria-label={label}
            className={cn(
                'fixed inset-x-0 bottom-0 z-40 flex flex-col rounded-t-xl border-t border-line bg-surface shadow-[0_-8px_24px_rgb(0_0_0/0.12)]',
                offset === 0 && 'transition-[height] duration-200 ease-out motion-reduce:transition-none',
                height === 'full' ? 'h-[88dvh]' : 'h-[55dvh]',
            )}
            style={offset ? { transform: `translateY(${Math.max(-40, offset)}px)` } : undefined}
        >
            <div className="flex shrink-0 items-center">
                <button
                    type="button"
                    aria-label={p.sheetHandle}
                    title={p.sheetHandle}
                    onPointerDown={down}
                    onPointerMove={moveTo}
                    onPointerUp={up}
                    onPointerCancel={() => {
                        start.current = null;
                        setOffset(0);
                    }}
                    className="flex h-7 flex-1 touch-none items-center justify-center"
                >
                    <span className="h-1 w-10 rounded-full bg-line-strong" aria-hidden />
                </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </section>
    );
}

export type EditTab = 'content' | 'style' | 'advanced';

/**
 * The Edit panel's tabs (redesign R4), the same for sections and elements: Content (what it says
 * and shows), Style (how it looks) and Advanced (place, motion, ID). A tab with nothing in it for
 * this item is left out.
 */
export function EditTabs({ tab, onTab, tabs }: { tab: EditTab; onTab(tab: EditTab): void; tabs: EditTab[] }) {
    const { messages } = useI18n();
    const d = messages.design;
    const labels: Record<EditTab, string> = { content: d.content, style: d.style, advanced: d.tree.advanced };
    return (
        <div role="tablist" className="flex rounded-md bg-surface-muted p-0.5">
            {tabs.map(key => (
                <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={tab === key}
                    onClick={() => onTab(key)}
                    className={cn(
                        'h-8 flex-1 rounded text-sm font-medium transition-colors',
                        tab === key ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink',
                    )}
                >
                    {labels[key]}
                </button>
            ))}
        </div>
    );
}
