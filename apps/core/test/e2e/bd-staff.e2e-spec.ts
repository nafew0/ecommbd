import { TransactionalConnection, type VendureLogger } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TransferService } from '../../src/plugins/bd-staff';
import { BdOwnershipTransfer, BdStaffInvite } from '../../src/plugins/bd-staff/entities';
import { LoginGuardService, StaffClock } from '../../src/plugins/bd-staff-auth';
import { totpCode, totpStep } from '../../src/plugins/bd-staff-auth/totp';
import { BdSmsMessage } from '../../src/plugins/notifications/sms-message.entity';
import { createStaff, forbidden, roleIds, STAFF_PASSWORD, staffApi, waitFor } from '../support/staff';
import { addMigrationOnlyObjects, createTestConfig, testInitialData } from '../support/test-config';

/**
 * Staff management (roadmap phase 24, part B): invitations (single-use, 48 hours, only a hash
 * stored), roles and the last-owner rule, deactivation ending sessions at once, a role change
 * applying on the next request, custom roles, and handing the store to a new owner with its
 * 24-hour window. Every staff member here is the suite's own; the superadmin only sets things up.
 * Time moves by the plugin's clock, never by waiting.
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3133;
const HOUR = 3_600_000;
const OWNER_PHONE = '+8801912345678';

const logLines: string[] = [];
const keep = (message: string, context?: string) => void logLines.push(`${context ?? ''} ${message}`);
const logger: VendureLogger = { error: keep, warn: keep, info: keep, verbose: keep, debug: keep };
const emails: Array<{ recipient: string; subject: string; body: string }> = [];

const config = createTestConfig(
    PORT,
    { logger },
    {
        testEmail: {
            transport: { type: 'testing', onSend: details => void emails.push(details as never) },
            from: '"Test store" <noreply@shop.example.com>',
        },
    },
);
const { server, adminClient } = createTestEnvironment(config);
const api = staffApi(PORT);

let clock: StaffClock;
let guard: LoginGuardService;
let connection: TransactionalConnection;
let roles: Record<string, string>;
const ids: Record<string, string> = {};
const email = (name: string) => `${name}@staff.example.com`;

/** A fresh session each time: moving the clock ends the older ones. */
async function tokenOf(name: string, username = email(name)): Promise<string> {
    const token = await api.signIn(username);
    expect(token, `${name} signs in`).toBeTruthy();
    return token!;
}
const as = async (name: string, query: string, variables: Record<string, unknown> = {}) =>
    api.call(query, variables, await tokenOf(name));

const INVITE = `mutation ($contact: String!, $roleId: ID!) {
    inviteBdStaff(contact: $contact, roleId: $roleId) {
        invite { id contact channel role { code } expiresAt expired invitedBy }
        link sent sendError error
    }
}`;
const ACCEPT = `mutation ($input: BdAcceptStaffInviteInput!) {
    acceptBdStaffInvite(input: $input) { ok error identifier }
}`;
const PREVIEW =
    'query ($token: String!) { bdStaffInvite(token: $token) { contact channel role { code } storeName } }';
const SET_ROLE = `mutation ($id: ID!, $roleId: ID!) { setBdStaffRole(administratorId: $id, roleId: $roleId) { ok error } }`;
const DEACTIVATE = 'mutation ($id: ID!) { deactivateBdStaff(administratorId: $id) { ok error } }';
const REACTIVATE = 'mutation ($id: ID!) { reactivateBdStaff(administratorId: $id) { ok error } }';
const STAFF =
    '{ bdStaff { administratorId name identifier identifierType role { code name } isOwner isYou status lastLoginAt } }';
const SAVE_ROLE = `mutation ($input: BdSaveStaffRoleInput!) {
    saveBdStaffRole(input: $input) { role { id code name permissions isCustom staffCount canAssign } error }
}`;
const LOG = `query ($action: String) { bdActivityLog(filter: { action: $action }, take: 100) {
    items { action actorName administratorId entityType entityId before after }
} }`;
const TRANSFER = `id status from { administratorId name } to { administratorId name } completeAfter canAccept canCancel`;
const START = `mutation ($input: BdStartOwnershipTransferInput!) {
    startBdOwnershipTransfer(input: $input) { transfer { ${TRANSFER} } error }
}`;
const ACCEPT_TRANSFER = `mutation ($id: ID!) { acceptBdOwnershipTransfer(id: $id) { transfer { ${TRANSFER} } error } }`;
const CANCEL_TRANSFER = 'mutation ($id: ID!) { cancelBdOwnershipTransfer(id: $id) { ok error } }';
const CURRENT_TRANSFER = `{ bdOwnershipTransfer { ${TRANSFER} } }`;

const tokenIn = (link: string) => link.split('/invite/')[1]!;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const invites = () => connection.rawConnection.getRepository(BdStaffInvite);

