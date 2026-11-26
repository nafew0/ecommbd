import { createHash } from 'node:crypto';
import http from 'node:http';
import {
    defaultMarketingSettings,
    defaultMetaSettings,
    type MarketingSettings,
    type MetaSettings,
} from '@ecommbd/shared';
import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MarketingEventsService } from '../../src/plugins/bd-marketing';
import { prepareCheckout, TRANSITION } from '../support/checkout';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

registerInitializer('postgres', new PostgresInitializer());

/** JSON read loosely in a test. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in a test.
type Json = Record<string, any>;

/**
 * A stand-in for TikTok's Events API. Like TikTok, it answers errors with HTTP 200 and a code. The
 * token chooses the answer: "revoked" (40105), "noperm" (40001, the Pixel refused), "busy" (40100);
 * an event whose ID starts with "bad" makes it refuse the request (40002).
 */
class MockTiktok {
    readonly requests: Array<{ token: string; body: Json }> = [];
    private server?: http.Server;
    constructor(readonly port: number) {}
    get url() {
        return `http://127.0.0.1:${this.port}`;
    }
    start() {
        this.server = http.createServer((req, res) => {
            let raw = '';
            req.on('data', chunk => (raw += chunk));
            req.on('end', () => {
                const json = (status: number, value: unknown) => {
                    res.writeHead(status, { 'content-type': 'application/json' });
                    res.end(JSON.stringify(value));
                };
                // The trailing slash matters at TikTok: without it, 404.
                if (req.method !== 'POST' || req.url !== '/v1.3/event/track/') return json(404, {});
                const token = String(req.headers['access-token'] ?? '');
                const body = JSON.parse(raw) as Json;
                this.requests.push({ token, body });
                const refuse = (code: number, message: string) =>
                    json(200, { code, message, request_id: 'REQ-ERR' });
                if (token === 'revoked')
                    return refuse(40105, 'Access token is incorrect or has been revoked.');
                if (token === 'noperm') return refuse(40001, 'No permission to operate pixel code');
                if (token === 'busy') return refuse(40100, 'Too many requests');
                if (body.data.some((event: Json) => String(event.event_id).startsWith('bad')))
                    return refuse(40002, 'Invalid parameter');
                json(200, { code: 0, message: 'OK', request_id: 'REQ-1', data: {} });
            });
        });
        return new Promise<void>(resolve => this.server!.listen(this.port, '127.0.0.1', () => resolve()));
    }
    stop() {
        return new Promise<void>(resolve => (this.server ? this.server.close(() => resolve()) : resolve()));
    }
}

/**
 * A stand-in for GA4's Measurement Protocol: `/mp/collect` answers 204 to everything it receives
 * (as Google does), except the secret "forbidden_secret" (403) and "busy_secret_1" (500);
 * `/debug/mp/collect` returns validation messages for the measurement ID `G-INVALID01`.
 */
class MockGa4 {
    readonly requests: Array<{ path: string; measurementId: string; apiSecret: string; body: Json }> = [];
    private server?: http.Server;
    constructor(readonly port: number) {}
    get url() {
        return `http://127.0.0.1:${this.port}`;
    }
    start() {
        this.server = http.createServer((req, res) => {
            let raw = '';
            req.on('data', chunk => (raw += chunk));
            req.on('end', () => {
                const url = new URL(req.url ?? '/', this.url);
                const measurementId = url.searchParams.get('measurement_id') ?? '';
                const apiSecret = url.searchParams.get('api_secret') ?? '';
                if (req.method !== 'POST' || !['/mp/collect', '/debug/mp/collect'].includes(url.pathname)) {
                    res.writeHead(404).end();
                    return;
                }
                this.requests.push({ path: url.pathname, measurementId, apiSecret, body: JSON.parse(raw) });
                if (apiSecret === 'forbidden_secret') return void res.writeHead(403).end();
                if (apiSecret === 'busy_secret_1') return void res.writeHead(500).end();
                if (url.pathname === '/mp/collect') return void res.writeHead(204).end();
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(
                    JSON.stringify({
                        validationMessages:
                            measurementId === 'G-INVALID01'
                                ? [
                                      {
                                          fieldPath: 'events',
                                          description: 'Event at index: [0] has invalid name [purchase!].',
                                          validationCode: 'NAME_INVALID',
                                      },
                                  ]
                                : [],
                    }),
                );
            });
        });
        return new Promise<void>(resolve => this.server!.listen(this.port, '127.0.0.1', () => resolve()));
    }
    stop() {
        return new Promise<void>(resolve => (this.server ? this.server.close(() => resolve()) : resolve()));
    }
}

