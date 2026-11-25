import { defaultOrderSettings, defaultPrintSettings, vatIncluded } from '@ecommbd/shared';
import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CachePurgeService } from '../../src/plugins/cache-purge/cache-purge.service';
import { placePhoneOrder } from '../support/checkout';
import { tinyPng } from '../support/images';
import { createStaff, type DefaultRole, forbidden, roleIds, staffApi, waitFor } from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

registerInitializer('postgres', new PostgresInitializer());

/**
 * Store controls (roadmap phase 27): maintenance mode with its staff preview link and "hide from
 * search engines" (who may see and change them, the activity log, the hard purge a save sends),
 * VAT and the invoice logo on printed invoices, and order number prefixes that leave earlier
 * numbers alone. The storefront's side (the 503 page, the preview cookie, robots.txt) is tested in
 * apps/storefront and tests/browser/store-controls.spec.ts.
 */

const PORT = 3148;
const PURGE_PORT = 3149;
const STORE_ID = 'test27';
const config = createTestConfig(
    PORT,
    {},
    {
        cacheStoreId: STORE_ID,
        cachePurgeUrl: `http://127.0.0.1:${PURGE_PORT}/`,
        cachePurgeSecret: 'b'.repeat(64),
        cacheBatchMs: 0,
        // The worker's timer doesn't deliver here: the test does, by calling the service.
        cachePollMs: 3_600_000,
    },
);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const api = staffApi(PORT);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in tests.
type Json = any;

const tokens = {} as Record<DefaultRole, string>;
const as = (role: DefaultRole, query: string, variables: Record<string, unknown> = {}) =>
    api.call(query, variables, tokens[role], 'en');

/** Each purge the stand-in for Varnish's purge listener received. */
const purges: IncomingHttpHeaders[] = [];
let purgeEndpoint: Server;

const STATUS = `{ bdStoreStatus { settings previewUrl } }`;
const UPDATE_STATUS = `mutation ($input: JSON!) {
    updateBdStoreStatus(input: $input) { settings errors { path code } }
}`;
const RENEW = `mutation { renewBdStorePreviewLink }`;
const SHOP_STATUS = gql`
    {
        bdStorefrontStatus {
            maintenance
            maintenanceMessage {
                bn
                en
            }
            backBy
            hideFromSearch
        }
    }
`;
const PREVIEW_VALID = gql`
    query ($token: String!) {
        bdStorePreviewValid(token: $token)
    }
`;
const LOG = `query ($filter: BdActivityFilter) {
    bdActivityLog(filter: $filter, take: 50) { items { id action entityType entityId actorName after } }
}`;
const PRINT_SETTINGS = gql`
    {
        bdPrintSettings
        bdInvoiceLogo {
            id
        }
    }
`;
const UPDATE_PRINT = gql`
    mutation ($input: JSON!) {
        updateBdPrintSettings(input: $input) {
            settings
            errors {
                path
                code
            }
        }
    }
`;
const PRINT_DATA = gql`
    query ($ids: [ID!]!, $document: String!) {
        bdPrintData(orderIds: $ids, document: $document) {
            orders {
                id
                subtotal
                discount
                delivery
                total
                vatIncluded
            }
            store {
                logo {
                    id
                }
            }
            settings
        }
    }
`;
const ORDER_SETTINGS = gql`
    mutation ($input: JSON!) {
        updateBdOrderSettings(input: $input) {
            errors {
                path
                code
            }
        }
    }
`;
const ORDER_NUMBER = gql`
    query ($id: ID!) {
        order(id: $id) {
            id
            subTotalWithTax
            customFields {
                orderNumber
            }
        }
    }
`;

const rows = (sql: string): Promise<Json[]> =>
    server.app.get(TransactionalConnection).rawConnection.query(sql);
const tokenOf = (url: string) => new URL(url, 'https://shop.example.com').searchParams.get('store-preview')!;
let phone = 1712_270_001;
const nextPhone = () => `+880${phone++}`;

