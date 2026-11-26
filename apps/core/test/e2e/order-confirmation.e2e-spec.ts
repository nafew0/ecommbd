import { defaultFraudSettings, type FraudSettings } from '@ecommbd/shared';
import { RequestContextService, SettingsStoreService, TransactionalConnection, User } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { StoreSettingsService } from '../../src/plugins/bd-core';
import { PRIVACY_POLICY_TEMPLATE_V1 } from '../../src/plugins/bd-core/settings/policy-templates';
import { DHAKA, placePhoneOrder, prepareCheckout, TRANSITION } from '../support/checkout';
import { createStaff, forbidden, roleIds, staffApi } from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

/**
 * Order confirmation services I (roadmap phase 28): the order limit per device (fraud-guard) and
 * the address clean-up (bd-address-check), with the AI fallback at a mock of OpenRouter.
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3151;
/** The mock OpenRouter: answers chat completions from `aiAnswers`, keeps what it was sent. */
const AI_PORT = 3152;
const SECRET = 'test-preview-secret-0123456789abcdef';
const aiSeen: Array<{ authorization?: string; user: string; system: string; model: string }> = [];
const aiAnswers = new Map<string, string>([
    ['Board Bazar', '{"district": "Gazipur", "thana": "Gazipur Sadar"}'],
    ['Gotham', '{"district": "Gazipur", "thana": "Gotham Heights"}'],
]);
let aiServer: Server;

const { server, adminClient, shopClient } = createTestEnvironment(
    createTestConfig(
        PORT,
        {},
        {
            addressAi: {
                apiKey: 'sk-or-e2e',
                baseUrl: `http://127.0.0.1:${AI_PORT}/api/v1`,
                timeoutMs: 3000,
            },
        },
    ),
);
const staff = staffApi(PORT);

const SAVE_FRAUD = gql`
    mutation ($input: JSON!) {
        updateBdFraudSettings(input: $input) {
            settings
            errors {
                path
                code
            }
        }
    }
`;
const CHECK_FIELDS = `
    current { street area districtId thanaId }
    suggestion { districtId thanaId street confidence reasons source }
`;
const CHECK = gql`
    query ($orderId: ID!) {
        bdAddressCheck(orderId: $orderId) { ${CHECK_FIELDS} }
    }
`;
const APPLY = gql`
    mutation ($orderId: ID!, $input: BdAddressFixInput!, $source: String) {
        applyBdAddressFix(orderId: $orderId, input: $input, source: $source) {
            error
            order {
                id
                totalWithTax
                shippingWithTax
                shippingAddress {
                    streetLine1
                    city
                    province
                    customFields {
                        districtId
                        thanaId
                        area
                    }
                }
            }
        }
    }
`;
const DISMISS = gql`
    mutation ($orderId: ID!) {
        dismissBdAddressCheck(orderId: $orderId) {
            error
        }
    }
`;
const HISTORY = gql`
    query ($id: ID!) {
        order(id: $id) {
            history(options: { filter: { type: { eq: "BD_ADDRESS_FIX" } } }) {
                items {
                    type
                    data
                    administrator {
                        id
                    }
                }
            }
        }
    }
`;
const ORDERS_TO_CHECK = gql`
    query {
        bdOrders(addressCheck: true, take: 100) {
            items {
                id
            }
        }
    }
`;
const MANUAL = gql`
    mutation ($input: BdManualOrderInput!) {
        createBdManualOrder(input: $input) {
            ... on Order {
                id
                code
            }
            ... on BdManualOrderError {
                reason
                message
            }
        }
    }
`;
const CANCEL = gql`
    mutation ($orderId: ID!) {
        cancelBdOrder(input: { orderId: $orderId, reason: "fake" }) {
            __typename
        }
    }
`;

