import type { StoreStatus } from '@ecommbd/shared/store-status';
import { STORE_STATUS_LIMITS } from '@ecommbd/shared/store-status';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Field } from '../components/form/field';
import { DhakaDateTimeInput } from '../components/form/inputs';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Input, Textarea } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, PageSkeleton } from '../components/ui/misc';
import { SaveBar } from '../components/ui/save-bar';
import { CopyButton } from '../components/ui/stat';
import { Switch } from '../components/ui/switch';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errorMap } from '../lib/form';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useDraft } from '../lib/use-draft';

export const STORE_STATUS_QUERY = `{ bdStoreStatus { settings previewUrl } }`;

export interface StoreStatusPayload {
    settings: StoreStatus;
    /** Null for roles that don't work on the store, or before a link is made. */
    previewUrl: string | null;
}

const UPDATE = `
    mutation UpdateStoreStatus($input: JSON!) {
        updateBdStoreStatus(input: $input) { settings errors { path code } }
    }
`;
const RENEW = `mutation { renewBdStorePreviewLink }`;

/**
 * Online store → Store status (roadmap phase 27): maintenance mode (a message, a "back by" time and
 * the staff preview link) and "hide from search engines". Every role sees it; only the owner
 * (`UpdateStoreSettings`) changes it. The server checks that either way.
 */
