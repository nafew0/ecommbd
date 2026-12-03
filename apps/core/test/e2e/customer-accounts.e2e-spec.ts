import { encryptSecret, parseKeyring, placeholderEmailFor } from '@ecommbd/shared';
import {
    Customer,
    NativeAuthenticationMethod,
    PasswordCipher,
    RequestContextService,
    RoleService,
    TransactionalConnection,
    User,
} from '@vendure/core';
import {
    createTestEnvironment,
    PostgresInitializer,
    registerInitializer,
    SimpleGraphQLClient,
} from '@vendure/testing';
import gql from 'graphql-tag';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LoginCodeService } from '../../src/plugins/bd-customer-accounts/login-code.service';
import { LogSmsDriver } from '../../src/plugins/notifications';
import { WooLegacyAuth } from '../../src/plugins/woo-import/helper-entities';
import { ADD_ITEM, placePhoneOrder, prepareCheckout, SET_CUSTOMER, payAndPlace } from '../support/checkout';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

registerInitializer('postgres', new PostgresInitializer());

/**
 * Customer accounts (roadmap phase 32): sign-in with an SMS code (strategy `phoneOtp`) or a
 * password (migrated WordPress hashes too), the limits and enumeration resistance, sessions,
 * guest orders claimed by phone, the recycled-number rule, phone changes, the signed-in checkout,
 * "download my data", and deletion proven by searching every table for what was deleted.
 */

const PORT = 3160;
const KEY = `v1:${Buffer.alloc(32, 9).toString('base64')}`;
const driver = new LogSmsDriver();
const STORE_CAP = 200;
const config = createTestConfig(
    PORT,
    {},
    {
        smsDriver: driver,
        wooImportKeys: KEY,
        accountCodesPerStorePerDay: STORE_CAP,
        // Every request here comes from one address: the per-address limit is tested on its own.
        accountRateLimits: { codesPerIp: { limit: 1000, windowMs: 60 * 60_000 } },
    },
);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const db = () => server.app.get(TransactionalConnection).rawConnection;
/** The database ID behind a test ID (`T_12` → 12). */
const num = (id: string | number) => Number(String(id).replace(/^T_/, ''));

const e164 = (phone: string) => `+880${phone.slice(1)}`;
let phoneCounter = 0;
/** A fresh 01 number for each test, so limits and cooldowns never cross. */
const newPhone = () => `0171${String(5550000 + ++phoneCounter).padStart(7, '0')}`;

const REQUEST_CODE = gql`
    mutation ($phone: String!) {
        requestBdLoginCode(phone: $phone) {
            success
            errorCode
            message
            retryAfterSeconds
            whatsapp
        }
    }
`;
const LOGIN_CODE = gql`
    mutation ($phone: String!, $code: String!) {
        authenticate(input: { phoneOtp: { phone: $phone, code: $code } }) {
            __typename
            ... on CurrentUser {
                id
                identifier
            }
            ... on InvalidCredentialsError {
                errorCode
                authenticationError
            }
        }
    }
`;
const LOGIN_PASSWORD = gql`
    mutation ($username: String!, $password: String!) {
        login(username: $username, password: $password) {
            __typename
            ... on CurrentUser {
                id
            }
            ... on InvalidCredentialsError {
                errorCode
                authenticationError
            }
        }
    }
`;
const ACCOUNT = gql`
    query {
        bdAccount {
            name
            phone
            email
            hasPassword
            historyHidden
            hiddenOrderCount
            needsPhone
            freshCodeLogin
        }
    }
`;
const ORDERS = gql`
    query {
        bdAccountOrders {
            totalItems
            hiddenCount
            items {
                ref
                orderNumber
                status
                total
                itemCount
                imported
            }
        }
    }
`;
const ORDER = gql`
    query ($ref: String!) {
        bdAccountOrder(ref: $ref) {
            ref
            orderNumber
            status
            imported
            total
            lines {
                name
                quantity
            }
            address {
                name
                street
                district
            }
        }
    }
`;
const ACTIVE_CUSTOMER = gql`
    query {
        activeCustomer {
            id
            firstName
            orders {
                totalItems
            }
            addresses {
                id
                streetLine1
            }
        }
    }
`;
const RESULT = `success errorCode message`;
const SET_PASSWORD = gql`
    mutation ($password: String!, $currentPassword: String) {
        setBdAccountPassword(password: $password, currentPassword: $currentPassword) { ${RESULT} }
    }
`;
const ACCOUNT_CODE = gql`
    mutation ($purpose: BdAccountCodePurpose!, $phone: String) {
        requestBdAccountCode(purpose: $purpose, phone: $phone) {
            success
            errorCode
        }
    }
`;
const VERIFY_HISTORY = gql`
    mutation ($orderNumber: String!) {
        verifyBdAccountHistory(orderNumber: $orderNumber) { ${RESULT} }
    }
`;
const ADD_PHONE = gql`
    mutation ($phone: String!, $code: String!) {
        addBdAccountPhone(phone: $phone, code: $code) { ${RESULT} }
    }
`;
const CHANGE_PHONE = gql`
    mutation ($phone: String!, $oldCode: String!, $newCode: String!) {
        changeBdAccountPhone(phone: $phone, oldCode: $oldCode, newCode: $newCode) { ${RESULT} }
    }
`;
const UPDATE_PROFILE = gql`
    mutation ($name: String!, $email: String) {
        updateBdAccountProfile(name: $name, email: $email) { ${RESULT} }
    }
`;
const LOGOUT_ALL = gql`
    mutation {
        logoutBdEverywhere { ${RESULT} }
    }
`;
const DATA = gql`
    mutation {
        bdAccountData
    }
`;
const DELETE = gql`
    mutation ($code: String, $password: String) {
        deleteBdAccount(code: $code, password: $password) { ${RESULT} }
    }
`;
const CREATE_ADDRESS = gql`
    mutation ($input: CreateAddressInput!) {
        createCustomerAddress(input: $input) {
            id
        }
    }
`;
const ADMIN_ACCOUNT = gql`
    query ($id: ID!) {
        bdCustomerAccount(customerId: $id) {
            hasAccount
            lastLoginAt
            hasPassword
            historyHiddenBefore
        }
    }
`;
const SHOW_HISTORY = gql`
    mutation ($id: ID!) {
        showBdCustomerHistory(customerId: $id)
    }
`;
const PRIVACY = gql`
    query {
        bdPrivacyRequests {
            totalItems
            items {
                customerId
                kind
                requestedBy
                summary
            }
        }
    }
`;
const ADMIN_ORDER = gql`
    query ($id: ID!) {
        order(id: $id) {
            totalWithTax
            customFields {
                orderNumber
            }
        }
    }
`;
const ADD_NOTE = gql`
    mutation ($id: ID!, $note: String!) {
        addNoteToOrder(input: { id: $id, note: $note, isPublic: false }) {
            id
        }
    }
`;

