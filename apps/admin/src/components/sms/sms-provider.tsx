import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { adminApi } from '../../lib/api';
import { useFormat } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../lib/toast';
import type { Messages } from '../../messages/en';
import { Field } from '../form/field';
import { PhoneInput } from '../form/inputs';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Alert, Badge, type BadgeTone, Card, CardBody, CardHeader } from '../ui/misc';

const PROVIDER = `
    {
        bdSmsProvider {
            code needsKey keySet canStoreKey balance balanceFailed checkedAt lowBalance low unmaskedAt emailConfigured
        }
    }
`;
const SET_KEY = `mutation SetSmsKey($apiKey: String!) { setBdSmsProviderKey(apiKey: $apiKey) { ok error } }`;
const TEST_MESSAGES = `{ bdSmsTestMessages { id createdAt to status sentAt } }`;
const TEST_SMS = `
    mutation TestSms($to: String!, $language: String) {
        sendBdTestSms(to: $to, language: $language) { message { id } error }
    }
`;
const TEST_EMAIL = `
    mutation TestEmail($to: String!, $language: String) {
        sendBdTestEmail(to: $to, language: $language) { ok error }
    }
`;

export interface SmsProvider {
    code: string;
    needsKey: boolean;
    keySet: boolean;
    canStoreKey: boolean;
    balance: number | null;
    balanceFailed: boolean;
    checkedAt: string | null;
    lowBalance: number;
    low: boolean;
    unmaskedAt: string | null;
    emailConfigured: boolean;
}

type SmsStatus = keyof Messages['sms']['statuses'];
type EmailError = keyof Messages['sms']['test']['emailErrors'];

interface TestRow {
    id: string;
    createdAt: string;
    to: string;
    status: SmsStatus;
    sentAt: string | null;
}

const TONES: Record<SmsStatus, BadgeTone> = {
    queued: 'sky',
    scheduled: 'amber',
    sent: 'teal',
    delivered: 'green',
    failed: 'red',
    skipped: 'slate',
};

/** A test SMS is watched (asked about every few seconds) this long after it was made. */
const WATCH_MS = 3 * 60_000;

export function useSmsProvider() {
    return useQuery({
        queryKey: ['smsProvider'],
        queryFn: () =>
            adminApi<{ bdSmsProvider: SmsProvider }>(PROVIDER).then(result => result.bdSmsProvider),
    });
}

/**
 * The store's SMS provider (roadmap phase 23): which one, the balance, a warning when it is low or
 * the sender name isn't approved, and the API key. The key is write-only: the server never returns it.
 */
export function SmsProviderCard({
    provider,
    senderId,
    canEdit,
}: {
    provider: SmsProvider;
    senderId: string;
    canEdit: boolean;
}) {
    const { messages: m } = useI18n();
    const format = useFormat();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [apiKey, setApiKey] = useState('');
    const p = m.sms.provider;
    const saveKey = useMutation({
        mutationFn: (key: string) =>
            adminApi<{ setBdSmsProviderKey: { ok: boolean; error: string | null } }>(SET_KEY, {
                apiKey: key,
            }).then(result => result.setBdSmsProviderKey),
        onSuccess: result => {
            if (!result.ok) {
                toast.error(result.error === 'keyring' ? p.noKeyring : p.keyInvalid);
                return;
            }
            setApiKey('');
            toast.success(p.keySaved);
            void queryClient.invalidateQueries({ queryKey: ['smsProvider'] });
            void queryClient.invalidateQueries({ queryKey: ['shell'] });
        },
        onError: () => toast.error(m.errors.generic),
    });
    const names = p.names as Record<string, string>;
    return (
        <Card>
            <CardHeader title={p.title} />
            <CardBody>
                {provider.low && provider.balance !== null && (
                    <Alert tone="warning">{p.low(format.money(provider.balance))}</Alert>
                )}
                {provider.unmaskedAt && <Alert tone="warning">{p.unmasked(senderId)}</Alert>}
                {provider.needsKey && !provider.keySet && <Alert tone="warning">{p.needsKey}</Alert>}
                <dl className="grid gap-4 sm:grid-cols-2">
                    <div>
                        <dt className="text-sm text-ink-muted">{p.name}</dt>
                        <dd className="font-medium">{names[provider.code] ?? provider.code}</dd>
                    </div>
                    {(provider.balance !== null || provider.balanceFailed) && (
                        <div>
                            <dt className="text-sm text-ink-muted">{p.balance}</dt>
                            {provider.balance !== null ? (
                                <>
                                    <dd className="font-medium" data-testid="sms-balance">
                                        {format.money(provider.balance)}
                                    </dd>
                                    <dd className="text-[13px] text-ink-muted">
                                        {provider.code === 'log'
                                            ? p.balanceTest
                                            : provider.checkedAt &&
                                              p.checkedAt(format.dateTime(provider.checkedAt))}
                                    </dd>
                                </>
                            ) : (
                                <dd className="text-sm text-ink-muted">{p.balanceFailed}</dd>
                            )}
                        </div>
                    )}
                </dl>
                {provider.needsKey && canEdit && !provider.canStoreKey && (
                    <Alert tone="error">{p.noKeyring}</Alert>
                )}
                {provider.needsKey && canEdit && provider.canStoreKey && (
                    <Field label={p.key} hint={provider.keySet ? p.keySetHint : p.keyHint}>
                        {control => (
                            <div className="flex flex-wrap gap-2">
                                <Input
                                    {...control}
                                    type="password"
                                    autoComplete="off"
                                    className="min-w-0 flex-1 sm:max-w-sm"
                                    maxLength={200}
                                    placeholder={provider.keySet ? p.keyPlaceholderSet : undefined}
                                    value={apiKey}
                                    onChange={change => setApiKey(change.target.value)}
                                />
                                <Button
                                    variant="secondary"
                                    loading={saveKey.isPending}
                                    disabled={!apiKey.trim()}
                                    onClick={() => saveKey.mutate(apiKey)}
                                >
                                    {p.saveKey}
                                </Button>
                            </div>
                        )}
                    </Field>
                )}
            </CardBody>
        </Card>
    );
}