export function StoreStatusPage() {
    const { messages: m } = useI18n();
    const t = m.storeControls.status;
    const { can } = useAuth();
    const toast = useToast();
    const queryClient = useQueryClient();
    const canEdit = can('UpdateStoreSettings');
    const query = useQuery({
        queryKey: ['storeStatus'],
        queryFn: () =>
            adminApi<{ bdStoreStatus: StoreStatusPayload }>(STORE_STATUS_QUERY).then(r => r.bdStoreStatus),
    });
    const { draft, setDraft, load, dirty, discard } = useDraft<StoreStatus>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [renewing, setRenewing] = useState(false);
    useEffect(() => {
        if (query.data && !draft) load(query.data.settings);
    }, [query.data, draft]);
    const save = useMutation({
        mutationFn: (input: StoreStatus) =>
            adminApi<{
                updateBdStoreStatus: {
                    settings: StoreStatus | null;
                    errors: Array<{ path: string; code: string }>;
                };
            }>(UPDATE, { input }).then(result => result.updateBdStoreStatus),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (result.settings) {
                load(result.settings);
                toast.success(t.saved);
                void queryClient.invalidateQueries({ queryKey: ['storeStatus'] });
            } else {
                toast.error(m.settings.fixErrors);
            }
        },
        onError: () => toast.error(m.errors.generic),
    });
    const renew = useMutation({
        mutationFn: () => adminApi<{ renewBdStorePreviewLink: string }>(RENEW),
        onSuccess: () => {
            setRenewing(false);
            toast.success(t.previewRenewed);
            void queryClient.invalidateQueries({ queryKey: ['storeStatus'] });
        },
        onError: () => toast.error(m.errors.generic),
    });
    if (!draft || !query.data) return <PageSkeleton />;
    const saved = query.data.settings;
    const previewUrl = query.data.previewUrl;
    const maintenance = (patch: Partial<StoreStatus['maintenance']>) =>
        setDraft({ ...draft, maintenance: { ...draft.maintenance, ...patch } });
    return (
        <Page width="narrow">
            <PageHeader
                title={t.title}
                description={t.description}
                badges={
                    <>
                        <Badge tone={saved.maintenance.enabled ? 'amber' : 'green'} data-testid="store-state">
                            {saved.maintenance.enabled ? t.closed : t.open}
                        </Badge>
                        {saved.hideFromSearch && <Badge tone="amber">{t.hidden}</Badge>}
                    </>
                }
            />
            {!canEdit && (
                <div className="mb-4">
                    <Alert>{t.readOnly}</Alert>
                </div>
            )}
            <form
                className="space-y-4"
                onSubmit={event => {
                    event.preventDefault();
                    save.mutate(draft);
                }}
            >
                <Card>
                    <CardHeader title={t.maintenance} description={t.maintenanceHint} />
                    <CardBody>
                        {saved.maintenance.enabled && <Alert tone="warning">{t.maintenanceOn}</Alert>}
                        <Switch
                            label={t.maintenanceSwitch}
                            checked={draft.maintenance.enabled}
                            disabled={!canEdit}
                            onChange={enabled => maintenance({ enabled })}
                        />
                        <div className="grid gap-4 sm:grid-cols-2">
                            {(['bn', 'en'] as const).map(language => (
                                <Field
                                    key={language}
                                    label={language === 'bn' ? t.messageBn : t.messageEn}
                                    error={errors[`maintenance.message.${language}`]}
                                    optional
                                >
                                    {control => (
                                        <Textarea
                                            {...control}
                                            lang={language}
                                            rows={3}
                                            maxLength={STORE_STATUS_LIMITS.message}
                                            value={draft.maintenance.message[language]}
                                            disabled={!canEdit}
                                            onChange={event =>
                                                maintenance({
                                                    message: {
                                                        ...draft.maintenance.message,
                                                        [language]: event.target.value,
                                                    },
                                                })
                                            }
                                        />
                                    )}
                                </Field>
                            ))}
                        </div>
                        <p className="-mt-2 text-sm text-ink-muted">{t.messageHint}</p>
                        <Field
                            label={t.backBy}
                            hint={t.backByHint}
                            error={errors['maintenance.backBy']}
                            optional
                        >
                            {control => (
                                <DhakaDateTimeInput
                                    {...control}
                                    className="w-64 max-w-full"
                                    value={draft.maintenance.backBy}
                                    disabled={!canEdit}
                                    onChange={backBy => maintenance({ backBy })}
                                />
                            )}
                        </Field>
                        {previewUrl !== null || canEdit ? (
                            <div className="space-y-2 border-t border-line pt-4">
                                <p className="font-medium">{t.preview}</p>
                                <p className="text-sm text-ink-muted">{t.previewHint}</p>
                                {previewUrl ? (
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Input
                                            readOnly
                                            value={previewUrl}
                                            aria-label={t.preview}
                                            className="min-w-0 flex-1 font-mono text-[13px]"
                                            onFocus={event => event.target.select()}
                                            data-testid="preview-url"
                                        />
                                        <CopyButton value={previewUrl} label={t.preview} />
                                        <a
                                            href={previewUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-3 text-sm font-semibold text-accent hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-accent"
                                        >
                                            <ExternalLink className="size-4" aria-hidden />
                                            {t.previewOpen}
                                        </a>
                                    </div>
                                ) : (
                                    <p className="text-sm text-ink-muted">{t.previewNone}</p>
                                )}
                                {canEdit && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => (previewUrl ? setRenewing(true) : renew.mutate())}
                                        loading={renew.isPending && !renewing}
                                    >
                                        <RefreshCw className="size-4" aria-hidden />
                                        {previewUrl ? t.previewRenew : t.previewMake}
                                    </Button>
                                )}
                            </div>
                        ) : null}
                    </CardBody>
                </Card>
                <Card>
                    <CardHeader title={t.search} description={t.searchHint} />
                    <CardBody>
                        {saved.hideFromSearch && <Alert tone="warning">{t.searchOn}</Alert>}
                        <Switch
                            label={t.searchSwitch}
                            description={t.searchSwitchHint}
                            checked={draft.hideFromSearch}
                            disabled={!canEdit}
                            onChange={hideFromSearch => setDraft({ ...draft, hideFromSearch })}
                        />
                    </CardBody>
                </Card>
                {canEdit && (
                    <SaveBar
                        dirty={dirty}
                        saving={save.isPending}
                        saveLabel={m.settings.save}
                        onDiscard={discard}
                    />
                )}
            </form>
            <Dialog
                open={renewing}
                onClose={() => setRenewing(false)}
                dismissible={!renew.isPending}
                title={t.previewRenewTitle}
                description={t.previewRenewBody}
                footer={
                    <>
                        <Button
                            variant="secondary"
                            onClick={() => setRenewing(false)}
                            disabled={renew.isPending}
                        >
                            {m.common.cancel}
                        </Button>
                        <Button loading={renew.isPending} onClick={() => renew.mutate()}>
                            {t.previewRenew}
                        </Button>
                    </>
                }
            />
        </Page>
    );
}
