import type { MarketingPlatform, MarketingSettings } from '@ecommbd/shared/marketing';
import { BROWSER_EVENTS } from '@ecommbd/shared/meta';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Field } from '../components/form/field';
import { Button } from '../components/ui/button';
import { CollapsibleCard, MoreFields } from '../components/ui/disclosure';
import { Input, Select } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import {
    Alert,
    Badge,
    type BadgeTone,
    Card,
    CardBody,
    CardHeader,
    PageHeader,
    PageSkeleton,
} from '../components/ui/misc';
import { SaveBar } from '../components/ui/save-bar';
import { Switch } from '../components/ui/switch';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errorMap } from '../lib/form';
import { useI18n } from '../lib/i18n';
import {
    type TestAnswer,
    testOutcome,
    tidyId,
    type TrackingPart,
    trackingPart,
    withTracking,
} from '../lib/marketing';
import { useAgo } from '../lib/orders';
import { useToast } from '../lib/toast';
import { useDraft } from '../lib/use-draft';

interface Hold {
    platform: string;
    target: string;
    kind: string;
    message: string;
}

interface Setup {
    settings: MarketingSettings;
    tiktokTokenSaved: boolean;
    ga4SecretSaved: boolean;
    holds: Hold[];
    keyringConfigured: boolean;
    tiktokApiVersion: string;
}

interface MarketingEvent {
    id: string;
    createdAt: string;
    platform: string;
    target: string;
    eventName: string;
    source: string;
    status: string;
    payload: unknown;
    response: unknown;
    error: string | null;
    attempts: number;
}

const SETUP = `{ bdMarketingSetup { settings tiktokTokenSaved ga4SecretSaved keyringConfigured tiktokApiVersion holds { platform target kind message } } }`;
const UPDATE = `mutation ($input: JSON!) { updateBdMarketingSettings(input: $input) { settings errors { path code } } }`;
const SECRET = `mutation ($platform: String!, $secret: String!) { saveBdMarketingSecret(platform: $platform, secret: $secret) { path code } }`;
const TEST = `mutation ($platform: String!) { sendBdMarketingTestEvent(platform: $platform) { ok code message validationMessages { fieldPath description validationCode } } }`;
const PAGE_SIZE = 50;
const EVENTS = `query ($platform: String, $eventName: String, $status: String, $order: String, $skip: Int) {
    bdMarketingEvents(platform: $platform, eventName: $eventName, status: $status, order: $order, skip: $skip, take: ${PAGE_SIZE}) {
        totalItems
        items { id createdAt platform target eventName source status payload response error attempts }
    }
}`;

const TONES: Record<string, BadgeTone> = { queued: 'amber', sent: 'green', failed: 'red', skipped: 'slate' };

const fetchSetup = () => adminApi<{ bdMarketingSetup: Setup }>(SETUP).then(r => r.bdMarketingSetup);

/**
 * Marketing → TikTok and Google (roadmap phase 31): one card each for TikTok, Google Analytics 4
 * and Google Tag Manager, and the event log of what the server sent. The Purchase trigger is the
 * one chosen on the Meta tracking screen. Tokens and secrets are write-only.
 */