/** A GraphQL multipart upload as the admin sends it (the store logo's way), as the superadmin. */
async function uploadImage(data: Buffer, fileName: string): Promise<string> {
    const form = new FormData();
    form.append(
        'operations',
        JSON.stringify({
            query: `mutation ($input: [CreateAssetInput!]!) { createAssets(input: $input) { ... on Asset { id } } }`,
            variables: { input: [{ file: null }] },
        }),
    );
    form.append('map', JSON.stringify({ 0: ['variables.input.0.file'] }));
    form.append('0', new Blob([new Uint8Array(data)], { type: 'image/png' }), fileName);
    const response = await fetch(`http://localhost:${PORT}/admin-api`, {
        method: 'POST',
        body: form,
        headers: {
            authorization: `Bearer ${adminClient.getAuthToken()}`,
            'apollo-require-preflight': 'true',
        },
    });
    const body = (await response.json()) as { data?: { createAssets: Array<{ id?: string }> } };
    const id = body.data?.createAssets[0]?.id;
    if (!id) throw new Error(`Upload refused: ${JSON.stringify(body)}`);
    return id;
}

beforeAll(async () => {
    purgeEndpoint = createServer((req, res) => {
        if (req.method === 'PURGE') purges.push(req.headers);
        res.writeHead(200, { 'x-cache-instance': 'varnish-27' });
        res.end();
    });
    await new Promise<void>(resolve => purgeEndpoint.listen(PURGE_PORT, resolve));
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 0,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const roles = await roleIds(adminClient);
    for (const role of ['owner', 'manager', 'order-staff', 'packer', 'marketing'] as const) {
        await createStaff(adminClient, {
            name: role,
            email: `${role}@controls.example.com`,
            roleId: roles[role]!,
        });
        tokens[role] = (await api.signIn(`${role}@controls.example.com`))!;
    }
}, 120_000);

afterAll(async () => {
    await server.destroy();
    await new Promise(resolve => purgeEndpoint.close(resolve));
});

