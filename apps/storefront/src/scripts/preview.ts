import { attachCountdowns } from './countdown';
import { playMotion } from './motion';
import { attachSlideshows } from './slideshow';
import { attachVideos } from './video';

/**
 * The page editor's preview (roadmap phase 15), loaded only on preview pages shown in the editor's
 * frame. It tells the editor which sections the page has and which one the merchant clicked,
 * outlines the selected section, redraws the page from the latest draft without a reload (the
 * scroll stays put), shows theme changes before they're saved, and keeps the page read-only.
 *
 * Since phase 58 it is also the canvas of a free section: a click picks the element under it, the
 * selected element gets an outline with its name and a small toolbar (move, duplicate, remove),
 * a double-click on a heading, a button or a badge changes its words in place, "Add section" and
 * "Add inside" ask the editor for something new, and a dragged element shows where it would land.
 * The page itself never changes here: every action is a message to the editor, which changes the
 * draft and asks for a redraw.
 *
 * Messages are accepted only from the editor's origin and only from the parent window, and are
 * sent only to that origin.
 */

const EDITOR = document.body.dataset.editorOrigin || location.origin;
const THEME_ATTRIBUTES = [
    'data-theme',
    'data-font',
    'data-buttons',
    'data-header',
    'data-cards',
    'data-logo',
    // Storefront switches (phase 27): the back-to-top link shows as soon as it is switched on.
    'data-cart-opens',
    'data-back-to-top',
];

let selected: string | null = null;
/** The node chosen inside the selected free section (phase 58), if any. */
let selectedNode: string | null = null;
/** Text being changed on the canvas: nothing redraws the page until it's finished. */
let editing: { element: HTMLElement; before: string } | null = null;
let refreshWaiting = false;
/**
 * A drag in progress (redesign R5, pointer events): a node grabbed on the page, or something new
 * from the editor's Add panel, which the editor follows over this frame and reports by position.
 */
let drag: { kind: 'node'; node: string; section: string; x: number; y: number; started: boolean } | null =
    null;
/** A new element from the Add panel is over the page. */
let draggingNew = false;
/** The click that ends a drag selects nothing. */
let swallowClick = false;
/** The sections of the layout being edited, in order (the editor says which, redesign R5). */
let editable: string[] = [];

const LABELS: Record<string, string> = JSON.parse(
    document.getElementById('preview-labels')?.dataset.labels ?? '{}',
);

function post(message: Record<string, unknown>) {
    window.parent.postMessage({ source: 'ecommbd-preview', ...message }, EDITOR);
}

function sections(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>('[data-section]')];
}

function announce() {
    post({ type: 'ready', sections: sections().map(section => section.dataset.section) });
}

const nodeOf = (target: EventTarget | null) =>
    (target as Element | null)?.closest<HTMLElement>('[data-node]') ?? null;
const sectionOf = (target: EventTarget | null) =>
    (target as Element | null)?.closest<HTMLElement>('[data-section]') ?? null;
const findNode = (uid: string | null) =>
    uid ? document.querySelector<HTMLElement>(`[data-node][data-u="${CSS.escape(uid)}"]`) : null;

// The canvas's own controls, drawn over the page: an outline with a name tag and a toolbar on the
// selected node, a lighter outline on the one under the pointer, "Add section" below a section,
// and a line where a dragged element would land.
const ICONS: Record<string, string> = {
    drag: 'M7 4.5h.5V5H7zM12.5 4.5h.5V5h-.5zM7 9.75h.5v.5H7zM12.5 9.75h.5v.5h-.5zM7 15h.5v.5H7zM12.5 15h.5v.5h-.5z',
    parent: 'M5.25 12.75V4.25h8.5M10.5 7.5l3.25-3.25L10.5 1M5.25 16.25h10.5',
    up: 'M10 15.75V4.25M5.25 9L10 4.25 14.75 9',
    down: 'M10 4.25v11.5M5.25 11L10 15.75 14.75 11',
    duplicate: 'M6.75 6.75h10.5v10.5H6.75zM13.25 3.75H2.75v10.5',
    remove: 'M3.75 5.75h12.5M7.75 5.75v-2h4.5v2M5.25 5.75l.75 10.5h8l.75-10.5M8.5 8.75v4.5M11.5 8.75v4.5',
};

