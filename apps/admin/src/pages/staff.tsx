import { isPlaceholderEmail } from '@ecommbd/shared/placeholder-email';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, UserPlus, Users } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Field } from '../components/form/field';
import { type Column, ListPage } from '../components/list-page';
import { MoreLabel, RolesTab, type StaffRole, useRoleName } from '../components/security/roles-tab';
import { ActionMenu, type ActionItem } from '../components/ui/action-menu';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { CollapsibleCard } from '../components/ui/disclosure';
import { Input, Select } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, Badge, Card, CardBody, CardHeader, EmptyState, PageHeader } from '../components/ui/misc';
import { Switch } from '../components/ui/switch';
import { Tabs } from '../components/ui/tabs';
import { adminApi } from '../lib/api';
import { useConfirm } from '../lib/confirm';
import { useFormat } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

const ROLE = 'role { id code name isDefault }';
const STAFF = `{
    bdStaff { administratorId name identifier identifierType ${ROLE} isOwner isYou status lastLoginAt }
    bdStaffSecurity { administratorId twoFactorEnabled lockedUntil }
    bdStaffInvites { id contact channel ${ROLE} invitedBy expiresAt expired }
    bdStaffRoles { id code name isDefault isCustom permissions staffCount canAssign }
    bdStaffAuthSettings { requireTwoFactorForAll enforced }
    bdOwnershipTransfer {
        id status from { administratorId name } to { administratorId name }
        offerExpiresAt completeAfter canAccept canCancel
    }
}`;

interface RoleRef {
    id: string;
    code: string;
    name: string;
    isDefault: boolean;
}

interface Member {
    administratorId: string;
    name: string;
    identifier: string;
    identifierType: 'email' | 'phone';
    role: RoleRef | null;
    isOwner: boolean;
    isYou: boolean;
    status: 'active' | 'deactivated';
    lastLoginAt: string | null;
}

interface Invite {
    id: string;
    contact: string;
    channel: 'email' | 'sms';
    role: RoleRef | null;
    invitedBy: string;
    expiresAt: string;
    expired: boolean;
}

interface Transfer {
    id: string;
    status: 'offered' | 'accepted' | 'completed' | 'cancelled';
    from: { administratorId: string; name: string };
    to: { administratorId: string; name: string };
    offerExpiresAt: string;
    completeAfter: string | null;
    canAccept: boolean;
    canCancel: boolean;
}

interface StaffData {
    bdStaff: Member[];
    bdStaffSecurity: Array<{
        administratorId: string;
        twoFactorEnabled: boolean;
        lockedUntil: string | null;
    }>;
    bdStaffInvites: Invite[];
    bdStaffRoles: StaffRole[];
    bdStaffAuthSettings: { requireTwoFactorForAll: boolean; enforced: boolean };
    bdOwnershipTransfer: Transfer | null;
}

interface InviteResult {
    invite: Invite | null;
    link: string | null;
    sent: boolean;
    sendError: string | null;
    error: string | null;
}

type Row = Member & { twoFactor: boolean; locked: boolean };

/**
 * Settings → Staff (phase 24): who works in the store, invitations, roles, the "two-factor for
 * all" rule and handing the store to a new owner. Everything here needs ManageStaff on the server.
 */
