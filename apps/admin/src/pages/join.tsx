import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Field } from '../components/form/field';
import { useRoleName } from '../components/security/roles-tab';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Alert, Skeleton } from '../components/ui/misc';
import { LanguageSwitch } from '../layout/language-switch';
import { adminApi } from '../lib/api';
import { useI18n } from '../lib/i18n';

interface Preview {
    contact: string;
    channel: string;
    role: { code: string; name: string } | null;
    storeName: { bn?: string; en?: string };
}

/**
 * The page an invitation link opens (phase 24), outside the signed-in app: the store and the role,
 * a name and a password, then on to sign-in. A link that is wrong, used, cancelled or out of time
 * gets one and the same message.
 */
export function JoinPage() {
    const { messages: m, language } = useI18n();
    const j = m.staff.join;
    const { token = '' } = useParams();
    const navigate = useNavigate();
    const roleName = useRoleName();
    const [firstName, setFirstName] = useState('');
    const [lastName, setLastName] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [dead, setDead] = useState(false);
    const preview = useQuery({
        queryKey: ['staffInvite', token],
        retry: false,
        queryFn: () =>
            adminApi<{ bdStaffInvite: Preview | null }>(
                `query ($token: String!) { bdStaffInvite(token: $token) { contact channel role { code name } storeName } }`,
                { token },
            ).then(result => result.bdStaffInvite),
    });
    const accept = useMutation({
        mutationFn: () =>
            adminApi<{
                acceptBdStaffInvite: { ok: boolean; error: string | null; identifier: string | null };
            }>(
                `mutation ($input: BdAcceptStaffInviteInput!) { acceptBdStaffInvite(input: $input) { ok error identifier } }`,
                {
                    input: {
                        token,
                        firstName: firstName.trim(),
                        lastName: lastName.trim() || null,
                        password,
                    },
                },
            ).then(result => result.acceptBdStaffInvite),
        onSuccess: result => {
            if (result.ok) {
                void navigate('/login', {
                    replace: true,
                    state: { joined: true, username: result.identifier ?? '' },
                });
            } else if (result.error === 'INVALID_INVITE') {
                setDead(true);
            } else {
                setError(j.errors[result.error ?? ''] ?? m.errors.generic);
            }
        },
        onError: () => setError(m.errors.generic),
    });
    const submit = (event: FormEvent) => {
        event.preventDefault();
        setError(null);
        accept.mutate();
    };
    const invite = preview.data;
    const store = invite ? invite.storeName[language] || invite.storeName.bn || invite.storeName.en : '';
    return (
        <div className="flex min-h-dvh flex-col items-center justify-center bg-surface-muted px-4 py-10">
            <div className="mb-6 flex w-full max-w-sm justify-end">
                <LanguageSwitch />
            </div>
            <main className="w-full max-w-sm rounded-lg border border-line bg-surface p-6 shadow-sm">
                {preview.isPending ? (
                    <Skeleton className="h-48 w-full" />
                ) : !invite || dead ? (
                    <div className="space-y-3">
                        <h1 className="text-xl font-semibold">{j.invalidTitle}</h1>
                        <p className="text-ink-muted">{j.invalidBody}</p>
                        <Link to="/login" className="font-medium text-accent underline">
                            {j.toSignIn}
                        </Link>
                    </div>
                ) : (
                    <>
                        <h1 className="text-xl font-semibold">{j.title}</h1>
                        <p className="mt-1 text-ink-muted">
                            {store
                                ? j.intro(store, roleName(invite.role))
                                : j.introNoStore(roleName(invite.role))}
                        </p>
                        <p className="mb-6 text-[13px] text-ink-muted">{j.contact(invite.contact)}</p>
                        <form onSubmit={submit} className="space-y-4" noValidate>
                            <Field label={j.firstName}>
                                {control => (
                                    <Input
                                        {...control}
                                        autoComplete="given-name"
                                        value={firstName}
                                        maxLength={60}
                                        onChange={event => setFirstName(event.target.value)}
                                    />
                                )}
                            </Field>
                            <Field label={j.lastName} optional>
                                {control => (
                                    <Input
                                        {...control}
                                        autoComplete="family-name"
                                        value={lastName}
                                        maxLength={60}
                                        onChange={event => setLastName(event.target.value)}
                                    />
                                )}
                            </Field>
                            <Field label={j.password} hint={j.passwordHint}>
                                {control => (
                                    <Input
                                        {...control}
                                        type="password"
                                        autoComplete="new-password"
                                        value={password}
                                        onChange={event => setPassword(event.target.value)}
                                    />
                                )}
                            </Field>
                            {error && <Alert tone="error">{error}</Alert>}
                            <Button
                                type="submit"
                                className="w-full justify-center"
                                loading={accept.isPending}
                                disabled={!firstName.trim() || !password}
                            >
                                {j.submit}
                            </Button>
                        </form>
                    </>
                )}
            </main>
        </div>
    );
}