function tool(action: string): string {
    const title = LABELS[action] ?? action;
    return `<button type="button" data-tool="${action}" title="${title}" aria-label="${title}"${
        action === 'drag' ? ' draggable="true"' : ''
    }><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" aria-hidden="true"><path d="${ICONS[action]}"/></svg></button>`;
}

function make(className: string, html = ''): HTMLElement {
    const element = document.createElement('div');
    element.className = className;
    element.innerHTML = html;
    element.dataset.canvasUi = '';
    document.body.append(element);
    return element;
}

const frame = make(
    'canvas-frame',
    `<span class="canvas-tag"></span><span class="canvas-tools">${[
        'drag',
        'parent',
        'up',
        'down',
        'duplicate',
        'remove',
    ]
        .map(tool)
        .join('')}</span>`,
);
const hover = make('canvas-hover', '<span class="canvas-tag"></span>');
// Between sections (redesign R5): "+" adds a section (the Add panel opens on layouts and
// elements), the folder picks a ready section.
const PLUS =
    '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg>';
const FOLDER =
    '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M2.75 5.25h5l1.5 1.75h8v8.75H2.75z"/></svg>';
const addButtons = () =>
    `<button type="button" data-add="blank" title="${LABELS.addBlank ?? ''}" aria-label="${LABELS.addBlank ?? ''}">${PLUS}</button><button type="button" data-add="library" title="${LABELS.addFromLibrary ?? ''}" aria-label="${LABELS.addFromLibrary ?? ''}">${FOLDER}</button>`;
const adder = make('canvas-add', addButtons());
/** At the end of the layout's sections: always there, and the empty page's starting point. */
const end = make('canvas-end');
end.hidden = true;
/** The line between two grid columns, dragged to resize them (redesign R5). */
const resizer = make('canvas-resize', '<span class="canvas-resize-label"></span>');
resizer.hidden = true;
const dropLine = make('canvas-drop');
let adderAfter: string | null = null;

/** Puts an overlay over an element (or hides it), in page coordinates. */
function place(overlay: HTMLElement, element: HTMLElement | null) {
    if (!element?.isConnected) {
        overlay.hidden = true;
        return;
    }
    const box = element.getBoundingClientRect();
    overlay.hidden = false;
    overlay.style.top = `${box.top + window.scrollY}px`;
    overlay.style.left = `${box.left + window.scrollX}px`;
    overlay.style.width = `${box.width}px`;
    overlay.style.height = `${box.height}px`;
    const tag = overlay.querySelector('.canvas-tag');
    if (tag) tag.textContent = element.dataset.nodeName ?? '';
    // Near the top of the page the tag and tools sit inside the outline instead of above it.
    overlay.classList.toggle('canvas-inside', box.top + window.scrollY < 28);
}

/**
 * Scrolls this page (and only this page) to an element. `scrollIntoView` would also scroll the
 * editor around the frame, which shows the page scaled down inside a clipped box.
 */
function scrollTo(element: HTMLElement, where: 'start' | 'center') {
    const box = element.getBoundingClientRect();
    const top =
        where === 'start'
            ? box.top + window.scrollY - 16
            : box.top + window.scrollY - Math.max(0, (window.innerHeight - box.height) / 2);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: Math.max(0, top), behavior: reduced ? 'auto' : 'smooth' });
}

function highlight(scroll: boolean) {
    for (const section of sections()) {
        const on = section.dataset.section === selected;
        // With a node chosen, the node carries the outline; its section steps back.
        section.classList.toggle('preview-selected', on && !selectedNode);
        if (on && scroll && !selectedNode) scrollTo(section, 'start');
    }
    const node = findNode(selectedNode);
    place(frame, node);
    if (!resizing) placeResizer(node);
    if (node && scroll) {
        const box = node.getBoundingClientRect();
        if (box.top < 40 || box.bottom > window.innerHeight) scrollTo(node, 'center');
    }
}

