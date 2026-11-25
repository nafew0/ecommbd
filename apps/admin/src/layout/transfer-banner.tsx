import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { Alert } from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useConfirm } from '../lib/confirm';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import type { OwnershipOffer } from './use-shell';

/**
 * Shown on every screen to the staff member the owner offered the store to (phase 24): accept, and
 * the roles change 24 hours later; or decline.
 */
export function TransferBanner({ offer, onAnswered }: { offer: OwnershipOffer; onAnswered(): void }) {
    const { messages: m } = useI18n();
    const x = m.staff.transfer;
    const toast = useToast();
    const confirm = useConfirm();
    const queryClient = useQueryClient();
    const [busy, setBusy] = useState(false);
    const answer = async (accept: boolean) => {
        if (!accept && !(await confirm({ title: x.cancelConfirm, danger: true }))) return;
        setBusy(true);
        try {
            const data = await adminApi<Record<string, { error: string | null }>>(
                accept
                    ? `mutation ($id: ID!) { answer: acceptBdOwnershipTransfer(id: $id) { error } }`
                    : `mutation ($id: ID!) { answer: cancelBdOwnershipTransfer(id: $id) { error } }`,
                { id: offer.id },
            );
            const error = data.answer?.error;
            if (error) toast.error(m.staff.team.errors[error] ?? m.errors.generic);
            else toast.success(accept ? x.acceptedToast : x.cancelled);
        } catch {
            toast.error(m.errors.generic);
        }
        setBusy(false);
        onAnswered();
        void queryClient.invalidateQueries({ queryKey: ['staff'] });
    };
    return (
        <div className="mb-4" data-testid="transfer-banner">
            <Alert tone="warning">
                <p>{x.banner(offer.from.name)}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" loading={busy} onClick={() => void answer(true)}>
                        {x.accept}
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void answer(false)}>
                        {x.decline}
                    </Button>
                </div>
            </Alert>
        </div>
    );
}
