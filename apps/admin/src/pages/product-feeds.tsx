import { FEED_ACCESS, type MarketingSettings } from '@ecommbd/shared/marketing';
import { asciiToBanglaDigits } from '@ecommbd/shared/text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { Button } from '../components/ui/button';
import { CollapsibleCard } from '../components/ui/disclosure';
import { Input } from '../components/ui/input';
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
import { KeyValue } from '../components/ui/stat';
import { Switch } from '../components/ui/switch';
import { adminApi } from '../lib/api';
import { useConfirm } from '../lib/confirm';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { feedState, fileSize, withFeeds } from '../lib/marketing';
import { useToast } from '../lib/toast';
import { useDraft } from '../lib/use-draft';

interface Feed {
    kind: string;
    url: string | null;
    builtAt: string | null;
    itemCount: number;
    excludedCount: number;
    excluded: Array<{ productId: string; name: string; reason: string }>;
    bytes: number;
    error: string | null;
    errorAt: string | null;
    dirty: boolean;
    building: boolean;
}

interface Feeds {
    enabled: boolean;
    access: MarketingSettings['feeds']['access'];
    feeds: Feed[];
}

type FeedSettings = MarketingSettings['feeds'];

const FEEDS = `enabled access feeds { kind url builtAt itemCount excludedCount excluded { productId name reason } bytes error errorAt dirty building }`;
const QUERY = `{ bdProductFeeds { ${FEEDS} } }`;
const SETTINGS = `{ bdMarketingSetup { settings } }`;
const UPDATE = `mutation ($input: JSON!) { updateBdMarketingSettings(input: $input) { settings errors { path code } } }`;
const REBUILD = `mutation { rebuildBdProductFeeds { outcome feeds { ${FEEDS} } } }`;
const NEW_TOKEN = `mutation { newBdFeedToken { ${FEEDS} } }`;

const STATE_TONES: Record<string, BadgeTone> = {
    building: 'sky',
    dirty: 'amber',
    ready: 'green',
    none: 'slate',
};

/**
 * Marketing → Product feeds (roadmap phase 31): the links Meta and Google read the catalogue from.
 * On or off, a secret link or a public one, each feed's link with its last build, "Rebuild now",
 * a new secret link, and the products left out with the reason.
 */