/** Fetches this page again (the draft just saved) and swaps in its content. */
async function refresh() {
    if (editing) {
        refreshWaiting = true;
        return;
    }
    let response: Response;
    try {
        response = await fetch(location.href, { cache: 'no-store', credentials: 'same-origin' });
    } catch {
        return;
    }
    if (!response.ok) return;
    const next = new DOMParser().parseFromString(await response.text(), 'text/html');
    if (next.body.dataset.preview !== 'editor') {
        post({ type: 'expired' });
        return;
    }
    const main = document.querySelector('main');
    const fresh = next.querySelector('main');
    if (main && fresh) main.replaceWith(document.adoptNode(fresh));
    // The header's and footer's own sections (phase 60) sit outside the main area.
    for (const area of document.querySelectorAll('[data-area]')) {
        const freshArea = next.querySelector(`[data-area="${area.getAttribute('data-area')}"]`);
        if (freshArea) area.replaceWith(document.adoptNode(freshArea));
    }
    // The Design options' stylesheets (phase 16) change with the sections.
    document.querySelectorAll('style[data-layout-css]').forEach(style => style.remove());
    for (const style of next.querySelectorAll('style[data-layout-css]')) {
        document.head.append(document.adoptNode(style));
    }
    for (const name of THEME_ATTRIBUTES) {
        const value = next.documentElement.getAttribute(name);
        if (value) document.documentElement.setAttribute(name, value);
    }
    attachSlideshows();
    attachVideos();
    attachCountdowns();
    placeEnd();
    highlight(false);
    announce();
}

interface ThemeMessage {
    attributes?: Record<string, string>;
    variables?: Record<string, string>;
    announcement?: { enabled: boolean; text: string };
}