export function OtherTrackingPage() {
    const { messages: m } = useI18n();
    const t = m.marketingTracking.tracking;
    const { can } = useAuth();
    const toast = useToast();
    const queryClient = useQueryClient();
    const canEdit = can('UpdateStoreSettings') || can('ManageTracking');
    const query = useQuery({ queryKey: ['marketingSetup'], queryFn: fetchSetup });
    const { draft, setDraft, load, dirty, discard } = useDraft<TrackingPart>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    useEffect(() => {
        if (query.data && !draft) load(trackingPart(query.data.settings));
    }, [query.data, draft]);
    const refresh = () => void queryClient.invalidateQueries({ queryKey: ['marketingSetup'] });
    const save = useMutation({
        // The feeds screen edits the same settings object: send the newest one with our part.
        mutationFn: async (part: TrackingPart) => {
            const latest = await fetchSetup();
            return adminApi<{
                updateBdMarketingSettings: {
                    settings: MarketingSettings | null;
                    errors: Array<{ path: string; code: string }>;
                };
            }>(UPDATE, { input: withTracking(latest.settings, part) }).then(r => r.updateBdMarketingSettings);
        },
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (result.settings) {
                load(trackingPart(result.settings));
                toast.success(t.saved);
                refresh();
            } else {
                toast.error(m.settings.fixErrors);
            }
        },
        onError: () => toast.error(m.errors.generic),
    });
    if (!draft || !query.data) return <PageSkeleton />;
    const setup = query.data;
    const saved = setup.settings;
    const holdOf = (platform: MarketingPlatform) => setup.holds.find(hold => hold.platform === platform);
    const tiktokHold = holdOf('tiktok');
    const ga4Hold = holdOf('ga4');
    const purchaseNote = (
        <p className="text-sm text-ink-muted">
            {t.purchaseNote}{' '}
            <Link to="/marketing/tracking" className="font-medium text-accent underline">
                {t.purchaseLink}
            </Link>
        </p>
    );

    return (
        <Page width="narrow">
            <PageHeader title={t.title} description={t.description} />
            <div className="mb-4 space-y-2">
                {!canEdit && <Alert>{m.settings.readOnly}</Alert>}
                {canEdit && !setup.keyringConfigured && <Alert tone="warning">{t.noKeyring}</Alert>}
            </div>
            <div className="space-y-4">
                <Card data-testid="tiktok-card">
                    <CardHeader title={t.tiktok.title} description={t.tiktok.description} />
                    <CardBody className="space-y-4">
                        {tiktokHold && (
                            <Alert tone="error">
                                {(t.tiktok.holds[tiktokHold.kind] ?? t.tiktok.holds.token)!(
                                    tiktokHold.target,
                                    tiktokHold.message,
                                )}
                            </Alert>
                        )}
                        <Switch
                            label={t.tiktok.enabled}
                            checked={draft.tiktok.enabled}
                            disabled={!canEdit}
                            onChange={enabled => setDraft({ ...draft, tiktok: { ...draft.tiktok, enabled } })}
                        />
                        <Field
                            label={t.tiktok.pixelCode}
                            hint={t.tiktok.pixelCodeHint}
                            error={errors['tiktok.pixelCode']}
                        >
                            {control => (
                                <Input
                                    {...control}
                                    className="font-mono sm:w-80"
                                    maxLength={30}
                                    autoCapitalize="characters"
                                    spellCheck={false}
                                    value={draft.tiktok.pixelCode}
                                    disabled={!canEdit}
                                    onChange={event =>
                                        setDraft({
                                            ...draft,
                                            tiktok: {
                                                ...draft.tiktok,
                                                pixelCode: tidyId(event.target.value),
                                            },
                                        })
                                    }
                                />
                            )}
                        </Field>
                        <Switch
                            label={t.tiktok.browserPixel}
                            description={t.tiktok.browserPixelHint}
                            checked={draft.tiktok.browserPixel}
                            disabled={!canEdit}
                            onChange={browserPixel =>
                                setDraft({ ...draft, tiktok: { ...draft.tiktok, browserPixel } })
                            }
                        />
                        {purchaseNote}
                        {canEdit && setup.keyringConfigured && (
                            <SecretForm
                                platform="tiktok"
                                // The token belongs to the saved Pixel code, not the one being typed.
                                ready={
                                    !!saved.tiktok.pixelCode &&
                                    saved.tiktok.pixelCode === draft.tiktok.pixelCode
                                }
                                saved={setup.tiktokTokenSaved}
                                canTest={!!saved.tiktok.testEventCode}
                                labels={{
                                    field: t.tiktok.token,
                                    hint: t.tiktok.tokenHint,
                                    saved: t.tiktok.tokenSaved,
                                    missing: t.tiktok.tokenMissing,
                                    save: t.tiktok.saveToken,
                                    testNeeds: t.tiktok.testNeedsCode,
                                }}
                                explain={answer => {
                                    const outcome = testOutcome(answer);
                                    if (outcome === 'ok') return { ok: true, text: t.tiktok.testOk };
                                    if (outcome === 'setup')
                                        return {
                                            ok: false,
                                            text: t.testErrors[answer.code!] ?? t.testErrors.off!,
                                        };
                                    return {
                                        ok: false,
                                        text:
                                            outcome === 'unreachable'
                                                ? t.tiktok.testUnreachable
                                                : t.tiktok.testFailed(answer.message ?? ''),
                                    };
                                }}
                                onChanged={refresh}
                            />
                        )}
                        <MoreFields
                            summary={t.tiktok.moreSummary}
                            forceOpen={!!draft.tiktok.testEventCode || !!errors['tiktok.testEventCode']}
                        >
                            <Field
                                label={t.tiktok.testCode}
                                hint={t.tiktok.testCodeHint}
                                error={errors['tiktok.testEventCode']}
                                optional
                            >
                                {control => (
                                    <Input
                                        {...control}
                                        maxLength={40}
                                        className="w-48"
                                        value={draft.tiktok.testEventCode}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            setDraft({
                                                ...draft,
                                                tiktok: {
                                                    ...draft.tiktok,
                                                    testEventCode: event.target.value,
                                                },
                                            })
                                        }
                                    />
                                )}
                            </Field>
                        </MoreFields>
                    </CardBody>
                </Card>

                <Card data-testid="ga4-card">
                    <CardHeader title={t.ga4.title} description={t.ga4.description} />
                    <CardBody className="space-y-4">
                        {ga4Hold && (
                            <Alert tone="error">
                                {(t.ga4.holds[ga4Hold.kind] ?? t.ga4.holds.token)!(
                                    ga4Hold.target,
                                    ga4Hold.message,
                                )}
                            </Alert>
                        )}
                        <Switch
                            label={t.ga4.enabled}
                            checked={draft.ga4.enabled}
                            disabled={!canEdit}
                            onChange={enabled => setDraft({ ...draft, ga4: { ...draft.ga4, enabled } })}
                        />
                        <Field
                            label={t.ga4.measurementId}
                            hint={t.ga4.measurementIdHint}
                            error={errors['ga4.measurementId']}
                        >
                            {control => (
                                <Input
                                    {...control}
                                    className="font-mono sm:w-64"
                                    maxLength={22}
                                    autoCapitalize="characters"
                                    spellCheck={false}
                                    placeholder="G-"
                                    value={draft.ga4.measurementId}
                                    disabled={!canEdit}
                                    onChange={event =>
                                        setDraft({
                                            ...draft,
                                            ga4: { ...draft.ga4, measurementId: tidyId(event.target.value) },
                                        })
                                    }
                                />
                            )}
                        </Field>
                        <Switch
                            label={t.ga4.browserTag}
                            description={t.ga4.browserTagHint}
                            checked={draft.ga4.browserTag}
                            disabled={!canEdit}
                            onChange={browserTag => setDraft({ ...draft, ga4: { ...draft.ga4, browserTag } })}
                        />
                        <div className="space-y-1">
                            {purchaseNote}
                            <p className="text-sm text-ink-muted">{t.ga4.lateNote}</p>
                        </div>
                        {canEdit && setup.keyringConfigured && (
                            <SecretForm
                                platform="ga4"
                                ready={
                                    !!saved.ga4.measurementId &&
                                    saved.ga4.measurementId === draft.ga4.measurementId
                                }
                                saved={setup.ga4SecretSaved}
                                canTest
                                labels={{
                                    field: t.ga4.secret,
                                    hint: t.ga4.secretHint,
                                    saved: t.ga4.secretSaved,
                                    missing: t.ga4.secretMissing,
                                    save: t.ga4.saveSecret,
                                    testNeeds: '',
                                }}
                                explain={answer => {
                                    const outcome = testOutcome(answer);
                                    if (outcome === 'ok') return { ok: true, text: t.ga4.testOk };
                                    if (outcome === 'setup')
                                        return {
                                            ok: false,
                                            text: t.testErrors[answer.code!] ?? t.testErrors.off!,
                                        };
                                    if (outcome === 'invalid')
                                        return {
                                            ok: false,
                                            text: t.ga4.testInvalid,
                                            list: answer.validationMessages.map(item =>
                                                item.fieldPath
                                                    ? `${item.fieldPath}: ${item.description}`
                                                    : item.description,
                                            ),
                                        };
                                    return {
                                        ok: false,
                                        text:
                                            outcome === 'unreachable'
                                                ? t.ga4.testUnreachable
                                                : t.ga4.testFailed(answer.message ?? ''),
                                    };
                                }}
                                onChanged={refresh}
                            />
                        )}
                    </CardBody>
                </Card>

                <Card data-testid="gtm-card">
                    <CardHeader title={t.gtm.title} description={t.gtm.description} />
                    <CardBody className="space-y-4">
                        <Alert tone="warning">
                            <p className="font-semibold">{t.gtm.speedTitle}</p>
                            <p>{t.gtm.speed}</p>
                        </Alert>
                        <Switch
                            label={t.gtm.enabled}
                            checked={draft.gtm.enabled}
                            disabled={!canEdit}
                            onChange={enabled => setDraft({ ...draft, gtm: { ...draft.gtm, enabled } })}
                        />
                        <Field
                            label={t.gtm.containerId}
                            hint={t.gtm.containerIdHint}
                            error={errors['gtm.containerId']}
                        >
                            {control => (
                                <Input
                                    {...control}
                                    className="font-mono sm:w-64"
                                    maxLength={16}
                                    autoCapitalize="characters"
                                    spellCheck={false}
                                    placeholder="GTM-"
                                    value={draft.gtm.containerId}
                                    disabled={!canEdit}
                                    onChange={event =>
                                        setDraft({
                                            ...draft,
                                            gtm: { ...draft.gtm, containerId: tidyId(event.target.value) },
                                        })
                                    }
                                />
                            )}
                        </Field>
                        <div className="text-sm">
                            <p className="font-medium">{t.gtm.rulesTitle}</p>
                            <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-muted">
                                <li>{t.gtm.ruleInline}</li>
                                <li>
                                    {t.gtm.ruleDomains}{' '}
                                    <Link
                                        to="/marketing/scripts"
                                        className="font-medium text-accent underline"
                                    >
                                        {t.gtm.ruleDomainsLink}
                                    </Link>
                                </li>
                                <li>{t.gtm.ruleDouble}</li>
                            </ul>
                        </div>
                    </CardBody>
                </Card>
            </div>
            {canEdit && (
                <SaveBar
                    dirty={dirty}
                    saving={save.isPending}
                    saveLabel={m.settings.save}
                    onSave={() => save.mutate(draft)}
                    onDiscard={() => {
                        discard();
                        setErrors({});
                    }}
                />
            )}
            <EventLog />
            <p className="mt-4 text-sm text-ink-muted">{t.tiktok.version(setup.tiktokApiVersion)}</p>
        </Page>
    );
}

