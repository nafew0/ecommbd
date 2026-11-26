import { cn } from '../../lib/cn';

export interface BarListItem {
    /** Unique among the rows; the label is used when left out. */
    key?: string;
    /** What the row is (a district, a courier, a campaign). Long names wrap. */
    label: string;
    /** Sets the bar's length. */
    value: number;
    /** The value as the merchant reads it, already formatted (৳১২,০০০, ২৫টি). */
    text: string;
    /** A second figure after the value, already formatted: a share (৬২%) or "১২ / ৪০". */
    secondary?: string;
}

interface BarListProps {
    items: BarListItem[];
    /** Names what the bars measure: the screen-reader table's caption. */
    title: string;
    /** Said in place of the list when there are no rows. */
    empty: string;
    /** Show at most this many rows; the rest are added up into one last row. Needs `others`. */
    max?: number;
    /** That last row. `text` and `secondary` get the rest added up; `label` gets how many rows it holds. */
    others?: {
        label(count: number): string;
        text(value: number): string;
        secondary?(value: number): string;
    };
    /** Keep the order given (statuses in their working order) instead of largest first. */
    ordered?: boolean;
    className?: string;
}

/**
 * A ranked list of horizontal bars (orders by district, by courier, by reason): the label and its
 * figures on one line, a thin bar under them. Plain boxes, one hue, and the same numbers in a table
 * for screen readers. Bars are scaled to the largest row shown.
 */
export function BarList({ items, title, empty, max, others, ordered, className }: BarListProps) {
    if (items.length === 0) {
        return <p className={cn('py-6 text-center text-sm text-ink-muted', className)}>{empty}</p>;
    }
    const sorted = ordered ? items : [...items].sort((a, b) => b.value - a.value);
    const cut = max !== undefined && others && sorted.length > max + 1;
    const shown = cut ? sorted.slice(0, max) : sorted;
    const rest = cut ? sorted.slice(max) : [];
    const restValue = rest.reduce((sum, item) => sum + item.value, 0);
    const rows: Array<BarListItem & { key: string; muted?: boolean }> = shown.map(item => ({
        ...item,
        key: item.key ?? item.label,
    }));
    if (cut && others) {
        rows.push({
            key: '__others',
            label: others.label(rest.length),
            value: restValue,
            text: others.text(restValue),
            secondary: others.secondary?.(restValue),
            muted: true,
        });
    }
    const top = Math.max(1, ...rows.map(row => row.value));

    return (
        <figure className={cn('min-w-0', className)}>
            <ol aria-hidden className="space-y-3">
                {rows.map(row => (
                    <li key={row.key} className="min-w-0">
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                            <span className={cn('min-w-0 wrap-anywhere', row.muted && 'text-ink-muted')}>
                                {row.label}
                            </span>
                            <span className="shrink-0 text-right tabular-nums">
                                <span className="font-semibold">{row.text}</span>
                                {row.secondary && (
                                    <span className="ml-2 text-[13px] text-ink-muted">{row.secondary}</span>
                                )}
                            </span>
                        </div>
                        <div className="mt-1 h-2 rounded-sm bg-accent-soft">
                            <div
                                style={{
                                    width: `${Math.max(row.value > 0 ? 1 : 0, (row.value / top) * 100)}%`,
                                }}
                                className={cn('h-full rounded-sm', row.muted ? 'bg-accent/35' : 'bg-accent')}
                            />
                        </div>
                    </li>
                ))}
            </ol>
            <table className="sr-only">
                <caption>{title}</caption>
                <tbody>
                    {rows.map(row => (
                        <tr key={row.key}>
                            <th scope="row">{row.label}</th>
                            <td>{row.text}</td>
                            {row.secondary !== undefined && <td>{row.secondary}</td>}
                        </tr>
                    ))}
                </tbody>
            </table>
        </figure>
    );
}
