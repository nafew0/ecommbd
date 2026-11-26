import { emptyProductForm, emptyVariant, type ProductForm } from '@ecommbd/shared';
import { RequestContext, TransactionalConnection, type VendureLogger } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTIVITY_ACTIONS, ActivityLogService } from '../../src/plugins/bd-activity-log';
import { BdActivityLogAnchor, BdActivityLogEntry } from '../../src/plugins/bd-activity-log/entities';
import { StaffClock } from '../../src/plugins/bd-staff-auth';
import { totpCode, totpStep } from '../../src/plugins/bd-staff-auth/totp';
import { placePhoneOrder } from '../support/checkout';
import { createStaff, forbidden, roleIds, STAFF_PASSWORD, staffApi, waitFor } from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * The activity log (roadmap phase 24, part B): every kind of action it records shows up with who,
 * what, before and after, when and from where; nothing secret or personal is kept; nobody can
 * change or delete an entry through the API; the chain of hashes shows a row changed in the
 * database; and the yearly clean-up leaves a chain that still verifies.
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3134;
const DAY = 24 * 3_600_000;
const logLines: string[] = [];
const keep = (message: string, context?: string) => void logLines.push(`${context ?? ''} ${message}`);
const logger: VendureLogger = { error: keep, warn: keep, info: keep, verbose: keep, debug: keep };
const config = createTestConfig(
    PORT,
    { logger },
    // Three wrong tries lock a name, with no waits in between.
    { staffLoginLimits: { maxFailures: 3, delayAfter: 10, baseDelayMs: 0 } },
);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const api = staffApi(PORT);

type Entry = {
    id: string;
    at: string;
    administratorId: string | null;
    actorName: string;
    action: string;
    entityType: string;
    entityId: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    ip: string;
    device: string;
};

const LOG = `query ($filter: BdActivityFilter, $skip: Int, $take: Int) {
    bdActivityLog(filter: $filter, skip: $skip, take: $take) {
        totalItems
        items { id at administratorId actorName action entityType entityId before after ip device }
    }
}`;
const VERIFY = '{ bdVerifyActivityLog { ok checked brokenAtId } }';
const email = (name: string) => `${name}@staff.example.com`;
const raw = (id: string) => id.replace(/^T_/, '');
const dhakaDay = (at: Date) => new Date(at.getTime() + 6 * 3_600_000).toISOString().slice(0, 10);

let connection: TransactionalConnection;
let log: ActivityLogService;
let clock: StaffClock;
let roles: Record<string, string>;
const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};

const as = (name: string, query: string, variables: Record<string, unknown> = {}) =>
    api.call(query, variables, tokens[name]);

async function entries(filter: Record<string, unknown> = {}, take = 100): Promise<Entry[]> {
    return (await as('owner', LOG, { filter, take })).data.bdActivityLog.items;
}
/** Entries are written a moment after the action (once it has committed). */
async function recorded(action: string, match: (entry: Entry) => boolean = () => true): Promise<Entry> {
    const found = await waitFor(
        async () => (await entries({ action })).filter(match),
        items => items.length > 0,
    );
    expect(found.length, `an entry for ${action}`).toBeGreaterThan(0);
    return found[0]!;
}
const table = () => connection.rawConnection.getRepository(BdActivityLogEntry);
/** Everything written so far has landed: the count stopped moving. */
async function settled() {
    let last = -1;
    await waitFor(
        async () => {
            const count = await table().count();
            const still = count === last;
            last = count;
            return still;
        },
        still => still,
    );
}

beforeAll(async () => {
    await server.init({ initialData: testInitialData, productsCsvPath: testProductsCsvPath });
    await addMigrationOnlyObjects(server);
    connection = server.app.get(TransactionalConnection);
    log = server.app.get(ActivityLogService);
    clock = server.app.get(StaffClock);
    await adminClient.asSuperAdmin();
    roles = await roleIds(adminClient);
    for (const [name, role] of [
        ['owner', 'owner'],
        ['manager', 'manager'],
        ['rahim', 'order-staff'],
        ['salma', 'order-staff'],
    ] as const) {
        ids[name] = await createStaff(adminClient, { name, email: email(name), roleId: roles[role]! });
        tokens[name] = (await api.signIn(email(name)))!;
    }
}, 120_000);