const PORT = 3157;
const tiktok = new MockTiktok(4157);
const ga4 = new MockGa4(4257);
const config = createTestConfig(PORT, {}, { tiktokApiUrl: tiktok.url, ga4ApiUrl: ga4.url });
const { server, adminClient, shopClient } = createTestEnvironment(config);
const core = `http://localhost:${PORT}`;
const PIXEL = 'CUSG5HBC77UD11VVRQEG';
const MEASUREMENT = 'G-TEST123456';
const TIKTOK_TOKEN = 'tiktok-token-0123456789';
const GA4_SECRET = 'ga4_secret_0123456789';
const UA = 'Mozilla/5.0 (Linux; Android 13) Chrome/129.0 Mobile Safari/537.36';
const TTP = 'UqBuLHl7TuWsDXUu-ViOGOLA5YP';
const TTCLID = 'E.C.P.v3fQ2RHacdksKfofPmlyuStIIHJ4Af1tKYxF9zz2c2PLx1Oaw15oHpcfl5AH';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

const UPDATE = gql`
    mutation ($input: JSON!) {
        updateBdMarketingSettings(input: $input) {
            settings
            errors {
                path
                code
            }
        }
    }
`;
const UPDATE_META = gql`
    mutation ($input: JSON!) {
        updateBdMetaSettings(input: $input) {
            errors {
                path
                code
            }
        }
    }
`;
const META_TOKEN = gql`
    mutation ($pixelId: String!, $token: String!) {
        saveBdMetaToken(pixelId: $pixelId, token: $token) {
            path
        }
    }
`;
const SECRET = gql`
    mutation ($platform: String!, $secret: String!) {
        saveBdMarketingSecret(platform: $platform, secret: $secret) {
            path
            code
        }
    }
`;
const SETUP = gql`
    query {
        bdMarketingSetup {
            settings
            tiktokTokenSaved
            ga4SecretSaved
            holds {
                platform
                target
                kind
                message
            }
            keyringConfigured
            tiktokApiVersion
        }
    }
`;
const EVENTS = gql`
    query ($platform: String, $eventName: String, $status: String, $order: String, $skip: Int, $take: Int) {
        bdMarketingEvents(
            platform: $platform
            eventName: $eventName
            status: $status
            order: $order
            skip: $skip
            take: $take
        ) {
            totalItems
            items {
                id
                platform
                target
                eventName
                eventId
                source
                status
                payload
                response
                error
                orderId
                attempts
            }
        }
    }
`;
const TEST_EVENT = gql`
    mutation ($platform: String!) {
        sendBdMarketingTestEvent(platform: $platform) {
            ok
            code
            message
            validationMessages {
                fieldPath
                description
                validationCode
            }
        }
    }
`;
const CONFIG = gql`
    query {
        bdMarketingConfig {
            ga4 {
                measurementId
                browserTag
            }
            tiktok {
                pixelCode
                browserPixel
            }
            gtm {
                containerId
            }
        }
    }
`;
const SET_BROWSER = gql`
    mutation ($input: BdMetaBrowserInput!) {
        setBdMetaBrowser(input: $input)
    }
`;
const ADD_PAYMENT = gql`
    mutation {
        addPaymentToOrder(input: { method: "bd-cod", metadata: {} }) {
            ... on Order {
                id
                code
                state
            }
            ... on ErrorResult {
                message
            }
        }
    }
`;
const action = (name: string, inputType: string) => gql`
    mutation ($input: ${inputType}!) {
        ${name}(input: $input) {
            ... on Order { id state }
            ... on BdOrderActionError { reason message }
        }
    }
`;
const CONFIRM = action('confirmBdOrder', 'BdConfirmOrderInput');
const PACK = action('packBdOrder', 'BdOrderActionInput');
const SHIP = action('markBdOrderShipped', 'BdOrderActionInput');
const DELIVER = action('markBdOrderDelivered', 'BdOrderActionInput');

const db = () => server.app.get(TransactionalConnection).rawConnection;
const marketing = () => server.app.get(MarketingEventsService);
const n = (id: string) => Number(String(id).replace(/^T_/, ''));
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const ON: MarketingSettings = {
    ...defaultMarketingSettings(),
    tiktok: { enabled: true, pixelCode: PIXEL, browserPixel: true, testEventCode: '' },
    ga4: { enabled: true, measurementId: MEASUREMENT, browserTag: true },
    gtm: { enabled: true, containerId: 'GTM-ABC1234' },
};

async function settings(patch: Partial<MarketingSettings> = {}) {
    const { updateBdMarketingSettings } = await adminClient.query(UPDATE, { input: { ...ON, ...patch } });
    expect(updateBdMarketingSettings.errors).toEqual([]);
}

/** Meta's own settings: off unless a test turns it on. Its Purchase settings apply to every platform. */
async function metaSettings(patch: Partial<MetaSettings> = {}) {
    const { updateBdMetaSettings } = await adminClient.query(UPDATE_META, {
        input: { ...defaultMetaSettings(), ...patch },
    });
    expect(updateBdMetaSettings.errors).toEqual([]);
}

const saveSecret = async (platform: string, secret: string) =>
    (await adminClient.query(SECRET, { platform, secret })).saveBdMarketingSecret as Json[];

const events = async (variables: Json = {}) =>
    (await adminClient.query(EVENTS, { take: 100, ...variables })).bdMarketingEvents.items as Json[];

const holds = async () => (await adminClient.query(SETUP)).bdMarketingSetup.holds as Json[];