interface TestResult {
    ok: boolean;
    text: string;
    list?: string[];
}

/**
 * The write-only token or secret of one platform, with "Send test event". It is its own action:
 * the secret belongs to the saved ID, so it can only be given once that ID is saved.
 */
function SecretForm({
    platform,
    ready,
    saved,
    canTest,
    labels,
    explain,
    onChanged,
}: {
    platform: MarketingPlatform;
    /** The ID is saved and not being changed. */
    ready: boolean;
    saved: boolean;
    /** TikTok: a test event code is saved, so a test never counts as a real visit. */
    canTest: boolean;
    labels: { field: string; hint: string; saved: string; missing: string; save: string; testNeeds: string };
    explain(answer: TestAnswer): TestResult;
    onChanged(): void;
}) {
    const { messages: m } = useI18n();
    const t = m.marketingTracking.tracking;
    const toast = useToast();
    const [secret, setSecret] = useState('');
    const [error, setError] = useState<string>();
    const [result, setResult] = useState<TestResult | null>(null);
    const save = useMutation({
        mutationFn: () =>
            adminApi<{ saveBdMarketingSecret: Array<{ path: string; code: string }> }>(SECRET, {
                platform,
                secret,
            }).then(r => r.saveBdMarketingSecret),
        onSuccess: errors => {
            if (errors.length) {
                setError(t.secretErrors[errors[0]!.path] ?? t.secretErrors.platform);
                return;
            }
            // Never kept in the page once saved.
            setSecret('');
            setError(undefined);
            setResult(null);
            toast.success(labels.saved);
            onChanged();
        },
        onError: () => toast.error(m.errors.generic),
    });
    const test = useMutation({
        mutationFn: () =>
            adminApi<{ sendBdMarketingTestEvent: TestAnswer }>(TEST, { platform }).then(
                r => r.sendBdMarketingTestEvent,
            ),
        onSuccess: answer => {
            setResult(explain(answer));
            // A test that works releases a held platform: show the warning gone.
            if (answer.ok) onChanged();
        },
        onError: () => toast.error(m.errors.generic),
    });
    let body: ReactNode;
    if (!ready) {
        body = <p className="text-sm text-ink-muted">{t.saveIdFirst}</p>;
    } else {
        body = (
            <form
                className="space-y-3"
                data-testid={`${platform}-secret`}
                onSubmit={event => {
                    event.preventDefault();
                    save.mutate();
                }}
            >
                <Field
                    label={labels.field}
                    hint={labels.hint}
                    errorMessage={error}
                    badge={
                        <Badge tone={saved ? 'green' : 'amber'}>
                            {saved ? t.secretSavedBadge : t.secretMissingBadge}
                        </Badge>
                    }
                >
                    {control => (
                        <Input
                            {...control}
                            type="password"
                            autoComplete="off"
                            value={secret}
                            onChange={event => {
                                setSecret(event.target.value);
                                setError(undefined);
                            }}
                        />
                    )}
                </Field>
                {!saved && <p className="text-sm text-ink-muted">{labels.missing}</p>}
                <div className="flex flex-wrap gap-2">
                    <Button type="submit" loading={save.isPending} disabled={!secret.trim()}>
                        {labels.save}
                    </Button>
                    <Button
                        type="button"
                        variant="secondary"
                        loading={test.isPending}
                        disabled={!saved || !canTest}
                        onClick={() => test.mutate()}
                    >
                        {t.sendTest}
                    </Button>
                </div>
                {saved && !canTest && <p className="text-sm text-ink-muted">{labels.testNeeds}</p>}
                {result && (
                    <div data-testid={`${platform}-test-result`} data-ok={result.ok}>
                        <Alert tone={result.ok ? 'info' : 'error'}>
                            <p>{result.text}</p>
                            {result.list && (
                                <ul className="mt-1 list-disc space-y-1 pl-5">
                                    {result.list.map(line => (
                                        <li key={line} className="break-words">
                                            {line}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Alert>
                    </div>
                )}
            </form>
        );
    }
    return (
        <div className="space-y-2 border-t border-line pt-4">
            {!ready && <p className="font-medium">{labels.field}</p>}
            {body}
        </div>
    );
}

function EventLog() {
    const { messages: m } = useI18n();
    const l = m.marketingTracking.tracking.log;
    const ago = useAgo();
    const [platform, setPlatform] = useState('');
    const [eventName, setEventName] = useState('');
    const [status, setStatus] = useState('');
    const [order, setOrder] = useState('');
    const [skip, setSkip] = useState(0);
    const query = useQuery({
        queryKey: ['marketingEvents', platform, eventName, status, order.trim(), skip],
        queryFn: () =>
            adminApi<{ bdMarketingEvents: { totalItems: number; items: MarketingEvent[] } }>(EVENTS, {
                platform: platform || null,
                eventName: eventName || null,
                status: status || null,
                order: order.trim() || null,
                skip,
            }).then(r => r.bdMarketingEvents),
        refetchInterval: 30_000,
    });
    const items = query.data?.items ?? [];
    const total = query.data?.totalItems ?? 0;
    // A new filter starts from the first page.
    const filter = (set: (value: string) => void) => (value: string) => {
        set(value);
        setSkip(0);
    };
    return (
        <div className="mt-4" data-testid="marketing-log">
            <CollapsibleCard title={l.title} summary={l.kept}>
                <div className="space-y-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                        <Select
                            aria-label={l.platform}
                            value={platform}
                            onChange={event => filter(setPlatform)(event.target.value)}
                        >
                            <option value="">{l.allPlatforms}</option>
                            {Object.entries(l.platforms).map(([key, label]) => (
                                <option key={key} value={key}>
                                    {label}
                                </option>
                            ))}
                        </Select>
                        <Select
                            aria-label={l.event}
                            value={eventName}
                            onChange={event => filter(setEventName)(event.target.value)}
                        >
                            <option value="">{l.all}</option>
                            {[...BROWSER_EVENTS, 'Purchase'].map(name => (
                                <option key={name} value={name}>
                                    {name}
                                </option>
                            ))}
                        </Select>
                        <Select
                            aria-label={l.status}
                            value={status}
                            onChange={event => filter(setStatus)(event.target.value)}
                        >
                            <option value="">{l.allStatuses}</option>
                            {Object.entries(l.statuses).map(([key, label]) => (
                                <option key={key} value={key}>
                                    {label}
                                </option>
                            ))}
                        </Select>
                        <Input
                            aria-label={l.order}
                            placeholder={l.order}
                            maxLength={40}
                            value={order}
                            onChange={event => filter(setOrder)(event.target.value)}
                        />
                    </div>
                    {items.length === 0 ? (
                        <p className="text-sm text-ink-muted">{l.empty}</p>
                    ) : (
                        <ul className="divide-y divide-line">
                            {items.map(event => (
                                <li key={event.id} className="py-2 text-sm">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-medium">
                                            {l.platforms[event.platform] ?? event.platform} ·{' '}
                                            {event.eventName}
                                        </span>
                                        <Badge tone={TONES[event.status] ?? 'slate'}>
                                            {l.statuses[event.status] ?? event.status}
                                        </Badge>
                                        <span className="text-ink-muted">
                                            {l.sources[event.source] ?? event.source}
                                        </span>
                                        <span className="font-mono break-all text-ink-muted">
                                            {event.target}
                                        </span>
                                        <span className="text-ink-muted">{ago(event.createdAt)}</span>
                                        {event.error && (
                                            <span className="break-words text-danger">
                                                {l.errors[event.error] ?? event.error}
                                            </span>
                                        )}
                                    </div>
                                    <details className="mt-1">
                                        <summary className="cursor-pointer text-ink-muted">
                                            {l.details}
                                        </summary>
                                        {event.attempts > 1 && (
                                            <p className="mt-2 text-ink-muted">
                                                {l.attempts(event.attempts)}
                                            </p>
                                        )}
                                        <p className="mt-2 font-medium">{l.payload}</p>
                                        <pre className="max-h-64 overflow-auto rounded bg-surface-muted p-2 text-xs">
                                            {JSON.stringify(event.payload, null, 2)}
                                        </pre>
                                        {event.response != null && (
                                            <>
                                                <p className="mt-2 font-medium">{l.response}</p>
                                                <pre className="max-h-64 overflow-auto rounded bg-surface-muted p-2 text-xs">
                                                    {JSON.stringify(event.response, null, 2)}
                                                </pre>
                                            </>
                                        )}
                                    </details>
                                </li>
                            ))}
                        </ul>
                    )}
                    {total > PAGE_SIZE && (
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                            <Button
                                type="button"
                                variant="secondary"
                                disabled={skip === 0}
                                onClick={() => setSkip(Math.max(0, skip - PAGE_SIZE))}
                            >
                                {l.previous}
                            </Button>
                            <Button
                                type="button"
                                variant="secondary"
                                disabled={skip + PAGE_SIZE >= total}
                                onClick={() => setSkip(skip + PAGE_SIZE)}
                            >
                                {l.next}
                            </Button>
                            <span className="text-ink-muted">
                                {l.range(skip + 1, Math.min(skip + PAGE_SIZE, total), total)}
                            </span>
                        </div>
                    )}
                </div>
            </CollapsibleCard>
        </div>
    );
}
