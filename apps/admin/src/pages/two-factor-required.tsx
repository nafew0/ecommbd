import { TwoFactorSetup } from '../components/security/two-factor-setup';
import { Button } from '../components/ui/button';
import { LanguageSwitch } from '../layout/language-switch';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';

/**
 * What an account sees when it must have two-factor sign-in and hasn't set it up (phase 24): the
 * server refuses everything else, so this is the whole app until it is done. Or sign out.
 */
export function TwoFactorRequiredPage() {
    const { messages: m } = useI18n();
    const s = m.staff.security.setup;
    const { refresh, signOut, user } = useAuth();
    return (
        <div className="flex min-h-dvh flex-col items-center bg-surface-muted px-4 py-10">
            <div className="mb-6 flex w-full max-w-lg items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm text-ink-muted">{user?.name}</span>
                <LanguageSwitch />
            </div>
            <main className="w-full max-w-lg space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
                <div>
                    <h1 className="text-xl font-semibold">{s.title}</h1>
                    <p className="mt-1 text-ink-muted">{s.forcedBody}</p>
                </div>
                <TwoFactorSetup onDone={() => void refresh()} />
            </main>
            <Button variant="ghost" className="mt-4" onClick={() => void signOut()}>
                {m.login.signOut}
            </Button>
        </div>
    );
}
