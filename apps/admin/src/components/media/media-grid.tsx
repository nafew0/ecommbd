import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import { Skeleton } from '../ui/misc';
import { type MediaItem, PAGE_SIZE } from './media-api';

/**
 * Pictures as a grid of square tiles (roadmap phase 29): the media library and the picker. Each tile
 * is one button; what it does (open the details, or use the picture) is the caller's.
 */
export function MediaGrid({
    items,
    loading,
    onSelect,
    label,
    showUsage = false,
    selectedId,
}: {
    items: MediaItem[];
    loading: boolean;
    onSelect(item: MediaItem): void;
    /** The tile's accessible name: "Open red-saree.jpg", "Use red-saree.jpg". */
    label(item: MediaItem): string;
    showUsage?: boolean;
    selectedId?: string | null;
}) {
    const { messages: m, language } = useI18n();
    const t = m.media;
    if (loading) {
        return (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
                {Array.from({ length: 6 }, (_, index) => (
                    <li key={index}>
                        <Skeleton className="aspect-square w-full" />
                    </li>
                ))}
            </ul>
        );
    }
    return (
        <ul
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6"
            data-testid="media-grid"
        >
            {items.map(item => {
                const alt = item.alt[language] || item.alt.bn || item.alt.en;
                return (
                    <li key={item.id} className="min-w-0">
                        <button
                            type="button"
                            aria-label={label(item)}
                            aria-pressed={selectedId === undefined ? undefined : selectedId === item.id}
                            onClick={() => onSelect(item)}
                            className="block w-full rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                        >
                            <span
                                className={cn(
                                    'flex aspect-square items-center justify-center overflow-hidden rounded-md border bg-surface-muted',
                                    selectedId === item.id
                                        ? 'border-accent ring-2 ring-accent'
                                        : 'border-line',
                                )}
                            >
                                {item.preview ? (
                                    <img
                                        src={`${item.preview}?preset=small`}
                                        alt=""
                                        loading="lazy"
                                        className="size-full object-contain"
                                    />
                                ) : (
                                    <ImageOff className="size-6 text-ink-faint" aria-hidden />
                                )}
                            </span>
                            <span className="mt-1.5 block truncate text-[13px] text-ink" title={item.name}>
                                {alt || item.name}
                            </span>
                            {showUsage && (
                                <span
                                    className={cn(
                                        'block text-xs',
                                        item.usageCount ? 'text-ink-muted' : 'text-warn',
                                    )}
                                >
                                    {item.status === 'failed'
                                        ? t.failed
                                        : item.status === 'pending'
                                          ? t.preparing
                                          : t.usedIn(item.usageCount)}
                                </span>
                            )}
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}

/** Previous and next under the grid, with "1–40 of 120". */
export function MediaPager({
    page,
    total,
    onChange,
}: {
    page: number;
    total: number;
    onChange(page: number): void;
}) {
    const { messages: m } = useI18n();
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (total <= PAGE_SIZE) return null;
    return (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 text-sm text-ink-muted">
            <span>
                {m.list.showing((page - 1) * PAGE_SIZE + 1, Math.min(page * PAGE_SIZE, total), total)}
            </span>
            <div className="flex items-center gap-1">
                <button
                    type="button"
                    className="rounded p-2 hover:bg-surface-muted disabled:opacity-40"
                    aria-label={m.list.previous}
                    disabled={page <= 1}
                    onClick={() => onChange(page - 1)}
                >
                    <ChevronLeft className="size-4" aria-hidden />
                </button>
                <span>{m.list.pageOf(page, pages)}</span>
                <button
                    type="button"
                    className="rounded p-2 hover:bg-surface-muted disabled:opacity-40"
                    aria-label={m.list.next}
                    disabled={page >= pages}
                    onClick={() => onChange(page + 1)}
                >
                    <ChevronRight className="size-4" aria-hidden />
                </button>
            </div>
        </div>
    );
}