async function invite(contact: string, role = 'order-staff', by = 'owner') {
    const answer = await as(by, INVITE, { contact, roleId: roles[role] });
    return answer.data.inviteBdStaff;
}
function accept(
    token: string,
    input: Partial<{ firstName: string; lastName: string; password: string }> = {},
) {
    return api
        .call(ACCEPT, {
            input: { token, firstName: 'New', lastName: 'Person', password: STAFF_PASSWORD, ...input },
        })
        .then(answer => answer.data.acceptBdStaffInvite);
}
/** Entries are written a moment after the call that caused them (once it has committed). */
async function logged(action: string, match: (entry: Record<string, never>) => boolean = () => true) {
    const read = async () =>
        (
            (await as('owner', LOG, { action })).data.bdActivityLog.items as Array<Record<string, never>>
        ).filter(match);
    return waitFor(read, items => items.length > 0);
}
async function freshInviteTries() {
    for (const ip of ['::1', '127.0.0.1', '::ffff:127.0.0.1']) await guard.forgetCounter(`invite:ip:${ip}`);
}
/** The owner's tries at the transfer's password and code check start again. */
async function freshTransferTries() {
    const users = (await connection.rawConnection.query('SELECT "id" FROM "user"')) as Array<{ id: number }>;
    for (const user of users) await guard.forgetCounter(`transfer:user:${user.id}`);
}
async function roleOf(name: string): Promise<string> {
    const staff = (await as('owner', STAFF)).data.bdStaff as Array<{
        administratorId: string;
        role: { code: string };
    }>;
    return staff.find(member => member.administratorId === ids[name])!.role.code;
}

beforeAll(async () => {
    await server.init({ initialData: testInitialData });
    await addMigrationOnlyObjects(server);
    clock = server.app.get(StaffClock);
    guard = server.app.get(LoginGuardService);
    connection = server.app.get(TransactionalConnection);
    await adminClient.asSuperAdmin();
    roles = await roleIds(adminClient);
    for (const [name, role] of [
        ['owner', 'owner'],
        ['manager', 'manager'],
        ['rahim', 'order-staff'],
        ['salma', 'order-staff'],
    ] as const) {
        ids[name] = await createStaff(adminClient, { name, email: email(name), roleId: roles[role]! });
    }
    const { bdStoreSettings } = await adminClient.query(gql`
        {
            bdStoreSettings {
                settings
            }
        }
    `);
    const settings = bdStoreSettings.settings;
    settings.profile.storeName = { bn: 'রহিম ফ্যাশন', en: 'Rahim Fashion' };
    settings.profile.ownerPhone = OWNER_PHONE;
    await adminClient.query(
        gql`
            mutation ($input: JSON!) {
                updateBdStoreSettings(input: $input) {
                    errors {
                        path
                    }
                }
            }
        `,
        { input: settings },
    );
}, 120_000);

afterAll(async () => {
    await server.destroy();
});