export function StaffPage() {
    const { messages: m } = useI18n();
    const t = m.staff.team;
    const format = useFormat();
    const toast = useToast();
    const confirm = useConfirm();
    const roleName = useRoleName();
    const queryClient = useQueryClient();
    const [params, setParams] = useSearchParams();
    const tab = params.get('tab') === 'roles' ? 'roles' : 'staff';
    const [inviting, setInviting] = useState(false);
    const [invited, setInvited] = useState<InviteResult | null>(null);
    const [changing, setChanging] = useState<Row | null>(null);
    const [transferring, setTransferring] = useState(false);
    const query = useQuery({ queryKey: ['staff'], queryFn: () => adminApi<StaffData>(STAFF) });
    const reload = () => queryClient.invalidateQueries({ queryKey: ['staff'] });
    const failed = (code?: string | null) => toast.error(t.errors[code ?? ''] ?? m.errors.generic);

    /** Runs one of the staff calls that answer `{ ok error }`, a number or a boolean. */
    const run = async (
        mutation: string,
        variables: Record<string, unknown>,
        done: (value: unknown) => string,
    ) => {
        try {
            const data = await adminApi<Record<string, unknown>>(mutation, variables);
            const value = Object.values(data)[0] as
                { ok?: boolean; error?: string | null } | number | boolean;
            if (typeof value === 'object' && value.ok === false) failed(value.error);
            else if (value === false) failed('NOT_FOUND');
            else toast.success(done(value));
        } catch {
            failed();
        }
        void reload();
    };

    const data = query.data;
    const security = new Map((data?.bdStaffSecurity ?? []).map(item => [item.administratorId, item]));
    const rows: Row[] = (data?.bdStaff ?? []).map(member => ({
        ...member,
        twoFactor: security.get(member.administratorId)?.twoFactorEnabled ?? false,
        locked: Boolean(security.get(member.administratorId)?.lockedUntil),
    }));
    const you = rows.find(row => row.isYou);
    const assignable = (data?.bdStaffRoles ?? []).filter(role => role.canAssign);

    const actions = (row: Row): ActionItem[] => {
        const id = { id: row.administratorId };
        const items: ActionItem[] = [];
        if (row.status === 'active') {
            items.push({ label: t.changeRole, onSelect: () => setChanging(row) });
            items.push({
                label: t.signOutEverywhere,
                onSelect: async () => {
                    if (!(await confirm({ title: t.signOutConfirm(row.name) }))) return;
                    void run(
                        `mutation ($id: ID!) { revokeBdStaffSessions(administratorId: $id) }`,
                        id,
                        count => t.signedOut(Number(count)),
                    );
                },
            });
        }
        if (row.locked) {
            items.push({
                label: t.unlock,
                onSelect: () =>
                    void run(
                        `mutation ($id: ID!) { unlockBdStaffLogin(administratorId: $id) }`,
                        id,
                        () => t.unlocked,
                    ),
            });
        }
        if (row.twoFactor) {
            items.push({
                label: t.resetTwoFactor,
                tone: 'danger',
                onSelect: async () => {
                    if (
                        !(await confirm({ title: t.resetConfirm(row.name), body: t.resetBody, danger: true }))
                    )
                        return;
                    void run(
                        `mutation ($id: ID!) { resetBdStaffTwoFactor(administratorId: $id) }`,
                        id,
                        () => t.resetDone,
                    );
                },
            });
        }
        if (row.status === 'active') {
            items.push({
                label: t.deactivate,
                tone: 'danger',
                onSelect: async () => {
                    const yes = await confirm({
                        title: t.deactivateConfirm(row.name),
                        body: t.deactivateBody,
                        confirmLabel: t.deactivate,
                        danger: true,
                    });
                    if (!yes) return;
                    void run(
                        `mutation ($id: ID!) { deactivateBdStaff(administratorId: $id) { ok error } }`,
                        id,
                        () => t.deactivated_,
                    );
                },
            });
        } else {
            items.push({
                label: t.reactivate,
                onSelect: () =>
                    void run(
                        `mutation ($id: ID!) { reactivateBdStaff(administratorId: $id) { ok error } }`,
                        id,
                        () => t.reactivated,
                    ),
            });
        }
        return items;
    };

    const columns: Column<Row>[] = [
        {
            key: 'name',
            header: t.name,
            cell: row => (
                <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-medium break-words">
                        {row.name}
                        {row.isYou && <Badge tone="teal">{t.you}</Badge>}
                    </p>
                    <p className="text-[13px] break-all text-ink-muted">
                        {row.identifierType === 'phone'
                            ? format.phone(row.identifier)
                            : isPlaceholderEmail(row.identifier)
                              ? ''
                              : row.identifier}
                    </p>
                </div>
            ),
        },
        { key: 'role', header: t.role, cell: row => roleName(row.role) },
        {
            key: 'status',
            header: t.status,
            cell: row => (
                <span className="flex flex-wrap gap-1">
                    <Badge tone={row.status === 'active' ? 'green' : 'slate'}>
                        {row.status === 'active' ? t.active : t.deactivated}
                    </Badge>
                    {row.locked && <Badge tone="red">{t.locked}</Badge>}
                </span>
            ),
        },
        {
            key: 'twoFactor',
            header: t.twoFactor,
            hideOnMobile: true,
            cell: row => (
                <Badge tone={row.twoFactor ? 'green' : 'slate'}>{row.twoFactor ? t.on : t.off}</Badge>
            ),
        },
        {
            key: 'lastLogin',
            header: t.lastLogin,
            hideOnMobile: true,
            cell: row => (row.lastLoginAt ? format.dateTime(row.lastLoginAt) : t.never),
        },
        {
            key: 'more',
            header: '',
            className: 'text-right',
            cell: row =>
                row.isYou ? null : (
                    <ActionMenu
                        size="sm"
                        trigger={<MoreLabel />}
                        label={t.actionsFor(row.name)}
                        items={actions(row)}
                    />
                ),
        },
    ];

    const resend = async (invite: Invite) => {
        try {
            const result = await adminApi<{ resendBdStaffInvite: InviteResult }>(
                `mutation ($id: ID!) { resendBdStaffInvite(id: $id) { link sent sendError error invite { id contact channel } } }`,
                { id: invite.id },
            );
            if (result.resendBdStaffInvite.error) failed(result.resendBdStaffInvite.error);
            else setInvited(result.resendBdStaffInvite);
        } catch {
            failed();
        }
        void reload();
    };

    const transfer = data?.bdOwnershipTransfer;
    return (
        <Page width="full">
            <PageHeader
                title={t.title}
                description={t.description}
                menu={
                    you?.isOwner && !transfer
                        ? [{ label: m.staff.transfer.menu, onSelect: () => setTransferring(true) }]
                        : undefined
                }
                actions={
                    <Button onClick={() => setInviting(true)}>
                        <UserPlus className="size-4" aria-hidden />
                        {t.invite}
                    </Button>
                }
            />
            {query.isError && (
                <div className="mb-4">
                    <Alert tone="error">{m.errors.generic}</Alert>
                </div>
            )}
            <Tabs
                className="mb-4"
                label={t.title}
                active={tab}
                onChange={key => setParams(key === 'staff' ? {} : { tab: key }, { replace: true })}
                items={[
                    { key: 'staff', label: t.tabs.staff, count: data?.bdStaff.length },
                    { key: 'roles', label: t.tabs.roles },
                ]}
            />
            {tab === 'roles' ? (
                <RolesTab
                    roles={data?.bdStaffRoles ?? []}
                    loading={query.isLoading}
                    onChanged={() => void reload()}
                />
            ) : (
                <div className="space-y-4">
                    {transfer && (transfer.status === 'offered' || transfer.status === 'accepted') && (
                        <TransferNotice
                            transfer={transfer}
                            youId={you?.administratorId}
                            onCancel={async () => {
                                if (!(await confirm({ title: m.staff.transfer.cancelConfirm, danger: true })))
                                    return;
                                void run(
                                    `mutation ($id: ID!) { cancelBdOwnershipTransfer(id: $id) { ok error } }`,
                                    { id: transfer.id },
                                    () => m.staff.transfer.cancelled,
                                );
                            }}
                        />
                    )}
                    <ListPage
                        rows={rows}
                        rowId={row => row.administratorId}
                        columns={columns}
                        loading={query.isLoading}
                        empty={
                            <EmptyState
                                icon={<Users className="size-6" aria-hidden />}
                                title={t.emptyTitle}
                                body={t.emptyBody}
                            />
                        }
                    />
                    <p className="text-[13px] text-ink-muted">{t.ownAccountHint}</p>
                    {data && data.bdStaffInvites.length > 0 && (
                        <Card>
                            <CardHeader title={t.pending} />
                            <CardBody>
                                <ul className="divide-y divide-line" data-testid="staff-invites">
                                    {data.bdStaffInvites.map(invite => (
                                        <li
                                            key={invite.id}
                                            className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
                                        >
                                            <div className="min-w-0">
                                                <p className="font-medium break-all">
                                                    {invite.channel === 'sms'
                                                        ? format.phone(invite.contact)
                                                        : invite.contact}{' '}
                                                    <span className="font-normal text-ink-muted">
                                                        · {roleName(invite.role)}
                                                    </span>
                                                </p>
                                                <p className="text-[13px] text-ink-muted">
                                                    {invite.expired
                                                        ? t.expired
                                                        : t.expires(format.dateTime(invite.expiresAt))}{' '}
                                                    · {t.invitedBy(invite.invitedBy)}
                                                </p>
                                            </div>
                                            <ActionMenu
                                                size="sm"
                                                trigger={<MoreLabel />}
                                                label={t.actionsFor(invite.contact)}
                                                items={[
                                                    { label: t.resend, onSelect: () => void resend(invite) },
                                                    {
                                                        label: t.cancelInvite,
                                                        tone: 'danger',
                                                        onSelect: () =>
                                                            void run(
                                                                `mutation ($id: ID!) { cancelBdStaffInvite(id: $id) }`,
                                                                { id: invite.id },
                                                                () => t.inviteCancelled,
                                                            ),
                                                    },
                                                ]}
                                            />
                                        </li>
                                    ))}
                                </ul>
                            </CardBody>
                        </Card>
                    )}
                    {data && (
                        <CollapsibleCard
                            title={t.requireAll}
                            summary={data.bdStaffAuthSettings.requireTwoFactorForAll ? t.on : t.off}
                            forceOpen={data.bdStaffAuthSettings.requireTwoFactorForAll}
                        >
                            <Switch
                                label={t.requireAllSwitch}
                                description={t.requireAllHint}
                                checked={data.bdStaffAuthSettings.requireTwoFactorForAll}
                                onChange={required =>
                                    void run(
                                        `mutation ($required: Boolean!) { setBdRequireTwoFactor(required: $required) { requireTwoFactorForAll } }`,
                                        { required },
                                        () => t.requireSaved,
                                    )
                                }
                            />
                            {!data.bdStaffAuthSettings.enforced && <Alert>{t.notEnforced}</Alert>}
                        </CollapsibleCard>
                    )}
                </div>
            )}
            <InviteDialog
                open={inviting}
                roles={assignable}
                onClose={() => setInviting(false)}
                onInvited={result => {
                    setInviting(false);
                    setInvited(result);
                    void reload();
                }}
            />
            <InviteResultDialog result={invited} onClose={() => setInvited(null)} />
            <ChangeRoleDialog
                member={changing}
                roles={assignable}
                onClose={() => setChanging(null)}
                onSave={roleId => {
                    const member = changing!;
                    setChanging(null);
                    void run(
                        `mutation ($id: ID!, $roleId: ID!) { setBdStaffRole(administratorId: $id, roleId: $roleId) { ok error } }`,
                        { id: member.administratorId, roleId },
                        () => t.roleChanged,
                    );
                }}
            />
            <TransferDialog
                open={transferring}
                staff={rows.filter(row => !row.isYou && row.status === 'active')}
                onClose={() => setTransferring(false)}
                onStarted={() => {
                    setTransferring(false);
                    toast.success(m.staff.transfer.started);
                    void reload();
                }}
            />
        </Page>
    );
}