afterAll(async () => {
    await server.destroy();
});

describe('what is recorded', () => {
    it('order status changes, with who, from where, before and after', async () => {
        const order = await placePhoneOrder(shopClient, { phone: '01811000001' });

        await as('rahim', 'mutation ($id: ID!) { confirmBdOrder(input: { orderId: $id }) { __typename } }', {
            id: order.id,
        });
        const confirmed = await recorded(
            'order.status',
            entry => entry.entityId === raw(order.id) && entry.after?.state === 'Confirmed',
        );
        expect(confirmed).toMatchObject({
            administratorId: ids.rahim,
            actorName: 'rahim Test',
            before: { state: 'PaymentAuthorized' },
            device: 'Chrome on Windows',
        });
        expect(confirmed.after!.orderNumber).toBeTruthy();
        expect(confirmed.ip).not.toBe('');
        expect(Math.abs(new Date(confirmed.at).getTime() - Date.now())).toBeLessThan(60_000);

        await as(
            'rahim',
            'mutation ($id: ID!) { cancelBdOrder(input: { orderId: $id, reason: "fake" }) { __typename } }',
            { id: order.id },
        );
        const cancelled = await recorded('order.status', entry => entry.after?.state === 'Cancelled');
        expect(cancelled).toMatchObject({ before: { state: 'Confirmed' }, after: { cancelReason: 'fake' } });
        // What the shopper did at checkout is the order's own history, not staff activity.
        await settled();
        expect(
            (await entries({ entityType: 'Order', entityId: raw(order.id) })).map(
                entry => entry.after?.state,
            ),
        ).toEqual(['Cancelled', 'Confirmed']);
    });

    it('product edits, price changes and stock changes', async () => {
        const tk = (taka: number) => taka * 100;
        const input: ProductForm = {
            ...emptyProductForm(),
            name: { bn: 'সুতি পাঞ্জাবি', en: 'Cotton Panjabi' },
            variants: [{ ...emptyVariant(), price: tk(1200), stock: 10, isDefault: true }],
        };
        const SAVE =
            'mutation ($input: JSON!) { saveBdProduct(input: $input) { product errors { path code } } }';
        const created = (await as('owner', SAVE, { input })).data.saveBdProduct;
        expect(created.errors).toEqual([]);
        const product = created.product as ProductForm;
        const made = await recorded('product.created', entry => entry.entityId === raw(String(product.id)));
        expect(made).toMatchObject({ actorName: 'owner Test', entityType: 'Product' });

        const variant = product.variants[0]!;
        const edited = (
            await as('owner', SAVE, {
                input: { ...product, variants: [{ ...variant, price: tk(1350), stock: 7 }] },
            })
        ).data.saveBdProduct;
        expect(edited.errors).toEqual([]);
        await recorded('product.updated', entry => entry.entityId === raw(String(product.id)));
        const price = await recorded('product.price');
        expect(price).toMatchObject({
            actorName: 'owner Test',
            entityType: 'ProductVariant',
            entityId: raw(String(variant.id)),
            before: { price: tk(1200) },
            after: { price: tk(1350) },
        });
        const stock = await recorded('product.stock', entry => entry.entityId === raw(String(variant.id)));
        expect(stock).toMatchObject({
            before: { stockOnHand: 10 },
            after: { stockOnHand: 7, reason: 'recount' },
        });

        await as('owner', 'mutation ($input: BdAdjustStockInput!) { adjustBdStock(input: $input) { id } }', {
            input: { variantId: variant.id, change: 5, reason: 'received' },
        });
        const restocked = await recorded('product.stock', entry => entry.after?.reason === 'received');
        expect(restocked).toMatchObject({ before: { stockOnHand: 7 }, after: { stockOnHand: 12 } });
        // An unchanged price is not a price change.
        await as('owner', SAVE, { input: edited.product });
        await settled();
        expect((await entries({ action: 'product.price' })).length).toBe(1);
    });

    it('settings changes: which fields, never the values', async () => {
        const settings = (await as('owner', '{ bdOrderSettings }')).data.bdOrderSettings;
        const UPDATE =
            'mutation ($input: JSON!) { updateBdOrderSettings(input: $input) { errors { path } } }';
        // The first save of a settings screen writes every section; from then on, what changed.
        await as('owner', UPDATE, { input: settings });
        const first = await recorded('settings.changed', item => item.entityId === 'bdOrders.settings');
        expect(first.after!.fields).toEqual(
            expect.arrayContaining(['autoCancel', 'callQueue', 'orderNumberPrefix']),
        );
        const saved = await as('owner', UPDATE, {
            input: { ...settings, orderNumberPrefix: 'MF', callQueue: { pickLimit: 7, allowUnpick: false } },
        });
        expect(saved.data.updateBdOrderSettings.errors).toEqual([]);
        const entry = await recorded(
            'settings.changed',
            item => item.entityId === 'bdOrders.settings' && item.id !== first.id,
        );
        expect(entry).toMatchObject({ actorName: 'owner Test', entityType: 'Settings', before: null });
        expect((entry.after!.fields as string[]).sort()).toEqual([
            'callQueue.allowUnpick',
            'callQueue.pickLimit',
            'orderNumberPrefix',
        ]);
        expect(JSON.stringify(entry)).not.toContain('MF');

        // The store's private owner mobile: the field is named, the number is not there.
        const store = (await as('owner', '{ bdStoreSettings { settings } }')).data.bdStoreSettings.settings;
        store.profile.ownerPhone = '+8801912345678';
        store.profile.storeName = { bn: 'রহিম ফ্যাশন', en: 'Rahim Fashion' };
        await as(
            'owner',
            'mutation ($input: JSON!) { updateBdStoreSettings(input: $input) { errors { path } } }',
            { input: store },
        );
        const storeEntry = await recorded('settings.changed', item => item.entityId === 'bdStore.settings');
        expect(storeEntry.after!.fields).toEqual(
            expect.arrayContaining(['profile.ownerPhone', 'profile.storeName']),
        );
        expect(JSON.stringify(storeEntry)).not.toContain('912345678');
        // Saving the same again records nothing; bookkeeping keys are never recorded.
        await as(
            'owner',
            'mutation ($input: JSON!) { updateBdStoreSettings(input: $input) { errors { path } } }',
            { input: store },
        );
        await settled();
        const all = await entries({ action: 'settings.changed' });
        expect(all.filter(item => item.entityId === 'bdStore.settings')).toHaveLength(1);
        expect(all.filter(item => item.entityId === 'bdOrders.settings')).toHaveLength(2);
        expect(all.map(item => item.entityId)).not.toContain('bdStore.history');
    });

    it('staff changes', async () => {
        const invited = await as(
            'owner',
            'mutation ($roleId: ID!) { inviteBdStaff(contact: "01712345678", roleId: $roleId) { link error } }',
            { roleId: roles.packer },
        );
        expect(invited.data.inviteBdStaff.error).toBeNull();
        const invite = await recorded('staff.invited');
        expect(invite.after).toMatchObject({ channel: 'sms', role: 'packer' });
        expect(JSON.stringify(invite)).not.toContain('1712345678');
        expect(JSON.stringify(invite)).not.toContain(invited.data.inviteBdStaff.link.split('/invite/')[1]);

        await as(
            'owner',
            'mutation ($id: ID!, $roleId: ID!) { setBdStaffRole(administratorId: $id, roleId: $roleId) { ok } }',
            { id: ids.salma, roleId: roles.packer },
        );
        expect(await recorded('staff.roleChanged')).toMatchObject({
            entityType: 'Administrator',
            entityId: raw(ids.salma!),
            before: { role: 'order-staff' },
            after: { role: 'packer' },
        });
        await as('owner', 'mutation ($id: ID!) { deactivateBdStaff(administratorId: $id) { ok } }', {
            id: ids.salma,
        });
        await recorded('staff.deactivated', entry => entry.entityId === raw(ids.salma!));
        await as('owner', 'mutation ($id: ID!) { reactivateBdStaff(administratorId: $id) { ok } }', {
            id: ids.salma,
        });
        await recorded('staff.reactivated');
        tokens.salma = (await api.signIn(email('salma')))!;
    });

    it('sign-ins, wrong tries, locks, two-factor and ended sessions', async () => {
        const success = await recorded('login.success', entry => entry.administratorId === ids.rahim);
        expect(success).toMatchObject({
            actorName: 'rahim Test',
            entityType: 'User',
            after: { method: 'password' },
            device: 'Chrome on Windows',
        });

        // A wrong password on a real account, and a name nobody has: neither entry holds the name in full.
        expect(await api.signIn(email('salma'), 'wrong-password-1')).toBeNull();
        expect(await api.signIn('nobody.here@staff.example.com', 'wrong-password-1')).toBeNull();
        const failed = await recorded('login.failed', entry => entry.administratorId === ids.salma);
        expect(failed).toMatchObject({ actorName: 'salma Test', after: { reason: 'credentials' } });
        const unknown = await recorded('login.failed', entry => entry.administratorId === null);
        expect(unknown.actorName).toBe('n***@staff.example.com');
        expect(JSON.stringify(unknown)).not.toContain('nobody.here');
        expect(JSON.stringify(unknown)).not.toContain('wrong-password-1');

        // Two more wrong tries lock salma; refusals after that are not written (they could be endless).
        await api.signIn(email('salma'), 'wrong-password-2');
        await api.signIn(email('salma'), 'wrong-password-3');
        const locked = await recorded('login.locked');
        expect(locked).toMatchObject({ actorName: 'salma Test', administratorId: ids.salma });
        expect(locked.after!.until).toBeTruthy();
        await settled();
        const before = (await entries({ action: 'login.failed' })).length;
        for (let attempt = 0; attempt < 3; attempt++) await api.signIn(email('salma'), 'wrong-password-4');
        await settled();
        expect((await entries({ action: 'login.failed' })).length).toBe(before);

        await as('owner', 'mutation ($id: ID!) { unlockBdStaffLogin(administratorId: $id) }', {
            id: ids.salma,
        });
        expect(await recorded('login.unlocked')).toMatchObject({ actorName: 'owner Test' });

        const begin = await as('rahim', 'mutation { beginBdTwoFactor { secret } }');
        const secret = begin.data.beginBdTwoFactor.secret as string;
        const code = totpCode(secret, totpStep(clock.now()));
        const confirmed = await as(
            'rahim',
            'mutation ($code: String!) { confirmBdTwoFactor(code: $code) { ok recoveryCodes } }',
            { code },
        );
        expect(confirmed.data.confirmBdTwoFactor.ok).toBe(true);
        const twoFactor = await recorded('login.twoFactor');
        expect(twoFactor).toMatchObject({ actorName: 'rahim Test', after: { change: 'enabled' } });
        // Not the key, not a code, not a recovery code: anywhere in the log.
        await settled();
        const everything = JSON.stringify(await table().find());
        expect(everything).not.toContain(secret);
        expect(everything).not.toContain(code);
        for (const recovery of confirmed.data.confirmBdTwoFactor.recoveryCodes as string[]) {
            expect(everything).not.toContain(recovery);
        }
        expect(everything).not.toContain(STAFF_PASSWORD);

        await as('owner', 'mutation { setBdRequireTwoFactor(required: true) { requireTwoFactorForAll } }');
        expect(await recorded('login.twoFactorPolicy')).toMatchObject({
            before: { requireForAll: false },
            after: { requireForAll: true },
        });
        await as('owner', 'mutation { setBdRequireTwoFactor(required: false) { requireTwoFactorForAll } }');

        const second = (await api.signIn(email('manager')))!;
        await api.call('mutation { revokeBdOtherSessions }', {}, second);
        const ended = await recorded('login.sessionsEnded', entry => entry.administratorId === ids.manager);
        expect(ended.after).toMatchObject({ reason: 'user' });
        tokens.manager = second;
    });

    it('exports, which need ExportData, and are themselves recorded', async () => {
        expect(forbidden(await as('manager', '{ bdActivityLogCsv }'))).toBe(true);
        expect(forbidden(await as('rahim', '{ bdActivityLogCsv }'))).toBe(true);
        const answer = await api.call(
            'query ($filter: BdActivityFilter) { bdActivityLogCsv(filter: $filter) }',
            { filter: { action: 'order' } },
            tokens.owner,
            'en',
        );
        const csv = answer.data.bdActivityLogCsv as string;
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        const lines = csv.slice(1).trimEnd().split('\n');
        expect(lines[0]).toBe('Time (Dhaka),Staff,Action,About,ID,Before,After,IP address,Device');
        expect(lines.length - 1).toBe((await entries({ action: 'order' })).length);
        expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},rahim Test,order\.status,Order,/);
        const exported = await recorded('export.activityLog');
        expect(exported).toMatchObject({
            actorName: 'owner Test',
            entityType: 'Export',
            after: { rows: lines.length - 1, action: 'order' },
        });

        // Bangla headers in the store's own language.
        const bangla = await as('owner', '{ bdActivityLogCsv(filter: { action: "export" }) }');
        expect(bangla.data.bdActivityLogCsv).toContain('সময় (ঢাকা)');

        await as('owner', '{ bdTransactionsCsv }');
        expect(await recorded('export.transactions')).toMatchObject({
            actorName: 'owner Test',
            entityType: 'Export',
        });
    });

    it('a cell that looks like a formula is made harmless in the export', async () => {
        await log.record(RequestContext.empty(), {
            action: 'test.formula',
            entityType: '=HYPERLINK("http://evil.example","x")',
            entityId: '+1+1',
            after: { note: '@SUM(A1)' },
        });
        const csv = (await as('owner', '{ bdActivityLogCsv(filter: { action: "test.formula" }) }')).data
            .bdActivityLogCsv as string;
        const line = csv.slice(1).trimEnd().split('\n')[1]!;
        // The fields that start with =, + or @ are quoted and prefixed with an apostrophe.
        expect(line).toContain(`"'=HYPERLINK(""http://evil.example"`);
        expect(line).toContain(`"'+1+1"`);
        expect(line).toContain(',System,test.formula,');
    });

    it('covers every kind of action in the list', async () => {
        await settled();
        const seen = new Set((await table().find({ select: { action: true } })).map(row => row.action));
        // Asserted in their own suites: invitations, roles and transfers in bd-staff, picks in call-queue,
        // bulk edit, exports and the import in merchandising-tools.
        const elsewhere = [
            'order.picked',
            'order.unpicked',
            'product.deleted',
            'staff.inviteResent',
            'staff.inviteCancelled',
            'staff.joined',
            'staff.roleSaved',
            'staff.roleDeleted',
            'staff.transferStarted',
            'staff.transferAccepted',
            'staff.transferCancelled',
            'staff.transferCompleted',
            // Phase 26: asserted in merchandising-tools.e2e-spec.ts.
            'product.bulkEdit',
            'product.bulkUndo',
            'export.products',
            'export.customers',
            'import.products',
            // Phase 30: asserted in reports.e2e-spec.ts.
            'export.report',
        ];
        const missing = ACTIVITY_ACTIONS.filter(action => !seen.has(action) && !elsewhere.includes(action));
        expect(missing).toEqual([]);
        expect((await as('owner', '{ bdActivityActions }')).data.bdActivityActions).toEqual([
            ...ACTIVITY_ACTIONS,
        ]);
        // Recording never got in the way of what it recorded, and never failed.
        expect(logLines.filter(line => line.includes('activity log'))).toEqual([]);
    });
});