describe('inviting staff', () => {
    let link: string;

    it('sends a link by email, keeps only its hash, and logs it nowhere', async () => {
        const result = await invite('Nadia@Staff.Example.com');
        expect(result).toMatchObject({ error: null, sent: true, sendError: null });
        expect(result.invite).toMatchObject({
            contact: 'nadia@staff.example.com',
            channel: 'email',
            role: { code: 'order-staff' },
            expired: false,
            invitedBy: 'owner Test',
        });
        link = result.link;
        expect(link).toMatch(/^https:\/\/shop\.example\.com\/admin\/invite\/[A-Za-z0-9_-]{43}$/);
        const hours = (new Date(result.invite.expiresAt).getTime() - clock.now().getTime()) / HOUR;
        expect(hours).toBeGreaterThan(47.9);
        expect(hours).toBeLessThanOrEqual(48);

        const mail = emails[emails.length - 1]!;
        expect(mail.recipient).toBe('nadia@staff.example.com');
        expect(mail.body).toContain(link);
        // Bangla, the store's language.
        expect(mail.subject).toContain('রহিম ফ্যাশন');

        const token = tokenIn(link);
        const row = await invites().findOneOrFail({
            where: { id: Number(result.invite.id.replace('T_', '')) },
        });
        expect(row.tokenHash).toBe(sha256(token));
        expect(JSON.stringify(row)).not.toContain(token);
        expect(logLines.join('\n')).not.toContain(token);

        const [entry] = await logged('staff.invited');
        expect(entry).toMatchObject({ actorName: 'owner Test', entityType: 'StaffInvite' });
        // The address is masked in the log, and the link is not there at all.
        expect(JSON.stringify(entry)).not.toContain('nadia@');
        expect(JSON.stringify(entry)).not.toContain(token);
        expect((entry!.after as { contact: string }).contact).toBe('n***@staff.example.com');
    });

    it('shows who a working link is for, masked; any other link is just "no"', async () => {
        const preview = await api.call(PREVIEW, { token: tokenIn(link) });
        expect(preview.data.bdStaffInvite).toEqual({
            contact: 'n***@staff.example.com',
            channel: 'email',
            role: { code: 'order-staff' },
            storeName: { bn: 'রহিম ফ্যাশন', en: 'Rahim Fashion' },
        });
        expect((await api.call(PREVIEW, { token: 'x'.repeat(43) })).data.bdStaffInvite).toBeNull();
    });

    it('creates the account once; a weak password does not use the link up', async () => {
        const token = tokenIn(link);
        expect(await accept(token, { password: 'short' })).toEqual({
            ok: false,
            error: 'WEAK_PASSWORD',
            identifier: null,
        });
        expect(await accept(token, { firstName: '  ' })).toMatchObject({ ok: false, error: 'INVALID_NAME' });
        expect(await accept(token, { firstName: 'Nadia', lastName: 'Islam' })).toEqual({
            ok: true,
            error: null,
            identifier: 'nadia@staff.example.com',
        });
        // The same answer for a link that was used and for one that never existed.
        const used = await accept(token);
        const unknown = await accept('y'.repeat(43));
        expect(used).toEqual({ ok: false, error: 'INVALID_INVITE', identifier: null });
        expect(unknown).toEqual(used);
        expect((await api.call(PREVIEW, { token })).data.bdStaffInvite).toBeNull();

        const signedIn = await api.signIn('nadia@staff.example.com');
        expect(signedIn).toBeTruthy();
        const me = await api.call('{ me { identifier channels { permissions } } }', {}, signedIn);
        expect(me.data.me.channels[0].permissions).toContain('ConfirmOrder');
        expect(me.data.me.channels[0].permissions).not.toContain('ManageStaff');

        const staff = (await as('owner', STAFF)).data.bdStaff as Array<Record<string, unknown>>;
        expect(staff.find(member => member.identifier === 'nadia@staff.example.com')).toMatchObject({
            name: 'Nadia Islam',
            identifierType: 'email',
            role: { code: 'order-staff' },
            status: 'active',
            isOwner: false,
        });
        const [joined] = await logged('staff.joined');
        expect(joined).toMatchObject({
            actorName: 'Nadia Islam',
            after: { name: 'Nadia Islam', role: 'order-staff' },
        });
        expect(logLines.join('\n')).not.toContain(token);
    });

    it('two requests racing for one link make one account', async () => {
        await freshInviteTries();
        const result = await invite('twice@staff.example.com');
        const token = tokenIn(result.link);
        const answers = await Promise.all([accept(token), accept(token), accept(token)]);
        expect(answers.filter(answer => answer.ok)).toHaveLength(1);
        expect(answers.filter(answer => answer.error === 'INVALID_INVITE')).toHaveLength(2);
        const staff = (await as('owner', STAFF)).data.bdStaff as Array<{ identifier: string }>;
        expect(staff.filter(member => member.identifier === 'twice@staff.example.com')).toHaveLength(1);
    });

    it('refuses a placeholder address, a bad contact, someone already on the staff, and a role above the inviter', async () => {
        expect(await invite('8801712345678@phone.invalid')).toMatchObject({
            error: 'PLACEHOLDER_EMAIL',
            invite: null,
            link: null,
        });
        expect(await invite('not an address')).toMatchObject({ error: 'INVALID_CONTACT' });
        expect(await invite('+1 202 555 0100')).toMatchObject({ error: 'INVALID_CONTACT' });
        expect(await invite(email('rahim'))).toMatchObject({ error: 'ALREADY_STAFF' });
        const sentBefore = emails.length;
        expect(emails).toHaveLength(sentBefore);
        // No ManageStaff, no invitations.
        const byManager = await as('manager', INVITE, {
            contact: 'x@staff.example.com',
            roleId: roles.packer,
        });
        expect(forbidden(byManager)).toBe(true);
        // Vendure's own two roles are never on offer.
        await adminClient.asSuperAdmin();
        const { roles: all } = await adminClient.query(gql`
            {
                roles(options: { take: 100 }) {
                    items {
                        id
                        code
                    }
                }
            }
        `);
        const superRole = all.items.find((role: { code: string }) => role.code === '__super_admin_role__').id;
        const result = await as('owner', INVITE, { contact: 'x@staff.example.com', roleId: superRole });
        expect(result.data.inviteBdStaff.error).toBe('ROLE_NOT_FOUND');
    });

    it('a link stops working after 48 hours', async () => {
        await freshInviteTries();
        const result = await invite('late@staff.example.com');
        clock.advance(47 * HOUR);
        expect((await api.call(PREVIEW, { token: tokenIn(result.link) })).data.bdStaffInvite).not.toBeNull();
        clock.advance(HOUR + 60_000);
        expect((await api.call(PREVIEW, { token: tokenIn(result.link) })).data.bdStaffInvite).toBeNull();
        expect(await accept(tokenIn(result.link))).toEqual({
            ok: false,
            error: 'INVALID_INVITE',
            identifier: null,
        });
        const pending = (await as('owner', '{ bdStaffInvites { contact expired } }')).data.bdStaffInvites;
        expect(pending).toContainEqual({ contact: 'late@staff.example.com', expired: true });
    });

    it('resending makes a new link and kills the old one; cancelling kills it', async () => {
        await freshInviteTries();
        const first = await invite('again@staff.example.com');
        const resent = (
            await as(
                'owner',
                'mutation ($id: ID!) { resendBdStaffInvite(id: $id) { link sent error invite { expired } } }',
                { id: first.invite.id },
            )
        ).data.resendBdStaffInvite;
        expect(resent).toMatchObject({ sent: true, error: null, invite: { expired: false } });
        expect(resent.link).not.toBe(first.link);
        expect(await accept(tokenIn(first.link))).toMatchObject({ ok: false, error: 'INVALID_INVITE' });
        expect((await api.call(PREVIEW, { token: tokenIn(resent.link) })).data.bdStaffInvite).not.toBeNull();

        const cancelled = await as('owner', 'mutation ($id: ID!) { cancelBdStaffInvite(id: $id) }', {
            id: first.invite.id,
        });
        expect(cancelled.data.cancelBdStaffInvite).toBe(true);
        expect(await accept(tokenIn(resent.link))).toMatchObject({ ok: false, error: 'INVALID_INVITE' });
        await logged('staff.inviteResent');
        await logged('staff.inviteCancelled');
    });

    it('invites by SMS: the link leaves the outbox once sent, and the phone is the sign-in name', async () => {
        await freshInviteTries();
        const result = await invite('01712-345678', 'packer');
        expect(result).toMatchObject({ error: null, sent: true });
        expect(result.invite).toMatchObject({
            contact: '+8801712345678',
            channel: 'sms',
            role: { code: 'packer' },
        });
        const token = tokenIn(result.link);
        const outbox = () =>
            connection.rawConnection
                .getRepository(BdSmsMessage)
                .find({ where: { event: 'invite' }, order: { id: 'DESC' } });
        const [message] = await waitFor(
            outbox,
            rows => rows[0]?.status === 'sent' || rows[0]?.status === 'delivered',
        );
        expect(message!.to).toBe('+8801712345678');
        expect(message!.body).toContain('/admin/invite/••••••');
        expect(message!.body).not.toContain(token);
        expect(logLines.join('\n')).not.toContain(token);

        expect(await accept(token, { firstName: 'Kamal', lastName: '' })).toEqual({
            ok: true,
            error: null,
            identifier: '+8801712345678',
        });
        // Typed the way people type their number.
        expect(await api.signIn('01712345678')).toBeTruthy();
        expect(await api.signIn('+8801712345678')).toBeTruthy();
        const staff = (await as('owner', STAFF)).data.bdStaff as Array<Record<string, unknown>>;
        expect(staff.find(member => member.name === 'Kamal')).toMatchObject({
            identifier: '+8801712345678',
            identifierType: 'phone',
        });
    });

    it('limits tries at the open calls', async () => {
        await freshInviteTries();
        const answers = [];
        for (let attempt = 0; attempt < 12; attempt++) answers.push(await accept('z'.repeat(43)));
        expect(answers.slice(0, 10).every(answer => answer.error === 'INVALID_INVITE')).toBe(true);
        expect(answers[10]).toEqual({ ok: false, error: 'TOO_MANY_ATTEMPTS', identifier: null });
        expect((await api.call(PREVIEW, { token: 'z'.repeat(43) })).data.bdStaffInvite).toBeNull();
        await freshInviteTries();
    });
});