function browserEvent(body: Json, headers: Record<string, string> = {}) {
    return fetch(`${core}/bd-events`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'user-agent': UA,
            'sec-fetch-site': 'same-origin',
            ...headers,
        },
        body: JSON.stringify(body),
    });
}

let phoneSuffix = 3000;
/** A COD order placed from the storefront, with every platform's browser IDs saved at checkout. */
async function placedOrder(browser: Json | null = {}) {
    await shopClient.asAnonymousUser();
    phoneSuffix += 1;
    const phone = `0171600${phoneSuffix}`;
    await prepareCheckout(shopClient, { phone, name: 'Rahim Uddin' });
    if (browser)
        await shopClient.query(SET_BROWSER, {
            input: {
                fbp: 'fb.1.1729750000000.1234567890',
                userAgent: UA,
                ttp: TTP,
                ttclid: TTCLID,
                gaClientId: 'GA1.1.444332364.1729750000',
                gaSessionId: 'GS2.1.s1746825440$o14$g0$t1746825440$j60$l0$h0',
                ...browser,
            },
        });
    await shopClient.query(TRANSITION, { state: 'ArrangingPayment' });
    const { addPaymentToOrder } = await shopClient.query(ADD_PAYMENT);
    expect(addPaymentToOrder.state).toBe('PaymentAuthorized');
    await wait(300);
    return { id: addPaymentToOrder.id as string, code: addPaymentToOrder.code as string, phone };
}

const purchasesOf = async (code: string, platform?: string) =>
    (await events({ eventName: 'Purchase', ...(platform ? { platform } : {}) })).filter(
        event => event.eventId === `purchase-${code}`,
    );

const view = {
    event: 'ViewContent',
    eventId: 'abcdef0123456789abcdef01',
    url: 'https://shop.example.com/product/panjabi/?ttclid=secretclick&utm_source=tiktok',
    ttp: TTP,
    ttclid: TTCLID,
    data: {
        content_ids: ['12'],
        contents: [{ id: '12', quantity: 1, item_price: 1250 }],
        content_type: 'product',
        value: 1250,
        currency: 'BDT',
    },
};
const page = (eventId: string) => ({ event: 'PageView', eventId, url: 'https://shop.example.com/' });

beforeAll(async () => {
    await tiktok.start();
    await ga4.start();
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 1,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
}, 120_000);

afterAll(async () => {
    await server.destroy();
    await tiktok.stop();
    await ga4.stop();
});

beforeEach(async () => {
    await adminClient.asSuperAdmin();
    await settings();
    await metaSettings();
    await db().query(`DELETE FROM bd_marketing_event`);
    await db().query(`DELETE FROM bd_meta_event`);
    // Fresh secrets: releases any hold a test left behind.
    expect(await saveSecret('tiktok', TIKTOK_TOKEN)).toEqual([]);
    expect(await saveSecret('ga4', GA4_SECRET)).toEqual([]);
    tiktok.requests.length = 0;
    ga4.requests.length = 0;
});

describe('setup', () => {
    it('keeps secrets write-only: saved, encrypted, never sent back', async () => {
        const { bdMarketingSetup } = await adminClient.query(SETUP);
        expect(bdMarketingSetup).toMatchObject({
            tiktokTokenSaved: true,
            ga4SecretSaved: true,
            holds: [],
            keyringConfigured: true,
            tiktokApiVersion: 'v1.3',
        });
        expect(bdMarketingSetup.settings).toEqual(ON);
        expect(JSON.stringify(bdMarketingSetup)).not.toContain(TIKTOK_TOKEN);
        expect(JSON.stringify(bdMarketingSetup)).not.toContain(GA4_SECRET);
        const rows = await db().query(
            `SELECT value::text FROM settings_store_entry WHERE key LIKE 'bdMarketing.%'`,
        );
        expect(JSON.stringify(rows)).not.toContain(TIKTOK_TOKEN);
        expect(JSON.stringify(rows)).not.toContain(GA4_SECRET);
    });

    it('checks what is saved, and a secret belongs to the ID it was saved for', async () => {
        const errors = async (input: unknown) =>
            (await adminClient.query(UPDATE, { input })).updateBdMarketingSettings.errors;
        expect(await errors({ ...ON, tiktok: { ...ON.tiktok, pixelCode: '' } })).toEqual([
            { path: 'tiktok.pixelCode', code: 'required' },
        ]);
        expect(await errors({ ...ON, ga4: { ...ON.ga4, measurementId: 'UA-1-1' } })).toEqual([
            { path: 'ga4.measurementId', code: 'invalid' },
        ]);
        expect(await errors({ ...ON, gtm: { enabled: true, containerId: 'GTM-<x>' } })).toEqual([
            { path: 'gtm.containerId', code: 'invalid' },
        ]);
        expect(await saveSecret('tiktok', 'has a space')).toEqual([{ path: 'secret', code: 'invalid' }]);
        expect(await saveSecret('ga4', 'bad secret!')).toEqual([{ path: 'secret', code: 'invalid' }]);
        expect(await saveSecret('meta', 'x')).toEqual([{ path: 'platform', code: 'invalid' }]);
        // A new measurement ID: the old secret isn't used for it.
        await settings({ ga4: { ...ON.ga4, measurementId: 'G-OTHER12345' } });
        expect((await adminClient.query(SETUP)).bdMarketingSetup.ga4SecretSaved).toBe(false);
        // No ID at all: nothing to save a secret for.
        await settings({ tiktok: { ...ON.tiktok, enabled: false, pixelCode: '' } });
        expect(await saveSecret('tiktok', TIKTOK_TOKEN)).toEqual([{ path: 'target', code: 'required' }]);
    });

    it('tells the storefront only what is on, and no secret', async () => {
        const { bdMarketingConfig } = await shopClient.query(CONFIG);
        expect(bdMarketingConfig).toEqual({
            ga4: { measurementId: MEASUREMENT, browserTag: true },
            tiktok: { pixelCode: PIXEL, browserPixel: true },
            gtm: { containerId: 'GTM-ABC1234' },
        });
        await settings({
            tiktok: { ...ON.tiktok, enabled: false },
            ga4: { ...ON.ga4, browserTag: false },
            gtm: { enabled: false, containerId: 'GTM-ABC1234' },
        });
        expect((await shopClient.query(CONFIG)).bdMarketingConfig).toEqual({
            ga4: { measurementId: MEASUREMENT, browserTag: false },
            tiktok: null,
            gtm: null,
        });
    });
});