/** Theme changes from the theme screen, before they're saved: only known attributes and hex colours. */
function applyTheme(theme: ThemeMessage) {
    const root = document.documentElement;
    for (const [name, value] of Object.entries(theme.attributes ?? {})) {
        if (THEME_ATTRIBUTES.includes(name) && /^[a-z0-9-]{1,40}$/.test(value))
            root.setAttribute(name, value);
    }
    for (const [name, value] of Object.entries(theme.variables ?? {})) {
        if (/^--[a-z-]{1,30}$/.test(name) && /^#[0-9a-f]{6}$/i.test(value))
            root.style.setProperty(name, value);
    }
    const bar = document.querySelector<HTMLElement>('[data-announcement]');
    if (bar && theme.announcement) {
        bar.hidden = !theme.announcement.enabled || !theme.announcement.text;
        const text = bar.querySelector('p');
        if (text) text.textContent = theme.announcement.text;
    }
}

window.addEventListener('message', event => {
    if (event.origin !== EDITOR || event.source !== window.parent) return;
    const data = event.data as {
        source?: string;
        type?: string;
        uid?: string;
        node?: string;
        url?: string;
        scale?: number;
        uids?: unknown[];
        x?: number;
        y?: number;
    } & ThemeMessage;
    if (data?.source !== 'ecommbd-editor') return;
    if (data.type === 'select') {
        selected = typeof data.uid === 'string' ? data.uid : null;
        selectedNode = typeof data.node === 'string' ? data.node : null;
        highlight(true);
    } else if (data.type === 'refresh') {
        void refresh();
    } else if (data.type === 'audit') {
        audit();
    } else if (data.type === 'play' && typeof data.node === 'string') {
        // The editor's "Play" button: this element's entrance, once.
        const element = document.querySelector<HTMLElement>(`[data-u="${CSS.escape(data.node)}"][data-anim]`);
        if (element) playMotion(element);
    } else if (data.type === 'sections' && Array.isArray(data.uids)) {
        editable = data.uids.filter((uid): uid is string => typeof uid === 'string');
        placeEnd();
    } else if (data.type === 'drag-over' && typeof data.x === 'number' && typeof data.y === 'number') {
        draggingNew = true;
        showLanding(landingAt(data.x, data.y, true));
        autoScroll(data.y);
    } else if (data.type === 'drop-at' && typeof data.x === 'number' && typeof data.y === 'number') {
        const spot = landingAt(data.x, data.y, true);
        draggingNew = false;
        showLanding(null);
        if (spot) post({ type: 'drop', ...spot.drop });
        else post({ type: 'drag-end' });
    } else if (data.type === 'drag-leave' || data.type === 'drag-cancel') {
        if (data.type === 'drag-cancel') draggingNew = false;
        showLanding(null);
    } else if (data.type === 'zoom' && typeof data.scale === 'number' && data.scale > 0) {
        // The editor shows this page scaled: the canvas's own controls keep their size on screen.
        document.documentElement.style.setProperty(
            '--canvas-ui',
            String(1 / Math.min(2, Math.max(0.3, data.scale))),
        );
        highlight(false);
    } else if (data.type === 'theme') {
        applyTheme(data);
    } else if (data.type === 'token' && typeof data.url === 'string') {
        // A renewed token: same page, new address (only on this site).
        const url = new URL(data.url, location.href);
        if (url.origin === location.origin && url.pathname === location.pathname) {
            history.replaceState(null, '', url.pathname + url.search);
        }
    }
});

/**
 * What can only be seen on the drawn page (the checklist, phase 62), at the width it's shown now:
 * whether the page scrolls sideways and which parts stick out, and which buttons are too small
 * to tap (under 44 px either way). Each is named by the section and the element it's in.
 */
function audit() {
    const width = document.documentElement.clientWidth;
    const where = (element: Element) => ({
        uid: sectionOf(element)?.dataset.section ?? null,
        node: nodeOf(element)?.dataset.u ?? null,
    });
    const key = (item: { uid: string | null; node: string | null }) => `${item.uid}/${item.node}`;
    const unique = (items: Array<{ uid: string | null; node: string | null }>) =>
        [...new Map(items.filter(item => item.uid).map(item => [key(item), item])).values()].slice(0, 20);
    const scrolls = document.documentElement.scrollWidth > width + 1;
    const wide = scrolls
        ? [...document.querySelectorAll<HTMLElement>('main [data-node], main [data-section]')].filter(
              element => {
                  const box = element.getBoundingClientRect();
                  return box.width > 0 && (box.right > width + 1 || box.left < -1);
              },
          )
        : [];
    const small = [
        ...document.querySelectorAll<HTMLElement>('main [data-section] :is(.button, button, .text-link)'),
    ].filter(element => {
        if (element.closest('[data-canvas-ui], [data-add-inside]')) return false;
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44);
    });
    post({
        type: 'audit-result',
        width,
        scrolls,
        overflow: unique(wide.map(where)),
        small: unique(small.map(where)),
    });
}

/** Ends a text edit: the new words go to the editor, or the old ones come back. */
function finishEdit(keep: boolean) {
    if (!editing) return;
    const { element, before } = editing;
    editing = null;
    element.removeAttribute('contenteditable');
    const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim();
    const node = nodeOf(element);
    if (keep && text !== before && node) {
        element.textContent = text;
        post({
            type: 'text',
            uid: sectionOf(node)?.dataset.section,
            node: node.dataset.u,
            field: element.dataset.edit,
            value: text,
        });
    } else {
        element.textContent = before;
    }
    if (refreshWaiting) {
        refreshWaiting = false;
        void refresh();
    }
}