/** The ownership transfer in progress, in words, with "Cancel" for whoever may cancel it. */
function TransferNotice(props: { transfer: Transfer; youId?: string; onCancel(): void }) {
    const { messages: m } = useI18n();
    const x = m.staff.transfer;
    const format = useFormat();
    const { transfer, youId } = props;
    const text =
        transfer.status === 'accepted'
            ? transfer.to.administratorId === youId
                ? x.acceptedYou(format.dateTime(transfer.completeAfter))
                : x.accepted(transfer.to.name, format.dateTime(transfer.completeAfter))
            : transfer.from.administratorId === youId
              ? x.offered(transfer.to.name, format.dateTime(transfer.offerExpiresAt))
              : x.offeredOther(transfer.from.name, transfer.to.name);
    return (
        <Alert tone="warning">
            <p data-testid="transfer-state">{text}</p>
            {transfer.canCancel && (
                <div className="mt-2">
                    <Button variant="secondary" size="sm" onClick={props.onCancel}>
                        {x.cancel}
                    </Button>
                </div>
            )}
        </Alert>
    );
}

function RoleSelect(props: {
    roles: StaffRole[];
    value: string;
    onChange(value: string): void;
    id?: string;
}) {
    const roleName = useRoleName();
    return (
        <Select id={props.id} value={props.value} onChange={event => props.onChange(event.target.value)}>
            {props.roles.map(role => (
                <option key={role.id} value={role.id}>
                    {roleName(role)}
                </option>
            ))}
        </Select>
    );
}

