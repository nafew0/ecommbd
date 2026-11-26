import { useMessages } from '../../lib/i18n';

/** A report's definition, closed under "How this is counted" so the figures come first. */
export function ReportHelp({ text }: { text: string }) {
    const r = useMessages().reports;
    return (
        <details className="text-[13px] text-ink-muted">
            <summary className="inline-flex min-h-9 cursor-pointer items-center rounded-md hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
                {r.howCounted}
            </summary>
            <p className="mt-1 max-w-prose">{text}</p>
        </details>
    );
}
