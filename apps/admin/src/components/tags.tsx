import { CUSTOMER_TAGS, TAG_LIMITS } from '@ecommbd/shared/promotions';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState } from 'react';
import { adminApi } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Badge } from './ui/misc';

type Tone = 'slate' | 'red' | 'green' | 'sky' | 'teal';
const TONES: Record<string, Tone> = { fraud: 'red', new: 'sky', regular: 'teal', vip: 'green' };

/** A built-in tag in the admin's language; a custom one as it was typed. */
export function useTagLabel() {
    const { messages: m } = useI18n();
    return (tag: string) => m.coupons.tags.builtIn[tag] ?? tag;
}

/** Tags in use, for the filters and the suggestions (phase 26). */
export function useTags(enabled = true) {
    return useQuery({
        queryKey: ['tags'],
        enabled,
        staleTime: 60_000,
        queryFn: () =>
            adminApi<{ bdTags: { customer: string[]; order: string[] } }>(
                '{ bdTags { customer order } }',
            ).then(result => result.bdTags),
    });
}

/** Tags as small labels: Fraud is red, the other built-in ones have their own colour. */
export function TagBadges({ tags }: { tags: readonly string[] | null | undefined }) {
    const label = useTagLabel();
    if (!tags?.length) return null;
    return (
        <span className="inline-flex flex-wrap items-center gap-1">
            {tags.map(tag => (
                <Badge key={tag} tone={TONES[tag] ?? 'slate'}>
                    {label(tag)}
                </Badge>
            ))}
        </span>
    );
}

interface TagEditorProps {
    tags: readonly string[];
    /** `customer`: the four built-in tags are offered first. */
    kind: 'customer' | 'order';
    /** Saves the whole list; throws when the server refuses. */
    onSave(tags: string[]): Promise<unknown>;
    disabled?: boolean;
}

/**
 * The tags of one customer or order: each with a remove button, the tags not yet on it offered as
 * one-tap buttons, and a field for a new one. Every change saves at once.
 */
export function TagEditor({ tags, kind, onSave, disabled }: TagEditorProps) {
    const { messages: m } = useI18n();
    const t = m.coupons.tags;
    const label = useTagLabel();
    const toast = useToast();
    const used = useTags(!disabled);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const save = async (next: string[]) => {
        setBusy(true);
        try {
            await onSave(next);
            setText('');
        } catch {
            toast.error(t.invalid);
        } finally {
            setBusy(false);
        }
    };
    const has = (tag: string) => tags.some(existing => existing.toLowerCase() === tag.toLowerCase());
    const add = (tag: string) => {
        const clean = tag.trim();
        if (!clean || has(clean)) return setText('');
        if ([...clean].length > TAG_LIMITS.length || tags.length >= TAG_LIMITS.perRecord) {
            toast.error(t.invalid);
            return;
        }
        void save([...tags, clean]);
    };
    const suggestions = [
        ...(kind === 'customer' ? CUSTOMER_TAGS : []),
        ...((kind === 'customer' ? used.data?.customer : used.data?.order) ?? []),
    ].filter((tag, index, all) => !has(tag) && all.indexOf(tag) === index);
    return (
        <div className="space-y-2">
            {tags.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5">
                    {tags.map(tag => (
                        <li key={tag}>
                            <Badge tone={TONES[tag] ?? 'slate'} className="py-1">
                                {label(tag)}
                                {!disabled && (
                                    <button
                                        type="button"
                                        aria-label={t.remove(label(tag))}
                                        disabled={busy}
                                        onClick={() => void save(tags.filter(existing => existing !== tag))}
                                        className="-mr-1 rounded-sm p-0.5 hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent"
                                    >
                                        <X className="size-3" aria-hidden />
                                    </button>
                                )}
                            </Badge>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="text-sm text-ink-muted">{t.none}</p>
            )}
            {!disabled && (
                <>
                    {suggestions.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {suggestions.slice(0, 8).map(tag => (
                                <Button
                                    key={tag}
                                    size="sm"
                                    variant="secondary"
                                    disabled={busy}
                                    onClick={() => add(tag)}
                                >
                                    + {label(tag)}
                                </Button>
                            ))}
                        </div>
                    )}
                    <Input
                        aria-label={t.add}
                        placeholder={t.placeholder}
                        maxLength={TAG_LIMITS.length}
                        value={text}
                        disabled={busy}
                        onChange={event => setText(event.target.value)}
                        onKeyDown={event => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                add(text);
                            }
                        }}
                    />
                </>
            )}
        </div>
    );
}