function InviteDialog(props: {
    open: boolean;
    roles: StaffRole[];
    onClose(): void;
    onInvited(result: InviteResult): void;
}) {
    const { messages: m } = useI18n();
    const t = m.staff.team;
    const [contact, setContact] = useState('');
    const [roleId, setRoleId] = useState('');
    const [error, setError] = useState<string | null>(null);
    // Order staff is what most invitations are for.
    const chosen =
        roleId || (props.roles.find(role => role.code === 'order-staff') ?? props.roles[0])?.id || '';
    const invite = useMutation({
        mutationFn: () =>
            adminApi<{ inviteBdStaff: InviteResult }>(
                `mutation ($contact: String!, $roleId: ID!) {
                    inviteBdStaff(contact: $contact, roleId: $roleId) {
                        link sent sendError error invite { id contact channel }
                    }
                }`,
                { contact: contact.trim(), roleId: chosen },
            ).then(result => result.inviteBdStaff),
        onSuccess: result => {
            if (result.error) {
                setError(t.errors[result.error] ?? m.errors.generic);
                return;
            }
            setContact('');
            setRoleId('');
            setError(null);
            props.onInvited(result);
        },
        onError: () => setError(m.errors.generic),
    });
    const submit = (event: FormEvent) => {
        event.preventDefault();
        invite.mutate();
    };
    return (
        <Dialog
            open={props.open}
            onClose={props.onClose}
            dismissible={!invite.isPending}
            title={t.inviteTitle}
        >
            <form onSubmit={submit} className="space-y-4" noValidate>
                <Field label={t.contact} hint={t.contactHint}>
                    {control => (
                        <Input
                            {...control}
                            autoCapitalize="none"
                            spellCheck={false}
                            value={contact}
                            onChange={event => setContact(event.target.value)}
                        />
                    )}
                </Field>
                <Field label={t.role}>
                    {control => (
                        <RoleSelect id={control.id} roles={props.roles} value={chosen} onChange={setRoleId} />
                    )}
                </Field>
                {(() => {
                    const role = props.roles.find(item => item.id === chosen);
                    const summary = role && m.staff.roles.summaries[role.code];
                    return summary ? <p className="text-[13px] text-ink-muted">{summary}</p> : null;
                })()}
                {error && <Alert tone="error">{error}</Alert>}
                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="secondary" onClick={props.onClose} disabled={invite.isPending}>
                        {m.common.cancel}
                    </Button>
                    <Button type="submit" loading={invite.isPending} disabled={!contact.trim() || !chosen}>
                        {t.send}
                    </Button>
                </div>
            </form>
        </Dialog>
    );
}