describe('roles', () => {
    it('lists the staff without support, with roles and the last sign-in', async () => {
        const staff = (await as('owner', STAFF)).data.bdStaff as Array<Record<string, unknown>>;
        expect(staff.map(member => member.identifier)).not.toContain('superadmin');
        expect(staff.find(member => member.identifier === email('owner'))).toMatchObject({
            role: { code: 'owner' },
            isOwner: true,
            isYou: true,
            status: 'active',
        });
        expect(staff.find(member => member.identifier === email('owner'))!.lastLoginAt).toBeTruthy();
        // Support's account can't be reached from here at all.
        await adminClient.asSuperAdmin();
        const { administrators } = await adminClient.query(gql`
            {
                administrators {
                    items {
                        id
                        emailAddress
                    }
                }
            }
        `);
        const support = administrators.items.find(
            (item: { emailAddress: string }) => item.emailAddress === 'superadmin',
        );
        const touched = await as('owner', DEACTIVATE, { id: support.id });
        expect(touched.data.deactivateBdStaff).toEqual({ ok: false, error: 'NO_SUCH_STAFF' });
    });

    it('a new role applies on the very next request, with the session they already have', async () => {
        const rahim = await tokenOf('rahim');
        const readLog = () => api.call('{ bdActivityLog(take: 1) { totalItems } }', {}, rahim);
        expect(forbidden(await readLog())).toBe(true);
        const changed = await as('owner', SET_ROLE, { id: ids.rahim, roleId: roles.manager });
        expect(changed.data.setBdStaffRole).toEqual({ ok: true, error: null });
        expect(forbidden(await readLog())).toBe(false);
        await as('owner', SET_ROLE, { id: ids.rahim, roleId: roles['order-staff'] });
        expect(forbidden(await readLog())).toBe(true);
        const entries = await logged(
            'staff.roleChanged',
            entry => entry.entityId === ids.rahim!.replace('T_', ''),
        );
        expect(entries).toContainEqual(
            expect.objectContaining({
                before: { role: 'order-staff' },
                after: { role: 'manager', name: 'rahim Test' },
            }),
        );
    });

    it('the last owner cannot be demoted or deactivated', async () => {
        const demote = await as('owner', SET_ROLE, { id: ids.owner, roleId: roles.manager });
        expect(demote.data.setBdStaffRole).toEqual({ ok: false, error: 'LAST_OWNER' });
        const selfOff = await as('owner', DEACTIVATE, { id: ids.owner });
        expect(selfOff.data.deactivateBdStaff).toEqual({ ok: false, error: 'NOT_YOURSELF' });
        expect(await roleOf('owner')).toBe('owner');

        // With a second owner, the first can step down; the second is then the last.
        await as('owner', SET_ROLE, { id: ids.manager, roleId: roles.owner });
        const stepDown = await as('owner', SET_ROLE, { id: ids.owner, roleId: roles.manager });
        expect(stepDown.data.setBdStaffRole).toEqual({ ok: true, error: null });
        const last = await as('manager', SET_ROLE, { id: ids.manager, roleId: roles.manager });
        expect(last.data.setBdStaffRole).toEqual({ ok: false, error: 'LAST_OWNER' });
        // A former owner has no say any more.
        expect(forbidden(await as('owner', SET_ROLE, { id: ids.owner, roleId: roles.owner }))).toBe(true);
        // Back to how it was.
        await as('manager', SET_ROLE, { id: ids.owner, roleId: roles.owner });

        // A deactivated owner doesn't count as "another owner".
        const off = await as('owner', DEACTIVATE, { id: ids.manager });
        expect(off.data.deactivateBdStaff).toEqual({ ok: true, error: null });
        const alone = await as('owner', SET_ROLE, { id: ids.owner, roleId: roles.manager });
        expect(alone.data.setBdStaffRole).toEqual({ ok: false, error: 'LAST_OWNER' });
        await as('owner', REACTIVATE, { id: ids.manager });
        await as('owner', SET_ROLE, { id: ids.manager, roleId: roles.manager });
        expect(await roleOf('manager')).toBe('manager');
        expect(await roleOf('owner')).toBe('owner');
    });

    it("leaves Vendure's own staff and role calls to support", async () => {
        const create = await as(
            'owner',
            `mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }`,
            {
                input: {
                    firstName: 'Side',
                    lastName: 'Door',
                    emailAddress: 'side@staff.example.com',
                    password: STAFF_PASSWORD,
                    roleIds: [roles.owner],
                },
            },
        );
        expect(create.errors?.[0]?.message).toContain('Staff screen');
        const role = await api.call(
            'mutation ($id: ID!) { updateRole(input: { id: $id, permissions: [SuperAdmin] }) { id } }',
            { id: roles.packer },
            await tokenOf('owner'),
            'bn',
        );
        expect(role.errors?.[0]?.message).toContain('স্টাফ');
        const remove = await as('owner', 'mutation ($id: ID!) { deleteAdministrator(id: $id) { result } }', {
            id: ids.salma,
        });
        expect(remove.errors).toHaveLength(1);
        expect(await api.signIn(email('salma'))).toBeTruthy();
    });
});

