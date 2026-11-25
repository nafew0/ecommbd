import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Field } from '../components/form/field';
import { RecoveryCodes, TwoFactorSetup } from '../components/security/two-factor-setup';
import { ActionMenu } from '../components/ui/action-menu';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, PageSkeleton } from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

const SECURITY = `{
    bdMyTwoFactor { enabled enabledAt required recoveryCodesLeft available }
    bdMySessions { id current device ip lastActiveAt }
}`;

interface Security {
    bdMyTwoFactor: {
        enabled: boolean;
        enabledAt: string | null;
        required: boolean;
        recoveryCodesLeft: number;
        available: boolean;
    };
    bdMySessions: Array<{ id: string; current: boolean; device: string; ip: string; lastActiveAt: string }>;
}

interface CodeResult {
    ok: boolean;
    error: string | null;
    recoveryCodes: string[] | null;
}

/** Every staff member's own security (phase 24): two-factor sign-in, and where they are signed in. */
export function MySecurityPage() {
    const { messages: m } = useI18n();
    const s = m.staff.security;
    const format = useFormat();
    const toast = useToast();
    const { refresh } = useAuth();
    const queryClient = useQueryClient();
    const [settingUp, setSettingUp] = useState(false);
    const [dialog, setDialog] = useState<'off' | 'codes' | null>(null);
    const query = useQuery({ queryKey: ['mySecurity'], queryFn: () => adminApi<Security>(SECURITY) });
    const reload = () => queryClient.invalidateQueries({ queryKey: ['mySecurity'] });
    const revoke = useMutation({
        mutationFn: (id: string) => adminApi(`mutation ($id: ID!) { revokeBdSession(id: $id) }`, { id }),
        onSuccess: () => {
            toast.success(s.signedOutOne);
            void reload();
        },
        onError: () => toast.error(m.errors.generic),
    });
    const revokeOthers = useMutation({
        mutationFn: () =>
            adminApi<{ revokeBdOtherSessions: number }>(`mutation { revokeBdOtherSessions }`).then(
                result => result.revokeBdOtherSessions,
            ),
        onSuccess: count => {
            toast.success(s.signedOutOthers(count));
            void reload();
        },
        onError: () => toast.error(m.errors.generic),
    });
    if (!query.data) return query.isError ? <Alert tone="error">{m.errors.generic}</Alert> : <PageSkeleton />;
    const twoFactor = query.data.bdMyTwoFactor;
    const sessions = query.data.bdMySessions;
    return (
        <Page width="narrow">
            <PageHeader title={s.title} description={s.description} />
            <div className="space-y-4">
                <Card>
                    <CardHeader
                        title={
                            <span className="flex flex-wrap items-center gap-2">
                                {s.twoFactor}
                                <Badge
                                    tone={twoFactor.enabled ? 'green' : 'slate'}
                                    data-testid="two-factor-state"
                                >
                                    {twoFactor.enabled ? s.on : s.off}
                                </Badge>
                            </span>
                        }
                        actions={
                            twoFactor.enabled ? (
                                <ActionMenu
                                    items={[
                                        { label: s.newCodes, onSelect: () => setDialog('codes') },
                                        {
                                            label: s.turnOff,
                                            tone: 'danger',
                                            onSelect: () => setDialog('off'),
                                        },
                                    ]}
                                />
                            ) : undefined
                        }
                    />
                    <CardBody>
                        {settingUp ? (
                            <TwoFactorSetup
                                onDone={() => {
                                    setSettingUp(false);
                                    toast.success(s.turnedOn);
                                    void reload();
                                    void refresh();
                                }}
                            />
                        ) : twoFactor.enabled ? (
                            <p className="text-sm text-ink-muted">
                                {s.onSince(format.date(twoFactor.enabledAt))} ·{' '}
                                {s.codesLeft(twoFactor.recoveryCodesLeft)}
                            </p>
                        ) : (
                            <>
                                <p className="text-sm text-ink-muted">{s.twoFactorBody}</p>
                                {twoFactor.required && <Alert tone="warning">{s.required}</Alert>}
                                {twoFactor.available ? (
                                    <Button onClick={() => setSettingUp(true)}>{s.turnOn}</Button>
                                ) : (
                                    <Alert tone="warning">{s.unavailable}</Alert>
                                )}
                            </>
                        )}
                    </CardBody>
                </Card>
                <Card>
                    <CardHeader title={s.sessions} description={s.sessionsBody} />
                    <CardBody>
                        <ul
                            className="max-h-96 divide-y divide-line overflow-y-auto"
                            data-testid="my-sessions"
                        >
                            {sessions.map(session => (
                                <li
                                    key={session.id}
                                    className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
                                >
                                    <div className="min-w-0">
                                        <p className="flex flex-wrap items-center gap-2 font-medium">
                                            {session.device}
                                            {session.current && <Badge tone="teal">{s.thisDevice}</Badge>}
                                        </p>
                                        <p className="text-[13px] text-ink-muted">
                                            {s.ip(session.ip)} ·{' '}
                                            {s.lastActive(format.dateTime(session.lastActiveAt))}
                                        </p>
                                    </div>
                                    {!session.current && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            loading={revoke.isPending && revoke.variables === session.id}
                                            onClick={() => revoke.mutate(session.id)}
                                        >
                                            {s.signOutOne}
                                        </Button>
                                    )}
                                </li>
                            ))}
                        </ul>
                        {sessions.some(session => !session.current) ? (
                            <Button
                                variant="secondary"
                                loading={revokeOthers.isPending}
                                onClick={() => revokeOthers.mutate()}
                            >
                                {s.signOutOthers}
                            </Button>
                        ) : (
                            <p className="text-[13px] text-ink-muted">{s.noOthers}</p>
                        )}
                    </CardBody>
                </Card>
            </div>
            <CodeDialog
                kind={dialog}
                onClose={() => setDialog(null)}
                onDone={() => {
                    void reload();
                    void refresh();
                }}
            />
        </Page>
    );
}