describe('browser events', () => {
    it('TikTok alone, with Meta off: one checked event, sent once with TikTok’s answer', async () => {
        expect((await browserEvent(view)).status).toBe(204);
        // The same beacon again (a retry) is one event.
        await browserEvent(view);
        const queued = await events();
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({
            platform: 'tiktok',
            target: PIXEL,
            eventName: 'ViewContent',
            eventId: view.eventId,
            source: 'browser',
            status: 'queued',
        });
        // Meta is off: nothing in its table. GA4 never gets browser events from the server.
        expect(await db().query(`SELECT id FROM bd_meta_event`)).toEqual([]);

        expect(await marketing().send()).toBe(1);
        expect(tiktok.requests).toHaveLength(1);
        const request = tiktok.requests[0]!;
        expect(request.token).toBe(TIKTOK_TOKEN);
        expect(request.body).toMatchObject({ event_source: 'web', event_source_id: PIXEL });
        expect(request.body.test_event_code).toBeUndefined();
        expect(request.body.data).toHaveLength(1);
        expect(request.body.data[0]).toMatchObject({
            event: 'ViewContent',
            event_id: view.eventId,
            event_time: expect.any(Number),
            user: { ttp: TTP, ttclid: TTCLID, user_agent: UA, ip: expect.any(String) },
            // Only campaign parameters stay in the address.
            page: { url: 'https://shop.example.com/product/panjabi/?utm_source=tiktok' },
            properties: {
                contents: [{ content_id: '12', content_type: 'product', quantity: 1, price: 1250 }],
                content_type: 'product',
                value: 1250,
                currency: 'BDT',
            },
        });
        const [sent] = await events();
        expect(sent).toMatchObject({
            status: 'sent',
            response: { code: 0, message: 'OK', request_id: 'REQ-1', batch_size: 1 },
        });
        // The shopper's IP and browser are gone once sent, and were never in the payload.
        expect(sent!.payload.user).toEqual({ ttp: TTP, ttclid: TTCLID });
        expect(
            await db().query(`SELECT "clientIp", "userAgent" FROM bd_marketing_event WHERE id = $1`, [
                n(sent!.id),
            ]),
        ).toEqual([{ clientIp: null, userAgent: null }]);
        // A second run sends nothing more.
        expect(await marketing().send()).toBe(0);
        expect(tiktok.requests).toHaveLength(1);
    });

    it('one beacon feeds Meta and TikTok when both are on; a page view is TikTok’s "Pageview"', async () => {
        await metaSettings({ enabled: true, pixelIds: ['1111111111'] });
        await adminClient.query(META_TOKEN, { pixelId: '1111111111', token: 'meta-token' });
        await browserEvent({ ...page('both0000000000000001'), ttp: TTP });
        expect(await db().query(`SELECT "eventName" FROM bd_meta_event`)).toEqual([
            { eventName: 'PageView' },
        ]);
        const [event] = await events();
        expect(event).toMatchObject({ platform: 'tiktok', eventName: 'PageView' });
        expect(event!.payload).toMatchObject({ event: 'Pageview', user: { ttp: TTP }, properties: {} });
    });

    it('queues nothing when TikTok is off, has no token, or the event is not acceptable', async () => {
        await settings({ tiktok: { ...ON.tiktok, enabled: false } });
        await browserEvent(page('off00000000000000001'));
        // On, but for a Pixel code with no token: its events could never be sent.
        await settings({ tiktok: { ...ON.tiktok, pixelCode: 'D1VF1C8AIKHA8PLC3GAM' } });
        await browserEvent(page('off00000000000000002'));
        await settings();
        await saveSecret('tiktok', TIKTOK_TOKEN);
        // Bad TikTok IDs, Purchase from the browser, another site, a bot.
        await browserEvent({ ...page('off00000000000000003'), ttp: '<script>' });
        await browserEvent({ ...page('off00000000000000004'), ttclid: 'has space' });
        await browserEvent({ event: 'Purchase', eventId: 'off00000000000000005', url: page('x').url });
        await browserEvent(page('off00000000000000006'), { 'sec-fetch-site': 'cross-site' });
        await browserEvent(page('off00000000000000007'), { 'user-agent': 'Googlebot/2.1' });
        expect(await events()).toEqual([]);
    });
});

