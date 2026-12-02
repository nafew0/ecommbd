import {
    createNode,
    createSection,
    createStructure,
    findNode,
    LAYOUT_LIMITS,
    type LayoutDocument,
    NODE_LIMITS,
    STRUCTURE_PRESETS,
} from '@ecommbd/sections';
import { describe, expect, it, vi } from 'vitest';
import {
    addBlock,
    addToPage,
    PAGE_END,
    sectionIndexFor,
    anchorsOf,
    duplicateNode,
    duplicateSection,
    insertNode,
    insertSection,
    moveNode,
    moveNodeTo,
    moveTargets,
    nodeName,
    nodePath,
    openUpSection,
    readClip,
    removeNode,
    setNodeProp,
    setNodeStyle,
    updateNode,
    updateSection,
    moveBlock,
    moveSection,
    removeBlock,
    removeSection,
    sectionLabel,
    setBlockSetting,
    setHidden,
    setSetting,
    setStyle,
    writeClip,
} from './document-ops';

function page(): LayoutDocument {
    return { sections: [createSection('hero'), createSection('faq'), createSection('divider')] };
}

describe('page editor document changes', () => {
    it('changes settings, block settings and style without touching the original', () => {
        const before = page();
        const [hero, faq] = before.sections;
        const heading = { bn: 'ঈদ অফার', en: 'Eid offer' };
        const after = setStyle(
            setBlockSetting(
                setSetting(before, hero!.uid, 'heading', heading),
                faq!.uid,
                faq!.blocks[0]!.uid,
                'question',
                heading,
            ),
            hero!.uid,
            { background: 'dark' },
        );
        expect(after.sections[0]!.settings.heading).toEqual(heading);
        expect(after.sections[0]!.style.background).toBe('dark');
        expect(after.sections[1]!.blocks[0]!.settings.question).toEqual(heading);
        expect(before.sections[0]!.settings.heading).not.toEqual(heading);
        expect(before.sections[0]!.style.background).toBe('none');
        expect(setHidden(before, hero!.uid, true).sections[0]!.hidden).toBe(true);
    });

    it('moves, inserts and removes sections, at most 40', () => {
        const before = page();
        const moved = moveSection(before, 0, 2);
        expect(moved.sections.map(section => section.type)).toEqual(['faq', 'divider', 'hero']);
        expect(moveSection(before, 0, 5)).toBe(before);
        const banner = createSection('banner');
        expect(insertSection(before, banner, 1).sections.map(section => section.type)).toEqual([
            'hero',
            'banner',
            'faq',
            'divider',
        ]);
        expect(insertSection(before, banner).sections.at(-1)!.type).toBe('banner');
        const full = {
            sections: Array.from({ length: LAYOUT_LIMITS.sections }, () => createSection('divider')),
        };
        expect(insertSection(full, banner)).toBe(full);
        expect(duplicateSection(full, full.sections[0]!.uid)).toEqual({ document: full, copy: null });
        expect(removeSection(before, before.sections[1]!.uid).sections.map(section => section.type)).toEqual([
            'hero',
            'divider',
        ]);
    });

    it('duplicates a section right below it with new IDs', () => {
        const before = page();
        const { document, copy } = duplicateSection(before, before.sections[1]!.uid);
        expect(document.sections.map(section => section.type)).toEqual(['hero', 'faq', 'faq', 'divider']);
        expect(copy!.uid).not.toBe(before.sections[1]!.uid);
        expect(document.sections[2]).toBe(copy);
        expect(duplicateSection(before, 'missing').copy).toBeNull();
    });

    it('adds, moves and removes blocks within their limits', () => {
        const before = page();
        const faq = before.sections[1]!;
        const added = addBlock(before, faq.uid);
        expect(added.sections[1]!.blocks).toHaveLength(faq.blocks.length + 1);
        const reordered = moveBlock(added, faq.uid, 0, 1);
        expect(reordered.sections[1]!.blocks[1]!.uid).toBe(faq.blocks[0]!.uid);
        expect(moveBlock(added, faq.uid, 0, 99)).toEqual(added);
        const removed = removeBlock(added, faq.uid, faq.blocks[0]!.uid);
        expect(removed.sections[1]!.blocks.map(block => block.uid)).not.toContain(faq.blocks[0]!.uid);
        // A divider has no blocks; an FAQ keeps at least one question.
        expect(addBlock(before, before.sections[2]!.uid)).toEqual(before);
        let single = before;
        for (const block of faq.blocks.slice(1)) single = removeBlock(single, faq.uid, block.uid);
        expect(removeBlock(single, faq.uid, faq.blocks[0]!.uid).sections[1]!.blocks).toHaveLength(1);
    });

    it('names sections for the list and lists their anchors', () => {
        const before = page();
        expect(sectionLabel(before.sections[0]!, 'en')).toEqual({
            name: 'Hero',
            detail: 'The new collection is here',
        });
        expect(sectionLabel(before.sections[1]!, 'bn')).toEqual({
            name: 'প্রশ্ন ও উত্তর',
            detail: 'সাধারণ প্রশ্ন',
        });
        expect(sectionLabel(before.sections[2]!, 'en')).toEqual({ name: 'Divider', detail: '' });
        const withAnchor = setStyle(before, before.sections[1]!.uid, { anchor: 'faq' });
        expect(anchorsOf(withAnchor, 'en')).toEqual([{ anchor: 'faq', label: 'FAQ' }]);
    });
});