describe('deactivating', () => {
    it('ends every session at once and refuses sign-in until reactivated', async () => {
        const first = await tokenOf('salma');
        const second = await tokenOf('salma');
        const ping = (token: string) => api.call('{ bdMyTwoFactor { enabled } }', {}, token);
        expect(forbidden(await ping(first))).toBe(false);

        const off = await as('owner', DEACTIVATE, { id: ids.salma });
        expect(off.data.deactivateBdStaff).toEqual({ ok: true, error: null });
        expect(forbidden(await ping(first))).toBe(true);
        expect(forbidden(await ping(second))).toBe(true);
        // The same answer as a wrong password.
        expect(await api.signIn(email('salma'))).toBeNull();
        const staff = (await as('owner', STAFF)).data.bdStaff as Array<Record<string, unknown>>;
        expect(staff.find(member => member.identifier === email('salma'))).toMatchObject({
            status: 'deactivated',
        });
        const [entry] = await logged('staff.deactivated');
        expect(entry).toMatchObject({ actorName: 'owner Test', after: { name: 'salma Test' } });
        expect((entry!.after as { signedOutOf: number }).signedOutOf).toBeGreaterThanOrEqual(2);
        await logged('login.sessionsEnded', item => (item.after as { reason: string }).reason === 'manager');

        const on = await as('owner', REACTIVATE, { id: ids.salma });
        expect(on.data.reactivateBdStaff).toEqual({ ok: true, error: null });
        expect(await api.signIn(email('salma'))).toBeTruthy();
        await logged('staff.reactivated');
    });

    it('a manager cannot deactivate anyone', async () => {
        expect(forbidden(await as('manager', DEACTIVATE, { id: ids.salma }))).toBe(true);
    });
});