// Read-only: links and forms do nothing. A click picks the node it's on (inside a free section),
// or the section; the toolbar and the "add" buttons tell the editor what to do.
document.addEventListener(
    'click',
    event => {
        const target = event.target as Element;
        if (editing?.element.contains(target)) return;
        if (target.closest('a')) event.preventDefault();
        // The click that ends a drag (a node let go on the page) selects nothing.
        if (swallowClick) {
            swallowClick = false;
            event.preventDefault();
            return;
        }
        const button = target.closest<HTMLElement>('[data-tool]');
        if (button) {
            const node = findNode(selectedNode);
            if (node && button.dataset.tool !== 'drag') {
                post({
                    type: 'node-action',
                    action: button.dataset.tool,
                    uid: sectionOf(node)?.dataset.section,
                    node: selectedNode,
                });
            }
            return;
        }
        const add = target.closest<HTMLElement>('[data-add]');
        if (add) {
            // Between sections (the hover bar) or at the end of the page.
            const after = add.closest('.canvas-end') ? (editable.at(-1) ?? null) : adderAfter;
            post({ type: 'add-section', after, library: add.dataset.add === 'library' });
            return;
        }
        const start = target.closest<HTMLElement>('[data-start]');
        if (start) {
            post({ type: 'start', what: start.dataset.start });
            return;
        }
        const section = sectionOf(target);
        if (!section) return;
        const node = nodeOf(target);
        selected = section.dataset.section ?? null;
        selectedNode = node?.dataset.u ?? null;
        highlight(false);
        if (node && target.closest('[data-add-inside]')) {
            post({ type: 'add-inside', uid: selected, node: selectedNode });
            return;
        }
        post({ type: 'select', uid: selected, node: selectedNode });
    },
    true,
);
document.addEventListener('submit', event => event.preventDefault(), true);

// Double-click a heading, a button or a badge to change its words in place.
document.addEventListener('dblclick', event => {
    const element = (event.target as Element).closest<HTMLElement>('[data-edit]');
    if (!element || editing) return;
    event.preventDefault();
    editing = { element, before: element.textContent ?? '' };
    element.setAttribute('contenteditable', 'plaintext-only');
    // Browsers without plain-text editing fall back to ordinary editing; only the text is kept.
    if (element.contentEditable !== 'plaintext-only') element.setAttribute('contenteditable', 'true');
    element.focus({ preventScroll: true });
    getSelection()?.selectAllChildren(element);
});
document.addEventListener('focusout', event => {
    if (editing && event.target === editing.element) finishEdit(true);
});

/** Keys the editor acts on, sent on when the frame has the keyboard. */
const EDITOR_KEYS = ['z', 'y', 's', 'c', 'v', 'd', 'i'];
document.addEventListener('keydown', event => {
    if (editing) {
        if (event.key === 'Enter') {
            event.preventDefault();
            editing.element.blur();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            finishEdit(false);
        }
        return;
    }
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const command = event.ctrlKey || event.metaKey;
    const plain = ['Delete', 'Backspace', 'ArrowUp', 'ArrowDown', 'Escape', 'p', '?'].includes(key);
    if ((command && EDITOR_KEYS.includes(key)) || (!command && !event.altKey && plain)) {
        event.preventDefault();
        post({ type: 'key', key, command, shift: event.shiftKey });
    }
});

document.addEventListener('mouseover', event => {
    const target = event.target as Element;
    if (target.closest('[data-canvas-ui]')) return;
    const section = sectionOf(target);
    for (const item of sections()) item.classList.toggle('preview-hover', item === section);
    const node = nodeOf(target);
    place(hover, node && node.dataset.u !== selectedNode && !drag?.started ? node : null);
    if (!resizing) placeResizer(node ?? findNode(selectedNode));
    // "Add section" sits on the lower edge of the section under the pointer.
    if (section) {
        const box = section.getBoundingClientRect();
        adderAfter = section.dataset.section ?? null;
        adder.hidden = false;
        adder.style.top = `${box.bottom + window.scrollY}px`;
    }
});
document.addEventListener('mouseleave', () => {
    hover.hidden = true;
    adder.hidden = true;
});

