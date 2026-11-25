import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { placePhoneOrder } from '../support/checkout';
import { createStaff, forbidden, roleIds, staffApi, waitFor } from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * Call-staff queues and the staff report (roadmap phase 24, part B), on top of phase 04's
 * confirmation queue: picking new orders to call (with a limit per person), putting them back,
 * "My tasks", who sees whose picks, two staff racing for one order, and the numbers per staff
 * member.
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3135;
const config = createTestConfig(PORT);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const api = staffApi(PORT);

const RESULT = `
    ... on Order { id state bd { status pick { name mine at } claim { name mine } } }
    ... on BdOrderActionError { reason message details }
`;
const PICK = `mutation ($ids: [ID!]!) { pickBdOrders(orderIds: $ids) { ${RESULT} } }`;
const UNPICK = `mutation ($id: ID!) { unpickBdOrder(orderId: $id) { ${RESULT} } }`;
const TASKS = `{ bdMyTasks(take: 100) {
    pickLimit canUnpick
    picked { totalItems items { id bd { pick { name mine } } } }
    unpicked { totalItems items { id } }
} }`;
const QUEUE = '{ bdConfirmationQueue(take: 100) { totalItems items { id bd { pick { name mine } } } } }';
const CONFIRM = `mutation ($id: ID!) { confirmBdOrder(input: { orderId: $id, ignoreStockWarning: true }) { ${RESULT} } }`;
const CALL = `mutation ($id: ID!) { recordBdCallAttempt(input: { orderId: $id, outcome: "noAnswer" }) { ${RESULT} } }`;
const CLAIM = `mutation ($id: ID!) { claimBdOrder(orderId: $id) { ${RESULT} } }`;
const REPORT = `query ($from: String!, $to: String!) {
    bdStaffReport(dateFrom: $from, dateTo: $to) { administratorId name confirmed cancelled callAttempts pending removed }
}`;

const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
const orders: string[] = [];
let phone = 0;

const as = (name: string, query: string, variables: Record<string, unknown> = {}) =>
    api.call(query, variables, tokens[name]);
const pick = async (name: string, ...orderIds: string[]) =>
    (await as(name, PICK, { ids: orderIds })).data.pickBdOrders;
const tasks = async (name: string) => (await as(name, TASKS)).data.bdMyTasks;
const idsOf = (list: { items: Array<{ id: string }> }) => list.items.map(item => item.id);
const place = async () =>
    (await placePhoneOrder(shopClient, { phone: `0181${String(++phone).padStart(7, '0')}` })).id as string;

async function setQueue(callQueue: { pickLimit: number; allowUnpick: boolean }) {
    const settings = (await as('manager', '{ bdOrderSettings }')).data.bdOrderSettings;
    const saved = await api.call(
        'mutation ($input: JSON!) { updateBdOrderSettings(input: $input) { settings errors { path code } } }',
        { input: { ...settings, callQueue } },
        tokens.owner,
    );
    expect(saved.data.updateBdOrderSettings.errors).toEqual([]);
}

beforeAll(async () => {
    await server.init({ initialData: testInitialData, productsCsvPath: testProductsCsvPath });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const roles = await roleIds(adminClient);
    for (const [name, role] of [
        ['owner', 'owner'],
        ['manager', 'manager'],
        ['rahim', 'order-staff'],
        ['karim', 'order-staff'],
        ['packer', 'packer'],
    ] as const) {
        const email = `${name}@staff.example.com`;
        ids[name] = await createStaff(adminClient, { name, email, roleId: roles[role]! });
        tokens[name] = (await api.signIn(email))!;
    }
    for (let index = 0; index < 8; index++) orders.push(await place());
}, 240_000);

afterAll(async () => {
    await server.destroy();
});