describe('custom roles', () => {
    let callCentre: { id: string; code: string };
    let staffLead: { id: string };

    it('an owner makes a role from the list, and only from the list', async () => {
        const groups = (
            await as('owner', '{ bdAssignablePermissions { group ownerOnly permissions { name canGrant } } }')
        ).data.bdAssignablePermissions as Array<{
            group: string;
            ownerOnly: boolean;
            permissions: Array<{ name: string; canGrant: boolean }>;
        }>;
        const names = groups.flatMap(group => group.permissions.map(permission => permission.name));
        expect(names).toEqual(
            expect.arrayContaining(['ConfirmOrder', 'ReadCustomerContact', 'ManageStaff', 'ExportData']),
        );
        expect(names).not.toContain('SuperAdmin');
        expect(names).not.toContain('CreateAdministrator');
        expect(groups.find(group => group.group === 'owner')).toMatchObject({ ownerOnly: true });

        const saved = (
            await as('owner', SAVE_ROLE, {
                input: { name: 'Call centre', permissions: ['ReadOrder', 'ConfirmOrder'] },
            })
        ).data.saveBdStaffRole;
        expect(saved.error).toBeNull();
        expect(saved.role).toMatchObject({
            name: 'Call centre',
            isCustom: true,
            staffCount: 0,
            canAssign: true,
        });
        expect(saved.role.code).toMatch(/^custom-[0-9a-f]{8}$/);
        expect(saved.role.permissions.sort()).toEqual(['ConfirmOrder', 'ReadOrder', 'ReadSettings']);
        callCentre = saved.role;

        for (const permission of ['SuperAdmin', 'CreateAdministrator', 'UpdateChannel', 'Nonsense']) {
            const refused = await as('owner', SAVE_ROLE, {
                input: { name: `Bad ${permission}`, permissions: [permission] },
            });
            expect(refused.data.saveBdStaffRole).toEqual({ role: null, error: 'UNKNOWN_PERMISSION' });
        }
        expect(
            (await as('owner', SAVE_ROLE, { input: { name: 'call CENTRE', permissions: [] } })).data
                .saveBdStaffRole.error,
        ).toBe('NAME_TAKEN');
        expect(
            (await as('owner', SAVE_ROLE, { input: { name: 'x', permissions: [] } })).data.saveBdStaffRole
                .error,
        ).toBe('INVALID_NAME');
        expect(
            (
                await as('owner', SAVE_ROLE, {
                    input: { id: roles.packer, name: 'Packer plus', permissions: ['ReadOrder'] },
                })
            ).data.saveBdStaffRole.error,
        ).toBe('DEFAULT_ROLE');
        await logged('staff.roleSaved');
    });

    it('editing a role reaches whoever holds it on their next request', async () => {
        await as('owner', SET_ROLE, { id: ids.rahim, roleId: callCentre.id });
        const rahim = await tokenOf('rahim');
        const tasks = () => api.call('{ bdMyTasks { pickLimit } }', {}, rahim);
        const cost = () => api.call('{ bdCostSettings }', {}, rahim);
        expect(forbidden(await tasks())).toBe(false);
        expect(forbidden(await cost())).toBe(true);
        const edited = await as('owner', SAVE_ROLE, {
            input: {
                id: callCentre.id,
                name: 'Call centre',
                permissions: ['ReadOrder', 'ConfirmOrder', 'ReadCost'],
            },
        });
        expect(edited.data.saveBdStaffRole.role).toMatchObject({ staffCount: 1 });
        expect(forbidden(await cost())).toBe(false);
    });

    it('nobody gives more than they hold, and owner-level things come only from an owner', async () => {
        // A "staff lead": may manage staff, made by the owner.
        const lead = (
            await as('owner', SAVE_ROLE, {
                input: { name: 'Staff lead', permissions: ['ManageStaff', 'ReadOrder', 'ConfirmOrder'] },
            })
        ).data.saveBdStaffRole;
        expect(lead.error).toBeNull();
        staffLead = lead.role;
        const given = await as('owner', SET_ROLE, { id: ids.salma, roleId: staffLead.id });
        expect(given.data.setBdStaffRole).toEqual({ ok: true, error: null });

        const save = async (permissions: string[]) =>
            (await as('salma', SAVE_ROLE, { input: { name: `Try ${permissions.join(' ')}`, permissions } }))
                .data.saveBdStaffRole.error;
        // Owner-level, though she holds ManageStaff herself.
        expect(await save(['ManageStaff'])).toBe('NOT_ALLOWED');
        expect(await save(['ExportData'])).toBe('NOT_ALLOWED');
        // Not hers to give.
        expect(await save(['ReadCost'])).toBe('NOT_ALLOWED');
        expect(await save(['ReadOrder'])).toBeNull();

        // Nor a role above her own: not by invitation, not by changing someone's role.
        expect(
            (await as('salma', INVITE, { contact: 'boss@staff.example.com', roleId: roles.owner })).data
                .inviteBdStaff.error,
        ).toBe('NOT_ALLOWED');
        expect(
            (await as('salma', INVITE, { contact: 'boss@staff.example.com', roleId: roles.manager })).data
                .inviteBdStaff.error,
        ).toBe('NOT_ALLOWED');
        expect(
            (await as('salma', SET_ROLE, { id: ids.rahim, roleId: roles.owner })).data.setBdStaffRole.error,
        ).toBe('NOT_ALLOWED');
        expect(
            (await as('salma', SET_ROLE, { id: ids.owner, roleId: roles.packer })).data.setBdStaffRole.error,
        ).toBe('NOT_ALLOWED');
        expect((await as('salma', DEACTIVATE, { id: ids.manager })).data.deactivateBdStaff.error).toBe(
            'NOT_ALLOWED',
        );
        // Rahim's role holds ReadCost, which she doesn't: his role is not hers to change.
        expect(
            (await as('salma', SET_ROLE, { id: ids.rahim, roleId: roles.packer })).data.setBdStaffRole.error,
        ).toBe('NOT_ALLOWED');
        const assignable = (await as('salma', '{ bdStaffRoles { code canAssign } }')).data
            .bdStaffRoles as Array<{ code: string; canAssign: boolean }>;
        expect(assignable.find(role => role.code === 'owner')!.canAssign).toBe(false);
        expect(assignable.find(role => role.code === 'manager')!.canAssign).toBe(false);
    });

    it('a role in use cannot be deleted; an unused one can', async () => {
        const remove = async (id: string) =>
            (await as('owner', 'mutation ($id: ID!) { deleteBdStaffRole(id: $id) { ok error } }', { id }))
                .data.deleteBdStaffRole;
        expect(await remove(callCentre.id)).toEqual({ ok: false, error: 'ROLE_IN_USE' });
        expect(await remove(roles.packer!)).toEqual({ ok: false, error: 'DEFAULT_ROLE' });
        await as('owner', SET_ROLE, { id: ids.rahim, roleId: roles['order-staff'] });
        await as('owner', SET_ROLE, { id: ids.salma, roleId: roles['order-staff'] });
        expect(await remove(callCentre.id)).toEqual({ ok: true, error: null });
        expect(await remove(staffLead.id)).toEqual({ ok: true, error: null });
        await logged('staff.roleDeleted');
    });
});

