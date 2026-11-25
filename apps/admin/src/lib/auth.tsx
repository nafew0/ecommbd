import { useQueryClient } from '@tanstack/react-query';
import {
    createContext,
    type FormEvent,
    type ReactNode,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { adminApi, ApiError, type Language, onSessionExpired, onTwoFactorSetupRequired } from './api';
import { useI18n } from './i18n';

/**
 * Who is signed in, and what their role allows. The admin hides what a role can't do, but the
 * server is what enforces it: every request is checked there.
 */

export interface CurrentUser {
    id: string;
    identifier: string;
    name: string;
    permissions: string[];
}

type Status = 'loading' | 'signedIn' | 'signedOut';
/**
 * `twoFactor`: the password was right, now the code is asked. `badCode`: the code was wrong.
 * `wait` and `locked`: too many wrong tries (said the same whether or not the account exists).
 */
export type SignInResult = 'ok' | 'invalid' | 'error' | 'twoFactor' | 'badCode' | 'wait' | 'locked';

export interface SignInExtra {
    /** The 6-digit code from the authenticator app, or a recovery code. */
    code?: string;
    rememberDevice?: boolean;
}

const REFUSALS: Record<string, SignInResult> = {
    TWO_FACTOR_REQUIRED: 'twoFactor',
    TWO_FACTOR_INVALID: 'badCode',
    TOO_MANY_ATTEMPTS: 'wait',
    ACCOUNT_LOCKED: 'locked',
};

interface AuthContextValue {
    status: Status;
    user: CurrentUser | null;
    signIn(username: string, password: string, extra?: SignInExtra): Promise<SignInResult>;
    /** Signs out this device only (other devices stay signed in). */
    signOut(): Promise<void>;
    /** This account must set up two-factor sign-in before anything else works (phase 24). */
    mustEnrol: boolean;
    /** Reads the account again: after two-factor was set up, or a role changed. */
    refresh(): Promise<void>;
    /** True when the role has this permission (SuperAdmin has all). */
    can(permission: string): boolean;
    /** Changes the admin language and remembers it for this staff member. */
    setLanguage(language: Language): void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const ME = `
    query Me {
        me { id identifier channels { code permissions } }
        activeAdministrator { firstName lastName }
        language: getSettingsStoreValue(key: "bdAdmin.language")
        twoFactor: bdMyTwoFactor { mustEnrol }
    }
`;

// Vendure's `authenticate` with our `native` input: the code travels with the name and password.
const LOGIN = `
    mutation Login($input: AuthenticationInput!) {
        authenticate(input: $input, rememberMe: true) {
            __typename
            ... on InvalidCredentialsError { authenticationError }
            ... on ErrorResult { errorCode message }
        }
    }
`;

const MY_SESSIONS = `{ bdMySessions { id current } }`;
const REVOKE_SESSION = `mutation ($id: ID!) { revokeBdSession(id: $id) }`;

const SAVE_LANGUAGE = `
    mutation SaveLanguage($value: JSON!) {
        setSettingsStoreValue(input: { key: "bdAdmin.language", value: $value }) { result }
    }
`;

interface MeResult {
    me: { id: string; identifier: string; channels: Array<{ code: string; permissions: string[] }> } | null;
    activeAdministrator: { firstName: string; lastName: string } | null;
    language: Language | null;
    twoFactor: { mustEnrol: boolean };
}

interface Session {
    user: CurrentUser;
    language: Language | null;
    mustEnrol: boolean;
}

async function loadUser(): Promise<Session | null> {
    try {
        const result = await adminApi<MeResult>(ME);
        if (!result.me) return null;
        const channel =
            result.me.channels.find(candidate => candidate.code === '__default_channel__') ??
            result.me.channels[0];
        const name = [result.activeAdministrator?.firstName, result.activeAdministrator?.lastName]
            .filter(Boolean)
            .join(' ');
        return {
            user: {
                id: result.me.id,
                identifier: result.me.identifier,
                name: name || result.me.identifier,
                permissions: channel?.permissions ?? [],
            },
            language: result.language,
            mustEnrol: result.twoFactor.mustEnrol,
        };
    } catch (error) {
        if (error instanceof ApiError && error.code === 'FORBIDDEN') return null;
        throw error;
    }
}

export function AuthProvider({ children, onSignedOut }: { children: ReactNode; onSignedOut(): void }) {
    const queryClient = useQueryClient();
    const { language, setLanguage: setUiLanguage } = useI18n();
    const [status, setStatus] = useState<Status>('loading');
    const [user, setUser] = useState<CurrentUser | null>(null);
    const [mustEnrol, setMustEnrol] = useState(false);
    const [reloginOpen, setReloginOpen] = useState(false);
    const waiting = useRef<Array<(signedIn: boolean) => void>>([]);
    /** A language picked on the sign-in page wins over the one saved earlier for this account. */
    const pickedBeforeSignIn = useRef(false);

    const applySession = useCallback(
        (session: Awaited<ReturnType<typeof loadUser>>) => {
            setUser(session?.user ?? null);
            setMustEnrol(session?.mustEnrol ?? false);
            setStatus(session ? 'signedIn' : 'signedOut');
            if (session?.language && session.language !== language) {
                setUiLanguage(session.language);
            }
            return session;
        },
        [language, setUiLanguage],
    );

    useEffect(() => {
        loadUser()
            .then(applySession)
            .catch(() => setStatus('signedOut'));
        // Only on first load: later changes come from signIn and signOut.
    }, []);

    // While signed in, a refused request because the session ended opens the sign-in dialog.
    useEffect(() => {
        if (status !== 'signedIn') {
            onSessionExpired(undefined);
            return;
        }
        onSessionExpired(
            () =>
                new Promise<boolean>(resolve => {
                    waiting.current.push(resolve);
                    setReloginOpen(true);
                }),
        );
        return () => onSessionExpired(undefined);
    }, [status]);

    // The store began asking two-factor of this account while it was signed in.
    useEffect(() => {
        onTwoFactorSetupRequired(() => setMustEnrol(true));
        return () => onTwoFactorSetupRequired(undefined);
    }, []);

    const finishRelogin = useCallback((signedIn: boolean) => {
        setReloginOpen(false);
        const pending = waiting.current;
        waiting.current = [];
        pending.forEach(resolve => resolve(signedIn));
    }, []);

    const signIn = useCallback(
        async (username: string, password: string, extra: SignInExtra = {}): Promise<SignInResult> => {
            try {
                // Bangla digits are fine in the code box; a recovery code goes in the same field.
                const code = banglaToAsciiDigits(extra.code ?? '').trim();
                const { authenticate: login } = await adminApi<{
                    authenticate: { __typename: string; errorCode?: string; authenticationError?: string };
                }>(LOGIN, {
                    input: {
                        native: {
                            username: username.trim(),
                            password,
                            ...(code ? { code, rememberDevice: Boolean(extra.rememberDevice) } : {}),
                        },
                    },
                });
                if (login.__typename !== 'CurrentUser') {
                    if (login.errorCode !== 'INVALID_CREDENTIALS_ERROR') return 'error';
                    return REFUSALS[login.authenticationError ?? ''] ?? 'invalid';
                }
                const session = await loadUser();
                if (!session) return 'error';
                if (!session.language || pickedBeforeSignIn.current) {
                    // First sign-in, or a language picked on the sign-in page: save it for this account.
                    void adminApi(SAVE_LANGUAGE, { value: language }).catch(() => undefined);
                    session.language = language;
                }
                pickedBeforeSignIn.current = false;
                applySession(session);
                return 'ok';
            } catch {
                return 'error';
            }
        },
        [applySession, language],
    );

    const signOut = useCallback(async () => {
        // Vendure's `logout` ends every session of the account: end only this device's. While
        // two-factor setup is forced, the session calls are refused, so `logout` it is.
        // A session that already ended must not ask to sign in again while signing out.
        onSessionExpired(undefined);
        const current = await adminApi<{ bdMySessions: Array<{ id: string; current: boolean }> }>(MY_SESSIONS)
            .then(result => result.bdMySessions.find(session => session.current))
            .catch(() => undefined);
        const ended = current
            ? await adminApi<{ revokeBdSession: boolean }>(REVOKE_SESSION, { id: current.id })
                  .then(result => result.revokeBdSession)
                  .catch(() => false)
            : false;
        if (!ended) await adminApi('mutation { logout { success } }').catch(() => undefined);
        queryClient.clear();
        setUser(null);
        setMustEnrol(false);
        setStatus('signedOut');
        onSignedOut();
    }, [queryClient, onSignedOut]);

    const refresh = useCallback(async () => {
        const session = await loadUser().catch(() => undefined);
        if (session !== undefined) applySession(session);
    }, [applySession]);

    const setLanguage = useCallback(
        (next: Language) => {
            setUiLanguage(next);
            if (status === 'signedIn') {
                void adminApi(SAVE_LANGUAGE, { value: next }).catch(() => undefined);
            } else {
                pickedBeforeSignIn.current = true;
            }
        },
        [setUiLanguage, status],
    );

    const value = useMemo<AuthContextValue>(
        () => ({
            status,
            user,
            signIn,
            signOut,
            mustEnrol,
            refresh,
            setLanguage,
            can: permission =>
                Boolean(user?.permissions.includes('SuperAdmin') || user?.permissions.includes(permission)),
        }),
        [status, user, mustEnrol, signIn, signOut, refresh, setLanguage],
    );

    return (
        <AuthContext.Provider value={value}>
            {children}
            <ReloginDialog
                open={reloginOpen}
                identifier={user?.identifier ?? ''}
                onSignIn={signIn}
                onDone={finishRelogin}
                onGiveUp={() => {
                    finishRelogin(false);
                    void signOut();
                }}
            />
        </AuthContext.Provider>
    );
}

function ReloginDialog(props: {
    open: boolean;
    identifier: string;
    onSignIn(username: string, password: string): Promise<SignInResult>;
    onDone(signedIn: boolean): void;
    onGiveUp(): void;
}) {
    const { messages: m } = useI18n();
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        const result = await props.onSignIn(props.identifier, password);
        setBusy(false);
        if (result === 'ok') {
            setPassword('');
            setError(null);
            props.onDone(true);
        } else if (result === 'twoFactor') {
            // The code step lives on the sign-in page.
            setPassword('');
            props.onGiveUp();
        } else if (result === 'wait' || result === 'locked') {
            setError(m.staff.signIn[result]);
        } else {
            setError(result === 'invalid' ? m.login.invalid : m.errors.generic);
        }
    };
    return (
        <Dialog
            open={props.open}
            onClose={props.onGiveUp}
            dismissible={!busy}
            title={m.login.sessionExpiredTitle}
            description={m.login.sessionExpiredBody}
        >
            <form onSubmit={submit} className="space-y-4">
                <p className="text-sm text-ink-muted">{props.identifier}</p>
                <label className="block space-y-1">
                    <span className="font-medium">{m.login.password}</span>
                    <Input
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={event => setPassword(event.target.value)}
                        aria-invalid={Boolean(error)}
                        required
                        autoFocus
                    />
                </label>
                {error && (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="secondary" onClick={props.onGiveUp} disabled={busy}>
                        {m.login.signOut}
                    </Button>
                    <Button type="submit" loading={busy}>
                        {busy ? m.login.signingIn : m.login.signIn}
                    </Button>
                </div>
            </form>
        </Dialog>
    );
}

export function useAuth(): AuthContextValue {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth needs <AuthProvider>');
    }
    return context;
}
