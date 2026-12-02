import type { NodeData } from '@ecommbd/sections';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { PreviewHandle } from './preview-frame';

/**
 * Dragging a tile from the Add panel onto the page (redesign R5). The browser's own drag and
 * drop doesn't reliably cross into the page's frame (another origin locally, a scaled frame
 * everywhere), so the editor follows the pointer itself: a sheet over the whole window keeps
 * every pointer event here, a small label follows the pointer, and the frame is told where the
 * pointer is in its own coordinates. It draws the landing line and, on release, says where it
 * landed. Under 5 px of movement the press stays a click.
 */

interface PanelDrag {
    preview(): PreviewHandle | null;
    /** The canvas now carries this new node (use-canvas `dragNew`). */
    begin(make: () => NodeData): void;
    /** Let go without a drop. */
    cancel(): void;
}

export function startPanelDrag(
    event: ReactPointerEvent<HTMLElement>,
    make: () => NodeData,
    label: string,
    drag: PanelDrag,
) {
    // Fingers scroll the panel; dragging is for a mouse or a pen.
    if (event.button !== 0 || event.pointerType === 'touch') return;
    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;
    let sheet: HTMLDivElement | null = null;
    let ghost: HTMLDivElement | null = null;

    const begin = () => {
        started = true;
        sheet = document.createElement('div');
        sheet.style.cssText = 'position:fixed;inset:0;z-index:60;cursor:grabbing;';
        ghost = document.createElement('div');
        ghost.textContent = label;
        ghost.setAttribute('aria-hidden', 'true');
        ghost.style.cssText =
            'position:fixed;z-index:61;pointer-events:none;padding:6px 10px;border-radius:4px;background:#0f766e;color:#fff;font:500 13px/1 system-ui,sans-serif;box-shadow:0 4px 12px rgb(0 0 0/.18);white-space:nowrap;';
        document.body.append(sheet, ghost);
        drag.begin(make);
    };

    const move = (next: PointerEvent) => {
        if (!started) {
            if (Math.hypot(next.clientX - startX, next.clientY - startY) < 5) return;
            begin();
        }
        next.preventDefault();
        if (ghost) ghost.style.transform = `translate(${next.clientX + 12}px, ${next.clientY + 12}px)`;
        const point = drag.preview()?.toFrame(next.clientX, next.clientY) ?? null;
        drag.preview()?.post(point ? { type: 'drag-over', ...point } : { type: 'drag-leave' });
    };

    const finish = (next: PointerEvent, drop: boolean) => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', cancel, true);
        window.removeEventListener('keydown', escape, true);
        sheet?.remove();
        ghost?.remove();
        if (!started) return;
        const point = drop ? (drag.preview()?.toFrame(next.clientX, next.clientY) ?? null) : null;
        if (point) {
            drag.preview()?.post({ type: 'drop-at', ...point });
        } else {
            drag.preview()?.post({ type: 'drag-cancel' });
            drag.cancel();
        }
    };
    const up = (next: PointerEvent) => finish(next, true);
    const cancel = (next: PointerEvent) => finish(next, false);
    const escape = (key: KeyboardEvent) => {
        if (key.key !== 'Escape' || !started) return;
        key.preventDefault();
        key.stopPropagation();
        finish(new PointerEvent('pointercancel'), false);
    };

    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('keydown', escape, true);
}