/** After inviting (or sending again): whether it went out, and the link, shown this once. */
function InviteResultDialog(props: { result: InviteResult | null; onClose(): void }) {
    const { messages: m } = useI18n();
    const t = m.staff.team;
    const toast = useToast();
    const result = props.result;
    const link = result?.link ?? '';
    return (
        <Dialog
            open={result !== null}
            onClose={props.onClose}
            title={t.inviteTitle}
            footer={<Button onClick={props.onClose}>{t.done}</Button>}
        >
            {result && (
                <div className="space-y-4">
                    {result.sent ? (
                        <Alert>
                            {result.invite?.channel === 'sms' ? t.inviteSentSms : t.inviteSentEmail}
                        </Alert>
                    ) : (
                        <Alert tone="warning">
                            {t.inviteNotSent}
                            {result.sendError && t.errors[result.sendError]
                                ? ` ${t.errors[result.sendError]}`
                                : ''}
                        </Alert>
                    )}
                    {link && (
                        <Field label={t.inviteLink} hint={t.inviteLinkHint}>
                            {control => (
                                <Input
                                    {...control}
                                    readOnly
                                    value={link}
                                    data-testid="invite-link"
                                    onFocus={event => event.target.select()}
                                />
                            )}
                        </Field>
                    )}
                    {link && (
                        <Button
                            variant="secondary"
                            onClick={() =>
                                void navigator.clipboard
                                    ?.writeText(link)
                                    .then(() => toast.success(t.linkCopied))
                            }
                        >
                            <Copy className="size-4" aria-hidden />
                            {t.copyLink}
                        </Button>
                    )}
                </div>
            )}
        </Dialog>
    );
}