describe('sending', () => {
    it('holds TikTok on a bad token until a new token is saved, and tells staff', async () => {
        await saveSecret('tiktok', 'revoked');
        await browserEvent(page('revoked000000000001'));
        await marketing().send();
        expect(await holds()).toEqual([
            { platform: 'tiktok', target: PIXEL, kind: 'token', message: expect.stringContaining('40105') },
        ]);
        // Held means held: later events and later runs send nothing.
        await browserEvent(page('revoked000000000002'));
        await marketing().send();
        expect(tiktok.requests).toHaveLength(1);
        expect((await events()).map(event => [event.status, event.attempts])).toEqual([
            ['queued', 0],
            ['queued', 0],
        ]);
        // A new token releases them at once.
        await saveSecret('tiktok', TIKTOK_TOKEN);
        expect(await holds()).toEqual([]);
        expect(await marketing().send()).toBe(2);
        expect((await events()).every(event => event.status === 'sent')).toBe(true);
    });

    it('holds TikTok when it refuses the Pixel, and GA4 goes on meanwhile', async () => {
        await metaSettings({ purchaseTrigger: 'placed' });
        await saveSecret('tiktok', 'noperm');
        const order = await placedOrder();
        await marketing().send();
        expect(await holds()).toEqual([
            { platform: 'tiktok', target: PIXEL, kind: 'pixel', message: expect.stringContaining('40001') },
        ]);
        const [toTiktok] = await purchasesOf(order.code, 'tiktok');
        const [toGa4] = await purchasesOf(order.code, 'ga4');
        expect(toTiktok!.status).toBe('queued');
        expect(toGa4!.status).toBe('sent');
    });

    it('retries when a platform is busy, with backoff', async () => {
        await saveSecret('tiktok', 'busy');
        await browserEvent(page('busy0000000000000001'));
        await marketing().send();
        const [waiting] = await events();
        expect(waiting).toMatchObject({
            status: 'queued',
            attempts: 1,
            error: expect.stringContaining('40100'),
        });
        expect(await holds()).toEqual([]);
        const [{ nextAttemptAt }] = await db().query(`SELECT "nextAttemptAt" FROM bd_marketing_event`);
        expect(new Date(nextAttemptAt).getTime()).toBeGreaterThan(Date.now() + 30_000);
        // Not due yet: the next run leaves it.
        await marketing().send();
        expect(tiktok.requests).toHaveLength(1);
        // Gives up after 8 tries.
        await db().query(`UPDATE bd_marketing_event SET attempts = 7, "nextAttemptAt" = $1`, [new Date()]);
        await marketing().send();
        expect((await events())[0]).toMatchObject({ status: 'failed', attempts: 8 });
    });

    it('finds the one bad event in a batch by halves and sends the rest', async () => {
        for (const id of ['good0000000000000001', 'bad00000000000000002', 'good0000000000000003'])
            await browserEvent(page(id));
        expect(await marketing().send()).toBe(2);
        const rows = await events();
        expect(rows.find(event => event.eventId.startsWith('bad'))).toMatchObject({
            status: 'failed',
            error: expect.stringContaining('40002'),
        });
        expect(rows.filter(event => event.status === 'sent')).toHaveLength(2);
    });

    it('never sends an event two overlapping runs could both take', async () => {
        for (let i = 1; i <= 5; i++) await browserEvent(page(`overlap00000000000${i}`));
        const [first, second] = await Promise.all([marketing().send(), marketing().send()]);
        expect(first + second).toBe(5);
        expect(tiktok.requests.flatMap(request => request.body.data)).toHaveLength(5);
    });

    it('skips a GA4 purchase Google no longer takes (older than 72 hours), and holds on a refusal', async () => {
        await metaSettings({ purchaseTrigger: 'placed' });
        const old = await placedOrder();
        await db().query(`UPDATE bd_marketing_event SET "eventTime" = $1 WHERE platform = 'ga4'`, [
            new Date(Date.now() - 73 * 3600_000),
        ]);
        await marketing().send();
        expect((await purchasesOf(old.code, 'ga4'))[0]).toMatchObject({ status: 'skipped', error: 'tooOld' });
        expect(ga4.requests).toEqual([]);
        // TikTok's own was sent: 73 hours is fine there.
        expect((await purchasesOf(old.code, 'tiktok'))[0]!.status).toBe('sent');

        await saveSecret('ga4', 'forbidden_secret');
        const refused = await placedOrder();
        await marketing().send();
        expect(await holds()).toEqual([
            { platform: 'ga4', target: MEASUREMENT, kind: 'token', message: expect.stringContaining('403') },
        ]);
        expect(JSON.stringify(await holds())).not.toContain('forbidden_secret');
        await saveSecret('ga4', GA4_SECRET);
        await marketing().send();
        expect((await purchasesOf(refused.code, 'ga4'))[0]!.status).toBe('sent');
    });
});