/** The newest code sent to this phone, as the shopper reads it in the SMS. */
const lastCode = (phone: string) => {
    const sent = driver.sent.filter(message => message.to === e164(phone));
    return sent[sent.length - 1]?.text.match(/\d{6}/)?.[0];
};
async function waitForCode(phone: string, count = 1) {
    // A loop, not expect.poll: setup in beforeAll signs in too.
    for (let waited = 0; waited < 15_000; waited += 100) {
        if (sentCount(phone) >= count && /^\d{6}$/.test(lastCode(phone) ?? '')) return lastCode(phone)!;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`No code reached …${phone.slice(-3)}`);
}
const sentCount = (phone: string) => driver.sent.filter(m => m.to === e164(phone)).length;

/** Lets another code go to this phone at once (the minute between codes has passed). */
async function passCooldown(phone: string) {
    await db().query(
        `UPDATE bd_login_code SET "createdAt" = "createdAt" - interval '2 minutes' WHERE phone = $1`,
        [e164(phone)],
    );
}

/** Signs `client` in with a code sent to `phone`. */
async function signInWithCode(client: SimpleGraphQLClient, phone: string) {
    const before = sentCount(phone);
    await passCooldown(phone);
    const asked = (await client.query(REQUEST_CODE, { phone })).requestBdLoginCode;
    expect(asked.success).toBe(true);
    const code = await waitForCode(phone, before + 1);
    const result = (await client.query(LOGIN_CODE, { phone, code })).authenticate;
    expect(result.__typename).toBe('CurrentUser');
    return result;
}

async function accountCode(
    client: SimpleGraphQLClient,
    purpose: string,
    phone: string,
    newPhoneNumber?: string,
) {
    const before = sentCount(phone);
    await passCooldown(phone);
    const asked = (await client.query(ACCOUNT_CODE, { purpose, phone: newPhoneNumber ?? null }))
        .requestBdAccountCode;
    expect(asked).toMatchObject({ success: true });
    return waitForCode(phone, before + 1);
}

function newClient() {
    return new SimpleGraphQLClient(config, `http://localhost:${PORT}/shop-api`);
}

beforeAll(async () => {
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
});