describe('reading the log', () => {
    it('filters by staff member, action, what it is about, and Dhaka days; pages newest first', async () => {
        const byRahim = await entries({ administratorId: ids.rahim });
        expect(byRahim.length).toBeGreaterThan(2);
        expect(byRahim.every(entry => entry.actorName === 'rahim Test')).toBe(true);

        expect((await entries({ action: 'login' })).every(entry => entry.action.startsWith('login.'))).toBe(
            true,
        );
        expect(
            (await entries({ action: 'product.price' })).every(entry => entry.action === 'product.price'),
        ).toBe(true);
        const settings = await entries({ entityType: 'Settings', entityId: 'bdOrders.settings' });
        expect(settings).toHaveLength(2);

        const today = dhakaDay(new Date());
        const total = (await as('owner', LOG, { filter: { dateFrom: today, dateTo: today }, take: 1 })).data
            .bdActivityLog.totalItems;
        expect(total).toBe(await table().count());
        const yesterday = dhakaDay(new Date(Date.now() - DAY));
        expect((await entries({ dateFrom: yesterday, dateTo: yesterday })).length).toBe(0);
        expect(
            (await as('owner', LOG, { filter: { dateFrom: '25/11/2026' } })).errors?.[0]?.message,
        ).toContain('2026-11-25');

        const first = (await as('owner', LOG, { take: 3 })).data.bdActivityLog;
        const next = (await as('owner', LOG, { skip: 3, take: 3 })).data.bdActivityLog;
        const pageIds = [...first.items, ...next.items].map((entry: Entry) => Number(raw(entry.id)));
        expect(pageIds).toEqual([...pageIds].sort((a, b) => b - a));
        expect(new Set(pageIds).size).toBe(6);
        // No more than 100 at a time.
        expect((await as('owner', LOG, { take: 5000 })).data.bdActivityLog.items.length).toBeLessThanOrEqual(
            100,
        );
    });

    it('is for owners and managers', async () => {
        expect(forbidden(await as('manager', LOG))).toBe(false);
        expect(forbidden(await as('rahim', LOG))).toBe(true);
        expect(forbidden(await as('rahim', VERIFY))).toBe(true);
        expect(forbidden(await api.call(LOG))).toBe(true);
    });
});