describe('checkout', () => {
    const saved = async (id: string) =>
        (
            await db().query(
                `SELECT "customFieldsTiktokttp" AS ttp, "customFieldsTiktokttclid" AS ttclid,
                    "customFieldsGaclientid" AS "gaClientId", "customFieldsGasessionid" AS "gaSessionId",
                    "customFieldsMetafbp" AS fbp
                 FROM "order" WHERE id = $1`,
                [n(id)],
            )
        )[0];

    it('saves every platform’s browser IDs with the one call the storefront already makes', async () => {
        const order = await placedOrder();
        expect(await saved(order.id)).toEqual({
            ttp: TTP,
            ttclid: TTCLID,
            // From the whole cookies: `_ga` and the GS2 form of `_ga_<id>`.
            gaClientId: '444332364.1729750000',
            gaSessionId: '1746825440',
            fbp: 'fb.1.1729750000000.1234567890',
        });
        // The GS1 form, and IDs given as they are.
        const older = await placedOrder({
            gaClientId: '1234567890.1700000000',
            gaSessionId: 'GS1.1.1746825999.14.0.1746825999.0.0.0',
        });
        expect(await saved(older.id)).toMatchObject({
            gaClientId: '1234567890.1700000000',
            gaSessionId: '1746825999',
        });
    });

    it('keeps nothing that does not look like the real thing', async () => {
        const order = await placedOrder({
            ttp: '<script>alert(1)</script>',
            ttclid: 'x y',
            gaClientId: "1'; DROP TABLE",
            gaSessionId: 'GS2.1.sabc',
            fbp: 'nope',
        });
        expect(await saved(order.id)).toEqual({
            ttp: null,
            ttclid: null,
            gaClientId: null,
            gaSessionId: null,
            fbp: null,
        });
    });
});

