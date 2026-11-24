import { defaultSmsSettings, type SmsSettings } from '@ecommbd/shared';
import { TransactionalConnection, type VendureLogger } from '@vendure/core';
import type { EmailDetails } from '@vendure/email-plugin';
import {
    createTestEnvironment,
    PostgresInitializer,
    registerInitializer,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    AlphaSmsDriver,
    LogSmsDriver,
    SmsProviderService,
    SmsService,
} from '../../src/plugins/notifications';
import { DELIVERY_CHECK_AFTER_MS } from '../../src/plugins/notifications/constants';
import { BdSmsMessage } from '../../src/plugins/notifications/sms-message.entity';
import { TestEmailService } from '../../src/plugins/notifications/test-email.service';
import { placePhoneOrder } from '../support/checkout';
import { ALPHA_KEY, MockAlphaSms } from '../support/mock-alpha-sms';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * The Alpha SMS driver against a mock of its documented API (roadmap phase 23): the contract test
 * phase 10 left for the provider choice. Sending, every kind of refusal, timeouts, the fallback when
 * the sender ID isn't approved, delivery status by check and by webhook, the balance, and the test
 * SMS and test email buttons. The API key must never show up in an answer or a log line.
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3123;
const core = `http://localhost:${PORT}`;
const mock = new MockAlphaSms(3124);
const WEBHOOK_SECRET = 'test-sms-webhook-secret-0123456789';

/** Every log line of the run, to check that no key or full number is written. */
const logLines: string[] = [];
const keep = (message: string, context?: string) => void logLines.push(`${context ?? ''} ${message}`);
const logger: VendureLogger = { error: keep, warn: keep, info: keep, verbose: keep, debug: keep };

const emails: EmailDetails[] = [];
const config = createTestConfig(
    PORT,
    { logger },
    {
        smsDriver: new AlphaSmsDriver({ baseUrl: mock.url, timeoutMs: 400, circuitBreaker: false }),
        smsWebhookSecret: WEBHOOK_SECRET,
        testEmail: {
            transport: { type: 'testing', onSend: details => void emails.push(details) },
            from: '"Rahim Fashion" <noreply@example.com>',
        },
    },
);
const { server, adminClient, shopClient } = createTestEnvironment(config);

const SAVE_SETTINGS = gql`
    mutation ($input: JSON!) {
        updateBdSmsSettings(input: $input) {
            errors {
                path
                code
            }
        }
    }
`;
const PROVIDER = gql`
    {
        bdSmsProvider {
            code
            needsKey
            keySet
            canStoreKey
            balance
            balanceFailed
            checkedAt
            lowBalance
            low
            unmaskedAt
            emailConfigured
        }
    }
`;
const SET_KEY = gql`
    mutation ($apiKey: String!) {
        setBdSmsProviderKey(apiKey: $apiKey) {
            ok
            error
        }
    }
`;
const TEST_SMS = gql`
    mutation ($to: String!, $language: String) {
        sendBdTestSms(to: $to, language: $language) {
            message {
                id
                event
                to
                body
                segments
                status
            }
            error
        }
    }
`;
const TEST_MESSAGES = gql`
    {
        bdSmsTestMessages {
            id
            to
            status
            reason
        }
    }
`;
const TEST_EMAIL = gql`
    mutation ($to: String!, $language: String) {
        sendBdTestEmail(to: $to, language: $language) {
            ok
            error
        }
    }
`;

let phoneSuffix = 5000;
const newPhone = () => `01716${String(++phoneSuffix).padStart(6, '0')}`;
const e164 = (phone: string) => `+880${phone.slice(1)}`;

/** The test server encodes IDs (`T_12`); the database has 12. */
const dbId = (id: string | number) => Number(String(id).replace('T_', ''));
const rows = () => server.app.get(TransactionalConnection).rawConnection.getRepository(BdSmsMessage);

async function saveSettings(patch: Partial<SmsSettings> = {}) {
    const settings = defaultSmsSettings();
    // Tests run at any hour: quiet hours are off.
    const input = { ...settings, quietHours: { ...settings.quietHours, enabled: false }, ...patch };
    const { updateBdSmsSettings } = await adminClient.query(SAVE_SETTINGS, { input });
    expect(updateBdSmsSettings.errors).toEqual([]);
}

async function provider() {
    return (await adminClient.query(PROVIDER)).bdSmsProvider as Record<string, unknown>;
}

