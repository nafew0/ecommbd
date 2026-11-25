import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronDown, Plus } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { adminApi } from '../../lib/api';
import { useConfirm } from '../../lib/confirm';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../lib/toast';
import { Field } from '../form/field';
import { ActionMenu } from '../ui/action-menu';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Input } from '../ui/input';
import { Alert, Badge, Card, CardBody, Skeleton } from '../ui/misc';

export interface StaffRole {
    id: string;
    code: string;
    name: string;
    isDefault: boolean;
    isCustom: boolean;
    permissions: string[];
    staffCount: number;
    canAssign: boolean;
}

interface PermissionGroup {
    group: string;
    ownerOnly: boolean;
    permissions: Array<{ name: string; canGrant: boolean }>;
}

/** The visible part of a row's "More" button: its accessible name also says whose it is. */
export function MoreLabel() {
    const { messages: m } = useI18n();
    return (
        <>
            {m.common.more}
            <ChevronDown className="size-4" aria-hidden />
        </>
    );
}

/** A default role is named in the admin's language; a custom one by the name the owner gave it. */
export function useRoleName() {
    const { messages: m } = useI18n();
    return (role: { code: string; name: string } | null | undefined) =>
        role ? (m.staff.roles.names[role.code] ?? role.name) : m.staff.team.noRole;
}

/**
 * The Roles tab of Settings → Staff (phase 24): the five built-in roles with what each may do in
 * plain words (they can't be changed), and the store's own roles, made from a fixed list of
 * permissions. The server refuses a role holding more than the person making it.
 */
export function RolesTab(props: { roles: StaffRole[]; loading: boolean; onChanged(): void }) {
    const { messages: m } = useI18n();
    const r = m.staff.roles;
    const toast = useToast();
    const confirm = useConfirm();
    const roleName = useRoleName();
    const [editing, setEditing] = useState<StaffRole | 'new' | null>(null);
    const remove = async (role: StaffRole) => {
        if (!(await confirm({ title: r.deleteConfirm(role.name), confirmLabel: r.delete, danger: true })))
            return;
        try {
            const result = await adminApi<{ deleteBdStaffRole: { ok: boolean; error: string | null } }>(
                `mutation ($id: ID!) { deleteBdStaffRole(id: $id) { ok error } }`,
                { id: role.id },
            );
            if (result.deleteBdStaffRole.ok) toast.success(r.deleted);
            else toast.error(m.staff.team.errors[result.deleteBdStaffRole.error ?? ''] ?? m.errors.generic);
        } catch {
            toast.error(m.errors.generic);
        }
        props.onChanged();
    };
    if (props.loading) return <Skeleton className="h-64 w-full" />;
    return (
        <div className="space-y-4">
            <ul className="space-y-3" data-testid="staff-roles">
                {props.roles.map(role => (
                    <li key={role.id}>
                        <Card>
                            <CardBody className="space-y-1">
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold">
                                        {roleName(role)}
                                        <Badge tone={role.isCustom ? 'sky' : 'slate'}>
                                            {role.isCustom ? r.custom : r.builtIn}
                                        </Badge>
                                        <span className="text-[13px] font-normal text-ink-muted">
                                            {r.staffCount(role.staffCount)}
                                        </span>
                                    </p>
                                    {role.isCustom && role.canAssign && (
                                        <ActionMenu
                                            size="sm"
                                            trigger={<MoreLabel />}
                                            label={`${m.common.more}: ${role.name}`}
                                            items={[
                                                { label: r.edit, onSelect: () => setEditing(role) },
                                                {
                                                    label: r.delete,
                                                    tone: 'danger',
                                                    onSelect: () => void remove(role),
                                                },
                                            ]}
                                        />
                                    )}
                                </div>
                                <p className="text-sm text-ink-muted">
                                    {role.isCustom
                                        ? r.permissionCount(role.permissions.length)
                                        : (r.summaries[role.code] ?? role.name)}
                                </p>
                            </CardBody>
                        </Card>
                    </li>
                ))}
            </ul>
            <Button variant="secondary" onClick={() => setEditing('new')}>
                <Plus className="size-4" aria-hidden />
                {r.add}
            </Button>
            <RoleDialog
                role={editing}
                onClose={() => setEditing(null)}
                onSaved={() => {
                    setEditing(null);
                    toast.success(r.saved);
                    props.onChanged();
                }}
            />
        </div>
    );
}

