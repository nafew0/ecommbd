import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { adminApi } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../lib/toast';
import { AddressForm, type AddressValue } from '../address/address-form';
import { OTHER_THANA } from '../address/district-thana-picker';
import { PlaceName } from '../address/place-name';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Badge, type BadgeTone, Card, CardBody, CardHeader } from '../ui/misc';

/**
 * The address check on the order page (roadmap phase 28): for an address that isn't on the
 * district and thana lists, what it says now beside a suggested district, thana and street, with
 * how sure the suggestion is. Staff use it, change it first, or say the address is fine. Nothing
 * changes until they do. The server decides when there is something to check (and the Edit order
 * permission); this only hides buttons.
 */

interface Parts {
    street: string;
    area: string | null;
    districtId: string | null;
    thanaId: string | null;
}

interface Suggestion {
    districtId: string;
    thanaId: string | null;
    street: string;
    confidence: 'high' | 'medium' | 'low';
    reasons: string[];
    source: 'rules' | 'ai';
}

const CHECK = `
    query AddressCheck($orderId: ID!) {
        bdAddressCheck(orderId: $orderId) {
            current { street area districtId thanaId }
            suggestion { districtId thanaId street confidence reasons source }
        }
    }
`;

const APPLY = `
    mutation ApplyAddressFix($orderId: ID!, $input: BdAddressFixInput!, $source: String) {
        applyBdAddressFix(orderId: $orderId, input: $input, source: $source) { error order { id } }
    }
`;

const DISMISS = `
    mutation DismissAddressCheck($orderId: ID!) {
        dismissBdAddressCheck(orderId: $orderId) { error }
    }
`;

type FixError = keyof ReturnType<typeof useI18n>['messages']['orderConfirmation']['address']['errors'];

const TONES: Record<Suggestion['confidence'], BadgeTone> = { high: 'green', medium: 'sky', low: 'amber' };

