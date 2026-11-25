import {
    type CustomScriptEntry,
    type CustomScriptPosition,
    type CustomScriptsSettings,
    customScriptsCost,
    parseCustomScriptHtml,
    parseScriptDomain,
    type StoredCustomScript,
} from '@ecommbd/shared/custom-scripts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Field } from '../components/form/field';
import { Button } from '../components/ui/button';
import { CollapsibleCard } from '../components/ui/disclosure';
import { Select, Textarea } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, PageSkeleton } from '../components/ui/misc';
import { SaveBar } from '../components/ui/save-bar';
import { Switch } from '../components/ui/switch';
import { adminApi, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useDraft } from '../lib/use-draft';

const SAVE = `
    mutation SaveCustomScripts($input: JSON!) {
        saveBdCustomScripts(input: $input) { settings errors { path code detail } }
    }
`;
const COST = `{ bdCustomScriptsCost { external { url bytes gzipBytes } } }`;

interface Pending {
    position: CustomScriptPosition;
    html: string;
    entries: CustomScriptEntry[];
}

/** What the screen edits: the stored entries to keep, pasted code not saved yet, the domains as text. */
interface Draft {
    safeMode: boolean;
    allowCheckout: boolean;
    domains: string;
    entries: StoredCustomScript[];
    pending: Pending[];
}

const toDraft = (settings: CustomScriptsSettings): Draft => ({
    safeMode: settings.safeMode,
    allowCheckout: settings.allowCheckout,
    domains: settings.domains.join('\n'),
    entries: settings.entries,
    pending: [],
});

const domainLines = (text: string) =>
    text
        .split(/[\n,]+/)
        .map(line => line.trim())
        .filter(Boolean);

const kb = (bytes: number) => (bytes / 1024).toFixed(1);

/**
 * Custom head and footer scripts (roadmap phase 26). Safe mode comes first: it is what a merchant
 * needs when something breaks. Code is pasted, checked at once with the same strict parser the
 * server uses, and shown as a list of what it is, never as raw HTML.
 */