/**
 * Where something dragged would land (redesign R5): inside a section's tree (in which container,
 * at which place), or, for something new, between two sections (a section is then made around
 * it). `drop` is what the editor is told; `line` is where the line is drawn, in page coordinates.
 */
interface Spot {
    drop: Record<string, unknown>;
    line: { top: number; left: number; width: number; height: number };
}

/** Between sections: before the section under the pointer (upper half) or after it. */
function pageSpot(section: HTMLElement | null, y: number): Spot | null {
    const shown = editable
        .map(uid => document.querySelector<HTMLElement>(`[data-section="${CSS.escape(uid)}"]`))
        .filter((item): item is HTMLElement => !!item);
    const mine = section && editable.includes(section.dataset.section ?? '') ? section : null;
    let after: HTMLElement | null = null;
    let before: HTMLElement | null = null;
    if (mine) {
        const box = mine.getBoundingClientRect();
        if (y < box.top + box.height / 2) before = mine;
        else after = mine;
    } else {
        after = shown.at(-1) ?? null;
    }
    const edge = before
        ? before.getBoundingClientRect().top
        : after
          ? after.getBoundingClientRect().bottom
          : null;
    const area = (before ?? after ?? document.querySelector('main'))?.getBoundingClientRect();
    if (!area) return null;
    const top = edge ?? area.bottom;
    return {
        drop: {
            page: true,
            before: before?.dataset.section ?? null,
            after: after?.dataset.section ?? null,
        },
        line: {
            top: top - 2 + window.scrollY,
            left: area.left + window.scrollX,
            width: area.width,
            height: 4,
        },
    };
}

function landingAt(x: number, y: number, fresh: boolean): Spot | null {
    const target = document.elementFromPoint(x, y);
    if (fresh && target?.closest('.canvas-end')) return pageSpot(null, y);
    const section = sectionOf(target);
    const root = section?.querySelector<HTMLElement>(':scope > .tree');
    if (section && root && editable.includes(section.dataset.section ?? '')) {
        // The top and bottom edges of a section are "between sections" for something new.
        const band = section.getBoundingClientRect();
        if (fresh && (y < band.top + 10 || y > band.bottom - 10)) return pageSpot(section, y);
        return treeSpot(section, root, target, x, y);
    }
    return fresh ? pageSpot(section, y) : null;
}

function treeSpot(
    section: HTMLElement,
    root: HTMLElement,
    target: Element | null,
    x: number,
    y: number,
): Spot {
    const over = nodeOf(target);
    // Onto an empty container (or the bare inside of one): it goes in, at the end.
    const into = over?.classList.contains('box') ? over : null;
    const holder = into ?? over?.parentElement?.closest<HTMLElement>('.box') ?? root;
    const children = [...holder.children].filter(
        (child): child is HTMLElement =>
            (child as HTMLElement).hasAttribute('data-node') &&
            (child as HTMLElement).dataset.u !== drag?.node,
    );
    const flow = getComputedStyle(holder);
    const across =
        (flow.display === 'flex' && flow.flexDirection.startsWith('row')) ||
        (flow.display === 'grid' && flow.gridTemplateColumns.split(' ').length > 1 && holder !== root);
    let index = children.length;
    let edge: DOMRect | null = null;
    let before = false;
    for (const [position, child] of children.entries()) {
        const box = child.getBoundingClientRect();
        const middle = across ? box.left + box.width / 2 : box.top + box.height / 2;
        if ((across ? x : y) < middle) {
            index = position;
            edge = box;
            before = true;
            break;
        }
        edge = box;
    }
    const box = edge ?? holder.getBoundingClientRect();
    const line = across
        ? { top: box.top, left: (before || !edge ? box.left : box.right) - 1, width: 3, height: box.height }
        : { top: (before || !edge ? box.top : box.bottom) - 1, left: box.left, width: box.width, height: 3 };
    // The place among what the editor stores counts the dragged node itself, where it still is.
    const all = [...holder.children].filter(child => (child as HTMLElement).hasAttribute('data-node'));
    const at = children[index] ? all.indexOf(children[index]!) : all.length;
    return {
        drop: {
            uid: section.dataset.section ?? '',
            parent: holder === root ? null : (holder.dataset.u ?? null),
            index: at,
        },
        line: { ...line, top: line.top + window.scrollY, left: line.left + window.scrollX },
    };
}