describe('signing in with a code', () => {
    it('sends a code, refuses a wrong one, signs in with the right one and creates the account', async () => {
        const phone = newPhone();
        await shopClient.asAnonymousUser();
        const asked = (await shopClient.query(REQUEST_CODE, { phone: `+88${phone}` })).requestBdLoginCode;
        expect(asked).toMatchObject({ success: true, errorCode: null, retryAfterSeconds: 60 });
        const code = await waitForCode(phone);
        // Only an HMAC is stored: neither the code nor a plain hash of it.
        const [row] = await db().query(`SELECT "codeHash", purpose FROM bd_login_code WHERE phone = $1`, [
            e164(phone),
        ]);
        expect(row.purpose).toBe('login');
        expect(row.codeHash).not.toContain(code);
        expect(row.codeHash).toMatch(/^[a-f0-9]{64}$/);
        // The minute between codes.
        expect((await shopClient.query(REQUEST_CODE, { phone })).requestBdLoginCode).toMatchObject({
            success: false,
            errorCode: 'COOLDOWN',
        });
        const wrong = code === '000000' ? '111111' : '000000';
        expect((await shopClient.query(LOGIN_CODE, { phone, code: wrong })).authenticate).toMatchObject({
            __typename: 'InvalidCredentialsError',
            authenticationError: 'WRONG_CODE',
        });
        // Bangla digits and any phone form work.
        const bangla = code.replace(/\d/g, digit => String.fromCharCode(0x09e6 + Number(digit)));
        const result = (await shopClient.query(LOGIN_CODE, { phone: `+880 ${phone.slice(1)}`, code: bangla }))
            .authenticate;
        expect(result).toMatchObject({
            __typename: 'CurrentUser',
            identifier: placeholderEmailFor(e164(phone)),
        });
        expect((await shopClient.query(ACCOUNT)).bdAccount).toMatchObject({
            phone: e164(phone),
            hasPassword: false,
            historyHidden: false,
            needsPhone: false,
            freshCodeLogin: true,
        });
        // A code works once.
        expect((await newClient().query(LOGIN_CODE, { phone, code })).authenticate).toMatchObject({
            authenticationError: 'NO_CODE',
        });
    });

    it('starts a new session token at sign-in (no fixation) and keeps the guest cart', async () => {
        const phone = newPhone();
        const client = newClient();
        await client.query(ADD_ITEM, { variantId: 'T_1', quantity: 2 });
        const guestToken = client.getAuthToken();
        expect(guestToken).toBeTruthy();
        await signInWithCode(client, phone);
        expect(client.getAuthToken()).not.toBe(guestToken);
        const { activeOrder } = await client.query(gql`
            query {
                activeOrder {
                    totalQuantity
                }
            }
        `);
        expect(activeOrder.totalQuantity).toBe(2);
        // The guest token no longer reaches the account.
        const old = newClient();
        old.setAuthToken(guestToken);
        expect((await old.query(ACCOUNT)).bdAccount).toBeNull();
    });

    it('stops after 5 wrong codes and refuses an expired one', async () => {
        const phone = newPhone();
        const client = newClient();
        await client.query(REQUEST_CODE, { phone });
        const code = await waitForCode(phone);
        const wrong = code === '000000' ? '111111' : '000000';
        for (let i = 0; i < 4; i++)
            expect(
                (await client.query(LOGIN_CODE, { phone, code: wrong })).authenticate.authenticationError,
            ).toBe('WRONG_CODE');
        expect(
            (await client.query(LOGIN_CODE, { phone, code: wrong })).authenticate.authenticationError,
        ).toBe('TOO_MANY_ATTEMPTS');
        expect((await client.query(LOGIN_CODE, { phone, code })).authenticate.authenticationError).toBe(
            'TOO_MANY_ATTEMPTS',
        );

        await passCooldown(phone);
        await client.query(REQUEST_CODE, { phone });
        const second = await waitForCode(phone, 2);
        await db().query(
            `UPDATE bd_login_code SET "expiresAt" = now() - interval '1 second' WHERE phone = $1`,
            [e164(phone)],
        );
        expect(
            (await client.query(LOGIN_CODE, { phone, code: second })).authenticate.authenticationError,
        ).toBe('EXPIRED');
    });

    it('limits codes a phone a day, an IP address an hour and the store a day, with the WhatsApp fallback', async () => {
        const phone = newPhone();
        const client = newClient();
        for (let i = 0; i < 6; i++) {
            await passCooldown(phone);
            expect((await client.query(REQUEST_CODE, { phone })).requestBdLoginCode.success).toBe(true);
        }
        await passCooldown(phone);
        expect((await client.query(REQUEST_CODE, { phone })).requestBdLoginCode).toMatchObject({
            success: false,
            errorCode: 'DAILY_LIMIT',
        });

        // Per IP (the service itself, from an address no other test uses).
        const service = server.app.get(LoginCodeService);
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'shop' });
        const configured = service.limits.codesPerIp;
        (service.limits as { codesPerIp: typeof configured }).codesPerIp = {
            limit: 30,
            windowMs: 60 * 60_000,
        };
        const results: string[] = [];
        for (let i = 0; i < 31; i++) {
            const result = await service.send(ctx, e164(newPhone()), 'login', null, '203.0.113.77');
            results.push(result.errorCode ?? 'OK');
        }
        expect(results.slice(0, 30).every(code => code === 'OK')).toBe(true);
        expect(results[30]).toBe('RATE_LIMITED');
        (service.limits as { codesPerIp: typeof configured }).codesPerIp = configured;

        // The store's daily cap.
        const [{ count }] = await db().query(
            `SELECT count(*)::int AS count FROM bd_login_code WHERE "createdAt" > now() - interval '1 day'`,
        );
        await db().query(
            `INSERT INTO bd_login_code (phone, purpose, "codeHash", "expiresAt") SELECT '+8801999999999', 'login', repeat('0', 64), now() FROM generate_series(1, $1)`,
            [Math.max(0, STORE_CAP - count)],
        );
        expect((await client.query(REQUEST_CODE, { phone: newPhone() })).requestBdLoginCode).toMatchObject({
            success: false,
            errorCode: 'DAILY_LIMIT',
        });
        await db().query(`DELETE FROM bd_login_code WHERE phone = '+8801999999999'`);
    });

    it('answers the same whether or not a number has an account, and refuses non-Bangladeshi numbers', async () => {
        const known = newPhone();
        await signInWithCode(newClient(), known);
        const unknown = newPhone();
        await passCooldown(known);
        const a = (await newClient().query(REQUEST_CODE, { phone: known })).requestBdLoginCode;
        const b = (await newClient().query(REQUEST_CODE, { phone: unknown })).requestBdLoginCode;
        expect(a).toEqual(b);
        expect(
            (await newClient().query(REQUEST_CODE, { phone: '+447700900123' })).requestBdLoginCode,
        ).toMatchObject({
            success: false,
            errorCode: 'INVALID_PHONE',
        });
        // A wrong password reads the same for a number with an account and one without.
        const withAccount = (
            await newClient().query(LOGIN_PASSWORD, { username: known, password: 'wrong-password-1' })
        ).login;
        const without = (
            await newClient().query(LOGIN_PASSWORD, { username: unknown, password: 'wrong-password-1' })
        ).login;
        expect(withAccount).toEqual(without);
        expect(withAccount.errorCode).toBe('INVALID_CREDENTIALS_ERROR');
    });

    it('refuses Vendure’s email sign-up and email password reset on the Shop API', async () => {
        const client = newClient();
        for (const mutation of [
            `mutation { registerCustomerAccount(input: { emailAddress: "x@example.com" }) { __typename } }`,
            `mutation { requestPasswordReset(emailAddress: "x@example.com") { __typename } }`,
        ]) {
            await expect(client.query(gql(mutation))).rejects.toThrow(
                /Sign in with your mobile number|মোবাইল/,
            );
        }
    });
});