let phoneSuffix = 2800;
const newPhone = () => `01718${String(++phoneSuffix).padStart(6, '0')}`;
const newDevice = () => randomBytes(16).toString('base64url');
const raw = () => server.app.get(TransactionalConnection).rawConnection;
/** The database ID behind a test API ID (`T_12` → 12). */
const dbId = (id: string) => Number(String(id).replace(/^T_/, ''));

async function fraudSettings(patch: (s: FraudSettings) => Partial<FraudSettings> = () => ({})) {
    const settings = defaultFraudSettings();
    const { updateBdFraudSettings } = await adminClient.query(SAVE_FRAUD, {
        input: { ...settings, ...patch(settings) },
    });
    expect(updateBdFraudSettings.errors).toEqual([]);
}

/** A web order up to the move to payment, from one browser (its device ID in the header). */
async function readyFromDevice(device: string | null, phone = newPhone()) {
    await shopClient.asAnonymousUser();
    shopClient.setHeader('x-bd-device', device);
    try {
        await prepareCheckout(shopClient, { phone });
        const { transitionOrderToState } = await shopClient.query(TRANSITION, { state: 'ArrangingPayment' });
        return transitionOrderToState as { id?: string; state?: string; transitionError?: string };
    } finally {
        shopClient.setHeader('x-bd-device', null);
    }
}

async function placeFromDevice(
    device: string | null,
    input: Parameters<typeof placePhoneOrder>[1] = { phone: newPhone() },
) {
    shopClient.setHeader('x-bd-device', device);
    try {
        return await placePhoneOrder(shopClient, input);
    } finally {
        shopClient.setHeader('x-bd-device', null);
    }
}

beforeAll(async () => {
    aiServer = createServer((request, response) => {
        let body = '';
        request.on('data', chunk => (body += chunk));
        request.on('end', () => {
            const parsed = JSON.parse(body) as {
                model: string;
                messages: Array<{ role: string; content: string }>;
            };
            const user = parsed.messages.find(message => message.role === 'user')?.content ?? '';
            aiSeen.push({
                authorization: request.headers.authorization,
                user,
                system: parsed.messages[0]?.content ?? '',
                model: parsed.model,
            });
            const key = [...aiAnswers.keys()].find(word => user.includes(word));
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(
                JSON.stringify({
                    choices: [
                        { message: { content: key ? aiAnswers.get(key) : '{"district": "", "thana": ""}' } },
                    ],
                }),
            );
        });
    });
    await new Promise<void>(resolve => aiServer.listen(AI_PORT, '127.0.0.1', resolve));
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
    aiServer.closeAllConnections();
    await new Promise(resolve => aiServer.close(resolve));
});

beforeEach(async () => {
    await adminClient.asSuperAdmin();
    // The limits per phone are off, so only the device counts.
    await fraudSettings(s => ({ velocity: { ...s.velocity, maxOrdersPerPhonePerDay: 0 } }));
});