describe('maintenance mode and "hide from search engines"', () => {
    let previewUrl: string;

    it('starts open and visible, with a preview link made by the store defaults', async () => {
        const { data } = await as('owner', STATUS);
        expect(data.bdStoreStatus.settings).toEqual({
            maintenance: { enabled: false, message: { bn: '', en: '' }, backBy: null },
            hideFromSearch: false,
        });
        previewUrl = data.bdStoreStatus.previewUrl;
        expect(previewUrl).toMatch(/^https:\/\/shop\.example\.com\/\?store-preview=[\w-]{43}$/);
    });

    it('shows the status to every role, the preview link to those who work on the store', async () => {
        for (const role of ['manager', 'marketing'] as const) {
            expect((await as(role, STATUS)).data.bdStoreStatus.previewUrl).toBe(previewUrl);
        }
        for (const role of ['order-staff', 'packer'] as const) {
            const { data } = await as(role, STATUS);
            expect(data.bdStoreStatus.settings.maintenance.enabled).toBe(false);
            expect(data.bdStoreStatus.previewUrl).toBeNull();
        }
    });

    it('lets only the owner change it or renew the link', async () => {
        const input = { ...(await as('owner', STATUS)).data.bdStoreStatus.settings, hideFromSearch: true };
        for (const role of ['manager', 'marketing', 'order-staff', 'packer'] as const) {
            expect(forbidden(await as(role, UPDATE_STATUS, { input }))).toBe(true);
            expect(forbidden(await as(role, RENEW))).toBe(true);
        }
    });

    it('checks what is saved', async () => {
        const { data } = await as('owner', UPDATE_STATUS, {
            input: {
                maintenance: { enabled: true, message: { bn: 'ক'.repeat(301), en: '' }, backBy: 'soon' },
                hideFromSearch: false,
            },
        });
        expect(data.updateBdStoreStatus).toEqual({
            settings: null,
            errors: [
                { path: 'maintenance.message.bn', code: 'tooLong' },
                { path: 'maintenance.backBy', code: 'invalid' },
            ],
        });
    });

    it('closes the store: the Shop API says so, the activity log names the fields, every page is purged hard', async () => {
        const service = server.app.get(CachePurgeService);
        await service.deliver(1);
        purges.length = 0;
        const backBy = '2026-12-01T14:00:00.000Z';
        const { data } = await as('owner', UPDATE_STATUS, {
            input: {
                maintenance: {
                    enabled: true,
                    message: { bn: ' নতুন কালেকশন আসছে ', en: 'New collection coming' },
                    backBy,
                },
                hideFromSearch: false,
            },
        });
        expect(data.updateBdStoreStatus.errors).toEqual([]);
        const { bdStorefrontStatus } = await shopClient.query(SHOP_STATUS);
        expect(bdStorefrontStatus).toEqual({
            maintenance: true,
            maintenanceMessage: { bn: 'নতুন কালেকশন আসছে', en: 'New collection coming' },
            backBy,
            hideFromSearch: false,
        });

        // The whole store, removed outright (a soft purge would serve old pages while new ones render).
        await service.deliver(1);
        expect(purges).toHaveLength(1);
        expect(purges[0]).toMatchObject({ 'x-purge-tags': `${STORE_ID}:store`, 'x-purge-mode': 'hard' });
        // ...and again 10 seconds later, for a page that was being drawn at that moment.
        const followUps = await rows(
            `SELECT "dueAt" FROM cache_purge_request WHERE boundary = 'hard-follow-up' AND hard`,
        );
        expect(followUps).toHaveLength(1);
        expect(new Date(followUps[0].dueAt).getTime() - Date.now()).toBeGreaterThan(5_000);

        const entry = await waitFor(
            async () =>
                (
                    await as('owner', LOG, { filter: { action: 'settings.changed' } })
                ).data.bdActivityLog.items.find((item: Json) => item.entityId === 'bdStoreStatus.settings'),
            (found: Json) => !!found,
        );
        expect(entry).toMatchObject({ actorName: 'owner Test', entityType: 'Settings' });
        expect(entry.after.fields).toEqual(expect.arrayContaining(['maintenance']));
        expect(JSON.stringify(entry)).not.toContain('কালেকশন');
    });

    it('hides the store from search engines, again with a hard purge', async () => {
        const service = server.app.get(CachePurgeService);
        purges.length = 0;
        const settings = (await as('owner', STATUS)).data.bdStoreStatus.settings;
        await as('owner', UPDATE_STATUS, { input: { ...settings, hideFromSearch: true } });
        expect((await shopClient.query(SHOP_STATUS)).bdStorefrontStatus.hideFromSearch).toBe(true);
        await service.deliver(1);
        expect(purges.map(headers => headers['x-purge-mode'])).toEqual(['hard']);
        // An unchanged save purges nothing.
        const waiting = async () => (await rows('SELECT count(*)::int AS n FROM cache_purge_request'))[0].n;
        const before = await waiting();
        await as('owner', UPDATE_STATUS, { input: { ...settings, hideFromSearch: true } });
        expect(await waiting()).toBe(before);
    });

    it('accepts the current preview token only, and a renewed link replaces the old one', async () => {
        const token = tokenOf(previewUrl);
        const valid = async (value: string) =>
            (await shopClient.query(PREVIEW_VALID, { token: value })).bdStorePreviewValid as boolean;
        expect(await valid(token)).toBe(true);
        expect(await valid(`${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`)).toBe(false);
        expect(await valid('short')).toBe(false);
        expect(await valid('x'.repeat(500))).toBe(false);

        const { data } = await as('owner', RENEW);
        const renewed = tokenOf(data.renewBdStorePreviewLink);
        expect(renewed).not.toBe(token);
        expect(await valid(token)).toBe(false);
        expect(await valid(renewed)).toBe(true);
        expect((await as('manager', STATUS)).data.bdStoreStatus.previewUrl).toBe(
            data.renewBdStorePreviewLink,
        );
        // The token is never in the activity log.
        const log = await as('owner', LOG, { filter: { action: 'settings.changed' } });
        expect(JSON.stringify(log.data)).not.toContain(renewed);
    });

    it('opens the store again', async () => {
        const settings = (await as('owner', STATUS)).data.bdStoreStatus.settings;
        await as('owner', UPDATE_STATUS, {
            input: {
                ...settings,
                maintenance: { ...settings.maintenance, enabled: false },
                hideFromSearch: false,
            },
        });
        expect((await shopClient.query(SHOP_STATUS)).bdStorefrontStatus).toMatchObject({
            maintenance: false,
            hideFromSearch: false,
        });
    });
});