describe('changes to a free section’s tree', () => {
    const free = () => {
        const section = createSection('custom');
        return { document: { sections: [section, createSection('hero')] } as LayoutDocument, section };
    };
    const tree = (document: LayoutDocument) => document.sections[0]!.children!;

    it('changes a node’s props and its style for one device, leaving the original alone', () => {
        const { document, section } = free();
        const heading = tree(document)[0]!.children![1]!.children![0]!;
        const text = { bn: 'নতুন', en: 'New' };
        const after = setNodeStyle(
            setNodeStyle(
                setNodeProp(document, section.uid, heading.uid, 'text', text),
                section.uid,
                heading.uid,
                'phone',
                'fontSize',
                20,
            ),
            section.uid,
            heading.uid,
            'base',
            'color',
            '#112233',
        );
        const changed = findNode(tree(after), heading.uid)!.node;
        expect(changed.props.text).toEqual(text);
        expect(changed.style).toEqual({ base: { color: '#112233' }, phone: { fontSize: 20 } });
        expect(heading.style).toEqual({ base: {} });
        // Clearing the only value of a device removes the device.
        const cleared = setNodeStyle(after, section.uid, heading.uid, 'phone', 'fontSize', null);
        expect(findNode(tree(cleared), heading.uid)!.node.style).toEqual({ base: { color: '#112233' } });
    });

    it('adds inside a container or at the top, moves among siblings, duplicates and removes', () => {
        const { document, section } = free();
        const [grid] = tree(document);
        const right = grid!.children![1]!;
        const badge = createNode('badge');
        let next = insertNode(document, section.uid, right.uid, badge, 0).document;
        expect(findNode(tree(next), right.uid)!.node.children!.map(node => node.type)).toEqual([
            'badge',
            'heading',
            'text',
            'button',
        ]);
        next = moveNode(next, section.uid, badge.uid, 1);
        next = moveNode(next, section.uid, badge.uid, 1);
        // Already last: nothing moves.
        next = moveNode(moveNode(next, section.uid, badge.uid, 1), section.uid, badge.uid, 1);
        expect(findNode(tree(next), right.uid)!.node.children!.at(-1)!.uid).toBe(badge.uid);
        const copied = duplicateNode(next, section.uid, right.uid);
        expect(tree(copied.document)[0]!.children!.map(node => node.children!.length)).toEqual([1, 4, 4]);
        expect(copied.copy!.uid).not.toBe(right.uid);
        const top = insertNode(next, section.uid, null, createNode('divider')).document;
        expect(tree(top).map(node => node.type)).toEqual(['container', 'divider']);
        expect(tree(removeNode(top, section.uid, grid!.uid)).map(node => node.type)).toEqual(['divider']);
        // An element can't hold other nodes, and a ready-made section has no tree.
        expect(insertNode(document, section.uid, badge.uid, createNode('divider')).document).toBe(document);
        expect(insertNode(document, document.sections[1]!.uid, null, badge).document).toBe(document);
    });

    it('adds to the page: a section is made around an element added between sections (R3)', () => {
        const { document, section } = free();
        const heading = createNode('heading');
        const atEnd = addToPage(document, PAGE_END, heading);
        expect(atEnd.refused).toBeUndefined();
        expect(atEnd.document.sections.map(item => item.type)).toEqual(['custom', 'hero', 'custom']);
        const made = atEnd.document.sections[2]!;
        expect(atEnd.section).toBe(made.uid);
        expect(made.children!.map(node => node.uid)).toEqual([heading.uid]);
        // Between two sections, at the top, and a layout as the section's own boxes.
        const layout = createStructure(STRUCTURE_PRESETS.find(preset => preset.key === 'grid-2')!);
        const top = addToPage(document, { kind: 'page', index: 0 }, layout);
        expect(top.document.sections[0]!.children).toEqual([layout]);
        // Inside a column: it goes into the tree, no new section.
        const right = tree(document)[0]!.children![1]!;
        const inside = addToPage(
            document,
            { kind: 'inside', section: section.uid, parent: right.uid, index: 1 },
            createNode('badge'),
        );
        expect(inside.document.sections).toHaveLength(2);
        expect(inside.section).toBe(section.uid);
        expect(findNode(tree(inside.document), right.uid)!.node.children![1]!.type).toBe('badge');
        // A target that is gone: the end of the page.
        const gone = addToPage(
            document,
            { kind: 'inside', section: section.uid, parent: 'missing0', index: null },
            createNode('badge'),
        );
        expect(gone.document.sections).toHaveLength(3);
        // A ready-made section has no tree: what's added goes into a new section after it.
        const ready = document.sections[1]!;
        expect(
            sectionIndexFor(document, { kind: 'inside', section: ready.uid, parent: null, index: null }),
        ).toBe(2);
        expect(
            addToPage(document, { kind: 'inside', section: ready.uid, parent: null, index: null }, heading)
                .document.sections,
        ).toHaveLength(3);
        // The limits still hold.
        const full = { sections: Array.from({ length: LAYOUT_LIMITS.sections }, () => createSection('faq')) };
        expect(addToPage(full, PAGE_END, heading).refused).toBe('tooManySections');
    });

    it('refuses containers nested deeper than three, and more than 400 nodes', () => {
        const { document, section } = free();
        const column = tree(document)[0]!.children![0]!;
        const third = createNode('container');
        const withThird = insertNode(document, section.uid, column.uid, third);
        expect(withThird.refused).toBeUndefined();
        const fourth = insertNode(withThird.document, section.uid, third.uid, createNode('container'));
        expect(fourth.refused).toBe('tooDeep');
        expect(fourth.document).toBe(withThird.document);
        // A two-level layout fits at the top, not inside the second level.
        const structure = createStructure(STRUCTURE_PRESETS[1]);
        expect(insertNode(document, section.uid, null, structure).refused).toBeUndefined();
        expect(insertNode(document, section.uid, column.uid, structure).refused).toBe('tooDeep');
        expect(duplicateNode(withThird.document, section.uid, third.uid).refused).toBeUndefined();

        let full = document;
        while (!insertNode(full, section.uid, null, createNode('divider')).refused) {
            full = insertNode(full, section.uid, null, createNode('divider')).document;
        }
        expect(insertNode(full, section.uid, null, createNode('divider')).refused).toBe('tooManyNodes');
        expect(tree(full)).toHaveLength(NODE_LIMITS.nodes - 7 + 1);
    });

    it('opens a ready-made section up, names nodes and finds the way to one', () => {
        const { document, section } = free();
        const hero = document.sections[1]!;
        const opened = openUpSection(document, hero.uid);
        expect(opened.sections[1]).toMatchObject({ uid: hero.uid, type: 'custom' });
        expect(openUpSection(document, section.uid)).toEqual(document);
        expect(sectionLabel(opened.sections[1]!, 'en').detail).toBe('The new collection is here');

        const button = tree(document)[0]!.children![1]!.children![2]!;
        expect(nodePath(tree(document), button.uid).map(node => nodeName(node, 'en'))).toEqual([
            'Columns',
            'Column',
            'Button',
        ]);
        expect(nodeName({ ...button, label: 'Buy button' }, 'bn')).toBe('Buy button');
        const faq = createSection('faq');
        const opened2 = openUpSection({ sections: [faq] }, faq.uid);
        const liveNode = opened2.sections[0]!.children![0]!;
        expect(nodeName(liveNode, 'en')).toBe('FAQ');
        // A change to the section inside a live block.
        const renamed = updateNode(opened2, faq.uid, liveNode.uid, node => ({
            ...node,
            section: updateSection({ sections: [node.section!] }, node.section!.uid, item => ({
                ...item,
                hidden: true,
            })).sections[0]!,
        }));
        expect(renamed.sections[0]!.children![0]!.section!.hidden).toBe(true);
    });
});