function RoleDialog(props: { role: StaffRole | 'new' | null; onClose(): void; onSaved(): void }) {
    const { messages: m } = useI18n();
    const r = m.staff.roles;
    const [name, setName] = useState('');
    const [chosen, setChosen] = useState<Set<string>>(new Set());
    const [error, setError] = useState<string | null>(null);
    const open = props.role !== null;
    const existing = props.role && props.role !== 'new' ? props.role : null;
    useEffect(() => {
        if (!open) return;
        setName(existing?.name ?? '');
        setChosen(new Set(existing?.permissions ?? []));
        setError(null);
    }, [open, existing?.id]);
    const groups = useQuery({
        queryKey: ['staff', 'assignable'],
        enabled: open,
        queryFn: () =>
            adminApi<{ bdAssignablePermissions: PermissionGroup[] }>(
                `{ bdAssignablePermissions { group ownerOnly permissions { name canGrant } } }`,
            ).then(result => result.bdAssignablePermissions),
    });
    const save = useMutation({
        mutationFn: () =>
            adminApi<{ saveBdStaffRole: { error: string | null } }>(
                `mutation ($input: BdSaveStaffRoleInput!) { saveBdStaffRole(input: $input) { error } }`,
                { input: { id: existing?.id, name: name.trim(), permissions: [...chosen] } },
            ).then(result => result.saveBdStaffRole),
        onSuccess: result => {
            if (result.error) setError(m.staff.team.errors[result.error] ?? m.errors.generic);
            else props.onSaved();
        },
        onError: () => setError(m.errors.generic),
    });
    const submit = (event: FormEvent) => {
        event.preventDefault();
        save.mutate();
    };
    const toggle = (permission: string, on: boolean) => {
        const next = new Set(chosen);
        if (on) next.add(permission);
        else next.delete(permission);
        setChosen(next);
    };
    return (
        <Dialog
            open={open}
            onClose={props.onClose}
            dismissible={!save.isPending}
            size="wide"
            title={existing ? r.editTitle : r.addTitle}
        >
            <form onSubmit={submit} className="space-y-4" noValidate>
                <Field label={r.name} hint={r.nameHint}>
                    {control => (
                        <Input
                            {...control}
                            value={name}
                            maxLength={60}
                            className="max-w-sm"
                            onChange={event => setName(event.target.value)}
                        />
                    )}
                </Field>
                <div>
                    <p className="font-medium">{r.can}</p>
                    <p className="text-[13px] text-ink-muted">{r.cantGrant}</p>
                </div>
                {!groups.data && <Skeleton className="h-40 w-full" />}
                <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
                    {(groups.data ?? []).map(group => (
                        <fieldset key={group.group} className="min-w-0 space-y-1">
                            <legend className="text-sm font-semibold">
                                {r.groups[group.group] ?? group.group}
                                {group.ownerOnly && (
                                    <span className="ml-2 font-normal text-ink-muted">{r.ownerOnlyHint}</span>
                                )}
                            </legend>
                            {group.permissions.map(permission => {
                                // The admin doesn't open without it: always in the role, never a choice.
                                const always = permission.name === 'ReadSettings';
                                return (
                                    <label
                                        key={permission.name}
                                        className="flex min-h-9 cursor-pointer items-start gap-3 py-1 text-sm has-disabled:cursor-not-allowed has-disabled:text-ink-faint"
                                    >
                                        <input
                                            type="checkbox"
                                            className="mt-0.5 size-5 shrink-0 accent-accent"
                                            checked={always || chosen.has(permission.name)}
                                            disabled={always || !permission.canGrant}
                                            onChange={event => toggle(permission.name, event.target.checked)}
                                        />
                                        <span className="min-w-0 break-words">
                                            {r.permissions[permission.name] ?? permission.name}
                                        </span>
                                    </label>
                                );
                            })}
                        </fieldset>
                    ))}
                </div>
                {error && <Alert tone="error">{error}</Alert>}
                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="secondary" onClick={props.onClose} disabled={save.isPending}>
                        {m.common.cancel}
                    </Button>
                    <Button type="submit" loading={save.isPending} disabled={!name.trim()}>
                        {r.save}
                    </Button>
                </div>
            </form>
        </Dialog>
    );
}