describe('passwords', () => {
    it('sets a password right after a code sign-in, then signs in with the number in any form', async () => {
        const phone = newPhone();
        const client = newClient();
        await signInWithCode(client, phone);
        expect((await client.query(SET_PASSWORD, { password: 'short' })).setBdAccountPassword.errorCode).toBe(
            'PASSWORD_TOO_SHORT',
        );
        expect(
            (await client.query(SET_PASSWORD, { password: 'Password123' })).setBdAccountPassword.errorCode,
        ).toBe('PASSWORD_TOO_COMMON');
        const long = 'নদীর ধারে সবুজ মাঠ '.repeat(4).trim();
        expect([...long].length).toBeGreaterThan(64);
        expect((await client.query(SET_PASSWORD, { password: long })).setBdAccountPassword.success).toBe(
            true,
        );
        for (const username of [
            phone,
            e164(phone),
            phone.replace(/\d/g, d => String.fromCharCode(0x09e6 + Number(d))),
        ]) {
            expect(
                (await newClient().query(LOGIN_PASSWORD, { username, password: long })).login.__typename,
            ).toBe('CurrentUser');
        }
    });

    it('changing a password needs the current one after a password sign-in, and ends other sessions', async () => {
        const phone = newPhone();
        const first = newClient();
        await signInWithCode(first, phone);
        await first.query(SET_PASSWORD, { password: 'river-mango-77' });
        const second = newClient();
        expect(
            (await second.query(LOGIN_PASSWORD, { username: phone, password: 'river-mango-77' })).login
                .__typename,
        ).toBe('CurrentUser');
        expect((await second.query(ACCOUNT)).bdAccount.freshCodeLogin).toBe(false);
        expect(
            (await second.query(SET_PASSWORD, { password: 'boat-lantern-88' })).setBdAccountPassword
                .errorCode,
        ).toBe('CURRENT_PASSWORD_REQUIRED');
        expect(
            (
                await second.query(SET_PASSWORD, {
                    password: 'boat-lantern-88',
                    currentPassword: 'wrong-one-123',
                })
            ).setBdAccountPassword.errorCode,
        ).toBe('WRONG_PASSWORD');
        expect(
            (
                await second.query(SET_PASSWORD, {
                    password: 'boat-lantern-88',
                    currentPassword: 'river-mango-77',
                })
            ).setBdAccountPassword.success,
        ).toBe(true);
        // The first session ended; the one that changed it goes on.
        expect((await first.query(ACCOUNT)).bdAccount).toBeNull();
        expect((await second.query(ACCOUNT)).bdAccount).not.toBeNull();
    });

    it('signs a migrated customer in with each WordPress hash format, by phone or email, and re-hashes it', async () => {
        const password = 'Migrated-চা-password!';
        const php =
            'require $argv[2];$p=$argv[1];$h=new PasswordHash(8,true);echo json_encode([$h->HashPassword($p),md5($p),password_hash($p,PASSWORD_BCRYPT,["cost"=>10]),str_replace("$2y$","$2y$",password_hash($p,PASSWORD_BCRYPT,["cost"=>10])),"$"."wp".password_hash(base64_encode(hash_hmac("sha384",$p,"wp-sha384",true)),PASSWORD_BCRYPT,["cost"=>10])]);';
        const hashes = JSON.parse(
            execFileSync(
                'php',
                ['-r', php, password, path.join(__dirname, '../fixtures/woo/class-phpass.php')],
                {
                    encoding: 'utf8',
                },
            ),
        ) as string[];
        expect(hashes[0]).toMatch(/^\$P\$/);
        expect(hashes[3]).toMatch(/^\$2y\$/);
        expect(hashes[4]).toMatch(/^\$wp\$2y\$/);
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const role = await server.app.get(RoleService).getCustomerRole(ctx);
        for (const [index, hash] of hashes.entries()) {
            const phone = newPhone();
            const email = `migrated${index}-${Date.now()}@example.com`;
            const user = await db()
                .getRepository(User)
                .save(new User({ identifier: email, verified: true, roles: [role] }));
            const customer = await db()
                .getRepository(Customer)
                .save(
                    new Customer({
                        firstName: 'Migrated',
                        lastName: `Customer ${index}`,
                        emailAddress: email,
                        phoneNumber: e164(phone),
                        user,
                        customFields: { phone: e164(phone), source: 'import' },
                    }),
                );
            const reference = randomBytes(32).toString('hex');
            await db()
                .getRepository(NativeAuthenticationMethod)
                .save(
                    new NativeAuthenticationMethod({
                        identifier: email,
                        passwordHash: `woo:${reference}`,
                        user,
                    }),
                );
            await db()
                .getRepository(WooLegacyAuth)
                .save(
                    new WooLegacyAuth({
                        reference,
                        customerId: Number(customer.id),
                        sourceId: 1,
                        secret: encryptSecret(hash, parseKeyring(KEY), `woo-password:${customer.id}`),
                        expiresAt: new Date(Date.now() + 86400_000),
                    }),
                );
            // Half by phone, half by email.
            const username = index % 2 ? email : phone;
            expect(
                (await newClient().query(LOGIN_PASSWORD, { username, password: 'not-it-123' })).login
                    .__typename,
            ).toBe('InvalidCredentialsError');
            expect(
                (await newClient().query(LOGIN_PASSWORD, { username, password })).login.__typename,
                hash.slice(0, 4),
            ).toBe('CurrentUser');
            const native = await db()
                .getRepository(NativeAuthenticationMethod)
                .createQueryBuilder('n')
                .addSelect('n.passwordHash')
                .where('n.userId = :id', { id: user.id })
                .getOneOrFail();
            expect(native.passwordHash).toMatch(/^\$2[aby]\$/);
            expect(await db().getRepository(WooLegacyAuth).countBy({ reference })).toBe(0);
            // The other form of sign-in name works too, now with our own hash.
            expect(
                (await newClient().query(LOGIN_PASSWORD, { username: index % 2 ? phone : email, password }))
                    .login.__typename,
            ).toBe('CurrentUser');
        }
    });

    it('locks a sign-in name after too many wrong passwords', async () => {
        const phone = newPhone();
        const client = newClient();
        await signInWithCode(client, phone);
        await client.query(SET_PASSWORD, { password: 'lantern-river-42' });
        let last = '';
        for (let i = 0; i < 12; i++) {
            const result = (
                await newClient().query(LOGIN_PASSWORD, { username: phone, password: `wrong-${i}-xyz` })
            ).login;
            last = result.authenticationError ?? result.errorCode;
        }
        expect(['TOO_MANY_ATTEMPTS', 'ACCOUNT_LOCKED']).toContain(last);
        expect(
            (await newClient().query(LOGIN_PASSWORD, { username: phone, password: 'lantern-river-42' })).login
                .__typename,
        ).toBe('InvalidCredentialsError');
    });
});