function ChangeRoleDialog(props: {
    member: Row | null;
    roles: StaffRole[];
    onClose(): void;
    onSave(roleId: string): void;
}) {
    const { messages: m } = useI18n();
    const t = m.staff.team;
    const [roleId, setRoleId] = useState('');
    const current = props.member?.role?.id ?? '';
    const chosen =
        roleId || (props.roles.some(role => role.id === current) ? current : props.roles[0]?.id) || '';
    const close = () => {
        setRoleId('');
        props.onClose();
    };
    return (
        <Dialog
            open={props.member !== null}
            onClose={close}
            title={t.changeRoleTitle(props.member?.name ?? '')}
            footer={
                <>
                    <Button variant="secondary" onClick={close}>
                        {m.common.cancel}
                    </Button>
                    <Button
                        disabled={!chosen || chosen === current}
                        onClick={() => {
                            setRoleId('');
                            props.onSave(chosen);
                        }}
                    >
                        {m.common.save}
                    </Button>
                </>
            }
        >
            <Field
                label={t.newRole}
                hint={m.staff.roles.summaries[props.roles.find(r => r.id === chosen)?.code ?? '']}
            >
                {control => (
                    <RoleSelect id={control.id} roles={props.roles} value={chosen} onChange={setRoleId} />
                )}
            </Field>
        </Dialog>
    );
}

/** The owner offers the store to a staff member, proving it is them with the password (and a code). */
function TransferDialog(props: { open: boolean; staff: Row[]; onClose(): void; onStarted(): void }) {
    const { messages: m } = useI18n();
    const x = m.staff.transfer;
    const roleName = useRoleName();
    const [to, setTo] = useState('');
    const [password, setPassword] = useState('');
    const [code, setCode] = useState('');
    const [error, setError] = useState<string | null>(null);
    const close = () => {
        setPassword('');
        setCode('');
        setError(null);
        props.onClose();
    };
    const start = useMutation({
        mutationFn: () =>
            adminApi<{ startBdOwnershipTransfer: { error: string | null } }>(
                `mutation ($input: BdStartOwnershipTransferInput!) { startBdOwnershipTransfer(input: $input) { error } }`,
                { input: { administratorId: to, password, code: banglaToAsciiDigits(code).trim() || null } },
            ).then(result => result.startBdOwnershipTransfer),
        onSuccess: result => {
            if (result.error) {
                setError(m.staff.team.errors[result.error] ?? m.errors.generic);
                return;
            }
            setPassword('');
            setCode('');
            setError(null);
            props.onStarted();
        },
        onError: () => setError(m.errors.generic),
    });
    const submit = (event: FormEvent) => {
        event.preventDefault();
        start.mutate();
    };
    return (
        <Dialog
            open={props.open}
            onClose={close}
            dismissible={!start.isPending}
            title={x.title}
            description={x.body}
        >
            <form onSubmit={submit} className="space-y-4" noValidate>
                <Field label={x.to}>
                    {control => (
                        <Select {...control} value={to} onChange={event => setTo(event.target.value)}>
                            <option value="">{x.choose}</option>
                            {props.staff.map(member => (
                                <option key={member.administratorId} value={member.administratorId}>
                                    {member.name} · {roleName(member.role)}
                                </option>
                            ))}
                        </Select>
                    )}
                </Field>
                <Field label={x.password}>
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
                <Field label={x.code} hint={x.codeHint} optional>
                    {control => (
                        <Input
                            {...control}
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            value={code}
                            onChange={event => setCode(event.target.value)}
                        />
                    )}
                </Field>
                {error && <Alert tone="error">{error}</Alert>}
                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="secondary" onClick={close} disabled={start.isPending}>
                        {m.common.cancel}
                    </Button>
                    <Button type="submit" loading={start.isPending} disabled={!to || !password}>
                        {x.start}
                    </Button>
                </div>
            </form>
        </Dialog>
    );
}