/**
 * "Send a test SMS" and "Send a test email". The SMS goes through the same outbox as order SMS, so
 * the list below shows it being sent and then delivered (or why it failed).
 */
export function SmsTestCard({ provider }: { provider: SmsProvider }) {
    const { messages: m, language } = useI18n();
    const format = useFormat();
    const toast = useToast();
    const queryClient = useQueryClient();
    const t = m.sms.test;
    const [phone, setPhone] = useState('');
    const [phoneError, setPhoneError] = useState<'invalidPhone' | 'limit' | null>(null);
    const [email, setEmail] = useState('');
    const [emailResult, setEmailResult] = useState<
        { ok: true; to: string } | { ok: false; error: EmailError } | null
    >(null);
    const recent = useQuery({
        queryKey: ['smsTestMessages'],
        queryFn: () =>
            adminApi<{ bdSmsTestMessages: TestRow[] }>(TEST_MESSAGES).then(
                result => result.bdSmsTestMessages,
            ),
        // While a fresh test SMS is still on its way, look again every few seconds.
        refetchInterval: query =>
            (query.state.data ?? []).some(
                row =>
                    (row.status === 'queued' || row.status === 'sent') &&
                    Date.now() - new Date(row.createdAt).getTime() < WATCH_MS,
            )
                ? 3_000
                : false,
    });
    const sendSms = useMutation({
        mutationFn: (to: string) =>
            adminApi<{
                sendBdTestSms: { message: { id: string } | null; error: 'invalidPhone' | 'limit' | null };
            }>(TEST_SMS, { to, language }).then(result => result.sendBdTestSms),
        onSuccess: result => {
            setPhoneError(result.error);
            if (result.error) return;
            toast.success(t.smsQueued);
            void queryClient.invalidateQueries({ queryKey: ['smsTestMessages'] });
            void queryClient.invalidateQueries({ queryKey: ['smsUsage'] });
        },
        onError: () => toast.error(m.errors.generic),
    });
    const sendEmail = useMutation({
        mutationFn: (to: string) =>
            adminApi<{ sendBdTestEmail: { ok: boolean; error: EmailError | null } }>(TEST_EMAIL, {
                to,
                language,
            }).then(result => ({ ...result.sendBdTestEmail, to })),
        onSuccess: result =>
            setEmailResult(
                result.ok ? { ok: true, to: result.to } : { ok: false, error: result.error ?? 'failed' },
            ),
        onError: () => toast.error(m.errors.generic),
    });
    const rows = recent.data ?? [];
    return (
        <Card>
            <CardHeader title={t.title} />
            <CardBody>
                <Field label={t.phone} hint={t.phoneHint}>
                    {control => (
                        <div className="flex flex-wrap gap-2">
                            <PhoneInput
                                {...control}
                                className="min-w-0 flex-1 sm:max-w-sm"
                                value={phone}
                                onChange={setPhone}
                            />
                            <Button
                                variant="secondary"
                                loading={sendSms.isPending}
                                disabled={!phone.trim()}
                                onClick={() => sendSms.mutate(phone)}
                            >
                                {t.sendSms}
                            </Button>
                        </div>
                    )}
                </Field>
                {phoneError && <Alert tone="error">{t[phoneError]}</Alert>}
                {rows.length > 0 && (
                    <div>
                        <p className="text-sm text-ink-muted">{t.recent}</p>
                        <ul className="mt-1 divide-y divide-line" data-testid="sms-test-messages">
                            {rows.map(row => (
                                <li
                                    key={row.id}
                                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                                >
                                    <span className="font-medium">{row.to}</span>
                                    <span className="flex items-center gap-2 text-ink-muted">
                                        {format.dateTime(row.sentAt ?? row.createdAt)}
                                        <Badge tone={TONES[row.status] ?? 'slate'}>
                                            {m.sms.statuses[row.status] ?? row.status}
                                        </Badge>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                <Field label={t.email} hint={provider.emailConfigured ? undefined : t.emailNotConfigured}>
                    {control => (
                        <div className="flex flex-wrap gap-2">
                            <Input
                                {...control}
                                type="email"
                                autoComplete="email"
                                className="min-w-0 flex-1 sm:max-w-sm"
                                maxLength={254}
                                value={email}
                                onChange={change => setEmail(change.target.value)}
                            />
                            <Button
                                variant="secondary"
                                loading={sendEmail.isPending}
                                disabled={!email.trim()}
                                onClick={() => sendEmail.mutate(email.trim())}
                            >
                                {t.sendEmail}
                            </Button>
                        </div>
                    )}
                </Field>
                {emailResult &&
                    (emailResult.ok ? (
                        <Alert>{t.emailSent(emailResult.to)}</Alert>
                    ) : (
                        <Alert tone="error">{t.emailErrors[emailResult.error] ?? t.emailErrors.failed}</Alert>
                    ))}
            </CardBody>
        </Card>
    );
}