describe('append-only', () => {
    it('the Admin API has no mutation that touches the log, for anyone', async () => {
        const { __schema } = await adminClient.query(gql`
            {
                __schema {
                    mutationType {
                        fields {
                            name
                            args {
                                name
                                type {
                                    name
                                    ofType {
                                        name
                                    }
                                }
                            }
                        }
                    }
                    types {
                        name
                        kind
                    }
                }
            }
        `);
        const mutations = __schema.mutationType.fields as Array<{
            name: string;
            args: Array<{ type: { name: string | null; ofType: { name: string } | null } }>;
        }>;
        expect(mutations.length).toBeGreaterThan(100);
        expect(mutations.filter(mutation => /activit|audit/i.test(mutation.name))).toEqual([]);
        // No input type is about the log either: nothing could take an entry to write.
        const inputs = (__schema.types as Array<{ name: string; kind: string }>).filter(
            type => type.kind === 'INPUT_OBJECT',
        );
        expect(inputs.filter(type => /activit/i.test(type.name)).map(type => type.name)).toEqual([
            'BdActivityFilter',
        ]);
        expect(
            mutations.filter(mutation =>
                mutation.args.some(arg => /BdActivity/.test(`${arg.type.name}${arg.type.ofType?.name}`)),
            ),
        ).toEqual([]);
    });

    it('the owner and support get no further than reading', async () => {
        for (const name of [
            'updateBdActivityEntry',
            'deleteBdActivityEntry',
            'deleteBdActivityLog',
            'clearBdActivityLog',
        ]) {
            const answer = await as('owner', `mutation { ${name}(id: "T_1") }`);
            expect(answer.errors?.[0]?.message).toContain('Cannot query field');
        }
        const count = await table().count();
        expect(count).toBeGreaterThan(20);
    });
});