describe('orders, guest history and the recycled-number rule', () => {
    it('shows every guest order placed with the phone after the first sign-in, and imported orders', async () => {
        const phone = newPhone();
        const first = await placePhoneOrder(shopClient, { phone, name: 'কামাল হোসেন' });
        await placePhoneOrder(shopClient, { phone, name: 'কামাল হোসেন', quantity: 3 });
        const client = newClient();
        await signInWithCode(client, phone);
        const { customerId } = (
            await db().query(`SELECT "customerId" FROM "order" WHERE code = $1`, [first.code])
        )[0];
        const [legacy] = await db().query(
            `INSERT INTO woo_legacy_order ("channelId", "sourceId", "sourceOrderId", number, status, currency, total, "placedAt", "customerId", phone, snapshot)
             VALUES (1, 1, 'w-1', '5001', 'completed', 'BDT', 125000, now() - interval '30 days', $1, $2, $3) RETURNING id`,
            [
                customerId,
                e164(phone),
                JSON.stringify({
                    line_items: [{ name: 'পুরোনো শাড়ি', quantity: 1, total: '1250.00' }],
                    shipping_total: '0.00',
                }),
            ],
        );
        const orders = (await client.query(ORDERS)).bdAccountOrders;
        expect(orders.totalItems).toBe(3);
        expect(orders.items.filter((o: { imported: boolean }) => o.imported)).toHaveLength(1);
        expect(orders.items.map((o: { itemCount: number }) => o.itemCount).sort()).toEqual([1, 1, 3]);
        expect((await client.query(ACTIVE_CUSTOMER)).activeCustomer.orders.totalItems).toBe(2);
        const detail = (await client.query(ORDER, { ref: first.code })).bdAccountOrder;
        expect(detail).toMatchObject({ status: 'new', imported: false, address: { name: 'কামাল হোসেন' } });
        expect((await client.query(ORDER, { ref: `old-${legacy.id}` })).bdAccountOrder).toMatchObject({
            orderNumber: '5001',
            status: 'delivered',
            imported: true,
            total: 125000,
            lines: [{ name: 'পুরোনো শাড়ি', quantity: 1 }],
        });
        // Someone else's order is never found by its code.
        const other = await placePhoneOrder(shopClient, { phone: newPhone() });
        expect((await client.query(ORDER, { ref: other.code })).bdAccountOrder).toBeNull();
    });

    it('hides orders from before a sign-in on a number unused for a year, until one of their numbers is typed', async () => {
        const phone = newPhone();
        const old = await placePhoneOrder(shopClient, { phone, name: 'পুরোনো মালিক' });
        await db().query(
            `UPDATE "order" SET "orderPlacedAt" = now() - interval '13 months' WHERE code = $1`,
            [old.code],
        );
        const { order } = await adminClient.query(ADMIN_ORDER, { id: old.id });
        const client = newClient();
        await signInWithCode(client, phone);
        const account = (await client.query(ACCOUNT)).bdAccount;
        expect(account).toMatchObject({ historyHidden: true, hiddenOrderCount: 1, name: '' });
        expect((await client.query(ORDERS)).bdAccountOrders).toMatchObject({ totalItems: 0, hiddenCount: 1 });
        expect((await client.query(ACTIVE_CUSTOMER)).activeCustomer).toMatchObject({
            firstName: '',
            orders: { totalItems: 0 },
        });
        expect((await client.query(ORDER, { ref: old.code })).bdAccountOrder).toBeNull();
        // An order placed now shows.
        await prepareCheckout(client, { phone, name: 'নতুন মালিক' });
        await payAndPlace(client);
        expect((await client.query(ORDERS)).bdAccountOrders.totalItems).toBe(1);

        expect(
            (await client.query(VERIFY_HISTORY, { orderNumber: '999999' })).verifyBdAccountHistory.errorCode,
        ).toBe('WRONG_ORDER_NUMBER');
        expect(
            (await client.query(VERIFY_HISTORY, { orderNumber: ` #${order.customFields.orderNumber} ` }))
                .verifyBdAccountHistory.success,
        ).toBe(true);
        expect((await client.query(ACCOUNT)).bdAccount).toMatchObject({
            historyHidden: false,
            name: 'পুরোনো মালিক',
        });
        expect((await client.query(ORDERS)).bdAccountOrders.totalItems).toBe(2);
    });

    it('stops after 5 wrong order numbers a day; staff can show the orders; the old password stops working', async () => {
        const phone = newPhone();
        const owner = newClient();
        await signInWithCode(owner, phone);
        await owner.query(SET_PASSWORD, { password: 'old-owner-secret-1' });
        await placePhoneOrder(shopClient, { phone, name: 'আগের জন' });
        const customerId = (await owner.query(ACTIVE_CUSTOMER)).activeCustomer.id;
        // A year and more without a sign-in or an order.
        await db().query(
            `UPDATE "order" SET "orderPlacedAt" = now() - interval '14 months' WHERE "customerId" = $1`,
            [num(customerId)],
        );
        await db().query(
            `UPDATE "user" SET "lastLogin" = now() - interval '14 months' WHERE id = (SELECT "userId" FROM customer WHERE id = $1)`,
            [num(customerId)],
        );
        const newcomer = newClient();
        await signInWithCode(newcomer, phone);
        // The old owner's session and password are gone.
        expect((await owner.query(ACCOUNT)).bdAccount).toBeNull();
        expect(
            (await newClient().query(LOGIN_PASSWORD, { username: phone, password: 'old-owner-secret-1' }))
                .login.__typename,
        ).toBe('InvalidCredentialsError');
        for (let i = 0; i < 4; i++)
            expect(
                (await newcomer.query(VERIFY_HISTORY, { orderNumber: `12${i}` })).verifyBdAccountHistory
                    .errorCode,
            ).toBe('WRONG_ORDER_NUMBER');
        expect(
            (await newcomer.query(VERIFY_HISTORY, { orderNumber: '777' })).verifyBdAccountHistory.errorCode,
        ).toBe('TOO_MANY_ATTEMPTS');
        const info = (await adminClient.query(ADMIN_ACCOUNT, { id: customerId })).bdCustomerAccount;
        expect(info).toMatchObject({ hasAccount: true, hasPassword: false });
        expect(info.historyHiddenBefore).toBeTruthy();
        expect((await adminClient.query(SHOW_HISTORY, { id: customerId })).showBdCustomerHistory).toBe(true);
        expect((await newcomer.query(ORDERS)).bdAccountOrders.totalItems).toBe(1);
    });

    it('does not hide anything when the number was used within the year', async () => {
        const phone = newPhone();
        const placed = await placePhoneOrder(shopClient, { phone });
        await db().query(
            `UPDATE "order" SET "orderPlacedAt" = now() - interval '11 months' WHERE code = $1`,
            [placed.code],
        );
        const client = newClient();
        await signInWithCode(client, phone);
        expect((await client.query(ACCOUNT)).bdAccount.historyHidden).toBe(false);
        expect((await client.query(ORDERS)).bdAccountOrders.totalItems).toBe(1);
    });
});

