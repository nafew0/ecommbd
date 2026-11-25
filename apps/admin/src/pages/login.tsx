import { Eye, EyeOff } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Alert } from '../components/ui/misc';
import { type SignInResult, useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { LanguageSwitch } from '../layout/language-switch';

/**
 * Sign-in. With two-factor on (phase 24) a second step asks for the code from the authenticator
 * app (or a recovery code). Refusals never say whether the account exists.
 */
export function LoginPage() {
    const { messages: m } = useI18n();
    const s = m.staff.signIn;
    const { status, signIn } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();
    const state = location.state as { from?: string; joined?: boolean; username?: string } | null;
    const [username, setUsername] = useState(state?.username ?? '');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [step, setStep] = useState<'password' | 'code'>('password');
    const [code, setCode] = useState('');
    const [remember, setRemember] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const from = state?.from ?? '/';

    if (status === 'signedIn') {
        return <Navigate to={from} replace />;
    }

    const messageFor = (result: SignInResult) => {
        if (result === 'invalid') return m.login.invalid;
        if (result === 'badCode') return s.badCode;
        if (result === 'wait') return s.wait;
        if (result === 'locked') return s.locked;
        return m.errors.network;
    };

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        const result = await signIn(
            username,
            password,
            step === 'code' ? { code, rememberDevice: remember } : undefined,
        );
        setBusy(false);
        if (result === 'ok') {
            navigate(from, { replace: true });
        } else if (result === 'twoFactor') {
            setStep('code');
            setCode('');
        } else {
            // A wrong password found at the code step (it was changed meanwhile) goes back a step.
            if (result === 'invalid') setStep('password');
            setError(messageFor(result));
        }
    };

    return (
        <div className="flex min-h-dvh flex-col items-center justify-center bg-surface-muted px-4 py-10">
            <div className="mb-6 flex w-full max-w-sm justify-end">
                <LanguageSwitch />
            </div>
            <main className="w-full max-w-sm rounded-lg border border-line bg-surface p-6 shadow-sm">
                {step === 'password' ? (
                    <>
                        <h1 className="text-xl font-semibold">{m.login.title}</h1>
                        <p className="mt-1 mb-6 text-ink-muted">{m.login.subtitle}</p>
                        {state?.joined && (
                            <div className="mb-4">
                                <Alert>{s.joined}</Alert>
                            </div>
                        )}
                        <form onSubmit={submit} className="space-y-4" noValidate>
                            <div className="space-y-1.5">
                                <label className="block space-y-1.5">
                                    <span className="font-medium">{m.login.username}</span>
                                    <Input
                                        name="username"
                                        autoComplete="username"
                                        autoCapitalize="none"
                                        spellCheck={false}
                                        value={username}
                                        onChange={event => setUsername(event.target.value)}
                                        required
                                        autoFocus
                                    />
                                </label>
                                <p className="text-[13px] text-ink-muted">{s.usernameHint}</p>
                            </div>
                            <label className="block space-y-1.5">
                                <span className="font-medium">{m.login.password}</span>
                                <div className="relative">
                                    <Input
                                        name="password"
                                        type={showPassword ? 'text' : 'password'}
                                        autoComplete="current-password"
                                        value={password}
                                        onChange={event => setPassword(event.target.value)}
                                        className="pr-11"
                                        required
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(value => !value)}
                                        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-ink-muted"
                                        aria-label={
                                            showPassword ? m.login.hidePassword : m.login.showPassword
                                        }
                                    >
                                        {showPassword ? (
                                            <EyeOff className="size-4" aria-hidden />
                                        ) : (
                                            <Eye className="size-4" aria-hidden />
                                        )}
                                    </button>
                                </div>
                            </label>
                            {error && <Alert tone="error">{error}</Alert>}
                            <Button
                                type="submit"
                                className="w-full justify-center"
                                loading={busy}
                                disabled={!username || !password}
                            >
                                {busy ? m.login.signingIn : m.login.signIn}
                            </Button>
                        </form>
                    </>
                ) : (
                    <>
                        <h1 className="text-xl font-semibold">{s.codeTitle}</h1>
                        <p className="mt-1 mb-6 text-ink-muted">{s.codeBody}</p>
                        <form onSubmit={submit} className="space-y-4" noValidate>
                            <div className="space-y-1.5">
                                <label className="block space-y-1.5">
                                    <span className="font-medium">{s.code}</span>
                                    <Input
                                        name="code"
                                        autoComplete="one-time-code"
                                        autoCapitalize="none"
                                        spellCheck={false}
                                        value={code}
                                        onChange={event => setCode(event.target.value)}
                                        className="text-lg tracking-widest tabular-nums sm:text-lg"
                                        required
                                        autoFocus
                                    />
                                </label>
                                <p className="text-[13px] text-ink-muted">{s.recoveryHint}</p>
                            </div>
                            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                                <input
                                    type="checkbox"
                                    className="size-5 accent-accent"
                                    checked={remember}
                                    onChange={event => setRemember(event.target.checked)}
                                />
                                {s.remember}
                            </label>
                            {error && <Alert tone="error">{error}</Alert>}
                            <Button
                                type="submit"
                                className="w-full justify-center"
                                loading={busy}
                                disabled={!code.trim()}
                            >
                                {busy ? m.login.signingIn : s.verify}
                            </Button>
                            <Button
                                variant="ghost"
                                className="w-full justify-center"
                                disabled={busy}
                                onClick={() => {
                                    setStep('password');
                                    setError(null);
                                }}
                            >
                                {s.back}
                            </Button>
                        </form>
                    </>
                )}
            </main>
        </div>
    );
}