describe('picking orders to call', () => {
    it('starts with a limit of 20, putting back allowed, and everything unpicked', async () => {
        const mine = await tasks('rahim');
        expect(mine).toMatchObject({ pickLimit: 20, canUnpick: true, picked: { totalItems: 0 } });
        expect(idsOf(mine.unpicked)).toEqual(orders);
        expect(forbidden(await as('packer', TASKS))).toBe(true);
        expect(forbidden(await as('packer', PICK, { ids: [orders[0]] }))).toBe(true);
    });

    it('an old save of the order settings, without the call queue, still loads and saves', async () => {
        const settings = (await as('owner', '{ bdOrderSettings }')).data.bdOrderSettings;
        expect(settings.callQueue).toEqual({ pickLimit: 20, allowUnpick: true });
        const { callQueue: _dropped, ...older } = settings;
        const saved = await as(
            'owner',
            'mutation ($input: JSON!) { updateBdOrderSettings(input: $input) { settings errors { path } } }',
            { input: older },
        );
        expect(saved.data.updateBdOrderSettings.errors).toEqual([]);
        expect(saved.data.updateBdOrderSettings.settings.callQueue).toEqual({
            pickLimit: 20,
            allowUnpick: true,
        });
        const bad = await as(
            'owner',
            'mutation ($input: JSON!) { updateBdOrderSettings(input: $input) { errors { path code } } }',
            {
                input: { ...settings, callQueue: { pickLimit: 0, allowUnpick: true } },
            },
        );
        expect(bad.data.updateBdOrderSettings.errors).toEqual([
            { path: 'callQueue.pickLimit', code: 'invalid' },
        ]);
    });

    it('holds a picked order for one staff member, up to the limit', async () => {
        await setQueue({ pickLimit: 2, allowUnpick: true });
        const [first, second, third] = await pick('rahim', orders[0]!, orders[1]!, orders[2]!);
        expect(first.bd.pick).toMatchObject({ name: 'rahim Test', mine: true });
        expect(second.bd.pick).toMatchObject({ mine: true });
        expect(third).toMatchObject({ reason: 'PICK_LIMIT' });
        // Picking one's own again changes nothing and doesn't count twice.
        expect((await pick('rahim', orders[0]!))[0].bd.pick.mine).toBe(true);

        const mine = await tasks('rahim');
        expect(mine.pickLimit).toBe(2);
        expect(idsOf(mine.picked)).toEqual([orders[0], orders[1]]);
        expect(idsOf(mine.unpicked)).toEqual(orders.slice(2));
    });

    it("hides them from other staff's lists, but not from managers", async () => {
        const karim = await tasks('karim');
        expect(karim.picked.totalItems).toBe(0);
        expect(idsOf(karim.unpicked)).toEqual(orders.slice(2));
        const karimQueue = (await as('karim', QUEUE)).data.bdConfirmationQueue;
        expect(idsOf(karimQueue)).toEqual(orders.slice(2));
        const rahimQueue = (await as('rahim', QUEUE)).data.bdConfirmationQueue;
        expect(idsOf(rahimQueue)).toEqual(orders);

        const managerQueue = (await as('manager', QUEUE)).data.bdConfirmationQueue;
        expect(idsOf(managerQueue)).toEqual(orders);
        expect(managerQueue.items[0].bd.pick).toEqual({ name: 'rahim Test', mine: false });
        expect(managerQueue.items[2].bd.pick).toBeNull();
    });

    it("someone else's picked order can't be picked, confirmed or called by other staff", async () => {
        const [taken] = await pick('karim', orders[0]!);
        expect(taken).toMatchObject({ reason: 'PICKED_BY_OTHER', details: ['rahim Test'] });
        expect((await as('karim', CONFIRM, { id: orders[0] })).data.confirmBdOrder).toMatchObject({
            reason: 'PICKED_BY_OTHER',
        });
        expect((await as('karim', CALL, { id: orders[0] })).data.recordBdCallAttempt).toMatchObject({
            reason: 'PICKED_BY_OTHER',
        });
        // In Bangla too.
        const bangla = await api.call(PICK, { ids: [orders[0]] }, tokens.karim, 'bn');
        expect(bangla.data.pickBdOrders[0].message).toContain('অন্য একজন স্টাফ');
        // Not an order to call at all.
        expect((await pick('karim', 'T_999999'))[0]).toMatchObject({ reason: 'ORDER_NOT_FOUND' });
    });

    it('two staff racing for one order: one gets it', async () => {
        await setQueue({ pickLimit: 5, allowUnpick: true });
        const target = orders[3]!;
        const [a, b] = await Promise.all([pick('rahim', target), pick('karim', target)]);
        const winners = [a[0], b[0]].filter(result => result.bd?.pick?.mine);
        const losers = [a[0], b[0]].filter(result => result.reason === 'PICKED_BY_OTHER');
        expect(winners).toHaveLength(1);
        expect(losers).toHaveLength(1);
        const holder = (await as('manager', QUEUE)).data.bdConfirmationQueue.items.find(
            (item: { id: string }) => item.id === target,
        );
        expect(['rahim Test', 'karim Test']).toContain(holder.bd.pick.name);
        // Leave it with karim for what follows.
        if (holder.bd.pick.name === 'rahim Test') {
            await as('rahim', UNPICK, { id: target });
            await pick('karim', target);
        }
    });

    it('one staff member picking twice at once cannot slip past the limit', async () => {
        // Rahim holds two; with a limit of three, one more fits.
        await setQueue({ pickLimit: 3, allowUnpick: true });
        const results = await Promise.all([
            pick('rahim', orders[4]!),
            pick('rahim', orders[5]!),
            pick('rahim', orders[6]!),
        ]);
        expect(results.filter(([result]) => result.bd?.pick?.mine)).toHaveLength(1);
        expect(results.filter(([result]) => result.reason === 'PICK_LIMIT')).toHaveLength(2);
        expect((await tasks('rahim')).picked.totalItems).toBe(3);
    });

    it('puts a picked order back, when the store allows it; a manager always can', async () => {
        const mine = idsOf((await tasks('rahim')).picked);
        const back = (await as('rahim', UNPICK, { id: mine[2] })).data.unpickBdOrder;
        expect(back.bd.pick).toBeNull();
        expect(idsOf((await tasks('karim')).unpicked)).toContain(mine[2]);
        expect((await as('rahim', UNPICK, { id: mine[2] })).data.unpickBdOrder).toMatchObject({
            reason: 'NOT_PICKED',
        });
        expect((await as('karim', UNPICK, { id: mine[0] })).data.unpickBdOrder).toMatchObject({
            reason: 'PICKED_BY_OTHER',
        });

        await setQueue({ pickLimit: 3, allowUnpick: false });
        expect((await tasks('rahim')).canUnpick).toBe(false);
        expect((await tasks('manager')).canUnpick).toBe(true);
        expect((await as('rahim', UNPICK, { id: mine[1] })).data.unpickBdOrder).toMatchObject({
            reason: 'UNPICK_OFF',
        });
        const released = (await as('manager', UNPICK, { id: mine[1] })).data.unpickBdOrder;
        expect(released.bd.pick).toBeNull();
        expect(idsOf((await tasks('rahim')).picked)).toEqual([mine[0]]);
    });

    it('a claim still works as before, and a finished order leaves the picked list', async () => {
        const mine = idsOf((await tasks('rahim')).picked)[0]!;
        const claimed = (await as('rahim', CLAIM, { id: mine })).data.claimBdOrder;
        expect(claimed.bd.claim).toMatchObject({ name: 'rahim Test', mine: true });
        expect(claimed.bd.pick).toMatchObject({ mine: true });
        // A call that got no answer: still his to call again.
        const called = (await as('rahim', CALL, { id: mine })).data.recordBdCallAttempt;
        expect(called.bd.pick).toMatchObject({ mine: true });
        expect(called.bd.claim).toBeNull();

        const confirmed = (await as('rahim', CONFIRM, { id: mine })).data.confirmBdOrder;
        expect(confirmed).toMatchObject({ state: 'Confirmed', bd: { pick: null } });
        expect((await tasks('rahim')).picked.totalItems).toBe(0);
        // The manager may confirm an order karim holds.
        const karims = idsOf((await tasks('karim')).picked)[0]!;
        expect((await as('manager', CONFIRM, { id: karims })).data.confirmBdOrder).toMatchObject({
            state: 'Confirmed',
        });
        expect((await tasks('karim')).picked.totalItems).toBe(0);
    });

    it('picks and put-backs are in the activity log', async () => {
        const read = async (action: string) =>
            (
                await as(
                    'owner',
                    'query ($action: String) { bdActivityLog(filter: { action: $action }, take: 100) { items { actorName entityType before after } } }',
                    { action },
                )
            ).data.bdActivityLog.items as Array<{
                actorName: string;
                entityType: string;
                before: unknown;
                after: unknown;
            }>;
        const picked = await waitFor(
            () => read('order.picked'),
            items => items.length >= 4,
        );
        expect(picked.map(entry => entry.actorName)).toEqual(
            expect.arrayContaining(['rahim Test', 'karim Test']),
        );
        const unpicked = await waitFor(
            () => read('order.unpicked'),
            items => items.length >= 2,
        );
        expect(unpicked).toContainEqual(
            expect.objectContaining({ actorName: 'manager Test', before: { pickedBy: 'rahim Test' } }),
        );
    });
});