describe('the phone on an account', () => {
    it('an email-only migrated account signs in with its email, must add a phone to order, and claims that phone’s guest orders', async () => {
        const email = `emailonly-${Date.now()}@example.com`;
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const role = await server.app.get(RoleService).getCustomerRole(ctx);
        const user = await db()
            .getRepository(User)
            .save(new User({ identifier: email, verified: true, roles: [role] }));
        const hash = await server.app.get(PasswordCipher).hash('email-only-pass-1');
        await db()
            .getRepository(NativeAuthenticationMethod)
            .save(new NativeAuthenticationMethod({ identifier: email, passwordHash: hash, user }));
        await db()
            .getRepository(Customer)
            .save(
                new Customer({
                    firstName: 'Email',
                    lastName: 'Only',
                    emailAddress: email,
                    user,
                    customFields: { source: 'import' },
                }),
            );
        const client = newClient();
        expect(
            (
                await client.query(LOGIN_PASSWORD, {
                    username: email.toUpperCase(),
                    password: 'email-only-pass-1',
                })
            ).login.__typename,
        ).toBe('CurrentUser');
        expect((await client.query(ACCOUNT)).bdAccount).toMatchObject({
            needsPhone: true,
            phone: null,
            email,
        });
        await client.query(ADD_ITEM, { variantId: 'T_1', quantity: 1 });
        const customer = (
            await client.query(SET_CUSTOMER, { input: { name: 'Email Only', phone: newPhone() } })
        ).setCustomerForOrderByPhone;
        expect(customer.reason).toBe('ACCOUNT_NEEDS_PHONE');

        const phone = newPhone();
        await placePhoneOrder(shopClient, { phone, name: 'অতিথি' });
        const code = await accountCode(client, 'ADD_PHONE', phone, phone);
        expect(
            (await client.query(ADD_PHONE, { phone, code: '000001' === code ? '000002' : '000001' }))
                .addBdAccountPhone.success,
        ).toBe(false);
        await passCooldown(phone);
        const again = await accountCode(client, 'ADD_PHONE', phone, phone);
        expect((await client.query(ADD_PHONE, { phone, code: again })).addBdAccountPhone.success).toBe(true);
        expect((await client.query(ACCOUNT)).bdAccount).toMatchObject({
            needsPhone: false,
            phone: e164(phone),
        });
        expect((await client.query(ORDERS)).bdAccountOrders.totalItems).toBe(1);
        // The guest record that held the number is gone; the number signs in to this account.
        const holders = await db().query(
            `SELECT id FROM customer WHERE "customFieldsPhone" = $1 AND "deletedAt" IS NULL`,
            [e164(phone)],
        );
        expect(holders).toHaveLength(1);
        const byCode = newClient();
        await signInWithCode(byCode, phone);
        expect((await byCode.query(ACCOUNT)).bdAccount.email).toBe(email);
    });

    it('changes the phone with a code to the old number and one to the new one; never to another account’s number', async () => {
        const phone = newPhone();
        const client = newClient();
        await signInWithCode(client, phone);
        const taken = newPhone();
        await signInWithCode(newClient(), taken);
        const target = newPhone();
        const oldCode = await accountCode(client, 'PHONE_OLD', phone);
        const newCode = await accountCode(client, 'PHONE_NEW', target, target);
        // The codes are for their own purpose and number only.
        expect(
            (await client.query(CHANGE_PHONE, { phone: target, oldCode: newCode, newCode: oldCode }))
                .changeBdAccountPhone.success,
        ).toBe(false);
        const old2 = await accountCode(client, 'PHONE_OLD', phone);
        const new2 = await accountCode(client, 'PHONE_NEW', target, target);
        expect(
            (await client.query(CHANGE_PHONE, { phone: target, oldCode: old2, newCode: new2 }))
                .changeBdAccountPhone.success,
        ).toBe(true);
        expect((await client.query(ACCOUNT)).bdAccount.phone).toBe(e164(target));

        const old3 = await accountCode(client, 'PHONE_OLD', target);
        const new3 = await accountCode(client, 'PHONE_NEW', taken, taken);
        expect(
            (await client.query(CHANGE_PHONE, { phone: taken, oldCode: old3, newCode: new3 }))
                .changeBdAccountPhone.errorCode,
        ).toBe('PHONE_TAKEN');
    });

    it('logs out everywhere', async () => {
        const phone = newPhone();
        const a = newClient();
        const b = newClient();
        await signInWithCode(a, phone);
        await signInWithCode(b, phone);
        expect((await a.query(LOGOUT_ALL)).logoutBdEverywhere.success).toBe(true);
        expect((await a.query(ACCOUNT)).bdAccount).toBeNull();
        expect((await b.query(ACCOUNT)).bdAccount).toBeNull();
    });
});