describe('order limit per device', () => {
    it('defaults to 3 orders in 24 hours, saved with the fraud settings and checked', async () => {
        expect(defaultFraudSettings().device).toEqual({ maxOrders: 3, windowHours: 24 });
        const { bdFraudSettings } = await adminClient.query(gql`
            {
                bdFraudSettings
            }
        `);
        expect(bdFraudSettings.device).toEqual({ maxOrders: 3, windowHours: 24 });
        const { updateBdFraudSettings } = await adminClient.query(SAVE_FRAUD, {
            input: { ...defaultFraudSettings(), device: { maxOrders: 51, windowHours: 0 } },
        });
        expect(updateBdFraudSettings.errors).toEqual([
            { path: 'device.maxOrders', code: 'invalid' },
            { path: 'device.windowHours', code: 'invalid' },
        ]);
    });

    it('refuses the N+1th order from one device with the phase 11 message; other devices order', async () => {
        await fraudSettings(s => ({
            velocity: { ...s.velocity, maxOrdersPerPhonePerDay: 0 },
            device: { maxOrders: 2, windowHours: 24 },
        }));
        const device = newDevice();
        await placeFromDevice(device);
        await placeFromDevice(device);
        // A third phone, the same browser: refused, in the shopper's language.
        const refused = await readyFromDevice(device);
        expect(refused.transitionError).toBe(
            'You have placed several orders today. Please call or message us to order more.',
        );
        shopClient.setHeader('x-bd-device', device);
        const { transitionOrderToState: bangla } = await shopClient.query(
            TRANSITION,
            { state: 'ArrangingPayment' },
            { languageCode: 'bn' },
        );
        shopClient.setHeader('x-bd-device', null);
        expect(bangla.transitionError).toBe(
            'আজ আপনি কয়েকটি অর্ডার করেছেন। আরও অর্ডার করতে আমাদের কল বা মেসেজ করুন।',
        );
        // Another browser, and a request without a device ID (no limit to apply), go through.
        expect((await readyFromDevice(newDevice())).state).toBe('ArrangingPayment');
        expect((await readyFromDevice(null)).state).toBe('ArrangingPayment');
        // 0 turns the limit off.
        await fraudSettings(s => ({
            velocity: { ...s.velocity, maxOrdersPerPhonePerDay: 0 },
            device: { maxOrders: 0, windowHours: 24 },
        }));
        expect((await readyFromDevice(device)).state).toBe('ArrangingPayment');
    });

    it('counts only placed, not cancelled orders within the window', async () => {
        await fraudSettings(s => ({
            velocity: { ...s.velocity, maxOrdersPerPhonePerDay: 0 },
            device: { maxOrders: 1, windowHours: 6 },
        }));
        const device = newDevice();
        const first = await placeFromDevice(device);
        expect((await readyFromDevice(device)).transitionError).toMatch(/several orders/);
        // Seven hours later the window has passed.
        await raw().query(
            `UPDATE "order" SET "orderPlacedAt" = "orderPlacedAt" - interval '7 hours' WHERE id = $1`,
            [dbId(first.id)],
        );
        const second = await placeFromDevice(device);
        expect((await readyFromDevice(device)).transitionError).toMatch(/several orders/);
        // A cancelled order doesn't count.
        expect((await adminClient.query(CANCEL, { orderId: second.id })).cancelBdOrder.__typename).toBe(
            'Order',
        );
        expect((await readyFromDevice(device)).state).toBe('ArrangingPayment');
    });

    it('keeps only a keyed hash of the device ID on the order, never the ID', async () => {
        const device = newDevice();
        const order = await placeFromDevice(device);
        const [row] = await raw().query(
            `SELECT "customFieldsDevicehash" AS hash FROM "order" WHERE id = $1`,
            [dbId(order.id)],
        );
        expect(row.hash).toBe(createHmac('sha256', SECRET).update(`order-device:${device}`).digest('hex'));
        const [{ count }] = await raw().query(
            `SELECT COUNT(*)::int AS count FROM "order" o WHERE row_to_json(o)::text LIKE '%' || $1 || '%'`,
            [device],
        );
        expect(count).toBe(0);
        // A malformed ID is ignored (no hash, no limit).
        const other = await placeFromDevice('not a device id');
        const [plain] = await raw().query(
            `SELECT "customFieldsDevicehash" AS hash FROM "order" WHERE id = $1`,
            [dbId(other.id)],
        );
        expect(plain.hash).toBeNull();
    });

    it('never limits staff orders (manual and phone orders)', async () => {
        await fraudSettings(s => ({
            velocity: { ...s.velocity, maxOrdersPerPhonePerDay: 0 },
            device: { maxOrders: 1, windowHours: 24 },
        }));
        const device = newDevice();
        await placeFromDevice(device);
        adminClient.setHeader('x-bd-device', device);
        try {
            for (let i = 0; i < 2; i++) {
                const { createBdManualOrder } = await adminClient.query(MANUAL, {
                    input: {
                        customer: { name: 'রহিমা খাতুন', phone: newPhone() },
                        address: { districtId: DHAKA, thanaId: 'BD3026M26', streetLine1: 'বাসা ৭, রোড ২' },
                        lines: [{ variantId: 'T_1', quantity: 1 }],
                        payment: { type: 'cod' },
                        source: 'phone',
                    },
                });
                expect(createBdManualOrder.code).toBeTruthy();
            }
        } finally {
            adminClient.setHeader('x-bd-device', null);
        }
    });
});

