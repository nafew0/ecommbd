import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/cn';
import { m } from '../../lib/motion';

/**
 * The right-click menu (redesign R5), for something on the page or a row in Structure: opened at
 * the pointer, kept on screen, closed by a choice, a click elsewhere (the page's frame included),
 * Escape or a scroll. Each item shows its keyboard shortcut, so the menu also teaches them.
 */

export interface ContextItem {
    label: string;
    shortcut?: string;
    run(): void;
    disabled?: boolean;
    danger?: boolean;
    /** A thin line above this item. */
    divider?: boolean;
}

export function ContextMenu({
    at,
    items,
    label,
    onClose,
}: {
    at: { x: number; y: number } | null;
    items: ContextItem[];
    label: string;
    onClose(): void;
}) {
    const menu = useRef<HTMLDivElement>(null);
    const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

    useLayoutEffect(() => {
        if (!at || !menu.current) {
            setPlace(null);
            return;
        }
        const box = menu.current.getBoundingClientRect();
        setPlace({
            left: Math.max(8, Math.min(at.x, window.innerWidth - box.width - 8)),
            top: Math.max(8, Math.min(at.y, window.innerHeight - box.height - 8)),
        });
        menu.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    }, [at]);

    useEffect(() => {
        if (!at) return;
        const close = (event: Event) => {
            if (event.type === 'pointerdown' && menu.current?.contains(event.target as Node)) return;
            onClose();
        };
        const key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const buttons = [
                    ...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []),
                ];
                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                const next =
                    buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];
                next?.focus();
            }
        };
        window.addEventListener('pointerdown', close, true);
        window.addEventListener('keydown', key, true);
        window.addEventListener('resize', close);
        // A click into the page's frame takes the focus from this window.
        window.addEventListener('blur', close);
        return () => {
            window.removeEventListener('pointerdown', close, true);
            window.removeEventListener('keydown', key, true);
            window.removeEventListener('resize', close);
            window.removeEventListener('blur', close);
        };
    }, [at, onClose]);

    if (!at) return null;
    return createPortal(
        <m.div
            ref={menu}
            role="menu"
            aria-label={label}
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.12 }}
            style={{
                left: place?.left ?? at.x,
                top: place?.top ?? at.y,
                visibility: place ? 'visible' : 'hidden',
            }}
            className="fixed z-[70] min-w-56 origin-top-left rounded-md border border-line bg-surface py-1 shadow-lg"
            onContextMenu={event => event.preventDefault()}
        >
            {items.map(item => (
                <div key={item.label}>
                    {item.divider && <div className="my-1 border-t border-line" role="separator" />}
                    <button
                        type="button"
                        role="menuitem"
                        disabled={item.disabled}
                        onClick={() => {
                            onClose();
                            item.run();
                        }}
                        className={cn(
                            'flex min-h-9 w-full items-center gap-4 px-3 text-left text-sm focus:bg-surface-muted focus:outline-none disabled:cursor-not-allowed disabled:text-ink-faint',
                            item.danger
                                ? 'text-danger hover:bg-danger-soft'
                                : 'text-ink hover:bg-surface-muted',
                        )}
                    >
                        <span className="flex-1">{item.label}</span>
                        {item.shortcut && (
                            <kbd className="font-sans text-xs text-ink-faint">{item.shortcut}</kbd>
                        )}
                    </button>
                </div>
            ))}
        </m.div>,
        document.body,
    );
}