describe('the staff report', () => {
    const dhakaDay = (at: Date) => new Date(at.getTime() + 6 * 3_600_000).toISOString().slice(0, 10);

    it('counts what each staff member did in the period, and what they still hold', async () => {
        // Karim: picks two, calls one (no answer), cancels another he didn't pick.
        const free = idsOf((await tasks('karim')).unpicked);
        await setQueue({ pickLimit: 5, allowUnpick: true });
        await pick('karim', free[0]!, free[1]!);
        await as('karim', CALL, { id: free[0] });
        await as(
            'karim',
            `mutation ($id: ID!) { cancelBdOrder(input: { orderId: $id, reason: "fake" }) { __typename } }`,
            { id: free[2] },
        );

        const today = dhakaDay(new Date());
        const report = (await as('manager', REPORT, { from: today, to: today })).data.bdStaffReport as Array<
            Record<string, unknown>
        >;
        const row = (name: string) => report.find(item => item.administratorId === ids[name]);
        expect(row('rahim')).toEqual({
            administratorId: ids.rahim,
            name: 'rahim Test',
            confirmed: 1,
            cancelled: 0,
            callAttempts: 1,
            pending: 0,
            removed: false,
        });
        expect(row('karim')).toMatchObject({ confirmed: 0, cancelled: 1, callAttempts: 1, pending: 2 });
        expect(row('manager')).toMatchObject({ confirmed: 1, cancelled: 0, callAttempts: 0, pending: 0 });
        expect(row('packer')).toMatchObject({ confirmed: 0, cancelled: 0, callAttempts: 0, pending: 0 });
        // Support's own account is not staff.
        expect(report.map(item => item.name)).not.toContain('Super Admin');
        expect(report).toHaveLength(5);

        // Another day: nothing done then, but what is held now is held now.
        const yesterday = dhakaDay(new Date(Date.now() - 24 * 3_600_000));
        const earlier = (await as('owner', REPORT, { from: yesterday, to: yesterday })).data
            .bdStaffReport as Array<Record<string, unknown>>;
        expect(earlier.find(item => item.administratorId === ids.karim)).toMatchObject({
            confirmed: 0,
            cancelled: 0,
            callAttempts: 0,
            pending: 2,
        });
        // A range covering both.
        const both = (await as('owner', REPORT, { from: yesterday, to: today })).data.bdStaffReport as Array<
            Record<string, unknown>
        >;
        expect(both.find(item => item.administratorId === ids.rahim)).toMatchObject({
            confirmed: 1,
            callAttempts: 1,
        });
    });

    it('is for owners and managers, and wants real dates', async () => {
        const today = dhakaDay(new Date());
        expect(forbidden(await as('rahim', REPORT, { from: today, to: today }))).toBe(true);
        expect(forbidden(await as('packer', REPORT, { from: today, to: today }))).toBe(true);
        expect((await as('owner', REPORT, { from: 'yesterday', to: today })).errors).toHaveLength(1);
        expect((await as('owner', REPORT, { from: today, to: '2020-01-01' })).errors).toHaveLength(1);
    });
});