/** Turning two-factor off, or asking for new recovery codes: both need the password and a code. */
function CodeDialog(props: { kind: 'off' | 'codes' | null; onClose(): void; onDone(): void }) {
    const { messages: m } = useI18n();
    const s = m.staff.security;
    const toast = useToast();
    const [password, setPassword] = useState('');
    const [code, setCode] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [codes, setCodes] = useState<string[] | null>(null);
    const off = props.kind === 'off';
    const close = () => {
        setPassword('');
        setCode('');
        setError(null);
        setCodes(null);
        props.onClose();
    };
    const run = useMutation({
        mutationFn: () => {
            const name = off ? 'disableBdTwoFactor' : 'regenerateBdRecoveryCodes';
            return adminApi<Record<string, CodeResult>>(
                `mutation ($password: String!, $code: String!) {
                    ${name}(password: $password, code: $code) { ok error recoveryCodes }
                }`,
                { password, code: code.trim() },
            ).then(result => result[name]!);
        },
        onSuccess: result => {
            if (!result.ok) {
                setError(s.errors[result.error ?? ''] ?? m.errors.generic);
                return;
            }
            props.onDone();
            if (result.recoveryCodes) {
                setCodes(result.recoveryCodes);
            } else {
                toast.success(s.turnedOff);
                close();
            }
        },
        onError: () => setError(m.errors.generic),
    });
    const submit = (event: FormEvent) => {
        event.preventDefault();
        run.mutate();
    };
    return (
        <Dialog
            open={props.kind !== null}
            onClose={close}
            dismissible={!run.isPending && !codes}
            title={off ? s.turnOffTitle : s.newCodesTitle}
            description={codes ? undefined : off ? s.turnOffBody : s.newCodesBody}
        >
            {codes ? (
                <RecoveryCodes codes={codes} onDone={close} />
            ) : (
                <form onSubmit={submit} className="space-y-4" noValidate>
                    <Field label={s.password}>
                        {control => (
                            <Input
                                {...control}
                                type="password"
                                autoComplete="current-password"
                                value={password}
                                onChange={event => setPassword(event.target.value)}
                            />
                        )}
                    </Field>
                    <Field label={off ? s.codeOrRecovery : s.code}>
                        {control => (
                            <Input
                                {...control}
                                autoComplete="one-time-code"
                                autoCapitalize="none"
                                value={code}
                                onChange={event => setCode(event.target.value)}
                            />
                        )}
                    </Field>
                    {error && <Alert tone="error">{error}</Alert>}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="secondary" onClick={close} disabled={run.isPending}>
                            {m.common.cancel}
                        </Button>
                        <Button
                            type="submit"
                            variant={off ? 'danger' : 'primary'}
                            loading={run.isPending}
                            disabled={!password || !code.trim()}
                        >
                            {off ? s.turnOff : s.newCodes}
                        </Button>
                    </div>
                </form>
            )}
        </Dialog>
    );
}