describe('VAT and the invoice logo on printed invoices', () => {
    let orderId: string;

    beforeAll(async () => {
        const placed = await placePhoneOrder(shopClient, { phone: nextPhone(), quantity: 2 });
        orderId = placed.id;
    });

    it('shows no VAT until a rate is set, and the store logo until an invoice logo is', async () => {
        const { bdPrintData } = await adminClient.query(PRINT_DATA, { ids: [orderId], document: 'invoice' });
        expect(bdPrintData.orders[0].vatIncluded).toBeNull();
        expect(bdPrintData.store.logo).toBeNull();
        expect(bdPrintData.settings).toMatchObject({ vatPercent: 0, invoice: { logoAssetId: null } });
    });

    it('refuses a rate out of range and a logo that does not exist', async () => {
        const settings = defaultPrintSettings();
        expect(
            (await adminClient.query(UPDATE_PRINT, { input: { ...settings, vatPercent: 7.555 } }))
                .updateBdPrintSettings.errors,
        ).toEqual([{ path: 'vatPercent', code: 'invalid' }]);
        expect(
            (
                await adminClient.query(UPDATE_PRINT, {
                    input: { ...settings, invoice: { ...settings.invoice, logoAssetId: '999999' } },
                })
            ).updateBdPrintSettings.errors,
        ).toEqual([{ path: 'invoice.logoAssetId', code: 'notFound' }]);
    });

    it('prints "VAT included" from the products after discounts, without delivery, and the invoice logo', async () => {
        const logoId = await uploadImage(await tinyPng(), 'invoice-logo.png');
        const settings = defaultPrintSettings();
        const saved = await adminClient.query(UPDATE_PRINT, {
            input: { ...settings, vatPercent: 15, invoice: { ...settings.invoice, logoAssetId: logoId } },
        });
        expect(saved.updateBdPrintSettings.errors).toEqual([]);
        expect((await adminClient.query(PRINT_SETTINGS)).bdInvoiceLogo).toEqual({ id: logoId });

        const { order } = await adminClient.query(ORDER_NUMBER, { id: orderId });
        const { bdPrintData } = await adminClient.query(PRINT_DATA, { ids: [orderId], document: 'invoice' });
        const printed = bdPrintData.orders[0];
        expect(printed.vatIncluded).toBe(vatIncluded(order.subTotalWithTax, 15));
        expect(printed.vatIncluded % 100).toBe(0);
        expect(printed.vatIncluded).toBeGreaterThan(0);
        // Delivery is not part of the base.
        expect(printed.vatIncluded).toBe(vatIncluded(printed.total - printed.delivery, 15));
        expect(bdPrintData.store.logo).toEqual({ id: logoId });

        // Packing slips carry no money, VAT included.
        const slip = await adminClient.query(PRINT_DATA, { ids: [orderId], document: 'slip' });
        expect(slip.bdPrintData.orders[0].vatIncluded).toBeNull();

        // A settings save is in the activity log like the others (field names only).
        const entry = await waitFor(
            async () =>
                (
                    await as('owner', LOG, { filter: { action: 'settings.changed' } })
                ).data.bdActivityLog.items.find((item: Json) => item.entityId === 'bdPrint.settings'),
            (found: Json) => !!found,
        );
        expect(entry.after.fields).toEqual(expect.arrayContaining(['vatPercent']));

        await adminClient.query(UPDATE_PRINT, { input: settings });
        expect((await adminClient.query(PRINT_SETTINGS)).bdInvoiceLogo).toBeNull();
    });
});

describe('order number prefixes (phase 04, checked in phase 27)', () => {
    it('gives new orders the new prefix and leaves earlier numbers as they were', async () => {
        const save = async (orderNumberPrefix: string) =>
            expect(
                (
                    await adminClient.query(ORDER_SETTINGS, {
                        input: { ...defaultOrderSettings(), orderNumberPrefix },
                    })
                ).updateBdOrderSettings.errors,
            ).toEqual([]);
        await save('AB');
        const first = await placePhoneOrder(shopClient, { phone: nextPhone() });
        await save('cd');
        const second = await placePhoneOrder(shopClient, { phone: nextPhone() });
        const number = async (id: string) =>
            (await adminClient.query(ORDER_NUMBER, { id })).order.customFields.orderNumber as string;
        const [a, b] = [await number(first.id), await number(second.id)];
        expect(a).toMatch(/^AB-\d+$/);
        expect(b).toMatch(/^CD-\d+$/);
        // The sequence goes on; only the letters before it changed.
        expect(Number(b.split('-')[1])).toBe(Number(a.split('-')[1]) + 1);
        await save('');
        expect(await number(first.id)).toBe(a);
        expect(await number(second.id)).toBe(b);
    });
});