function showLanding(spot: Spot | null) {
    dropLine.hidden = !spot;
    if (!spot) return;
    Object.assign(dropLine.style, {
        top: `${spot.line.top}px`,
        left: `${spot.line.left}px`,
        width: `${spot.line.width}px`,
        height: `${spot.line.height}px`,
    });
}

/** Near the top or bottom of the frame, a drag scrolls the page. */
function autoScroll(y: number) {
    if (y < 56) window.scrollBy(0, -18);
    else if (y > window.innerHeight - 56) window.scrollBy(0, 18);
}

// The browser's own drag (of a picture or a link) has no place in the editor.
document.addEventListener('dragstart', event => event.preventDefault());

// Grab a node by its body, or by the toolbar's handle, and move it (redesign R5). Under 5 px of
// movement it stays a click. Fingers drag only by the handle, so the page still scrolls.
document.addEventListener('pointerdown', event => {
    if (event.button !== 0 || editing || drag) return;
    const target = event.target as Element;
    const handle = target.closest('[data-tool="drag"]');
    if (!handle && (target.closest('[data-canvas-ui], [data-add-inside]') || event.pointerType === 'touch'))
        return;
    const node = handle ? findNode(selectedNode) : nodeOf(target);
    const section = sectionOf(node);
    if (!node?.dataset.u || !section?.dataset.section) return;
    drag = {
        kind: 'node',
        node: node.dataset.u,
        section: section.dataset.section,
        x: event.clientX,
        y: event.clientY,
        started: false,
    };
});
document.addEventListener('pointermove', event => {
    if (!drag) return;
    if (!drag.started) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
        drag.started = true;
        getSelection()?.removeAllRanges();
        document.body.classList.add('canvas-dragging');
        findNode(drag.node)?.classList.add('canvas-lifted');
        hover.hidden = true;
        post({ type: 'drag-start', uid: drag.section, node: drag.node });
    }
    event.preventDefault();
    showLanding(landingAt(event.clientX, event.clientY, false));
    autoScroll(event.clientY);
});
function endDrag(event: PointerEvent, drop: boolean) {
    if (!drag) return;
    const was = drag;
    drag = null;
    if (!was.started) return;
    document.body.classList.remove('canvas-dragging');
    findNode(was.node)?.classList.remove('canvas-lifted');
    const spot = drop ? landingAt(event.clientX, event.clientY, false) : null;
    showLanding(null);
    swallowClick = true;
    if (spot) post({ type: 'drop', ...spot.drop });
    post({ type: 'drag-end' });
}
document.addEventListener('pointerup', event => endDrag(event, true));
document.addEventListener('pointercancel', event => endDrag(event, false));

// Right-click (redesign R5): the item is selected and the editor opens its menu at the pointer.
document.addEventListener('contextmenu', event => {
    const target = event.target as Element;
    if (editing || target.closest('[data-canvas-ui]')) return;
    const section = sectionOf(target);
    if (!section) return;
    event.preventDefault();
    const node = nodeOf(target);
    selected = section.dataset.section ?? null;
    selectedNode = node?.dataset.u ?? null;
    highlight(false);
    post({ type: 'select', uid: selected, node: selectedNode });
    post({ type: 'context', uid: selected, node: selectedNode, x: event.clientX, y: event.clientY });
});

/** Two columns side by side, and the template each width share is stored as (redesign R5). */
const SHARES: Array<[number, string]> = [
    [0.25, '1-3'],
    [1 / 3, '1-2'],
    [0.5, '1-1'],
    [2 / 3, '2-1'],
    [0.75, '3-1'],
];
let resizeBox: HTMLElement | null = null;
let resizing: { box: HTMLElement; share: number } | null = null;