describe('moving nodes, anchors and the clipboard (phase 58)', () => {
    const free = () => {
        const section = createSection('custom');
        const [grid] = section.children!;
        const [left, right] = grid!.children!;
        return {
            document: { sections: [section] } as LayoutDocument,
            section,
            grid: grid!,
            left: left!,
            right: right!,
        };
    };
    const types = (document: LayoutDocument, uid: string) =>
        findNode(document.sections[0]!.children!, uid)!.node.children!.map(node => node.type);

    it('moves a node to another container, and within its own', () => {
        const { document, section, left, right } = free();
        const [heading, text, button] = right.children!;
        // Into the left column, before its image.
        let next = moveNodeTo(document, section.uid, button!.uid, left.uid, 0).document;
        expect(types(next, left.uid)).toEqual(['button', 'image']);
        expect(types(next, right.uid)).toEqual(['heading', 'text']);
        // Down within the same container: the place is among what is there now.
        next = moveNodeTo(document, section.uid, heading!.uid, right.uid, 3).document;
        expect(types(next, right.uid)).toEqual(['text', 'button', 'heading']);
        next = moveNodeTo(document, section.uid, button!.uid, right.uid, 0).document;
        expect(types(next, right.uid)).toEqual(['button', 'heading', 'text']);
        // To the top of the section.
        next = moveNodeTo(document, section.uid, text!.uid, null, 0).document;
        expect(next.sections[0]!.children!.map(node => node.type)).toEqual(['text', 'container']);
        // Dropped where it already is: nothing changes.
        expect(moveNodeTo(document, section.uid, heading!.uid, right.uid, 0).document).toBe(document);
        expect(moveNodeTo(document, section.uid, heading!.uid, right.uid, 1).document).toBe(document);
    });

    it('refuses a container inside itself, and nesting too deep', () => {
        const { document, section, grid, left, right } = free();
        expect(moveNodeTo(document, section.uid, grid.uid, left.uid, 0).refused).toBe('insideItself');
        expect(moveNodeTo(document, section.uid, grid.uid, grid.uid, 0).refused).toBe('insideItself');
        // A column (with nothing nested in it) fits inside the other; a third level under that doesn't.
        const nested = moveNodeTo(document, section.uid, left.uid, right.uid, 0);
        expect(nested.refused).toBeUndefined();
        const deep = createStructure(STRUCTURE_PRESETS[1]);
        const withDeep = insertNode(document, section.uid, null, deep).document;
        expect(moveNodeTo(withDeep, section.uid, deep.uid, left.uid, 0).refused).toBe('tooDeep');
        // An element can't hold anything.
        const heading = right.children![0]!;
        expect(moveNodeTo(document, section.uid, left.uid, heading.uid, 0).document).toBe(document);
    });

    it('lists where a node can move to, by path', () => {
        const { section, grid, left, right } = free();
        expect(moveTargets(section, right.children![0]!.uid, 'en')).toEqual([
            { uid: grid.uid, label: 'Columns', count: 2 },
            { uid: left.uid, label: 'Columns / Column', count: 1 },
            { uid: right.uid, label: 'Columns / Column', count: 2 },
        ]);
        // A container can't move into itself or into what it holds.
        expect(moveTargets(section, grid.uid, 'en')).toEqual([]);
        expect(moveTargets(section, left.uid, 'en').map(target => target.uid)).toEqual([grid.uid, right.uid]);
    });

    it('offers the IDs of sections and of nodes to buttons', () => {
        const { document, section, right } = free();
        section.style.anchor = 'offer';
        const withAnchor = updateNode(document, section.uid, right.children![0]!.uid, node => ({
            ...node,
            anchor: 'sizes',
        }));
        expect(anchorsOf(withAnchor, 'en')).toEqual([
            { anchor: 'offer', label: 'Section' },
            { anchor: 'sizes', label: 'Heading' },
        ]);
    });

    it('copies a node or a section and pastes it with new IDs, read again for this release', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('window', {
            localStorage: {
                getItem: (key: string) => store.get(key) ?? null,
                setItem: (key: string, value: string) => void store.set(key, value),
            },
        });
        expect(readClip()).toBeNull();
        const { section, right } = free();
        expect(writeClip({ kind: 'node', node: right })).toBe(true);
        const pasted = readClip()!;
        expect(pasted.kind).toBe('node');
        const node = pasted.kind === 'node' ? pasted.node : null;
        expect(node!.children!.map(child => child.type)).toEqual(['heading', 'text', 'button']);
        expect(node!.uid).not.toBe(right.uid);
        expect(node!.children![0]!.uid).not.toBe(right.children![0]!.uid);

        writeClip({ kind: 'section', section });
        const copied = readClip()!;
        expect(copied.kind === 'section' && copied.section.type).toBe('custom');
        expect(copied.kind === 'section' && copied.section.uid).not.toBe(section.uid);
        // Anything else that got in there is ignored.
        store.set('ecommbd:builder-clipboard', '{"kind":"node","node":{"type":"marquee"}}');
        expect(readClip()).toBeNull();
        store.set('ecommbd:builder-clipboard', 'not json');
        expect(readClip()).toBeNull();
        vi.unstubAllGlobals();
    });
});