describe('address clean-up', () => {
    // Dhaka's delivery needs a listed thana (city or suburb rates), so these orders are outside Dhaka.
    const KUSHTIA = 'BD4050';
    const KUSHTIA_MIRPUR = 'BD40500094';
    const GAZIPUR = 'BD3033';

    /** A web order whose thana is "Other / not listed", with the place typed in the area. */
    async function otherThanaOrder(districtId: string, streetLine1: string, area: string) {
        const order = await placeFromDevice(null, {
            phone: newPhone(),
            districtId,
            thanaId: 'other',
            area,
            streetLine1,
            name: 'করিম মিয়া',
        });
        return order.id as string;
    }

    it('suggests from the rules, confirms with the address checks, and keeps the old and new in the history', async () => {
        const orderId = await otherThanaOrder(KUSHTIA, 'House 5, Road 3, Mirpur, Kushtia', 'Mirpur');
        const { bdAddressCheck } = await adminClient.query(CHECK, { orderId });
        expect(bdAddressCheck).toEqual({
            current: {
                street: 'House 5, Road 3, Mirpur, Kushtia',
                area: 'Mirpur',
                districtId: KUSHTIA,
                thanaId: 'other',
            },
            suggestion: {
                districtId: KUSHTIA,
                thanaId: KUSHTIA_MIRPUR,
                street: 'House 5, Road 3',
                confidence: 'high',
                reasons: ['districtGiven', 'thanaNamed'],
                source: 'rules',
            },
        });
        const { order: before } = await adminClient.query(
            gql`
                query ($id: ID!) {
                    order(id: $id) {
                        totalWithTax
                        shippingWithTax
                    }
                }
            `,
            { id: orderId },
        );
        // The address checks run on the input (ADDRESS_ARGS): a thana of another district is refused.
        await expect(
            adminClient.query(APPLY, {
                orderId,
                input: {
                    streetLine1: 'House 5',
                    customFields: { districtId: KUSHTIA, thanaId: 'BD3026M26' },
                },
            }),
        ).rejects.toThrow(/thana/i);
        // "Other" without the area is refused too.
        await expect(
            adminClient.query(APPLY, {
                orderId,
                input: { streetLine1: 'House 5', customFields: { districtId: KUSHTIA, thanaId: 'other' } },
            }),
        ).rejects.toThrow();
        const { applyBdAddressFix } = await adminClient.query(APPLY, {
            orderId,
            source: 'rules',
            input: {
                streetLine1: 'House 5, Road 3',
                customFields: { districtId: KUSHTIA, thanaId: KUSHTIA_MIRPUR, area: 'Mirpur' },
            },
        });
        expect(applyBdAddressFix.error).toBeNull();
        // The address changed; the money didn't.
        expect(applyBdAddressFix.order).toMatchObject({
            totalWithTax: before.totalWithTax,
            shippingWithTax: before.shippingWithTax,
            shippingAddress: {
                streetLine1: 'House 5, Road 3',
                city: 'Mirpur',
                province: 'Kushtia',
                customFields: { districtId: KUSHTIA, thanaId: KUSHTIA_MIRPUR, area: 'Mirpur' },
            },
        });
        const { order } = await adminClient.query(HISTORY, { id: orderId });
        expect(order.history.items).toEqual([
            {
                type: 'BD_ADDRESS_FIX',
                administrator: { id: expect.any(String) },
                data: {
                    action: 'fixed',
                    source: 'rules',
                    before: {
                        street: 'House 5, Road 3, Mirpur, Kushtia',
                        area: 'Mirpur',
                        districtId: KUSHTIA,
                        thanaId: 'other',
                    },
                    after: {
                        street: 'House 5, Road 3',
                        area: 'Mirpur',
                        districtId: KUSHTIA,
                        thanaId: KUSHTIA_MIRPUR,
                    },
                },
            },
        ]);
        // Resolved: nothing to check any more, and the same address again changes nothing.
        expect((await adminClient.query(CHECK, { orderId })).bdAddressCheck).toBeNull();
        const again = await adminClient.query(APPLY, {
            orderId,
            input: {
                streetLine1: 'House 5, Road 3',
                customFields: { districtId: KUSHTIA, thanaId: KUSHTIA_MIRPUR, area: 'Mirpur' },
            },
        });
        expect(again.applyBdAddressFix.error).toBe('NOTHING_CHANGED');
    });

    it('asks the AI when the rules only guess, sending the address text only, and checks its answer', async () => {
        aiSeen.length = 0;
        const orderId = await otherThanaOrder(GAZIPUR, 'House 9, Block C', 'Board Bazar');
        const { bdAddressCheck } = await adminClient.query(CHECK, { orderId });
        expect(bdAddressCheck.suggestion).toEqual({
            districtId: GAZIPUR,
            thanaId: 'BD30330030',
            street: 'House 9, Block C',
            confidence: 'medium',
            reasons: ['aiSuggestion'],
            source: 'ai',
        });
        expect(aiSeen).toHaveLength(1);
        expect(aiSeen[0]).toMatchObject({
            authorization: 'Bearer sk-or-e2e',
            user: 'House 9, Block C, Board Bazar, Gazipur',
            model: 'anthropic/claude-haiku-5.5',
        });
        // No name, phone or order number went out.
        expect(JSON.stringify(aiSeen)).not.toMatch(/করিম|01718|\+880/);
        // Asked once per address: the page asking again uses the answer it has.
        await adminClient.query(CHECK, { orderId });
        expect(aiSeen).toHaveLength(1);

        // A thana the model made up is dropped: the rules' guess (the district alone) stays.
        const madeUp = await otherThanaOrder(GAZIPUR, 'Flat 2, Gotham Tower', 'Gotham');
        expect((await adminClient.query(CHECK, { orderId: madeUp })).bdAddressCheck.suggestion).toEqual({
            districtId: GAZIPUR,
            thanaId: null,
            street: 'Flat 2, Gotham Tower',
            confidence: 'low',
            reasons: ['districtGiven', 'noThana'],
            source: 'rules',
        });
    });

    it('shows a role that masks contacts address parts only, and only Edit order may change them', async () => {
        const orderId = await otherThanaOrder(KUSHTIA, 'House 5, Road 3', 'Mirpur');
        const roles = await roleIds(adminClient);
        await createStaff(adminClient, {
            name: 'Packer',
            email: 'packer28@example.com',
            roleId: roles.packer!,
        });
        const token = await staff.signIn('packer28@example.com');
        const seen = await staff.call(
            `query ($orderId: ID!) { bdAddressCheck(orderId: $orderId) { ${CHECK_FIELDS} } }`,
            { orderId },
            token,
        );
        expect(seen.errors).toBeUndefined();
        expect(seen.data.bdAddressCheck.suggestion.thanaId).toBe(KUSHTIA_MIRPUR);
        expect(JSON.stringify(seen.data)).not.toMatch(/\+880|01718|@|করিম/);
        const applied = await staff.call(
            `mutation ($orderId: ID!) { applyBdAddressFix(orderId: $orderId, input: { streetLine1: "House 5", customFields: { districtId: "${KUSHTIA}", thanaId: "${KUSHTIA_MIRPUR}" } }) { error } }`,
            { orderId },
            token,
        );
        expect(forbidden(applied)).toBe(true);
        const dismissed = await staff.call(
            `mutation ($orderId: ID!) { dismissBdAddressCheck(orderId: $orderId) { error } }`,
            { orderId },
            token,
        );
        expect(forbidden(dismissed)).toBe(true);
    });

    it('lists addresses to check, dismisses one with a history line, and leaves closed orders alone', async () => {
        const toCheck = await otherThanaOrder(KUSHTIA, 'Village Charpara', 'Charpara');
        const listed = async () =>
            ((await adminClient.query(ORDERS_TO_CHECK)).bdOrders.items as Array<{ id: string }>).map(
                item => item.id,
            );
        expect(await listed()).toContain(toCheck);
        const resolved = (await placeFromDevice(null, { phone: newPhone() })).id as string;
        expect(await listed()).not.toContain(resolved);
        expect((await adminClient.query(CHECK, { orderId: resolved })).bdAddressCheck).toBeNull();

        expect(
            (await adminClient.query(DISMISS, { orderId: toCheck })).dismissBdAddressCheck.error,
        ).toBeNull();
        expect((await adminClient.query(CHECK, { orderId: toCheck })).bdAddressCheck).toBeNull();
        expect(await listed()).not.toContain(toCheck);
        const { order } = await adminClient.query(HISTORY, { id: toCheck });
        expect(order.history.items.map((item: { data: unknown }) => item.data)).toEqual([
            { action: 'dismissed' },
        ]);

        const cancelled = await otherThanaOrder(KUSHTIA, 'House 1, Road 1', 'Mirpur');
        await adminClient.query(CANCEL, { orderId: cancelled });
        expect((await adminClient.query(CHECK, { orderId: cancelled })).bdAddressCheck).toBeNull();
        const { applyBdAddressFix } = await adminClient.query(APPLY, {
            orderId: cancelled,
            input: { streetLine1: 'House 1', customFields: { districtId: KUSHTIA, thanaId: KUSHTIA_MIRPUR } },
        });
        expect(applyBdAddressFix).toEqual({ error: 'NOT_EDITABLE', order: null });
        expect((await adminClient.query(DISMISS, { orderId: 'T_999999' })).dismissBdAddressCheck.error).toBe(
            'NOT_FOUND',
        );
    });
});

