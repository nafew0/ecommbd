import {
    type Device,
    findNode,
    type LayoutDocument,
    type NodeData,
    nodeSnippet,
    type SectionData,
} from '@ecommbd/sections';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import { m, rise } from '../../lib/motion';
import type { LayoutWarning } from './design-api';
import { moveNode, nodeName } from './document-ops';
import { ElementIcon } from './element-icon';
import type { Language } from './field-controls';
import { IconButton } from './icon-button';
import { NodeSettings } from './node-settings';

/**
 * A free section in the settings panel (roadmap phases 56 and 58). With nothing chosen it offers
 * what can be added to the section. With a node chosen (on the canvas, in the Navigator, or from
 * a container's own list here) it shows that node's settings (node-settings.tsx), with the way
 * back along the top. "Add inside" under a container aims the Add panel there (redesign R3), so
 * it's always clear where the new element goes.
 */

interface NodeTreeProps {
    section: SectionData;
    document: LayoutDocument;
    language: Language;
    warnings: LayoutWarning[];
    onChange(document: LayoutDocument, key?: string): void;
    /** The node whose settings are open (null: the list). */
    selected: string | null;
    onSelect(uid: string | null): void;
    /** Opens the Add panel aimed inside this container (null: the section's top), redesign R3. */
    onAddHere(parentUid: string | null): void;
    /** A sales page: its own sections are offered as blocks. */
    landing?: boolean;
    /** The screen size being styled: the same one the preview shows. */
    device: Device;
    onDevice(device: Device): void;
}

export function NodeTree(props: NodeTreeProps) {
    const { section, document, language, warnings, onChange, device, onDevice } = props;
    const { selected, onSelect: setSelected } = props;
    const { messages: m_, language: ui } = useI18n();
    const d = m_.design;
    const t = d.tree;
    const nodes = section.children ?? [];
    const current = selected ? findNode(nodes, selected) : null;

    const issueOf = (node: NodeData) =>
        warnings.find(item => item.sectionId === section.uid && item.blockId === node.uid);

    const addButton = (parent: string | null, label: string) => (
        <button
            type="button"
            onClick={() => props.onAddHere(parent)}
            className="flex min-h-9 w-full items-center gap-2 rounded px-2 text-left text-sm text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
            <ElementIcon name="plus" className="size-4" />
            {label}
        </button>
    );

    const rows = (list: readonly NodeData[], depth: number) =>
        list.map((node, index) => {
            const issue = issueOf(node);
            const snippet = nodeSnippet(node, language);
            return (
                <li key={node.uid}>
                    <div
                        className={cn(
                            'group flex items-center rounded transition-colors hover:bg-surface-muted',
                            node.hidden && 'opacity-55',
                        )}
                    >
                        <button
                            type="button"
                            onClick={() => setSelected(node.uid)}
                            className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded px-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-accent"
                        >
                            <ElementIcon
                                name={node.type}
                                className={cn('size-4 shrink-0', issue ? 'text-danger' : 'text-ink-muted')}
                            />
                            <span className="shrink-0 font-medium text-ink">{nodeName(node, ui)}</span>
                            {snippet && <span className="truncate text-ink-muted">{snippet}</span>}
                        </button>
                        <span className="flex opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 max-lg:opacity-100">
                            <IconButton
                                aria-label={`${d.moveUp}: ${nodeName(node, ui)}`}
                                title={d.moveUp}
                                disabled={index === 0}
                                onClick={() => onChange(moveNode(document, section.uid, node.uid, -1))}
                            >
                                <ElementIcon name="up" className="size-4" />
                            </IconButton>
                            <IconButton
                                aria-label={`${d.moveDown}: ${nodeName(node, ui)}`}
                                title={d.moveDown}
                                disabled={index === list.length - 1}
                                onClick={() => onChange(moveNode(document, section.uid, node.uid, 1))}
                            >
                                <ElementIcon name="down" className="size-4" />
                            </IconButton>
                        </span>
                    </div>
                    {node.children && (
                        <ul className="ml-4 border-l border-line pl-1.5">
                            {rows(node.children, depth + 1)}
                            <li>{addButton(node.uid, t.addInside)}</li>
                        </ul>
                    )}
                </li>
            );
        });

    if (current) {
        const { node } = current;
        const general = warnings.filter(
            item =>
                item.sectionId === section.uid &&
                item.blockId === node.uid &&
                (item.field === '' || item.field === 'sections'),
        );
        return (
            <m.div key={node.uid} {...rise} className="space-y-5">
                {general.length > 0 && (
                    <ul className="space-y-1 rounded-md border border-line-strong bg-surface-muted px-3 py-2 text-sm text-danger">
                        {general.map(item => (
                            <li key={item.code}>{d.issues[item.code] ?? item.code}</li>
                        ))}
                    </ul>
                )}
                <NodeSettings
                    key={node.uid}
                    section={section}
                    node={node}
                    document={document}
                    language={language}
                    warnings={warnings}
                    onChange={onChange}
                    device={device}
                    onDevice={onDevice}
                    inside={
                        node.children && (
                            <section className="border-t border-line pt-4">
                                <h4 className="mb-1 text-xs font-semibold tracking-wide text-ink-muted uppercase">
                                    {t.inside}
                                </h4>
                                <ul>
                                    {rows(node.children, 0)}
                                    <li>{addButton(node.uid, t.addInside)}</li>
                                </ul>
                            </section>
                        )
                    }
                />
            </m.div>
        );
    }

    // The section itself: its layers are in the Navigator on the left and on the page; here is
    // where something new is added to the end of it.
    return (
        <div>
            <p className="mb-3 text-sm leading-relaxed text-ink-muted">
                {nodes.length === 0 ? t.empty : t.pickHint}
            </p>
            {addButton(null, t.add)}
        </div>
    );
}