/** The grid of two columns at or around a node: its divider gets the resize handle. */
function twoColumns(node: HTMLElement | null): HTMLElement | null {
    for (let box = node; box; box = box.parentElement?.closest<HTMLElement>('[data-node]') ?? null) {
        if (!box.classList.contains('box')) continue;
        const style = getComputedStyle(box);
        const columns = [...box.children].filter(child => (child as HTMLElement).hasAttribute('data-node'));
        if (
            style.display === 'grid' &&
            style.gridTemplateColumns.split(' ').length === 2 &&
            columns.length === 2
        ) {
            return box;
        }
    }
    return null;
}

function placeResizer(node: HTMLElement | null) {
    resizeBox = twoColumns(node);
    if (!resizeBox) {
        resizer.hidden = true;
        return;
    }
    const [left, right] = [...resizeBox.children].filter(child =>
        (child as HTMLElement).hasAttribute('data-node'),
    ) as HTMLElement[];
    const box = resizeBox.getBoundingClientRect();
    const middle = (left!.getBoundingClientRect().right + right!.getBoundingClientRect().left) / 2;
    resizer.hidden = false;
    Object.assign(resizer.style, {
        top: `${box.top + window.scrollY}px`,
        left: `${middle + window.scrollX - 6}px`,
        height: `${box.height}px`,
    });
}

resizer.addEventListener('pointerdown', event => {
    if (!resizeBox) return;
    event.preventDefault();
    event.stopPropagation();
    resizer.setPointerCapture(event.pointerId);
    resizing = { box: resizeBox, share: 0.5 };
    resizer.classList.add('canvas-resize-active');
});
resizer.addEventListener('pointermove', event => {
    if (!resizing) return;
    const box = resizing.box.getBoundingClientRect();
    const raw = (event.clientX - box.left) / box.width;
    const [share] = SHARES.reduce((best, item) =>
        Math.abs(item[0] - raw) < Math.abs(best[0] - raw) ? item : best,
    );
    resizing.share = share;
    resizing.box.style.gridTemplateColumns = `${share}fr ${1 - share}fr`;
    const label = resizer.querySelector('.canvas-resize-label');
    if (label) label.textContent = `${Math.round(share * 100)}% · ${Math.round((1 - share) * 100)}%`;
    placeResizer(resizing.box);
});
resizer.addEventListener('pointerup', () => {
    if (!resizing) return;
    const { box, share } = resizing;
    resizing = null;
    resizer.classList.remove('canvas-resize-active');
    const template = SHARES.find(item => item[0] === share)?.[1];
    post({ type: 'resize', uid: sectionOf(box)?.dataset.section, node: box.dataset.u, columns: template });
});

/** The end of the layout's sections: add or drop here; on an empty page, the three ways to start. */
function placeEnd() {
    const last = editable
        .map(uid => document.querySelector<HTMLElement>(`[data-section="${CSS.escape(uid)}"]`))
        .filter((item): item is HTMLElement => !!item)
        .at(-1);
    if (!editable.length) {
        end.className = 'canvas-end canvas-end-empty';
        end.innerHTML = `<p>${LABELS.emptyPage ?? ''}</p><div>${[
            ['layout', LABELS.startLayout],
            ['section', LABELS.startSection],
            ['page', LABELS.startPage],
        ]
            .map(([key, text]) => `<button type="button" data-start="${key}">${text ?? key}</button>`)
            .join('')}</div>`;
        document.querySelector('main')?.append(end);
    } else {
        end.className = 'canvas-end';
        end.innerHTML = `<div>${addButtons()}</div><p>${LABELS.dropHere ?? ''}</p>`;
        if (last) last.after(end);
    }
    end.hidden = !last && editable.length > 0;
}

// The outline follows its node when the page moves under it.
window.addEventListener('resize', () => highlight(false));
new ResizeObserver(() => highlight(false)).observe(document.body);

highlight(false);
announce();
