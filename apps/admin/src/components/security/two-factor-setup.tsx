import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { useMutation } from '@tanstack/react-query';
import { Copy, Printer } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Field } from '../form/field';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Alert, Skeleton } from '../ui/misc';
import { QrCode } from '../ui/qr-code';
import { CopyButton } from '../ui/stat';
import { adminApi } from '../../lib/api';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../lib/toast';

const BEGIN = `mutation { beginBdTwoFactor { secret otpauthUri error } }`;
const CONFIRM = `mutation ($code: String!) { confirmBdTwoFactor(code: $code) { ok error recoveryCodes } }`;

interface Enrolment {
    secret: string | null;
    otpauthUri: string | null;
    error: string | null;
}

/**
 * Setting up two-factor sign-in (phase 24): the key as a QR code and as text, the first code from
 * the app, then the recovery codes, shown this once. `onDone` is called after the person says they
 * saved the codes. Used on "My security" and on the screen an account that must set it up sees.
 */
export function TwoFactorSetup({ onDone }: { onDone(): void }) {
    const { messages: m } = useI18n();
    const s = m.staff.security;
    const [code, setCode] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
    const begin = useMutation({
        mutationFn: () =>
            adminApi<{ beginBdTwoFactor: Enrolment }>(BEGIN).then(result => result.beginBdTwoFactor),
    });
    // Starting again gives a new key, so it is asked for once, when the setup opens.
    useEffect(() => begin.mutate(), []);
    const confirm = useMutation({
        mutationFn: () =>
            adminApi<{
                confirmBdTwoFactor: { ok: boolean; error: string | null; recoveryCodes: string[] | null };
            }>(CONFIRM, { code: banglaToAsciiDigits(code).replace(/\s/g, '') }).then(
                result => result.confirmBdTwoFactor,
            ),
        onSuccess: result => {
            if (result.ok && result.recoveryCodes) {
                setError(null);
                setRecoveryCodes(result.recoveryCodes);
            } else {
                setError(s.errors[result.error ?? ''] ?? m.errors.generic);
            }
        },
        onError: () => setError(m.errors.generic),
    });

    if (recoveryCodes) return <RecoveryCodes codes={recoveryCodes} onDone={onDone} />;
    if (begin.isError) return <Alert tone="error">{m.errors.generic}</Alert>;
    const enrolment = begin.data;
    if (!enrolment) return <Skeleton className="h-64 w-full" />;
    if (enrolment.error || !enrolment.secret || !enrolment.otpauthUri) {
        return <Alert tone="error">{s.errors[enrolment.error ?? ''] ?? m.errors.generic}</Alert>;
    }
    const key = enrolment.secret.replace(/(.{4})/g, '$1 ').trim();
    const submit = (event: FormEvent) => {
        event.preventDefault();
        confirm.mutate();
    };
    return (
        <form onSubmit={submit} className="space-y-4" noValidate>
            <p className="text-sm">{s.setup.step1}</p>
            <p className="text-sm">{s.setup.step2}</p>
            <div className="flex flex-wrap items-start gap-4">
                <QrCode value={enrolment.otpauthUri} label={s.setup.qrLabel} />
                <div className="min-w-0 flex-1 basis-48 space-y-1">
                    <p className="text-[13px] text-ink-muted">{s.setup.key}</p>
                    <div className="flex items-start gap-1">
                        <code
                            data-testid="totp-secret"
                            className="min-w-0 rounded-md bg-surface-muted px-2 py-1.5 font-mono text-sm break-all"
                        >
                            {key}
                        </code>
                        <CopyButton value={enrolment.secret} label={s.setup.key} />
                    </div>
                </div>
            </div>
            <Field label={s.setup.step3}>
                {control => (
                    <Input
                        {...control}
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={12}
                        value={code}
                        onChange={event => setCode(event.target.value)}
                        className="w-40 text-lg tracking-widest tabular-nums sm:text-lg"
                    />
                )}
            </Field>
            {error && <Alert tone="error">{error}</Alert>}
            <Button type="submit" loading={confirm.isPending} disabled={!code.trim()}>
                {s.setup.confirm}
            </Button>
        </form>
    );
}

/** Recovery codes, shown once: copy or print, then say they are saved. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone(): void }) {
    const { messages: m } = useI18n();
    const s = m.staff.security.setup;
    const toast = useToast();
    const [saved, setSaved] = useState(false);
    const print = () => {
        // Only the codes are printed: styles.css hides the rest while this class is on the page.
        document.body.classList.add('print-recovery-codes');
        const done = () => {
            document.body.classList.remove('print-recovery-codes');
            window.removeEventListener('afterprint', done);
        };
        window.addEventListener('afterprint', done);
        window.print();
    };
    return (
        <div className="space-y-4">
            <div>
                <h3 className="font-semibold">{s.codesTitle}</h3>
                <p className="text-sm text-ink-muted">{s.codesBody}</p>
            </div>
            <ul
                data-recovery-codes
                className="grid grid-cols-1 gap-x-6 gap-y-1 rounded-md bg-surface-muted p-4 font-mono text-sm sm:grid-cols-2"
            >
                {codes.map(code => (
                    <li key={code}>{code}</li>
                ))}
            </ul>
            <div className="flex flex-wrap gap-2">
                <Button
                    variant="secondary"
                    onClick={() =>
                        void navigator.clipboard
                            ?.writeText(codes.join('\n'))
                            .then(() => toast.success(m.common.copied))
                    }
                >
                    <Copy className="size-4" aria-hidden />
                    {s.copyAll}
                </Button>
                <Button variant="secondary" onClick={print}>
                    <Printer className="size-4" aria-hidden />
                    {s.print}
                </Button>
            </div>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                <input
                    type="checkbox"
                    className="size-5 accent-accent"
                    checked={saved}
                    onChange={event => setSaved(event.target.checked)}
                />
                {s.saved}
            </label>
            <Button disabled={!saved} onClick={onDone}>
                {s.done}
            </Button>
        </div>
    );
}