/** Sends a test SMS and waits until the outbox is finished with it (not "queued" any more). */
async function sendAndSettle(phone = newPhone()): Promise<BdSmsMessage> {
    const { sendBdTestSms } = await adminClient.query(TEST_SMS, { to: phone });
    expect(sendBdTestSms.error).toBeNull();
    for (let i = 0; i < 150; i += 1) {
        const row = await rows().findOneByOrFail({ id: dbId(sendBdTestSms.message.id) });
        if (row.status !== 'queued') return row;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('The SMS was never sent');
}

beforeAll(async () => {
    await mock.start();
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 0,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
}, 120_000);

afterAll(async () => {
    await server.destroy();
    await mock.stop();
});

beforeEach(async () => {
    await adminClient.asSuperAdmin();
    await saveSettings();
    mock.sendTrouble.length = 0;
    mock.balance = '250.5000';
    mock.readsDown = false;
    mock.readsHang = false;
    server.app.get(SmsProviderService).forgetBalance();
});

describe('the provider key', () => {
    it('sends nothing until the store enters its key', async () => {
        expect(await provider()).toMatchObject({
            code: 'alpha',
            needsKey: true,
            keySet: false,
            canStoreKey: true,
            balance: null,
        });
        const row = await sendAndSettle();
        expect(row).toMatchObject({ status: 'skipped', reason: 'no SMS provider set up' });
        expect(mock.sendCalls).toBe(0);
    });

    it('refuses a key with spaces, and saves a good one encrypted, never returning it', async () => {
        const bad = await adminClient.query(SET_KEY, { apiKey: 'two words' });
        expect(bad.setBdSmsProviderKey).toEqual({ ok: false, error: 'invalid' });

        const saved = await adminClient.query(SET_KEY, { apiKey: ` ${ALPHA_KEY} ` });
        expect(saved.setBdSmsProviderKey).toEqual({ ok: true, error: null });
        const overview = await provider();
        expect(overview).toMatchObject({ keySet: true });
        expect(JSON.stringify(overview)).not.toContain(ALPHA_KEY);

        const [stored] = await server.app
            .get(TransactionalConnection)
            .rawConnection.query(
                `SELECT value::text FROM settings_store_entry WHERE key = 'notifications.smsSecrets'`,
            );
        expect(stored.value).toContain('alpha');
        expect(stored.value).not.toContain(ALPHA_KEY);
        // Not readable through Vendure's own settings API either.
        const viaApi = await adminClient
            .query(gql`
                {
                    getSettingsStoreValue(key: "notifications.smsSecrets")
                }
            `)
            .then(result => JSON.stringify(result))
            .catch(error => String(error));
        expect(viaApi).not.toContain(ALPHA_KEY);
    });

    it('only staff who may change store settings can save a key or send a test', async () => {
        const { createRole } = await adminClient.query(gql`
            mutation {
                createRole(
                    input: { code: "sms-reader", description: "Reads settings", permissions: [ReadSettings] }
                ) {
                    id
                }
            }
        `);
        await adminClient.query(
            gql`
                mutation ($roleId: ID!) {
                    createAdministrator(
                        input: {
                            firstName: "Rina"
                            lastName: "Staff"
                            emailAddress: "rina-sms@example.com"
                            password: "rina-password"
                            roleIds: [$roleId]
                        }
                    ) {
                        id
                    }
                }
            `,
            { roleId: createRole.id },
        );
        const staff = new SimpleGraphQLClient(config, `${core}/admin-api`);
        await staff.asUserWithCredentials('rina-sms@example.com', 'rina-password');
        expect((await staff.query(PROVIDER)).bdSmsProvider.keySet).toBe(true);
        await expect(staff.query(SET_KEY, { apiKey: 'x' })).rejects.toThrow(/permission|authorized/i);
        await expect(staff.query(TEST_SMS, { to: newPhone() })).rejects.toThrow(/permission|authorized/i);
        await expect(staff.query(TEST_EMAIL, { to: 'a@example.com' })).rejects.toThrow(
            /permission|authorized/i,
        );
    });
});

describe('sending', () => {
    it('sends the Bangla "order placed" SMS once, to 8801…, without a sender ID', async () => {
        const phone = newPhone();
        const order = await placePhoneOrder(shopClient, { phone, name: 'রহিম' });
        let sent = mock.sentTo(e164(phone));
        for (let i = 0; i < 100 && sent.length === 0; i += 1) {
            await new Promise(resolve => setTimeout(resolve, 100));
            sent = mock.sentTo(e164(phone));
        }
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ to: `880${phone.slice(1)}`, senderId: null });
        expect(sent[0]!.msg).toMatch(/^রহিম, আপনার অর্ডার #\d+ পেয়েছি।/);
        let row: BdSmsMessage | null = null;
        for (let i = 0; i < 50; i += 1) {
            row = await rows().findOneBy({ orderId: dbId(order.id), event: 'placed' });
            if (row?.status === 'sent') break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        expect(row).toMatchObject({ status: 'sent', providerMessageId: String(sent[0]!.id), attempts: 1 });
    });

    it('uses an approved sender ID; when it is not approved, sends without it and says so', async () => {
        await saveSettings({ senderId: 'RahimShop' });
        mock.approvedSenders.add('RahimShop');
        const masked = await sendAndSettle();
        expect(masked.status).toBe('sent');
        expect(mock.byId(masked.providerMessageId!)).toMatchObject({ senderId: 'RahimShop' });
        expect((await provider()).unmaskedAt).toBeNull();

        mock.approvedSenders.clear();
        const before = mock.sendCalls;
        const unmasked = await sendAndSettle();
        expect(unmasked).toMatchObject({
            status: 'sent',
            reason: 'sent without the sender name',
            attempts: 1,
        });
        // One refused call with the sender ID, one more without.
        expect(mock.sendCalls - before).toBe(2);
        expect(mock.byId(unmasked.providerMessageId!)).toMatchObject({ senderId: null });
        expect((await provider()).unmaskedAt).not.toBeNull();

        // Approved later: the next SMS is masked again and the warning goes.
        mock.approvedSenders.add('RahimShop');
        await sendAndSettle();
        expect((await provider()).unmaskedAt).toBeNull();
    });

    it.each([
        [417, 'the balance is not enough'],
        [416, 'no valid number'],
        [405, 'the API key was refused'],
        [420, 'the content was blocked'],
        [410, 'the account has expired'],
    ])('fails at once on error %i, without trying again', async (code, reason) => {
        const before = mock.sendCalls;
        mock.sendTrouble.push(code);
        const row = await sendAndSettle();
        expect(row).toMatchObject({
            status: 'failed',
            attempts: 1,
            reason: `Alpha SMS error ${code}: ${reason}`,
        });
        expect(mock.sendCalls - before).toBe(1);
    });

    it('fails at once when the balance has run out', async () => {
        mock.balance = '0.1000';
        expect(await sendAndSettle()).toMatchObject({ status: 'failed', attempts: 1 });
    });

    it.each([
        ['the provider’s own server error (409)', 409],
        ['an HTTP 500', 'error500'],
        ['an answer that is not JSON', 'html'],
        ['a timeout', 'hang'],
    ] as const)('tries again after %s and sends once', async (_name, trouble) => {
        mock.sendTrouble.push(trouble, trouble);
        const phone = newPhone();
        const row = await sendAndSettle(phone);
        expect(row).toMatchObject({ status: 'sent', attempts: 3, reason: '' });
        expect(mock.sentTo(e164(phone))).toHaveLength(1);
    });

    it('marks the SMS failed when the provider stays down', async () => {
        // Phase 10's four tries, then failed.
        mock.sendTrouble.push('error500', 'error500', 'error500', 'error500', 'error500');
        const phone = newPhone();
        const row = await sendAndSettle(phone);
        expect(row).toMatchObject({ status: 'failed', attempts: 4 });
        expect(mock.sentTo(e164(phone))).toHaveLength(0);
    });
});

describe('delivery status', () => {
    const later = (index: number) => new Date(Date.now() + DELIVERY_CHECK_AFTER_MS[index]! + 1000);

    it('checks sent SMS when they are due and marks them delivered or failed', async () => {
        const sms = server.app.get(SmsService);
        const delivered = await sendAndSettle();
        const failed = await sendAndSettle();
        const pending = await sendAndSettle();
        // Just sent: nothing is due yet.
        expect(await sms.pollDelivery()).toBe(0);

        mock.byId(delivered.providerMessageId!)!.status = 'Delivered';
        mock.byId(failed.providerMessageId!)!.status = 'Not Delivered';
        expect(await sms.pollDelivery(later(0))).toBeGreaterThanOrEqual(3);
        expect(await rows().findOneByOrFail({ id: delivered.id })).toMatchObject({ status: 'delivered' });
        expect(await rows().findOneByOrFail({ id: failed.id })).toMatchObject({
            status: 'failed',
            reason: 'the provider could not deliver it',
        });
        expect(await rows().findOneByOrFail({ id: pending.id })).toMatchObject({
            status: 'sent',
            deliveryChecks: 1,
        });

        // The one still "sent" is not asked about again until its next check is due.
        expect(await sms.pollDelivery(later(0))).toBe(0);
        mock.byId(pending.providerMessageId!)!.status = 'DELIVERED';
        await sms.pollDelivery(later(1));
        expect(await rows().findOneByOrFail({ id: pending.id })).toMatchObject({ status: 'delivered' });
    });

    it('stops a run when the provider cannot be reached, and checks again next time', async () => {
        const sms = server.app.get(SmsService);
        const row = await sendAndSettle();
        mock.readsDown = true;
        expect(await sms.pollDelivery(later(0))).toBe(0);
        expect(await rows().findOneByOrFail({ id: row.id })).toMatchObject({
            status: 'sent',
            deliveryChecks: 0,
        });
        mock.readsDown = false;
        mock.byId(row.providerMessageId!)!.status = 'Delivered';
        await sms.pollDelivery(later(0));
        expect(await rows().findOneByOrFail({ id: row.id })).toMatchObject({ status: 'delivered' });
    });

    const report = (secret: string, body: unknown) =>
        fetch(`${core}/bd-sms/delivery-report/${secret}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });

    it('takes a delivery report with the right secret, once', async () => {
        const row = await sendAndSettle();
        const body = { request_id: Number(row.providerMessageId), status: 'Delivered' };

        const wrong = await report('wrong-secret', body);
        expect(wrong.status).toBe(403);
        expect(await rows().findOneByOrFail({ id: row.id })).toMatchObject({ status: 'sent' });

        const good = await report(WEBHOOK_SECRET, body);
        expect(good.status).toBe(200);
        expect(await rows().findOneByOrFail({ id: row.id })).toMatchObject({ status: 'delivered' });

        // The same report again, and a later "failed" one, change nothing.
        expect((await report(WEBHOOK_SECRET, body)).status).toBe(200);
        expect((await report(WEBHOOK_SECRET, { ...body, status: 'Not Delivered' })).status).toBe(200);
        expect(await rows().findOneByOrFail({ id: row.id })).toMatchObject({
            status: 'delivered',
            reason: '',
        });
    });

    it('reads the report API’s own shape, and ignores what it cannot read', async () => {
        const row = await sendAndSettle();
        const shaped = {
            error: 0,
            data: {
                request_id: Number(row.providerMessageId),
                recipients: [{ number: '8801700000000', status: 'Failed' }],
            },
        };
        expect((await report(WEBHOOK_SECRET, { hello: 'world' })).status).toBe(200);
        expect((await report(WEBHOOK_SECRET, { request_id: 999_999, status: 'Delivered' })).status).toBe(200);
        expect(await rows().findOneByOrFail({ id: row.id })).toMatchObject({ status: 'sent' });
        expect((await report(WEBHOOK_SECRET, shaped)).status).toBe(200);
        expect(await rows().findOneByOrFail({ id: row.id })).toMatchObject({ status: 'failed' });
    });
});

describe('balance', () => {
    it('shows the balance in poisha, asks the provider only now and then, and warns when it is low', async () => {
        expect(await provider()).toMatchObject({
            balance: 25_050,
            low: false,
            lowBalance: 10_000,
            balanceFailed: false,
        });
        // Cached: a change at the provider shows after the next check.
        mock.balance = '50.0000';
        expect(await provider()).toMatchObject({ balance: 25_050, low: false });
        server.app.get(SmsProviderService).forgetBalance();
        expect(await provider()).toMatchObject({ balance: 5_000, low: true });

        // The store's own warning level; 0 turns the warning off.
        await saveSettings({ lowBalance: 4_000 });
        expect(await provider()).toMatchObject({ low: false, lowBalance: 4_000 });
        await saveSettings({ lowBalance: 0 });
        mock.balance = '0.0000';
        server.app.get(SmsProviderService).forgetBalance();
        expect(await provider()).toMatchObject({ balance: 0, low: false });
    });

    it('says so when the provider does not answer, and never fails the screen', async () => {
        mock.readsDown = true;
        expect(await provider()).toMatchObject({ balance: null, balanceFailed: true, low: false });
        mock.readsDown = false;
        mock.readsHang = true;
        server.app.get(SmsProviderService).forgetBalance();
        expect(await provider()).toMatchObject({ balance: null, balanceFailed: true });
    });
});

describe('test SMS', () => {
    it('refuses a number that is not a Bangladeshi mobile', async () => {
        for (const to of ['+14155550123', '029876543', 'hello']) {
            const { sendBdTestSms } = await adminClient.query(TEST_SMS, { to });
            expect(sendBdTestSms).toEqual({ message: null, error: 'invalidPhone' });
        }
    });

    it('goes through the outbox, shows the phone masked, and its status changes', async () => {
        const phone = newPhone();
        const { sendBdTestSms } = await adminClient.query(TEST_SMS, { to: phone, language: 'bn' });
        expect(sendBdTestSms.error).toBeNull();
        expect(sendBdTestSms.message).toMatchObject({ event: 'test', segments: 1, status: 'queued' });
        expect(sendBdTestSms.message.to).not.toContain(phone.slice(1));
        expect(sendBdTestSms.message.body).toMatch(/পরীক্ষামূলক এসএমএস/);

        const id = sendBdTestSms.message.id as string;
        const listed = async () =>
            (
                (await adminClient.query(TEST_MESSAGES)).bdSmsTestMessages as Array<{
                    id: string;
                    to: string;
                    status: string;
                }>
            ).find(message => message.id === id)!;
        for (let i = 0; i < 100 && (await listed()).status !== 'sent'; i += 1) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        const sent = await listed();
        expect(sent.status).toBe('sent');
        expect(sent.to).not.toContain(phone.slice(1));

        // A few seconds after sending, looking at the list asks the provider.
        const row = await rows().findOneByOrFail({ id: dbId(id) });
        mock.byId(row.providerMessageId!)!.status = 'Delivered';
        await rows().update(dbId(id), { sentAt: new Date(Date.now() - 10_000) });
        expect((await listed()).status).toBe('delivered');
    });

    it('keeps to the daily limit for one phone', async () => {
        await saveSettings({ caps: { perPhonePerDay: 1, perStorePerDay: 2000 } });
        const phone = newPhone();
        expect((await adminClient.query(TEST_SMS, { to: phone })).sendBdTestSms.error).toBeNull();
        expect((await adminClient.query(TEST_SMS, { to: phone })).sendBdTestSms).toEqual({
            message: null,
            error: 'limit',
        });
    });
});

describe('test email', () => {
    it('refuses a placeholder or malformed address', async () => {
        for (const [to, error] of [
            ['8801712345678@phone.invalid', 'placeholder'],
            ['not-an-email', 'invalid'],
            ['', 'invalid'],
        ]) {
            const { sendBdTestEmail } = await adminClient.query(TEST_EMAIL, { to });
            expect(sendBdTestEmail).toEqual({ ok: false, error });
        }
        expect(emails).toHaveLength(0);
    });

    it('sends through the configured transport', async () => {
        expect((await provider()).emailConfigured).toBe(true);
        const { sendBdTestEmail } = await adminClient.query(TEST_EMAIL, {
            to: 'owner@example.com',
            language: 'bn',
        });
        expect(sendBdTestEmail).toEqual({ ok: true, error: null });
        expect(emails).toHaveLength(1);
        expect(emails[0]).toMatchObject({
            recipient: 'owner@example.com',
            from: '"Rahim Fashion" <noreply@example.com>',
            subject: 'পরীক্ষামূলক ইমেইল',
        });
    });

    it('says clearly when SMTP is not set up, or when sending fails', async () => {
        const none = new TestEmailService({ driver: new LogSmsDriver() });
        expect(await none.send('owner@example.com', 'en')).toBe('notConfigured');
        const broken = new TestEmailService({
            driver: new LogSmsDriver(),
            email: {
                transport: {
                    type: 'testing',
                    onSend: () => {
                        throw new Error('Invalid login for owner@example.com');
                    },
                },
                from: 'noreply@example.com',
            },
        });
        expect(await broken.send('owner@example.com', 'en')).toBe('failed');
    });
});

describe('secrets and personal data', () => {
    it('never writes the API key, or a full phone number, to the log', () => {
        const all = logLines.join('\n');
        // The key travels in the query string of the balance and report calls: logged URLs have it redacted.
        expect(all).toContain('api_key=%5BREDACTED%5D');
        expect(all).not.toContain(ALPHA_KEY);
        expect(all).not.toContain(WEBHOOK_SECRET);
        expect(all).not.toMatch(/8801716\d{6}/);
        expect(all).not.toContain('owner@example.com');
    });
});