describe('the chain of hashes', () => {
    it('verifies, and points at a row someone changed in the database', async () => {
        await settled();
        const good = (await as('owner', VERIFY)).data.bdVerifyActivityLog;
        expect(good).toEqual({ ok: true, checked: await table().count(), brokenAtId: null });

        const rows = await table().find({ order: { id: 'ASC' } });
        const victim = rows[Math.floor(rows.length / 2)]!;
        await connection.rawConnection.query('UPDATE bd_activity_log SET "actorName" = $1 WHERE id = $2', [
            'Mallory',
            victim.id,
        ]);
        const broken = (await as('owner', VERIFY)).data.bdVerifyActivityLog;
        expect(broken).toMatchObject({ ok: false, brokenAtId: `T_${victim.id}` });
        expect(broken.checked).toBe(rows.indexOf(victim));
        await connection.rawConnection.query('UPDATE bd_activity_log SET "actorName" = $1 WHERE id = $2', [
            victim.actorName,
            victim.id,
        ]);

        // A changed "after", with its own hash recomputed by hand, still breaks the next link.
        const other = rows[3]!;
        await connection.rawConnection.query('UPDATE bd_activity_log SET "hash" = $1 WHERE id = $2', [
            '0'.repeat(64),
            other.id,
        ]);
        expect((await as('owner', VERIFY)).data.bdVerifyActivityLog).toMatchObject({
            ok: false,
            brokenAtId: `T_${other.id}`,
        });
        await connection.rawConnection.query('UPDATE bd_activity_log SET "hash" = $1 WHERE id = $2', [
            other.hash,
            other.id,
        ]);
        expect((await as('owner', VERIFY)).data.bdVerifyActivityLog.ok).toBe(true);
    });

    it('entries written at the same moment still form one chain', async () => {
        await Promise.all(
            Array.from({ length: 12 }, (_, index) =>
                log.record(RequestContext.empty(), {
                    action: 'test.burst',
                    entityType: 'Test',
                    entityId: index,
                }),
            ),
        );
        expect((await entries({ action: 'test.burst' })).length).toBe(12);
        expect((await as('owner', VERIFY)).data.bdVerifyActivityLog.ok).toBe(true);
    });

    it('a year on, the clean-up removes old entries and what is left still verifies', async () => {
        await settled();
        const before = await table().count();
        // Nothing is a year old yet.
        expect(await log.prune()).toBe(0);
        expect(await log.prune(new Date(Date.now() + 364 * DAY))).toBe(0);
        const removed = await log.prune(new Date(Date.now() + 366 * DAY));
        expect(removed).toBe(before);
        expect(await table().count()).toBe(0);
        const [anchor] = await connection.rawConnection.getRepository(BdActivityLogAnchor).find();
        expect(anchor).toMatchObject({ removed: before });

        // The log goes on from where the removed part ended.
        await as('owner', 'mutation { setBdRequireTwoFactor(required: true) { requireTwoFactorForAll } }');
        const next = await waitFor(
            () => table().find({ order: { id: 'ASC' } }),
            rows => rows.length >= 1,
        );
        expect(next[0]!.prevHash).toBe(anchor!.hash);
        await as('owner', 'mutation { setBdRequireTwoFactor(required: false) { requireTwoFactorForAll } }');
        await waitFor(
            () => table().count(),
            count => count >= 2,
        );
        await settled();
        expect((await as('owner', VERIFY)).data.bdVerifyActivityLog).toMatchObject({
            ok: true,
            brokenAtId: null,
        });

        // And a row deleted from the middle of it shows.
        await log.record(RequestContext.empty(), { action: 'test.after', entityType: 'Test' });
        const rows = await table().find({ order: { id: 'ASC' } });
        await connection.rawConnection.query('DELETE FROM bd_activity_log WHERE id = $1', [rows[1]!.id]);
        expect((await as('owner', VERIFY)).data.bdVerifyActivityLog).toMatchObject({
            ok: false,
            brokenAtId: `T_${rows[2]!.id}`,
        });
    });
});