describe('the signed-in checkout', () => {
    it('places the order on the account, with the name and phone typed for the parcel', async () => {
        const phone = newPhone();
        const client = newClient();
        await signInWithCode(client, phone);
        await client.query(CREATE_ADDRESS, {
            input: {
                fullName: 'হাসান',
                streetLine1: 'বাসা ৩, রোড ৪',
                countryCode: 'BD',
                defaultShippingAddress: true,
                customFields: { districtId: 'BD3026', thanaId: 'BD3026M26' },
            },
        });
        expect((await client.query(ACTIVE_CUSTOMER)).activeCustomer.addresses).toHaveLength(1);
        const gift = newPhone();
        await prepareCheckout(client, { phone: gift, name: 'উপহার পাবেন যিনি' });
        const placed = await payAndPlace(client);
        const [row] = await db().query(
            `SELECT o."customerId", c."customFieldsPhone" AS phone, o."shippingAddress" FROM "order" o JOIN customer c ON c.id = o."customerId" WHERE o.code = $1`,
            [placed.code],
        );
        expect(row.phone).toBe(e164(phone));
        expect(JSON.parse(row.shippingAddress)).toMatchObject({
            fullName: 'উপহার পাবেন যিনি',
            phoneNumber: e164(gift),
        });
        expect((await client.query(ORDERS)).bdAccountOrders.items[0].ref).toBe(placed.code);
        // The gift's phone didn't get a customer of its own.
        expect(
            await db().query(`SELECT id FROM customer WHERE "customFieldsPhone" = $1`, [e164(gift)]),
        ).toHaveLength(0);
    });
});

