import { X } from 'lucide-react';
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../lib/i18n';
import { m } from '../../lib/motion';
import { IconButton } from './icon-button';

/**
 * Structure (redesign R2): the page's sections and, under each, its boxes and elements, in a
 * small window that floats over the right of the page. Closed by default; the top bar's button
 * or Ctrl/⌘+I opens it. It moves by its title bar and resizes at its corner, and this browser
 * remembers whether it was open, where it was and how big.
 */

const KEY = 'ecommbd.editor.structure';

interface Place {
    open: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
}

const WIDTH = 300;
const HEIGHT = 440;

function defaults(): Place {
    return {
        open: false,
        x: Math.max(8, window.innerWidth - WIDTH - 24),
        // Below the canvas's own controls (hide panel, zoom).
        y: 104,
        width: WIDTH,
        height: Math.min(HEIGHT, window.innerHeight - 96),
    };
}

/** Keeps the window on screen after the browser window got smaller. */
function onScreen(place: Place): Place {
    const width = Math.min(Math.max(240, place.width), window.innerWidth - 16);
    const height = Math.min(Math.max(200, place.height), window.innerHeight - 72);
    return {
        ...place,
        width,
        height,
        x: Math.min(Math.max(8, place.x), window.innerWidth - width - 8),
        y: Math.min(Math.max(56, place.y), window.innerHeight - height - 8),
    };
}

/** Whether Structure is open, and where: kept in this browser. */
export function useStructureWindow() {
    const [place, setPlace] = useState<Place>(() => {
        try {
            const saved = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as Partial<Place> | null;
            return onScreen({ ...defaults(), ...(saved ?? {}) });
        } catch {
            return defaults();
        }
    });
    useEffect(() => {
        try {
            window.localStorage.setItem(KEY, JSON.stringify(place));
        } catch {
            // Not remembered: it still works.
        }
    }, [place]);
    useEffect(() => {
        const fit = () => setPlace(current => onScreen(current));
        window.addEventListener('resize', fit);
        return () => window.removeEventListener('resize', fit);
    }, []);
    return {
        place,
        setPlace,
        open: place.open,
        toggle: () => setPlace(current => ({ ...current, open: !current.open })),
        close: () => setPlace(current => ({ ...current, open: false })),
    };
}

export function StructureWindow({
    window: control,
    children,
}: {
    window: ReturnType<typeof useStructureWindow>;
    children: ReactNode;
}) {
    const { messages } = useI18n();
    const p = messages.design.panel;
    const { place, setPlace } = control;
    const box = useRef<HTMLDivElement>(null);
    const grab = useRef<{ x: number; y: number } | null>(null);

    // The corner resize is the browser's own: what it comes to is kept.
    useEffect(() => {
        const element = box.current;
        if (!element) return;
        const observer = new ResizeObserver(() => {
            const width = Math.round(element.offsetWidth);
            const height = Math.round(element.offsetHeight);
            setPlace(current =>
                current.width === width && current.height === height
                    ? current
                    : { ...current, width, height },
            );
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [setPlace]);

    const down = (event: PointerEvent<HTMLDivElement>) => {
        if ((event.target as Element).closest('button')) return;
        grab.current = { x: event.clientX - place.x, y: event.clientY - place.y };
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    const moveTo = (event: PointerEvent<HTMLDivElement>) => {
        if (!grab.current) return;
        const x = event.clientX - grab.current.x;
        const y = event.clientY - grab.current.y;
        setPlace(current => onScreen({ ...current, x, y }));
    };

    return (
        <m.div
            ref={box}
            role="region"
            aria-label={p.structure}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            style={{ left: place.x, top: place.y, width: place.width, height: place.height }}
            className="fixed z-30 flex min-h-[200px] min-w-[240px] resize flex-col overflow-hidden rounded-lg border border-line-strong bg-surface shadow-xl"
        >
            <div
                onPointerDown={down}
                onPointerMove={moveTo}
                onPointerUp={() => (grab.current = null)}
                onPointerCancel={() => (grab.current = null)}
                title={p.moveStructure}
                className="flex h-10 shrink-0 cursor-move touch-none items-center gap-2 border-b border-line bg-surface-muted pr-1 pl-3 select-none"
            >
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{p.structure}</h2>
                <span className="text-[11px] text-ink-faint">{p.structureShortcut}</span>
                <IconButton aria-label={p.closeStructure} title={p.closeStructure} onClick={control.close}>
                    <X className="size-4" aria-hidden />
                </IconButton>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </m.div>
    );
}