describe('Purchase', () => {
    it('with "confirmed": nothing on placing, one hashed Purchase per platform when staff confirm', async () => {
        const order = await placedOrder();
        expect(await purchasesOf(order.code)).toEqual([]);
        await adminClient.query(CONFIRM, { input: { orderId: order.id } });
        await wait(300);
        // The trigger again (a retried job, a second listener): still one per platform.
        const ctx = await server.app.get(MarketingEventsService)['meta'].background();
        expect(await marketing().purchase(ctx, n(order.id), 'confirmed')).toBe(0);
        const purchases = await purchasesOf(order.code);
        expect(purchases.map(event => event.platform).sort()).toEqual(['ga4', 'tiktok']);
        // Meta is off, and got nothing.
        expect(await db().query(`SELECT id FROM bd_meta_event`)).toEqual([]);
        const [{ number }] = await db().query(
            `SELECT "customFieldsOrdernumber" AS number FROM "order" WHERE id = $1`,
            [n(order.id)],
        );
        const orderNumber = String(number ?? order.code);

        const toTiktok = purchases.find(event => event.platform === 'tiktok')!.payload;
        expect(toTiktok).toMatchObject({
            event: 'Purchase',
            event_id: `purchase-${order.code}`,
            user: {
                // E.164 with the plus, as TikTok specifies.
                phone: sha(`+880${order.phone.slice(1)}`),
                external_id: expect.stringMatching(/^[0-9a-f]{64}$/),
                ttp: TTP,
                ttclid: TTCLID,
            },
            page: { url: 'https://shop.example.com/checkout/thank-you/' },
            properties: {
                currency: 'BDT',
                value: 1250,
                content_type: 'product',
                num_items: 1,
                order_id: orderNumber,
            },
        });
        expect(toTiktok.properties.contents).toEqual([
            {
                content_id: expect.stringMatching(/^T_\d+$/),
                content_type: 'product',
                content_name: expect.any(String),
                quantity: 1,
                price: 1250,
            },
        ]);
        // A phone-only customer's placeholder email is never sent.
        expect(toTiktok.user.email).toBeUndefined();

        const toGa4 = purchases.find(event => event.platform === 'ga4')!.payload;
        expect(toGa4).toEqual({
            client_id: '444332364.1729750000',
            events: [
                {
                    name: 'purchase',
                    params: {
                        transaction_id: orderNumber,
                        currency: 'BDT',
                        value: 1250,
                        shipping: 60,
                        items: [
                            {
                                item_id: toTiktok.properties.contents[0].content_id,
                                item_name: expect.any(String),
                                price: 1250,
                                quantity: 1,
                            },
                        ],
                        session_id: '1746825440',
                        engagement_time_msec: 1,
                    },
                },
            ],
        });
        // No raw phone anywhere in what's kept.
        expect(JSON.stringify(purchases)).not.toContain(order.phone.slice(1));

        expect(await marketing().send()).toBe(2);
        const sentToTiktok = tiktok.requests[0]!.body.data[0];
        expect(sentToTiktok.user).toMatchObject({ user_agent: UA, ip: expect.any(String) });
        expect(ga4.requests).toHaveLength(1);
        expect(ga4.requests[0]).toMatchObject({
            path: '/mp/collect',
            measurementId: MEASUREMENT,
            apiSecret: GA4_SECRET,
        });
        expect(ga4.requests[0]!.body.timestamp_micros).toBeGreaterThan((Date.now() - 60_000) * 1000);
        expect(ga4.requests[0]!.body.client_id).toBe('444332364.1729750000');
        // Neither the shopper's IP nor browser goes to Google.
        expect(JSON.stringify(ga4.requests[0]!.body)).not.toContain('Mozilla');
        // The log shows Google's answer, and never the secret.
        const log = await events({ platform: 'ga4' });
        expect(log[0]).toMatchObject({ status: 'sent', response: { status: 204, batch_size: 1 } });
        expect(JSON.stringify(await events())).not.toContain(GA4_SECRET);
        expect(JSON.stringify(await events())).not.toContain(TIKTOK_TOKEN);
    });

    it('with "placed": sent at once, with delivery when the store counts it', async () => {
        await metaSettings({ purchaseTrigger: 'placed', purchaseValue: 'withDelivery' });
        const order = await placedOrder();
        const purchases = await purchasesOf(order.code);
        expect(purchases).toHaveLength(2);
        expect(purchases.find(event => event.platform === 'tiktok')!.payload.properties.value).toBe(1310);
        expect(purchases.find(event => event.platform === 'ga4')!.payload.events[0].params.value).toBe(1310);
        // Confirming later sends nothing more.
        await adminClient.query(CONFIRM, { input: { orderId: order.id } });
        await wait(300);
        expect(await purchasesOf(order.code)).toHaveLength(2);
    });

    it('with "delivered": only on delivery', async () => {
        await metaSettings({ purchaseTrigger: 'delivered' });
        const order = await placedOrder();
        for (const mutation of [CONFIRM, PACK, SHIP])
            await adminClient.query(mutation, { input: { orderId: order.id } });
        await wait(300);
        expect(await purchasesOf(order.code)).toEqual([]);
        await adminClient.query(DELIVER, { input: { orderId: order.id } });
        await wait(300);
        expect(await purchasesOf(order.code)).toHaveLength(2);
    });

    it('never for imported orders; manual orders only when the store says so', async () => {
        const imported = await placedOrder();
        await db().query(`UPDATE "order" SET "customFieldsImported" = true WHERE id = $1`, [n(imported.id)]);
        await adminClient.query(CONFIRM, { input: { orderId: imported.id } });
        const manual = await placedOrder(null);
        await db().query(`UPDATE "order" SET "customFieldsSource" = 'phone' WHERE id = $1`, [n(manual.id)]);
        await adminClient.query(CONFIRM, { input: { orderId: manual.id } });
        await wait(300);
        expect(await purchasesOf(imported.code)).toEqual([]);
        expect(await purchasesOf(manual.code)).toEqual([]);
        await metaSettings({ sendManualOrders: true });
        const ctx = await server.app.get(MarketingEventsService)['meta'].background();
        expect(await marketing().purchase(ctx, n(manual.id), 'confirmed')).toBe(2);
        // Even with the setting, an imported order sends nothing.
        expect(await marketing().purchase(ctx, n(imported.id), 'confirmed')).toBe(0);
        const purchases = await purchasesOf(manual.code);
        // No browser, so no cookie: GA4 gets a client ID made from the order, always the same one.
        const clientId = purchases.find(event => event.platform === 'ga4')!.payload.client_id;
        expect(clientId).toMatch(/^\d+\.\d+$/);
        expect(
            purchases.find(event => event.platform === 'ga4')!.payload.events[0].params.session_id,
        ).toBeUndefined();
        await db().query(`DELETE FROM bd_marketing_event`);
        await marketing().purchase(ctx, n(manual.id), 'confirmed');
        expect((await purchasesOf(manual.code, 'ga4'))[0]!.payload.client_id).toBe(clientId);
        // TikTok gets the store's home as the page (it has no "phone order" source for a Pixel).
        expect((await purchasesOf(manual.code, 'tiktok'))[0]!.payload.page.url).toBe(
            'https://shop.example.com/',
        );
    });

    it('only for the platforms that are on', async () => {
        await metaSettings({ purchaseTrigger: 'placed' });
        await settings({ tiktok: { ...ON.tiktok, enabled: false } });
        const order = await placedOrder();
        expect((await purchasesOf(order.code)).map(event => event.platform)).toEqual(['ga4']);
        await settings({ tiktok: { ...ON.tiktok, enabled: false }, ga4: { ...ON.ga4, enabled: false } });
        const none = await placedOrder();
        expect(await purchasesOf(none.code)).toEqual([]);
    });
});