export function ProductFeedsPage() {
    const { messages: m, language } = useI18n();
    const t = m.marketingTracking.feeds;
    const toast = useToast();
    const confirm = useConfirm();
    const format = useFormat();
    const queryClient = useQueryClient();
    const digits = (text: string) => (language === 'bn' ? asciiToBanglaDigits(text) : text);
    const query = useQuery({
        queryKey: ['productFeeds'],
        queryFn: () => adminApi<{ bdProductFeeds: Feeds }>(QUERY).then(r => r.bdProductFeeds),
        // A build in progress, or one that is due, shows by itself when it is done.
        refetchInterval: current =>
            current.state.data?.feeds.some(feed => feed.building || feed.dirty) ? 5_000 : 60_000,
    });
    const show = (feeds: Feeds) => queryClient.setQueryData(['productFeeds'], feeds);
    const { draft, setDraft, load, dirty, discard } = useDraft<FeedSettings>(null);
    useEffect(() => {
        if (query.data && !draft) load({ enabled: query.data.enabled, access: query.data.access });
    }, [query.data, draft]);
    const save = useMutation({
        // The tracking screen edits the same settings object: send the newest one with our part.
        mutationFn: async (feeds: FeedSettings) => {
            const latest = await adminApi<{ bdMarketingSetup: { settings: MarketingSettings } }>(SETTINGS);
            return adminApi<{
                updateBdMarketingSettings: { settings: MarketingSettings | null };
            }>(UPDATE, { input: withFeeds(latest.bdMarketingSetup.settings, feeds) }).then(
                r => r.updateBdMarketingSettings,
            );
        },
        onSuccess: async result => {
            if (!result.settings) return toast.error(m.errors.generic);
            load(result.settings.feeds);
            toast.success(t.saved);
            await queryClient.invalidateQueries({ queryKey: ['productFeeds'] });
            void queryClient.invalidateQueries({ queryKey: ['marketingSetup'] });
        },
        onError: () => toast.error(m.errors.generic),
    });
    const rebuild = useMutation({
        mutationFn: () =>
            adminApi<{ rebuildBdProductFeeds: { outcome: string; feeds: Feeds } }>(REBUILD).then(
                r => r.rebuildBdProductFeeds,
            ),
        onSuccess: result => {
            show(result.feeds);
            const text = t.rebuildOutcomes[result.outcome] ?? t.rebuildOutcomes.failed!;
            if (result.outcome === 'built') toast.success(text);
            else if (result.outcome === 'failed' || result.outcome === 'off') toast.error(text);
            else toast.info(text);
        },
        onError: () => toast.error(m.errors.generic),
    });
    const newToken = useMutation({
        mutationFn: () => adminApi<{ newBdFeedToken: Feeds }>(NEW_TOKEN).then(r => r.newBdFeedToken),
        onSuccess: feeds => {
            show(feeds);
            toast.success(t.newLinkDone);
        },
        onError: () => toast.error(m.errors.generic),
    });
    if (!draft || !query.data) return <PageSkeleton />;
    const data = query.data;
    // The rules are the same for both files, so one list serves both.
    const left = data.feeds.find(feed => feed.excludedCount > 0) ?? data.feeds[0];
    const copy = (url: string) =>
        void navigator.clipboard?.writeText(url).then(
            () => toast.success(t.copied),
            () => toast.error(m.errors.generic),
        );

    return (
        <Page width="narrow">
            <PageHeader
                title={t.title}
                description={t.description}
                actions={
                    data.enabled && (
                        <Button loading={rebuild.isPending} onClick={() => rebuild.mutate()}>
                            {t.rebuild}
                        </Button>
                    )
                }
            />
            <div className="space-y-4">
                <Card>
                    <CardBody className="space-y-4">
                        <Switch
                            label={t.enabled}
                            description={t.enabledHint}
                            checked={draft.enabled}
                            onChange={enabled => setDraft({ ...draft, enabled })}
                        />
                        <fieldset className="space-y-2">
                            <legend className="mb-2 font-medium">{t.access}</legend>
                            {FEED_ACCESS.map(access => (
                                <label key={access} className="flex items-start gap-2">
                                    <input
                                        type="radio"
                                        name="feed-access"
                                        className="mt-1 size-4 shrink-0"
                                        checked={draft.access === access}
                                        onChange={() => setDraft({ ...draft, access })}
                                    />
                                    <span className="min-w-0">
                                        <span className="block">{t.accessOptions[access]}</span>
                                        <span className="block text-sm text-ink-muted">
                                            {t.accessHints[access]}
                                        </span>
                                    </span>
                                </label>
                            ))}
                        </fieldset>
                    </CardBody>
                </Card>

                {data.enabled &&
                    data.feeds.map(feed => {
                        const state = feedState(feed);
                        const label = t.kinds[feed.kind] ?? feed.kind;
                        return (
                            <Card key={feed.kind} data-testid={`feed-${feed.kind}`}>
                                <CardHeader title={label} />
                                <CardBody className="space-y-4">
                                    {feed.kind === 'google' && <Alert tone="warning">{t.googleNote}</Alert>}
                                    {feed.url ? (
                                        <div className="space-y-1.5">
                                            <label htmlFor={`feed-url-${feed.kind}`} className="font-medium">
                                                {t.link}
                                            </label>
                                            <div className="flex flex-wrap gap-2">
                                                <Input
                                                    id={`feed-url-${feed.kind}`}
                                                    readOnly
                                                    dir="ltr"
                                                    className="min-w-0 flex-1 basis-64 font-mono text-sm"
                                                    value={feed.url}
                                                    onFocus={event => event.target.select()}
                                                />
                                                <Button
                                                    variant="secondary"
                                                    aria-label={`${t.copy}: ${label}`}
                                                    onClick={() => copy(feed.url!)}
                                                >
                                                    {t.copy}
                                                </Button>
                                            </div>
                                        </div>
                                    ) : (
                                        <Alert tone="warning">{t.noAddress}</Alert>
                                    )}
                                    {feed.error && (
                                        <Alert tone="error">
                                            {t.error(feed.error, format.dateTime(feed.errorAt))}
                                        </Alert>
                                    )}
                                    <KeyValue
                                        rows={[
                                            {
                                                label: t.state,
                                                value: (
                                                    <Badge tone={STATE_TONES[state] ?? 'slate'}>
                                                        {t.states[state]}
                                                    </Badge>
                                                ),
                                            },
                                            {
                                                label: t.builtAt,
                                                value: feed.builtAt
                                                    ? format.dateTime(feed.builtAt)
                                                    : t.notBuilt,
                                            },
                                            ...(feed.builtAt
                                                ? [
                                                      { label: t.items, value: t.itemCount(feed.itemCount) },
                                                      { label: t.size, value: digits(fileSize(feed.bytes)) },
                                                  ]
                                                : []),
                                        ]}
                                    />
                                    {state === 'dirty' && feed.builtAt && (
                                        <p className="text-sm text-ink-muted">{t.dirtyHint}</p>
                                    )}
                                    {!feed.builtAt && !feed.error && (
                                        <p className="text-sm text-ink-muted">{t.firstBuild}</p>
                                    )}
                                </CardBody>
                            </Card>
                        );
                    })}

                {data.enabled && left && (
                    <div data-testid="feed-excluded">
                        <CollapsibleCard
                            title={t.excluded.title}
                            summary={
                                left.excludedCount > 0
                                    ? t.excluded.summary(left.excludedCount)
                                    : t.excluded.none
                            }
                            forceOpen={left.excludedCount > 0}
                        >
                            {left.excluded.length === 0 ? (
                                <p className="text-sm text-ink-muted">{t.excluded.none}</p>
                            ) : (
                                <>
                                    <p className="text-sm text-ink-muted">{t.excluded.intro}</p>
                                    <ul className="divide-y divide-line">
                                        {left.excluded.map(item => (
                                            <li
                                                key={`${item.productId}-${item.reason}`}
                                                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                                            >
                                                <Link
                                                    to={`/products/${item.productId}`}
                                                    className="min-w-0 font-medium break-words text-accent underline"
                                                >
                                                    {item.name}
                                                </Link>
                                                <Badge tone="amber">
                                                    {t.excluded.reasons[item.reason] ?? item.reason}
                                                </Badge>
                                            </li>
                                        ))}
                                    </ul>
                                    {left.excludedCount > left.excluded.length && (
                                        <p className="text-sm text-ink-muted">
                                            {t.excluded.total(left.excluded.length, left.excludedCount)}
                                        </p>
                                    )}
                                </>
                            )}
                        </CollapsibleCard>
                    </div>
                )}

                <CollapsibleCard title={t.metaSteps.title} summary={t.metaSteps.summary}>
                    <ol className="list-decimal space-y-1 pl-5 text-sm">
                        {t.metaSteps.steps.map(step => (
                            <li key={step}>{step}</li>
                        ))}
                    </ol>
                </CollapsibleCard>
                <CollapsibleCard title={t.how.title} summary={t.how.summary}>
                    <ul className="list-disc space-y-1 pl-5 text-sm">
                        <li>{t.how.stock}</li>
                        <li>{t.how.disabled}</li>
                        <li>{t.how.update}</li>
                        <li>{t.how.variants}</li>
                    </ul>
                </CollapsibleCard>
                {data.enabled && data.access === 'private' && (
                    <CollapsibleCard title={t.newLink} summary={t.newLinkSummary}>
                        <p className="text-sm text-ink-muted">{t.newLinkHint}</p>
                        <Button
                            variant="secondary"
                            data-testid="new-feed-link"
                            loading={newToken.isPending}
                            onClick={async () => {
                                const yes = await confirm({
                                    title: t.newLinkConfirm.title,
                                    body: t.newLinkConfirm.body,
                                    confirmLabel: t.newLinkConfirm.confirm,
                                    danger: true,
                                });
                                if (yes) newToken.mutate();
                            }}
                        >
                            {t.newLink}
                        </Button>
                    </CollapsibleCard>
                )}
            </div>
            <SaveBar
                dirty={dirty}
                saving={save.isPending}
                saveLabel={m.settings.save}
                onSave={() => save.mutate(draft)}
                onDiscard={discard}
            />
        </Page>
    );
}