describe('the privacy policy discloses the device ID', () => {
    it('is in the template for new stores, and replaces the old template only where untouched', async () => {
        const { bdStoreSettings } = await adminClient.query(gql`
            {
                bdStoreSettings {
                    settings
                }
            }
        `);
        expect(bdStoreSettings.settings.policies.privacyPolicy.en).toContain(
            'we keep a device ID in your browser',
        );
        expect(bdStoreSettings.settings.policies.privacyPolicy.bn).toContain('ডিভাইস আইডি');

        const user = await raw()
            .getRepository(User)
            .findOneOrFail({ where: { identifier: 'superadmin' }, relations: { roles: { channels: true } } });
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', user });
        const store = server.app.get(SettingsStoreService);
        const service = server.app.get(StoreSettingsService);
        const current = await service.get(ctx);
        // A store on the old, untouched template gets the new one.
        await store.set(ctx, 'bdStore.settings', {
            ...current,
            policies: {
                ...current.policies,
                privacyPolicy: { ...PRIVACY_POLICY_TEMPLATE_V1, isTemplate: true },
            },
        } as never);
        expect(await service.refreshPrivacyTemplate(ctx)).toBe(true);
        expect((await service.get(ctx)).policies.privacyPolicy.en).toContain('device ID');
        // A policy the merchant wrote stays as it is.
        await store.set(ctx, 'bdStore.settings', {
            ...current,
            policies: {
                ...current.policies,
                privacyPolicy: { bn: 'আমাদের নীতি', en: 'Our policy', isTemplate: false },
            },
        } as never);
        expect(await service.refreshPrivacyTemplate(ctx)).toBe(false);
        expect((await service.get(ctx)).policies.privacyPolicy.en).toBe('Our policy');
        await store.set(ctx, 'bdStore.settings', current as never);
    });
});