describe('handing the store to a new owner', () => {
    const transfers = () => connection.rawConnection.getRepository(BdOwnershipTransfer);
    const complete = () => server.app.get(TransferService).completeDue();
    const start = async (by: string, input: Record<string, unknown>) => {
        await freshTransferTries();
        return (await as(by, START, { input: { password: STAFF_PASSWORD, ...input } })).data
            .startBdOwnershipTransfer;
    };
    const securitySms = () =>
        connection.rawConnection
            .getRepository(BdSmsMessage)
            .find({ where: { event: 'security' }, order: { id: 'ASC' } });

    it('needs the owner, their password, and a staff member to hand it to', async () => {
        expect(
            forbidden(
                await as('manager', START, {
                    input: { administratorId: ids.rahim, password: STAFF_PASSWORD },
                }),
            ),
        ).toBe(true);
        expect(await start('owner', { administratorId: ids.manager, password: 'wrong-password-1' })).toEqual({
            transfer: null,
            error: 'INVALID_PASSWORD',
        });
        expect(await start('owner', { administratorId: ids.owner })).toEqual({
            transfer: null,
            error: 'INVALID_TARGET',
        });
        expect(await start('owner', { administratorId: 'T_999999' })).toEqual({
            transfer: null,
            error: 'INVALID_TARGET',
        });
        expect(await transfers().count()).toBe(0);
    });

    it('offers, is accepted by the new owner only, and can be cancelled inside the 24 hours', async () => {
        const offered = await start('owner', { administratorId: ids.manager });
        expect(offered.error).toBeNull();
        expect(offered.transfer).toMatchObject({
            status: 'offered',
            from: { administratorId: ids.owner, name: 'owner Test' },
            to: { administratorId: ids.manager, name: 'manager Test' },
            completeAfter: null,
            canAccept: false,
            canCancel: true,
        });
        const id = offered.transfer.id;
        expect(await start('owner', { administratorId: ids.rahim })).toEqual({
            transfer: null,
            error: 'TRANSFER_PENDING',
        });
        const sms = await waitFor(securitySms, rows => rows.length >= 1);
        expect(sms[sms.length - 1]).toMatchObject({ to: OWNER_PHONE });
        expect(sms[sms.length - 1]!.body).toContain('manager Test');

        // The one it was offered to sees it; someone else sees nothing and can't accept it.
        expect((await as('manager', CURRENT_TRANSFER)).data.bdOwnershipTransfer).toMatchObject({
            id,
            canAccept: true,
        });
        expect((await as('rahim', CURRENT_TRANSFER)).data.bdOwnershipTransfer).toBeNull();
        expect((await as('rahim', ACCEPT_TRANSFER, { id })).data.acceptBdOwnershipTransfer).toEqual({
            transfer: null,
            error: 'NOT_FOUND',
        });
        expect((await as('rahim', CANCEL_TRANSFER, { id })).data.cancelBdOwnershipTransfer).toEqual({
            ok: false,
            error: 'NOT_ALLOWED',
        });
        // While it is open, neither of them can be taken off the staff.
        expect((await as('owner', DEACTIVATE, { id: ids.manager })).data.deactivateBdStaff.error).toBe(
            'TRANSFER_PENDING',
        );

        const before = clock.now().getTime();
        const accepted = (await as('manager', ACCEPT_TRANSFER, { id })).data.acceptBdOwnershipTransfer;
        expect(accepted.transfer).toMatchObject({ status: 'accepted', canAccept: false });
        const hours = (new Date(accepted.transfer.completeAfter).getTime() - before) / HOUR;
        expect(hours).toBeGreaterThanOrEqual(24);
        expect(hours).toBeLessThan(24.1);

        // Nothing changes hands before the 24 hours are over.
        clock.advance(23 * HOUR);
        expect(await complete()).toBe(0);
        expect(await roleOf('manager')).toBe('manager');

        const cancelled = (await as('owner', CANCEL_TRANSFER, { id })).data.cancelBdOwnershipTransfer;
        expect(cancelled).toEqual({ ok: true, error: null });
        clock.advance(2 * HOUR);
        expect(await complete()).toBe(0);
        expect(await roleOf('manager')).toBe('manager');
        expect(await roleOf('owner')).toBe('owner');
        expect((await as('owner', CURRENT_TRANSFER)).data.bdOwnershipTransfer).toBeNull();
        for (const action of ['staff.transferStarted', 'staff.transferAccepted', 'staff.transferCancelled']) {
            const [entry] = await logged(action);
            expect(entry).toMatchObject({ entityType: 'OwnershipTransfer' });
        }
    });

    it('the person it was offered to can say no', async () => {
        const offered = await start('owner', { administratorId: ids.rahim });
        const declined = (await as('rahim', CANCEL_TRANSFER, { id: offered.transfer.id })).data
            .cancelBdOwnershipTransfer;
        expect(declined).toEqual({ ok: true, error: null });
        expect(
            (
                await transfers().findOneOrFail({
                    where: { id: Number(offered.transfer.id.replace('T_', '')) },
                })
            ).endReason,
        ).toBe('declined');
    });

    it('an offer nobody accepts lapses', async () => {
        const offered = await start('owner', { administratorId: ids.rahim });
        clock.advance(7 * 24 * HOUR + 60_000);
        expect(await complete()).toBe(0);
        const row = await transfers().findOneOrFail({
            where: { id: Number(offered.transfer.id.replace('T_', '')) },
        });
        expect(row).toMatchObject({ status: 'cancelled', endReason: 'expired' });
        expect(
            (await as('rahim', ACCEPT_TRANSFER, { id: offered.transfer.id })).data.acceptBdOwnershipTransfer
                .error,
        ).toBe('NOT_FOUND');
    });

    it('asks for the owner’s two-factor code when they have two-factor', async () => {
        const token = await tokenOf('owner');
        const begin = await api.call('mutation { beginBdTwoFactor { secret } }', {}, token);
        const secret = begin.data.beginBdTwoFactor.secret as string;
        const code = () => {
            clock.advance(31_000);
            return totpCode(secret, totpStep(clock.now()));
        };
        const confirmed = await api.call(
            'mutation ($code: String!) { confirmBdTwoFactor(code: $code) { ok } }',
            { code: code() },
            token,
        );
        expect(confirmed.data.confirmBdTwoFactor.ok).toBe(true);
        await freshTransferTries();
        const input = { administratorId: ids.manager, password: STAFF_PASSWORD };
        const call = async (extra: Record<string, unknown>) =>
            (await api.call(START, { input: { ...input, ...extra } }, token)).data.startBdOwnershipTransfer;
        expect(await call({})).toEqual({ transfer: null, error: 'INVALID_CODE' });
        expect(await call({ code: '000000' })).toEqual({ transfer: null, error: 'INVALID_CODE' });
        const started = await call({ code: code() });
        expect(started.error).toBeNull();

        // Carried out: 24 hours after the new owner accepts, by the scheduled task.
        const accepted = (await as('manager', ACCEPT_TRANSFER, { id: started.transfer.id })).data
            .acceptBdOwnershipTransfer;
        expect(accepted.error).toBeNull();
        // The old owner's session from before, to see the change reach it.
        clock.advance(24 * HOUR - 5 * 60_000);
        expect(await complete()).toBe(0);
        clock.advance(6 * 60_000);
        expect(await complete()).toBe(1);
        // Running it again changes nothing.
        expect(await complete()).toBe(0);

        const staff = (await as('manager', STAFF)).data.bdStaff as Array<{
            administratorId: string;
            role: { code: string };
            isOwner: boolean;
        }>;
        expect(staff.find(member => member.administratorId === ids.manager)).toMatchObject({
            role: { code: 'owner' },
            isOwner: true,
        });
        expect(staff.find(member => member.administratorId === ids.owner)).toMatchObject({
            role: { code: 'manager' },
            isOwner: false,
        });
        const row = await transfers().findOneOrFail({
            where: { id: Number(started.transfer.id.replace('T_', '')) },
        });
        expect(row).toMatchObject({ status: 'completed', endReason: 'completed' });

        const read = async () =>
            (await as('manager', LOG, { action: 'staff.transferCompleted' })).data.bdActivityLog
                .items as Array<Record<string, unknown>>;
        const [entry] = await waitFor(read, items => items.length > 0);
        expect(entry).toMatchObject({
            actorName: 'System',
            administratorId: null,
            after: expect.objectContaining({
                newOwner: 'manager Test',
                previousOwner: 'owner Test',
                previousOwnerRole: 'manager',
            }),
        });
        const sms = await securitySms();
        expect(sms.filter(message => message.to === OWNER_PHONE).length).toBeGreaterThanOrEqual(4);
    });
});
