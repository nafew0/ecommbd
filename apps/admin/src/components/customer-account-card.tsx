import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { Button } from './ui/button';
import { Dialog } from './ui/dialog';
import { CollapsibleCard } from './ui/disclosure';
import { Alert, Card, CardBody, CardHeader } from './ui/misc';

const ACCOUNT = `
    query CustomerAccount($id: ID!) {
        bdCustomerAccount(customerId: $id) { hasAccount lastLoginAt hasPassword historyHiddenBefore }
    }
`;

interface AccountInfo {
    hasAccount: boolean;
    lastLoginAt: string | null;
    hasPassword: boolean;
    historyHiddenBefore: string | null;
}

/**
 * A customer's online account (roadmap phase 32): whether they sign in, when they last did, the
 * recycled-number rule's "earlier orders hidden" with a button to show them again, and the
 * customer's data requests done by staff (download, delete), behind a collapsed card.
 */
export function CustomerAccountCard({ customerId }: { customerId: string }) {
    const { messages: m } = useI18n();
    const t = m.customerAccounts.card;
    const format = useFormat();
    const { can } = useAuth();
    const toast = useToast();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [confirming, setConfirming] = useState(false);
    const query = useQuery({
        queryKey: ['customerAccount', customerId],
        queryFn: () =>
            adminApi<{ bdCustomerAccount: AccountInfo | null }>(ACCOUNT, { id: customerId }).then(
                result => result.bdCustomerAccount,
            ),
    });
    const showHistory = useMutation({
        mutationFn: () =>
            adminApi(`mutation ($id: ID!) { showBdCustomerHistory(customerId: $id) }`, { id: customerId }),
        onSuccess: () => {
            toast.success(t.historyShown);
            void queryClient.invalidateQueries({ queryKey: ['customerAccount', customerId] });
        },
        onError: () => toast.error(m.errors.generic),
    });
    const download = useMutation({
        mutationFn: () =>
            adminApi<{ exportBdCustomerData: unknown }>(
                `mutation ($id: ID!) { exportBdCustomerData(customerId: $id) }`,
                {
                    id: customerId,
                },
            ),
        onSuccess: result => {
            const blob = new Blob([JSON.stringify(result.exportBdCustomerData, null, 2)], {
                type: 'application/json;charset=utf-8',
            });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `customer-${customerId}-data.json`;
            anchor.click();
            URL.revokeObjectURL(url);
            toast.success(t.downloaded);
        },
        onError: () => toast.error(m.errors.generic),
    });
    const remove = useMutation({
        mutationFn: () =>
            adminApi(`mutation ($id: ID!) { deleteBdCustomerData(customerId: $id) }`, { id: customerId }),
        onSuccess: () => {
            toast.success(t.deleted);
            setConfirming(false);
            void queryClient.invalidateQueries({ queryKey: ['customers'] });
            void navigate('/customers');
        },
        onError: () => toast.error(m.errors.generic),
    });
    const account = query.data;
    const canExport = can('ExportData');
    const canDelete = can('DeleteCustomer');
    return (
        <>
            <Card>
                <CardHeader title={t.title} />
                <CardBody>
                    {!account?.hasAccount ? (
                        <p className="text-sm text-ink-muted">{t.none}</p>
                    ) : (
                        <>
                            <p className="text-sm">{t.has}</p>
                            <dl className="grid gap-3">
                                <div className="min-w-0">
                                    <dt className="text-sm text-ink-muted">{t.lastLogin}</dt>
                                    <dd className="font-medium">
                                        {account.lastLoginAt ? format.dateTime(account.lastLoginAt) : t.never}
                                    </dd>
                                </div>
                                <div className="min-w-0">
                                    <dt className="text-sm text-ink-muted">{t.password}</dt>
                                    <dd className="font-medium">
                                        {account.hasPassword ? t.passwordSet : t.passwordNone}
                                    </dd>
                                </div>
                            </dl>
                        </>
                    )}
                    {account?.historyHiddenBefore && (
                        <>
                            <Alert tone="warning">{t.hidden(format.date(account.historyHiddenBefore))}</Alert>
                            {can('UpdateCustomer') && (
                                <Button
                                    variant="secondary"
                                    loading={showHistory.isPending}
                                    onClick={() => showHistory.mutate()}
                                >
                                    {t.showHistory}
                                </Button>
                            )}
                        </>
                    )}
                </CardBody>
            </Card>
            {(canExport || canDelete) && (
                <CollapsibleCard title={t.privacy}>
                    <div className="grid gap-3">
                        <p className="text-sm text-ink-muted">{t.privacyHint}</p>
                        <div className="flex flex-wrap gap-2">
                            {canExport && (
                                <Button
                                    variant="secondary"
                                    loading={download.isPending}
                                    onClick={() => download.mutate()}
                                >
                                    {t.download}
                                </Button>
                            )}
                            {canDelete && (
                                <Button variant="danger" onClick={() => setConfirming(true)}>
                                    {t.delete}
                                </Button>
                            )}
                        </div>
                    </div>
                </CollapsibleCard>
            )}
            <Dialog
                open={confirming}
                onClose={() => setConfirming(false)}
                title={t.delete}
                dismissible={!remove.isPending}
                footer={
                    <>
                        <Button
                            variant="secondary"
                            onClick={() => setConfirming(false)}
                            disabled={remove.isPending}
                        >
                            {m.common.cancel}
                        </Button>
                        <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
                            {t.delete}
                        </Button>
                    </>
                }
            >
                <p className="text-sm">{t.deleteConfirm}</p>
            </Dialog>
        </>
    );
}