export function AddressCheckCard({
    orderId,
    addressKey,
    onChanged,
}: {
    orderId: string;
    /** Changes when the order's address changes, so the check is asked again. */
    addressKey: string;
    onChanged(): void;
}) {
    const { messages: m } = useI18n();
    const a = m.orderConfirmation.address;
    const { can } = useAuth();
    const toast = useToast();
    const [editing, setEditing] = useState<AddressValue | null>(null);
    const [busy, setBusy] = useState<'use' | 'save' | 'dismiss' | null>(null);
    const query = useQuery({
        queryKey: ['addressCheck', orderId, addressKey],
        queryFn: () =>
            adminApi<{ bdAddressCheck: { current: Parts; suggestion: Suggestion | null } | null }>(CHECK, {
                orderId,
            }).then(result => result.bdAddressCheck),
        // A suggestion may cost an AI call: asked once per address, not on every refresh.
        staleTime: Infinity,
    });
    const check = query.data;
    if (!check) return null;
    const { current, suggestion } = check;
    const canFix = can('EditOrder');

    const save = async (value: AddressValue, source: string, which: 'use' | 'save') => {
        setBusy(which);
        try {
            const { applyBdAddressFix: result } = await adminApi<{
                applyBdAddressFix: { error: FixError | null };
            }>(APPLY, {
                orderId,
                source,
                input: {
                    streetLine1: value.line,
                    customFields: {
                        districtId: value.districtId,
                        thanaId: value.thanaId,
                        area: value.area.trim() || null,
                    },
                },
            });
            if (result.error) {
                toast.error(a.errors[result.error] ?? m.errors.generic);
                return;
            }
            toast.success(a.saved);
            setEditing(null);
            onChanged();
        } catch {
            toast.error(a.errors.INVALID_ADDRESS);
        } finally {
            setBusy(null);
        }
    };

    const dismiss = async () => {
        setBusy('dismiss');
        try {
            const { dismissBdAddressCheck: result } = await adminApi<{
                dismissBdAddressCheck: { error: FixError | null };
            }>(DISMISS, { orderId });
            if (result.error) toast.error(a.errors[result.error] ?? m.errors.generic);
            else {
                toast.success(a.dismissed);
                onChanged();
                void query.refetch();
            }
        } catch {
            toast.error(m.errors.generic);
        } finally {
            setBusy(null);
        }
    };

    const startEditing = () =>
        setEditing({
            line: suggestion?.street ?? current.street,
            area: current.area ?? '',
            districtId: suggestion?.districtId ?? current.districtId ?? '',
            thanaId: suggestion?.thanaId ?? (current.thanaId === OTHER_THANA ? '' : (current.thanaId ?? '')),
        });

    return (
        <Card>
            <CardHeader title={a.title} description={a.description} />
            <CardBody>
                <div className="grid gap-4 sm:grid-cols-2" data-address-check>
                    <section className="space-y-1 rounded-md border border-line p-3">
                        <h3 className="text-[13px] text-ink-muted">{a.now}</h3>
                        <p className="break-words">{current.street}</p>
                        <p className="break-words text-ink-muted">
                            <PlaceName
                                districtId={current.districtId}
                                thanaId={current.thanaId}
                                area={current.area}
                            />
                        </p>
                    </section>
                    <section className="space-y-1 rounded-md border border-line bg-surface-muted p-3">
                        <h3 className="flex flex-wrap items-center gap-2 text-[13px] text-ink-muted">
                            {a.suggested}
                            {suggestion && (
                                <Badge tone={TONES[suggestion.confidence]}>
                                    {a.confidence[suggestion.confidence]}
                                </Badge>
                            )}
                            {suggestion?.source === 'ai' && <Badge>{a.aiBadge}</Badge>}
                        </h3>
                        {suggestion ? (
                            <>
                                <p className="break-words">{suggestion.street}</p>
                                <p className="break-words font-semibold">
                                    <PlaceName
                                        districtId={suggestion.districtId}
                                        thanaId={suggestion.thanaId}
                                        area={null}
                                    />
                                    {!suggestion.thanaId && (
                                        <span className="font-normal text-warn"> · {a.noThana}</span>
                                    )}
                                </p>
                                <ul className="text-[13px] text-ink-muted">
                                    {suggestion.reasons.map(reason => (
                                        <li key={reason}>{a.reasons[reason] ?? reason}</li>
                                    ))}
                                </ul>
                            </>
                        ) : (
                            <p className="text-[13px] text-ink-muted">{a.noSuggestion}</p>
                        )}
                    </section>
                </div>
                {canFix && (
                    <>
                        <div className="flex flex-wrap gap-2">
                            {suggestion?.thanaId && (
                                <Button
                                    variant="secondary"
                                    loading={busy === 'use'}
                                    disabled={busy !== null}
                                    onClick={() =>
                                        void save(
                                            {
                                                line: suggestion.street,
                                                area: current.area ?? '',
                                                districtId: suggestion.districtId,
                                                thanaId: suggestion.thanaId!,
                                            },
                                            suggestion.source,
                                            'use',
                                        )
                                    }
                                >
                                    {a.use}
                                </Button>
                            )}
                            <Button variant="secondary" disabled={busy !== null} onClick={startEditing}>
                                {suggestion?.thanaId ? a.edit : a.choose}
                            </Button>
                            <Button
                                variant="ghost"
                                loading={busy === 'dismiss'}
                                disabled={busy !== null}
                                onClick={() => void dismiss()}
                            >
                                {a.dismiss}
                            </Button>
                        </div>
                        <p className="text-[13px] text-ink-muted">{a.keepsCharge}</p>
                    </>
                )}
            </CardBody>
            <Dialog
                open={editing !== null}
                onClose={() => setEditing(null)}
                dismissible={busy === null}
                title={a.dialogTitle}
                description={a.keepsCharge}
                footer={
                    <>
                        <Button variant="secondary" onClick={() => setEditing(null)} disabled={busy !== null}>
                            {m.common.cancel}
                        </Button>
                        <Button
                            loading={busy === 'save'}
                            disabled={
                                !editing?.line.trim() ||
                                !editing.districtId ||
                                !editing.thanaId ||
                                (editing.thanaId === OTHER_THANA && !editing.area.trim())
                            }
                            onClick={() => editing && void save(editing, 'staff', 'save')}
                        >
                            {a.save}
                        </Button>
                    </>
                }
            >
                {editing && <AddressForm value={editing} onChange={setEditing} disabled={busy !== null} />}
            </Dialog>
        </Card>
    );
}

/** The order history line of an address check: what changed, from what to what, and how. */
export function AddressFixHistory({ data }: { data: Record<string, unknown> }) {
    const { messages: m } = useI18n();
    const a = m.orderConfirmation.address;
    if (data.action === 'dismissed') return <>{a.historyDismissed}</>;
    const place = (parts: Parts | undefined) =>
        parts ? (
            <>
                {parts.street},{' '}
                <PlaceName districtId={parts.districtId} thanaId={parts.thanaId} area={parts.area} />
            </>
        ) : null;
    const by = typeof data.source === 'string' ? a.historyBy[data.source] : undefined;
    return (
        <>
            {a.historyFixed}
            {by && ` (${by})`}: {place(data.before as Parts | undefined)} →{' '}
            {place(data.after as Parts | undefined)}
        </>
    );
}