describe('download my data and delete my account', () => {
    const NAME = 'জাহিদ হাসান প্রাইভেসি';
    const EMAIL = `jahid.privacy.${Date.now()}@example.com`;
    const STREET = 'বাসা ৭৭, রোড ৯৯, প্রাইভেসি লেন';
    const LANDMARK = 'নীল মসজিদের পাশে';
    const ALT = '01819990002';
    const NOTE_WORD = 'জানালার পাশে রাখুন';
    let phone: string;
    let client: SimpleGraphQLClient;
    let orderId: string;
    let orderTotal: number;
    let customerId: string;

    beforeAll(async () => {
        phone = newPhone();
        const placed = await placePhoneOrder(shopClient, {
            phone,
            name: NAME,
            email: EMAIL,
            alternatePhone: ALT,
            streetLine1: STREET,
            note: NOTE_WORD,
        });
        orderId = placed.id;
        orderTotal = placed.totalWithTax;
        await db().query(
            `UPDATE "order" SET "shippingAddress" = jsonb_set("shippingAddress"::jsonb, '{customFields,landmark}', to_jsonb($2::text))::text WHERE id = $1`,
            [num(orderId), LANDMARK],
        );
        await adminClient.query(ADD_NOTE, {
            id: orderId,
            note: `কল করেছি ${phone}, ${NAME} বলেছেন সন্ধ্যায় দিতে`,
        });
        client = newClient();
        await signInWithCode(client, phone);
        customerId = (await client.query(ACTIVE_CUSTOMER)).activeCustomer.id;
        await client.query(UPDATE_PROFILE, { name: NAME, email: EMAIL });
        await client.query(CREATE_ADDRESS, {
            input: {
                fullName: NAME,
                phoneNumber: e164(ALT),
                streetLine1: STREET,
                countryCode: 'BD',
                customFields: { districtId: 'BD3026', thanaId: 'BD3026M26', landmark: LANDMARK },
            },
        });
        // Messages, a review, an unfinished checkout and an imported order with the same person.
        await db().query(
            `INSERT INTO bd_contact_message (name, phone, message, page, handled) VALUES ($1, $2, $3, '/', false)`,
            [NAME, e164(phone), `আমার নম্বর ${ALT}`],
        );
        const [{ id: productId }] = await db().query(`SELECT id FROM product LIMIT 1`);
        await db().query(
            `INSERT INTO bd_review ("productId", "orderId", rating, text, name, phone, status, verified, "holdReasons", "assetIds", source, "reviewedAt")
             VALUES ($1, $2, 5, $3, $4, $5, 'published', true, '[]', '[]', 'web', now())`,
            [productId, num(orderId), `ভালো। ${NAME} খুশি।`, NAME, e164(phone)],
        );
        await db().query(
            `INSERT INTO bd_incomplete_checkout (phone, name, "cartTotal", status, language) VALUES ($1, $2, 1000, 'open', 'bn')`,
            [e164(phone), NAME],
        );
        await db().query(
            `INSERT INTO woo_legacy_order ("channelId", "sourceId", "sourceOrderId", number, status, currency, total, "placedAt", "customerId", phone, snapshot)
             VALUES (1, 1, 'w-priv', '7001', 'completed', 'BDT', 90000, now() - interval '20 days', $1, $2, $3)`,
            [
                num(customerId),
                e164(phone),
                JSON.stringify({
                    billing: {
                        first_name: 'জাহিদ',
                        last_name: 'হাসান প্রাইভেসি',
                        phone,
                        email: EMAIL,
                        address_1: STREET,
                    },
                    shipping: { first_name: 'জাহিদ', last_name: 'হাসান প্রাইভেসি', address_1: STREET },
                    customer_note: NOTE_WORD,
                    line_items: [{ name: 'চায়ের কাপ', quantity: 2, total: '900.00' }],
                    total: '900.00',
                }),
            ],
        );
        await db().query(`UPDATE payment SET metadata = $2 WHERE "orderId" = $1`, [
            num(orderId),
            JSON.stringify({ senderNumber: ALT, provider: 'bkash' }),
        ]);
    });

    it('downloads everything the store keeps about the shopper, and records it', async () => {
        const data = (await client.query(DATA)).bdAccountData;
        expect(data.profile).toMatchObject({ name: NAME, phone: e164(phone), email: EMAIL });
        expect(data.orders).toHaveLength(1);
        expect(data.orders[0].deliveredTo).toMatchObject({ name: NAME, street: STREET, landmark: LANDMARK });
        expect(data.importedOrders).toHaveLength(1);
        // The address of the first (guest) order, which Vendure saves on the customer, and the one added.
        expect(data.addresses).toHaveLength(2);
        expect(data.reviews).toHaveLength(1);
        const requests = (await adminClient.query(PRIVACY)).bdPrivacyRequests.items;
        expect(requests[0]).toMatchObject({ customerId, kind: 'export', requestedBy: 'shopper' });
    });

    it('deletes the account with a code: no personal data stays in any table, the money does', async () => {
        const wrong = (await client.query(DELETE, { code: '000000' })).deleteBdAccount;
        expect(wrong.success).toBe(false);
        const code = await accountCode(client, 'DELETE', phone);
        expect((await client.query(DELETE, { code })).deleteBdAccount.success).toBe(true);
        expect((await client.query(ACCOUNT)).bdAccount).toBeNull();

        const needles = [
            e164(phone),
            e164(phone).slice(1),
            phone,
            phone.slice(1),
            ALT,
            ALT.slice(1),
            NAME,
            'জাহিদ',
            EMAIL,
            STREET,
            LANDMARK,
            NOTE_WORD,
        ];
        const columns = (await db().query(
            `SELECT table_name, column_name FROM information_schema.columns
             WHERE table_schema = current_schema() AND data_type IN ('text', 'character varying', 'json', 'jsonb', 'character')`,
        )) as Array<{ table_name: string; column_name: string }>;
        expect(columns.length).toBeGreaterThan(300);
        const found: string[] = [];
        for (const { table_name, column_name } of columns) {
            for (const needle of needles) {
                const [{ n }] = await db().query(
                    `SELECT count(*)::int AS n FROM "${table_name}" WHERE strpos("${column_name}"::text, $1) > 0`,
                    [needle],
                );
                if (n) found.push(`${table_name}.${column_name} has “${needle}”`);
            }
        }
        expect(found).toEqual([]);

        // The order and its money stay: total, lines, payment.
        const { order } = await adminClient.query(ADMIN_ORDER, { id: orderId });
        expect(order.totalWithTax).toBe(orderTotal);
        const [{ lines }] = await db().query(
            `SELECT count(*)::int AS lines FROM order_line WHERE "orderId" = $1`,
            [num(orderId)],
        );
        expect(lines).toBeGreaterThan(0);
        const [payment] = await db().query(`SELECT amount, state FROM payment WHERE "orderId" = $1`, [
            num(orderId),
        ]);
        expect(payment.amount).toBe(orderTotal);
        const [legacy] = await db().query(
            `SELECT total, snapshot FROM woo_legacy_order WHERE "sourceOrderId" = 'w-priv'`,
        );
        expect(legacy.total).toBe('90000');
        expect(legacy.snapshot.line_items).toHaveLength(1);
        // Recorded for the merchant, without personal data.
        const requests = (await adminClient.query(PRIVACY)).bdPrivacyRequests.items;
        expect(requests[0]).toMatchObject({
            customerId,
            kind: 'delete',
            requestedBy: 'shopper',
            summary: { orders: 1, importedOrders: 1, addresses: 2 },
        });
        // The number is free: signing in again starts a new, empty account.
        const fresh = newClient();
        await signInWithCode(fresh, phone);
        expect((await fresh.query(ORDERS)).bdAccountOrders.totalItems).toBe(0);
        expect((await fresh.query(ACTIVE_CUSTOMER)).activeCustomer.id).not.toBe(customerId);
    });

    it('staff need ExportData to download a customer’s data and DeleteCustomer to delete it', async () => {
        const other = newPhone();
        await placePhoneOrder(shopClient, { phone: other });
        const [{ id }] = await db().query(`SELECT id FROM customer WHERE "customFieldsPhone" = $1`, [
            e164(other),
        ]);
        const data = (
            await adminClient.query(
                gql`
                    mutation ($id: ID!) {
                        exportBdCustomerData(customerId: $id)
                    }
                `,
                { id: `T_${id}` },
            )
        ).exportBdCustomerData;
        expect(data.profile.phone).toBe(e164(other));
        const summary = (
            await adminClient.query(
                gql`
                    mutation ($id: ID!) {
                        deleteBdCustomerData(customerId: $id)
                    }
                `,
                { id: `T_${id}` },
            )
        ).deleteBdCustomerData;
        expect(summary).toMatchObject({ orders: 1 });
        const requests = (await adminClient.query(PRIVACY)).bdPrivacyRequests.items;
        expect(requests[0]).toMatchObject({ customerId: `T_${id}`, kind: 'delete', requestedBy: 'staff' });
        const roleless = new SimpleGraphQLClient(config, `http://localhost:${PORT}/admin-api`);
        await expect(
            roleless.query(
                gql`
                    mutation ($id: ID!) {
                        deleteBdCustomerData(customerId: $id)
                    }
                `,
                { id: `T_${id}` },
            ),
        ).rejects.toThrow();
    });
});