describe('test events and the log', () => {
    it('TikTok: straight to TikTok, only with a test event code', async () => {
        const send = async () =>
            (await adminClient.query(TEST_EVENT, { platform: 'tiktok' })).sendBdMarketingTestEvent;
        expect(await send()).toMatchObject({ ok: false, code: 'noTestCode' });
        expect(tiktok.requests).toEqual([]);
        await settings({ tiktok: { ...ON.tiktok, testEventCode: 'TEST123' } });
        expect(await send()).toEqual({ ok: true, code: null, message: 'OK', validationMessages: [] });
        expect(tiktok.requests[0]!.body).toMatchObject({
            test_event_code: 'TEST123',
            event_source_id: PIXEL,
            data: [{ event: 'ViewContent' }],
        });
        // A test event that works ends a hold; one that is refused says why.
        await saveSecret('tiktok', 'revoked');
        expect(await send()).toMatchObject({
            ok: false,
            code: 'refused',
            message: expect.stringContaining('40105'),
        });
        await settings({ tiktok: { ...ON.tiktok, pixelCode: 'D1VF1C8AIKHA8PLC3GAM', testEventCode: 'T' } });
        expect(await send()).toMatchObject({ ok: false, code: 'noSecret' });
        expect(
            (await adminClient.query(TEST_EVENT, { platform: 'meta' })).sendBdMarketingTestEvent,
        ).toMatchObject({ ok: false, code: 'off' });
    });

    it('GA4: Google’s validation endpoint, and what it said', async () => {
        const send = async () =>
            (await adminClient.query(TEST_EVENT, { platform: 'ga4' })).sendBdMarketingTestEvent;
        expect(await send()).toEqual({ ok: true, code: null, message: null, validationMessages: [] });
        // Checked, never recorded: only the debug endpoint was called.
        expect(ga4.requests.map(request => request.path)).toEqual(['/debug/mp/collect']);
        expect(ga4.requests[0]!.body.events[0].name).toBe('purchase');
        await settings({ ga4: { ...ON.ga4, measurementId: 'G-INVALID01' } });
        await saveSecret('ga4', GA4_SECRET);
        expect(await send()).toEqual({
            ok: false,
            code: 'refused',
            message: null,
            validationMessages: [
                {
                    fieldPath: 'events',
                    description: 'Event at index: [0] has invalid name [purchase!].',
                    validationCode: 'NAME_INVALID',
                },
            ],
        });
        const log = await events({ platform: 'ga4' });
        expect(log.map(event => [event.source, event.status])).toEqual([
            ['test', 'failed'],
            ['test', 'sent'],
        ]);
    });

    it('lists events by platform, event, status and order', async () => {
        await metaSettings({ purchaseTrigger: 'placed' });
        const order = await placedOrder();
        await browserEvent(page('log00000000000000001'));
        expect(await events({ platform: 'tiktok' })).toHaveLength(2);
        expect(await events({ platform: 'ga4' })).toHaveLength(1);
        expect(await events({ platform: 'tiktok', eventName: 'PageView' })).toHaveLength(1);
        expect(await events({ order: order.code })).toHaveLength(2);
        expect(await events({ order: 'NO-SUCH-ORDER' })).toEqual([]);
        expect(await events({ status: 'sent' })).toEqual([]);
        expect(await events({ take: 2 })).toHaveLength(2);
        expect(await events({ take: 2, skip: 2 })).toHaveLength(1);
    });

    it('keeps browser events 7 days and purchases 90', async () => {
        await metaSettings({ purchaseTrigger: 'placed' });
        const order = await placedOrder();
        await browserEvent(page('keep0000000000000001'));
        await db().query(`UPDATE bd_marketing_event SET "createdAt" = $1`, [
            new Date(Date.now() - 8 * 24 * 3600_000),
        ]);
        expect(await marketing().retention()).toBe(1);
        expect(await purchasesOf(order.code)).toHaveLength(2);
        await db().query(`UPDATE bd_marketing_event SET "createdAt" = $1`, [
            new Date(Date.now() - 91 * 24 * 3600_000),
        ]);
        expect(await marketing().retention()).toBe(2);
    });
});

describe('permissions', () => {
    it('keeps settings, secrets, test events and the event log for staff', async () => {
        await adminClient.asAnonymousUser();
        await expect(adminClient.query(SETUP)).rejects.toThrow();
        await expect(adminClient.query(EVENTS)).rejects.toThrow();
        await expect(adminClient.query(UPDATE, { input: ON })).rejects.toThrow();
        await expect(adminClient.query(SECRET, { platform: 'tiktok', secret: 'x' })).rejects.toThrow();
        await expect(adminClient.query(TEST_EVENT, { platform: 'tiktok' })).rejects.toThrow();
        // The storefront's own config stays public.
        await shopClient.asAnonymousUser();
        expect((await shopClient.query(CONFIG)).bdMarketingConfig.tiktok).not.toBeNull();
    });
});