export function CustomScriptsPage() {
    const { messages: m } = useI18n();
    const t = m.merchandising.scripts;
    const { can } = useAuth();
    const toast = useToast();
    const queryClient = useQueryClient();
    const isOwner = can('UpdateStoreSettings');
    const query = useQuery({
        queryKey: ['customScripts'],
        queryFn: () =>
            adminApi<{ bdCustomScriptsSettings: CustomScriptsSettings }>('{ bdCustomScriptsSettings }').then(
                result => result.bdCustomScriptsSettings,
            ),
    });
    const { draft, setDraft, load, dirty, discard } = useDraft<Draft>(null);
    const [html, setHtml] = useState('');
    const [position, setPosition] = useState<CustomScriptPosition>('head');
    const [pasteError, setPasteError] = useState<string | null>(null);
    const [problems, setProblems] = useState<string[]>([]);
    const [sizes, setSizes] = useState<Record<
        string,
        { bytes: number | null; gzipBytes: number | null }
    > | null>(null);
    const [measuring, setMeasuring] = useState(false);
    useEffect(() => {
        if (query.data && !draft) load(toDraft(query.data));
    }, [query.data, draft]);

    const describe = (code: string, detail?: string | null) =>
        (t.errors[code] ?? t.errors.invalid!)(detail ?? '');

    const save = useMutation({
        mutationFn: (value: Draft) =>
            adminApi<{
                saveBdCustomScripts: {
                    settings: CustomScriptsSettings | null;
                    errors: Array<{ path: string; code: string; detail: string | null }>;
                };
            }>(SAVE, {
                input: {
                    safeMode: value.safeMode,
                    allowCheckout: value.allowCheckout,
                    domains: domainLines(value.domains),
                    keep: value.entries.map(entry => entry.uid),
                    add: value.pending.map(item => ({ position: item.position, html: item.html })),
                },
            }).then(result => result.saveBdCustomScripts),
        onSuccess: (result, value) => {
            if (result.settings) {
                load(toDraft(result.settings));
                setProblems([]);
                setSizes(null);
                toast.success(t.saved);
                void queryClient.invalidateQueries({ queryKey: ['customScripts'] });
                return;
            }
            const typed = domainLines(value.domains);
            setProblems(
                result.errors.map(error => {
                    const index = Number(error.path.split('.')[1]);
                    return error.path.startsWith('domains.')
                        ? t.domainInvalid(typed[index] ?? '')
                        : describe(error.code, error.detail);
                }),
            );
            toast.error(t.fixErrors);
        },
        onError: error =>
            toast.error(
                error instanceof ApiError && error.code === 'FORBIDDEN'
                    ? m.errors.forbidden
                    : m.errors.generic,
            ),
    });

    if (!draft) return <PageSkeleton />;
    const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
    const all: CustomScriptEntry[] = [...draft.entries, ...draft.pending.flatMap(item => item.entries)];
    const domains = domainLines(draft.domains);
    const cost = customScriptsCost(
        all,
        domains.map(domain => parseScriptDomain(domain)).filter((domain): domain is string => !!domain),
    );

    const add = () => {
        const parsed = parseCustomScriptHtml(html);
        if (!parsed.ok) {
            setPasteError(describe(parsed.error.code, parsed.error.detail));
            return;
        }
        setPasteError(null);
        set({ pending: [...draft.pending, { position, html, entries: parsed.entries }] });
        setHtml('');
    };

    const measure = async () => {
        setMeasuring(true);
        try {
            const result = await adminApi<{
                bdCustomScriptsCost: {
                    external: Array<{ url: string; bytes: number | null; gzipBytes: number | null }>;
                };
            }>(COST);
            setSizes(Object.fromEntries(result.bdCustomScriptsCost.external.map(item => [item.url, item])));
        } catch {
            toast.error(m.errors.generic);
        } finally {
            setMeasuring(false);
        }
    };

    const label = (entry: CustomScriptEntry) =>
        entry.kind === 'script'
            ? entry.attrs.src || t.inline(t.bytes(kb(entry.body.length)))
            : entry.kind === 'meta'
              ? `${entry.attrs.name ?? entry.attrs.property}`
              : entry.items.map(item => new URL(item.attrs.src!).hostname).join(', ');

    const row = (
        entry: CustomScriptEntry,
        where: CustomScriptPosition,
        key: string,
        pending: boolean,
        onRemove: () => void,
    ) => (
        <li key={key} className="flex items-start gap-3 border-b border-line py-2 last:border-0">
            <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                    <Badge tone="slate">{t.kinds[entry.kind]}</Badge>
                    <Badge tone="sky">{t.positions[where]}</Badge>
                    {pending && <Badge tone="amber">{t.pending}</Badge>}
                </p>
                <p className="mt-1 break-all text-sm" data-script-label>
                    {label(entry)}
                </p>
            </div>
            <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t.remove(label(entry))}
                onClick={onRemove}
            >
                <X className="size-4" aria-hidden />
            </Button>
        </li>
    );

    return (
        <Page width="narrow">
            <PageHeader title={t.title} description={t.description} />
            <div className="space-y-4">
                {draft.safeMode && <Alert tone="warning">{t.safeModeOn}</Alert>}
                {problems.length > 0 && (
                    <Alert tone="error">
                        <ul className="list-disc pl-5">
                            {problems.map((problem, index) => (
                                <li key={index}>{problem}</li>
                            ))}
                        </ul>
                    </Alert>
                )}
                <Card>
                    <CardBody>
                        <Switch
                            label={t.safeMode}
                            description={t.safeModeHint}
                            checked={draft.safeMode}
                            onChange={safeMode => set({ safeMode })}
                        />
                    </CardBody>
                </Card>

                <Card>
                    <CardHeader title={t.listTitle} />
                    <CardBody>
                        {all.length === 0 ? (
                            <p className="text-sm text-ink-muted">{t.empty}</p>
                        ) : (
                            <ul data-testid="script-list">
                                {draft.entries.map(entry =>
                                    row(entry, entry.position, entry.uid, false, () =>
                                        set({
                                            entries: draft.entries.filter(item => item.uid !== entry.uid),
                                        }),
                                    ),
                                )}
                                {draft.pending.flatMap((item, index) =>
                                    item.entries.map((entry, part) =>
                                        row(entry, item.position, `p${index}-${part}`, true, () =>
                                            set({ pending: draft.pending.filter((_, i) => i !== index) }),
                                        ),
                                    ),
                                )}
                            </ul>
                        )}
                    </CardBody>
                </Card>

                <Card>
                    <CardHeader title={t.addTitle} description={t.addHint} />
                    <CardBody>
                        <Field label={t.code} errorMessage={pasteError ?? undefined}>
                            {control => (
                                <Textarea
                                    {...control}
                                    rows={6}
                                    spellCheck={false}
                                    className="font-mono text-[13px]"
                                    value={html}
                                    onChange={event => {
                                        setHtml(event.target.value);
                                        setPasteError(null);
                                    }}
                                />
                            )}
                        </Field>
                        <div className="flex flex-wrap items-end gap-3">
                            <Field label={t.position}>
                                {control => (
                                    <Select
                                        {...control}
                                        value={position}
                                        onChange={event =>
                                            setPosition(event.target.value as CustomScriptPosition)
                                        }
                                    >
                                        <option value="head">{t.positions.head}</option>
                                        <option value="footer">{t.positions.footer}</option>
                                    </Select>
                                )}
                            </Field>
                            <Button type="button" variant="secondary" disabled={!html.trim()} onClick={add}>
                                {t.add}
                            </Button>
                        </div>
                    </CardBody>
                </Card>

                <Card>
                    <CardHeader title={t.domainsTitle} description={t.domainsHint} />
                    <CardBody>
                        <Field label={t.domains}>
                            {control => (
                                <Textarea
                                    {...control}
                                    rows={4}
                                    spellCheck={false}
                                    className="font-mono text-[13px]"
                                    value={draft.domains}
                                    onChange={event => set({ domains: event.target.value })}
                                />
                            )}
                        </Field>
                        {cost.uncovered.length > 0 && (
                            <Alert tone="warning">
                                <p>{t.uncovered(cost.uncovered.join(', '))}</p>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    className="mt-2"
                                    onClick={() =>
                                        set({ domains: [...domains, ...cost.uncovered].join('\n') })
                                    }
                                >
                                    {t.addThese}
                                </Button>
                            </Alert>
                        )}
                        <p className="text-sm text-ink-muted">{t.limits}</p>
                    </CardBody>
                </Card>

                <Card>
                    <CardHeader title={t.costTitle} description={t.costHint} />
                    <CardBody>
                        {cost.scripts === 0 ? (
                            <p className="text-sm text-ink-muted">{t.costNone}</p>
                        ) : (
                            <>
                                <p className="text-sm" data-testid="script-cost">
                                    {t.costScripts}: {m.common.number(cost.scripts)} · {t.costInline}:{' '}
                                    {t.bytes(kb(cost.inlineBytes))} · {t.costExternal}:{' '}
                                    {m.common.number(cost.external.length)}
                                </p>
                                {cost.external.length > 0 && (
                                    <ul className="space-y-1 text-sm">
                                        {cost.external.map(url => {
                                            const size = sizes?.[url];
                                            return (
                                                <li key={url} className="break-all">
                                                    {url}:{' '}
                                                    <span className="text-ink-muted">
                                                        {size?.bytes != null && size.gzipBytes != null
                                                            ? `${t.bytes(kb(size.bytes))}, ${t.compressed(kb(size.gzipBytes))}`
                                                            : t.costUnknown}
                                                    </span>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                                {cost.external.length > 0 && !dirty && (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        loading={measuring}
                                        onClick={() => void measure()}
                                    >
                                        {t.measure}
                                    </Button>
                                )}
                            </>
                        )}
                    </CardBody>
                </Card>

                <CollapsibleCard
                    title={t.checkoutTitle}
                    summary={draft.allowCheckout ? m.common.on : m.common.off}
                    forceOpen={draft.allowCheckout}
                >
                    <Alert tone="warning">{t.checkoutWarning}</Alert>
                    <Switch
                        label={t.checkout}
                        description={isOwner ? undefined : t.checkoutOwner}
                        checked={draft.allowCheckout}
                        disabled={!isOwner && !draft.allowCheckout}
                        onChange={allowCheckout => set({ allowCheckout })}
                    />
                </CollapsibleCard>
            </div>
            <SaveBar
                dirty={dirty}
                saving={save.isPending}
                onSave={() => save.mutate(draft)}
                onDiscard={discard}
            />
        </Page>
    );
}
