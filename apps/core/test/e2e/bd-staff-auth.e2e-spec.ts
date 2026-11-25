import { TransactionalConnection, type VendureLogger } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    LoginGuardService,
    StaffClock,
    StaffLockedEvent,
    StaffLoginEvent,
    StaffLoginFailedEvent,
    StaffSessionRevokedEvent,
    StaffSessionService,
    StaffTwoFactorEvent,
    StaffUnlockedEvent,
} from '../../src/plugins/bd-staff-auth';
import {
    BdStaffDevice,
    BdStaffRecoveryCode,
    BdStaffSession,
    BdStaffTwoFactor,
} from '../../src/plugins/bd-staff-auth/entities';
import { totpCode, totpStep } from '../../src/plugins/bd-staff-auth/totp';
import { BdSmsMessage } from '../../src/plugins/notifications/sms-message.entity';
import { EventBus } from '@vendure/core';
import { addMigrationOnlyObjects, createTestConfig, testInitialData } from '../support/test-config';

/**
 * Staff sign-in security (roadmap phase 24, part A): two-factor from setup to recovery codes and
 * "remember this device", owners confined until they set it up, limits and the lock, sessions
 * (list, end, time out) and the SMS on a new device. Every staff user here is the suite's own; time
 * moves by the plugin's clock, never by waiting.
 */

registerInitializer('postgres', new PostgresInitializer());

const PORT = 3130;
const ADMIN_API = `http://localhost:${PORT}/admin-api`;
const SHOP_API = `http://localhost:${PORT}/shop-api`;
const PASSWORD = 'staff-password-123';
const OWNER_PHONE = '+8801912345678';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const logLines: string[] = [];
const keep = (message: string, context?: string) => void logLines.push(`${context ?? ''} ${message}`);
const logger: VendureLogger = { error: keep, warn: keep, info: keep, verbose: keep, debug: keep };

const config = createTestConfig(
    PORT,
    { logger },
    {
        staffTwoFactorEnforce: true,
        staffNewDeviceAlerts: true,
        staffLoginLimits: {
            maxFailures: 5,
            delayAfter: 3,
            baseDelayMs: 2000,
            perIp: { limit: 12, windowMs: 10 * MINUTE },
        },
    },
);
const { server, adminClient } = createTestEnvironment(config);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in a test.
type Json = any;

interface Answer {
    data: Json;
    errors?: Array<{ message: string; extensions?: { code?: string } }>;
    token: string | null;
    cookie: string | null;
}

/** A plain request, like a browser's: the test client can't send cookies or a user agent. */
async function call(
    query: string,
    variables: Record<string, unknown> = {},
    options: { token?: string | null; cookie?: string | null; userAgent?: string; url?: string } = {},
): Promise<Answer> {
    const response = await fetch(options.url ?? ADMIN_API, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
            ...(options.cookie ? { cookie: options.cookie } : {}),
            'user-agent': options.userAgent ?? CHROME_WINDOWS,
        },
        body: JSON.stringify({ query, variables }),
    });
    const body = (await response.json()) as { data: Json; errors?: Answer['errors'] };
    const setCookie = response.headers.getSetCookie().find(value => value.startsWith('bd-staff-device='));
    return {
        data: body.data,
        errors: body.errors,
        token: response.headers.get('vendure-auth-token'),
        cookie: setCookie ?? null,
    };
}

const CHROME_WINDOWS =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const SAFARI_IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const SIGN_IN = `
    mutation ($input: AuthenticationInput!) {
        authenticate(input: $input, rememberMe: true) {
            __typename
            ... on CurrentUser { identifier }
            ... on InvalidCredentialsError { errorCode message authenticationError }
        }
    }
`;

interface Credentials {
    username: string;
    password?: string;
    code?: string;
    recoveryCode?: string;
    rememberDevice?: boolean;
}

async function signIn(
    credentials: Credentials,
    options: { cookie?: string | null; userAgent?: string } = {},
) {
    const answer = await call(
        SIGN_IN,
        { input: { native: { password: PASSWORD, ...credentials } } },
        options,
    );
    return {
        ok: answer.data.authenticate.__typename === 'CurrentUser',
        error: answer.data.authenticate.authenticationError as string | undefined,
        result: answer.data.authenticate,
        token: answer.token,
        cookie: answer.cookie,
    };
}

const PRODUCTS = '{ products(options: { take: 1 }) { totalItems } }';
const MY_TWO_FACTOR =
    '{ bdMyTwoFactor { enabled enabledAt required mustEnrol recoveryCodesLeft available } }';
const MY_SESSIONS = '{ bdMySessions { id current device userAgent ip createdAt lastActiveAt expiresAt } }';
const codeOf = (answer: Answer) => answer.errors?.[0]?.extensions?.code;

let clock: StaffClock;
let guard: LoginGuardService;
let connection: TransactionalConnection;
const events: Array<{ type: string; input: Record<string, unknown> }> = [];
const staff: Record<string, { email: string; administratorId: string; secret?: string; codes?: string[] }> =
    {};

/** A code nobody has used yet: the clock moves to the next 30-second step. */
function freshCode(secret: string): string {
    clock.advance(31_000);
    return totpCode(secret, totpStep(clock.now()));
}

/** Sets up two-factor for a signed-in user and remembers the secret and recovery codes. */
async function enrol(name: string, token: string) {
    const begin = await call('mutation { beginBdTwoFactor { secret otpauthUri error } }', {}, { token });
    const secret = begin.data.beginBdTwoFactor.secret as string;
    const confirm = await call(
        'mutation ($code: String!) { confirmBdTwoFactor(code: $code) { ok error recoveryCodes } }',
        { code: freshCode(secret) },
        { token },
    );
    expect(confirm.data.confirmBdTwoFactor.ok).toBe(true);
    staff[name]!.secret = secret;
    staff[name]!.codes = confirm.data.confirmBdTwoFactor.recoveryCodes;
    return begin;
}

/** The superadmin of this suite has two-factor, like any owner; signs in again after time moved. */
async function superToken(): Promise<string> {
    const answer = await signIn({
        username: 'superadmin',
        password: 'superadmin',
        code: freshCode(staff.super!.secret!),
    });
    expect(answer.ok).toBe(true);
    return answer.token!;
}

async function ownerToken(): Promise<string> {
    const answer = await signIn({ username: staff.owner!.email, code: freshCode(staff.owner!.secret!) });
    expect(answer.ok).toBe(true);
    return answer.token!;
}

const securitySms = () =>
    connection.rawConnection.getRepository(BdSmsMessage).find({ where: { event: 'security' } });

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
    for (let attempt = 0; attempt < 50; attempt++) {
        const value = await read();
        if (done(value)) return value;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return read();
}

/** Events arrive once the request that caused them has committed: a moment after its answer. */
async function expectEvent(expected: { type: string; input: unknown }) {
    await waitFor(
        async () => events,
        list => list.some(event => event.type === expected.type && matches(event.input, expected.input)),
    );
    expect(events).toContainEqual(expected);
}
const matches = (value: unknown, expected: unknown) => {
    try {
        expect(value).toEqual(expected);
        return true;
    } catch {
        return false;
    }
};

beforeAll(async () => {
    await server.init({ initialData: testInitialData });
    await addMigrationOnlyObjects(server);
    clock = server.app.get(StaffClock);
    guard = server.app.get(LoginGuardService);
    connection = server.app.get(TransactionalConnection);
    const bus = server.app.get(EventBus);
    for (const type of [
        StaffLoginEvent,
        StaffLoginFailedEvent,
        StaffLockedEvent,
        StaffUnlockedEvent,
        StaffTwoFactorEvent,
        StaffSessionRevokedEvent,
    ]) {
        bus.ofType(type as typeof StaffLoginEvent).subscribe(event =>
            events.push({ type: type.name, input: event.input as Record<string, unknown> }),
        );
    }

    // The superadmin is an owner too: signed in with the password alone, it may only set up two-factor.
    staff.super = { email: 'superadmin', administratorId: '' };
    const first = await signIn({ username: 'superadmin', password: 'superadmin' });
    expect(first.ok).toBe(true);
    const confined = await call(PRODUCTS, {}, { token: first.token });
    expect(codeOf(confined)).toBe('TWO_FACTOR_SETUP_REQUIRED');
    await enrol('super', first.token!);
    adminClient.setAuthToken(first.token!);

    const { roles } = await adminClient.query(gql`
        {
            roles(options: { take: 100 }) {
                items {
                    id
                    code
                    permissions
                }
            }
        }
    `);
    const roleId = (code: string) => roles.items.find((role: { code: string }) => role.code === code).id;
    expect(roles.items.find((role: { code: string }) => role.code === 'owner').permissions).toContain(
        'ManageStaff',
    );
    for (const [name, role] of [
        ['owner', 'owner'],
        ['rahim', 'order-staff'],
        ['karim', 'manager'],
        ['salma', 'order-staff'],
    ] as const) {
        const email = `${name}@staff.example.com`;
        const { createAdministrator } = await adminClient.query(
            gql`
                mutation ($input: CreateAdministratorInput!) {
                    createAdministrator(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    firstName: name[0]!.toUpperCase() + name.slice(1),
                    lastName: 'Test',
                    emailAddress: email,
                    password: PASSWORD,
                    roleIds: [roleId(role)],
                },
            },
        );
        staff[name] = { email, administratorId: createAdministrator.id };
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
    const { updateBdStoreSettings } = await adminClient.query(
        gql`
            mutation ($input: JSON!) {
                updateBdStoreSettings(input: $input) {
                    errors {
                        path
                        code
                    }
                }
            }
        `,
        { input: settings },
    );
    expect(updateBdStoreSettings.errors).toEqual([]);
}, 120_000);

afterAll(async () => {
    await server.destroy();
});

beforeEach(async () => {
    // Every request here comes from this machine: wrong tries in one test must not count in the next.
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) await guard.forgetIp(ip);
});

describe('two-factor', () => {
    let ownerSession: string;

    it('confines an owner without two-factor to setting it up; other staff are free', async () => {
        const owner = await signIn({ username: staff.owner!.email });
        expect(owner.ok).toBe(true);
        ownerSession = owner.token!;
        const status = await call(MY_TWO_FACTOR, {}, { token: ownerSession });
        expect(status.data.bdMyTwoFactor).toEqual({
            enabled: false,
            enabledAt: null,
            required: true,
            mustEnrol: true,
            recoveryCodesLeft: 0,
            available: true,
        });
        // Who am I, the admin's language and signing out still work; nothing else does.
        const me = await call(
            '{ me { identifier } activeAdministrator { firstName } language: getSettingsStoreValue(key: "bdAdmin.language") }',
            {},
            { token: ownerSession },
        );
        expect(me.errors).toBeUndefined();
        expect(me.data.me.identifier).toBe(staff.owner!.email);
        for (const query of [
            PRODUCTS,
            '{ orders { totalItems } }',
            MY_SESSIONS,
            '{ bdStaffSecurity { identifier } }',
            '{ other: getSettingsStoreValue(key: "bdStore.settings") }',
            'mutation { setBdRequireTwoFactor(required: false) { enforced } }',
        ]) {
            const refused = await call(query, {}, { token: ownerSession });
            expect(codeOf(refused), query).toBe('TWO_FACTOR_SETUP_REQUIRED');
        }
        const rahim = await signIn({ username: staff.rahim!.email });
        const free = await call(
            `${PRODUCTS.slice(0, -1)} bdMyTwoFactor { required mustEnrol } }`,
            {},
            {
                token: rahim.token,
            },
        );
        expect(free.errors).toBeUndefined();
        expect(free.data.bdMyTwoFactor).toEqual({ required: false, mustEnrol: false });
    });

    it('sets up: a key for the app, a first code, then ten recovery codes shown once', async () => {
        const begin = await call(
            'mutation { beginBdTwoFactor { secret otpauthUri error } }',
            {},
            {
                token: ownerSession,
            },
        );
        const { secret, otpauthUri } = begin.data.beginBdTwoFactor;
        expect(secret).toMatch(/^[A-Z2-7]{32}$/);
        expect(otpauthUri).toBe(
            `otpauth://totp/Rahim%20Fashion:${encodeURIComponent(staff.owner!.email)}?secret=${secret}` +
                '&issuer=Rahim%20Fashion&algorithm=SHA1&digits=6&period=30',
        );
        const CONFIRM =
            'mutation ($code: String!) { confirmBdTwoFactor(code: $code) { ok error recoveryCodes } }';
        const wrong = await call(CONFIRM, { code: '000000' }, { token: ownerSession });
        expect(wrong.data.confirmBdTwoFactor).toEqual({
            ok: false,
            error: 'INVALID_CODE',
            recoveryCodes: null,
        });
        // Still confined: a wrong code turns nothing on.
        expect(codeOf(await call(PRODUCTS, {}, { token: ownerSession }))).toBe('TWO_FACTOR_SETUP_REQUIRED');

        const right = await call(CONFIRM, { code: freshCode(secret) }, { token: ownerSession });
        expect(right.data.confirmBdTwoFactor.ok).toBe(true);
        const codes: string[] = right.data.confirmBdTwoFactor.recoveryCodes;
        expect(codes).toHaveLength(10);
        expect(new Set(codes).size).toBe(10);
        for (const code of codes) expect(code).toMatch(/^[a-z2-7]{4}(-[a-z2-7]{4}){3}$/);
        staff.owner!.secret = secret;
        staff.owner!.codes = codes;

        // The same session is free at once.
        const products = await call(PRODUCTS, {}, { token: ownerSession });
        expect(products.errors).toBeUndefined();
        const status = await call(MY_TWO_FACTOR, {}, { token: ownerSession });
        expect(status.data.bdMyTwoFactor).toMatchObject({
            enabled: true,
            mustEnrol: false,
            recoveryCodesLeft: 10,
        });
        await expectEvent({
            type: 'StaffTwoFactorEvent',
            input: expect.objectContaining({ action: 'enabled' }),
        });
    });

    it('never gives the secret back, and stores neither it nor the recovery codes readably', async () => {
        const again = await call(
            'mutation { beginBdTwoFactor { secret otpauthUri error } }',
            {},
            {
                token: ownerSession,
            },
        );
        expect(again.data.beginBdTwoFactor).toEqual({
            secret: null,
            otpauthUri: null,
            error: 'ALREADY_ENABLED',
        });
        // No field of our types carries it, and the settings store has nothing of it.
        const fields = await call(
            '{ a: __type(name: "BdTwoFactorStatus") { fields { name } } b: __type(name: "BdStaffSecurity") { fields { name } } }',
            {},
            { token: ownerSession },
        );
        const names = [...fields.data.a.fields, ...fields.data.b.fields].map(
            (field: { name: string }) => field.name,
        );
        expect(names.join(' ')).not.toMatch(/secret|code(?!sLeft)/i);

        const rows = await connection.rawConnection.getRepository(BdStaffTwoFactor).find();
        expect(rows.length).toBeGreaterThanOrEqual(2);
        for (const row of rows) {
            expect(row.secret).toMatch(/^v1:/);
            expect(row.secret).not.toContain(staff.owner!.secret);
            expect(row.secret).not.toContain(staff.super!.secret);
        }
        const hashes = await connection.rawConnection.getRepository(BdStaffRecoveryCode).find();
        expect(hashes.length).toBeGreaterThanOrEqual(20);
        const stored = JSON.stringify(hashes);
        for (const code of staff.owner!.codes!) {
            expect(stored).not.toContain(code);
            expect(stored).not.toContain(code.replace(/-/g, ''));
        }
        for (const row of hashes) expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('asks for the code only after the right password, and says nothing else', async () => {
        const { email, secret } = staff.owner as { email: string; secret: string };
        const noCode = await signIn({ username: email });
        expect(noCode.result).toMatchObject({
            __typename: 'InvalidCredentialsError',
            errorCode: 'INVALID_CREDENTIALS_ERROR',
            authenticationError: 'TWO_FACTOR_REQUIRED',
        });
        expect(noCode.token).toBeNull();
        // Vendure's own `login` mutation (the Dashboard's) goes the same way.
        const plain = await call(
            'mutation ($u: String!, $p: String!) { login(username: $u, password: $p) { __typename ... on InvalidCredentialsError { authenticationError } } }',
            { u: email, p: PASSWORD },
        );
        expect(plain.data.login.authenticationError).toBe('TWO_FACTOR_REQUIRED');

        // A wrong password, with or without a (right) code, and a name nobody has: one and the same answer.
        const wrongPassword = await signIn({ username: email, password: 'wrong-password' });
        const wrongWithCode = await signIn({
            username: email,
            password: 'wrong-password',
            code: totpCode(secret, totpStep(clock.now()) + 1),
        });
        const nobody = await signIn({ username: 'nobody@staff.example.com', password: 'wrong-password' });
        expect(wrongPassword.result).toEqual(nobody.result);
        expect(wrongWithCode.result).toEqual(nobody.result);
        expect(nobody.result.authenticationError).toBe('');

        await guard.unlock(email);
        const wrongCode = await signIn({ username: email, code: '123456' });
        expect(wrongCode.error).toBe('TWO_FACTOR_INVALID');
        const letters = await signIn({ username: email, code: 'abcdef' });
        expect(letters.error).toBe('TWO_FACTOR_INVALID');
        await guard.unlock(email);
    });

    it('signs in with a code, and refuses the same code a second time', async () => {
        const { email, secret } = staff.owner as { email: string; secret: string };
        const code = freshCode(secret);
        const first = await signIn({ username: email, code });
        expect(first.ok).toBe(true);
        expect((await call(PRODUCTS, {}, { token: first.token })).errors).toBeUndefined();
        const replay = await signIn({ username: email, code });
        expect(replay.error).toBe('TWO_FACTOR_INVALID');
        // An older code that was never typed is refused too: only newer ones count.
        const older = await signIn({ username: email, code: totpCode(secret, totpStep(clock.now()) - 1) });
        expect(older.error).toBe('TWO_FACTOR_INVALID');
        // The next one works (the phone's clock may be a step ahead).
        const next = await signIn({ username: email, code: totpCode(secret, totpStep(clock.now()) + 1) });
        expect(next.ok).toBe(true);
        await expectEvent({
            type: 'StaffLoginEvent',
            input: expect.objectContaining({ identifier: email, method: 'totp' }),
        });
        await guard.unlock(email);
        // That last code was one step ahead of the clock.
        clock.advance(31_000);
    });

    it('takes a recovery code once', async () => {
        const { email, codes } = staff.owner as { email: string; codes: string[] };
        const first = await signIn({
            username: email,
            recoveryCode: codes[0]!.toUpperCase().replace(/-/g, ' '),
        });
        expect(first.ok).toBe(true);
        const second = await signIn({ username: email, recoveryCode: codes[0] });
        expect(second.error).toBe('TWO_FACTOR_INVALID');
        // Also accepted in the code field (one box on the sign-in page).
        const inCodeField = await signIn({ username: email, code: codes[1] });
        expect(inCodeField.ok).toBe(true);
        const status = await call(MY_TWO_FACTOR, {}, { token: first.token });
        expect(status.data.bdMyTwoFactor.recoveryCodesLeft).toBe(8);
        await expectEvent({
            type: 'StaffTwoFactorEvent',
            input: expect.objectContaining({ action: 'recoveryUsed' }),
        });
        await guard.unlock(email);
    });

    it('remembers a device for 30 days, for that user only, until trust is taken back', async () => {
        const { email, secret } = staff.owner as { email: string; secret: string };
        const trusted = await signIn({ username: email, code: freshCode(secret), rememberDevice: true });
        expect(trusted.ok).toBe(true);
        expect(trusted.cookie).toMatch(/^bd-staff-device=[\w-]+\.[\w-]+; /);
        expect(trusted.cookie).toMatch(/HttpOnly/i);
        expect(trusted.cookie).toMatch(/SameSite=Lax/i);
        expect(trusted.cookie).toMatch(/Path=\/admin-api/i);
        expect(trusted.cookie).toMatch(/Max-Age=\d+/i);
        const cookie = trusted.cookie!.split(';')[0]!;

        const noCode = await signIn({ username: email }, { cookie });
        expect(noCode.ok).toBe(true);
        expect(noCode.cookie).toBeNull();
        await expectEvent({
            type: 'StaffLoginEvent',
            input: expect.objectContaining({ identifier: email, method: 'trustedDevice', newDevice: false }),
        });
        // Not without the cookie, not with a changed one, and not for the superadmin on the same browser.
        expect((await signIn({ username: email })).error).toBe('TWO_FACTOR_REQUIRED');
        expect((await signIn({ username: email }, { cookie: `${cookie.slice(0, -2)}xx` })).error).toBe(
            'TWO_FACTOR_REQUIRED',
        );
        expect((await signIn({ username: email }, { cookie: 'bd-staff-device=made.up' })).error).toBe(
            'TWO_FACTOR_REQUIRED',
        );
        expect((await signIn({ username: 'superadmin', password: 'superadmin' }, { cookie })).error).toBe(
            'TWO_FACTOR_REQUIRED',
        );

        // 29 days on it still holds; after 30 it doesn't.
        clock.advance(29 * DAY);
        expect((await signIn({ username: email }, { cookie })).ok).toBe(true);
        clock.advance(2 * DAY);
        expect((await signIn({ username: email }, { cookie })).error).toBe('TWO_FACTOR_REQUIRED');

        // Ticked again, then every other session is ended: the browser is asked for a code again.
        const again = await signIn(
            { username: email, code: freshCode(secret), rememberDevice: true },
            { cookie },
        );
        expect((await signIn({ username: email }, { cookie })).ok).toBe(true);
        const ended = await call('mutation { revokeBdOtherSessions }', {}, { token: again.token });
        expect(ended.data.revokeBdOtherSessions).toBeGreaterThan(0);
        expect((await signIn({ username: email }, { cookie })).error).toBe('TWO_FACTOR_REQUIRED');
        expect((await call(PRODUCTS, {}, { token: again.token })).errors).toBeUndefined();
    });

    it('gives new recovery codes for the password and an authenticator code', async () => {
        const { secret, codes } = staff.owner as { email: string; secret: string; codes: string[] };
        const token = await ownerToken();
        const NEW_CODES =
            'mutation ($password: String!, $code: String!) { regenerateBdRecoveryCodes(password: $password, code: $code) { ok error recoveryCodes } }';
        const wrongPassword = await call(NEW_CODES, { password: 'nope', code: freshCode(secret) }, { token });
        expect(wrongPassword.data.regenerateBdRecoveryCodes).toMatchObject({
            ok: false,
            error: 'INVALID_PASSWORD',
        });
        // A recovery code is not enough to make new recovery codes.
        const withRecovery = await call(NEW_CODES, { password: PASSWORD, code: codes[2] }, { token });
        expect(withRecovery.data.regenerateBdRecoveryCodes).toMatchObject({
            ok: false,
            error: 'INVALID_CODE',
        });
        const done = await call(NEW_CODES, { password: PASSWORD, code: freshCode(secret) }, { token });
        expect(done.data.regenerateBdRecoveryCodes.ok).toBe(true);
        const fresh: string[] = done.data.regenerateBdRecoveryCodes.recoveryCodes;
        expect(fresh).toHaveLength(10);
        expect(fresh).not.toContain(codes[2]);
        // The old ones are gone.
        expect((await signIn({ username: staff.owner!.email, recoveryCode: codes[2] })).error).toBe(
            'TWO_FACTOR_INVALID',
        );
        await guard.unlock(staff.owner!.email);
        staff.owner!.codes = fresh;
    });

    it('can be asked of all staff by the store', async () => {
        const rahim = await signIn({ username: staff.rahim!.email });
        expect((await call(PRODUCTS, {}, { token: rahim.token })).errors).toBeUndefined();
        // Staff can't change the rule.
        const SET =
            'mutation ($required: Boolean!) { setBdRequireTwoFactor(required: $required) { requireTwoFactorForAll enforced } }';
        expect(codeOf(await call(SET, { required: true }, { token: rahim.token }))).toBe('FORBIDDEN');

        const owner = await ownerToken();
        const on = await call(SET, { required: true }, { token: owner });
        expect(on.data.setBdRequireTwoFactor).toEqual({ requireTwoFactorForAll: true, enforced: true });
        // On Rahim's very next request.
        expect(codeOf(await call(PRODUCTS, {}, { token: rahim.token }))).toBe('TWO_FACTOR_SETUP_REQUIRED');
        const status = await call(MY_TWO_FACTOR, {}, { token: rahim.token });
        expect(status.data.bdMyTwoFactor).toMatchObject({ required: true, mustEnrol: true });
        // He sets it up and carries on.
        await enrol('rahim', rahim.token!);
        expect((await call(PRODUCTS, {}, { token: rahim.token })).errors).toBeUndefined();

        const off = await call(SET, { required: false }, { token: owner });
        expect(off.data.setBdRequireTwoFactor.requireTwoFactorForAll).toBe(false);
        const settings = await call(
            '{ bdStaffAuthSettings { requireTwoFactorForAll enforced } }',
            {},
            {
                token: rahim.token,
            },
        );
        expect(settings.data.bdStaffAuthSettings).toEqual({ requireTwoFactorForAll: false, enforced: true });
    });

    it('is turned off with the password and a code; an owner is then confined again', async () => {
        const { email, secret, codes } = staff.owner as { email: string; secret: string; codes: string[] };
        const token = await ownerToken();
        const DISABLE =
            'mutation ($password: String!, $code: String!) { disableBdTwoFactor(password: $password, code: $code) { ok error } }';
        expect(
            (await call(DISABLE, { password: 'nope', code: freshCode(secret) }, { token })).data
                .disableBdTwoFactor,
        ).toEqual({ ok: false, error: 'INVALID_PASSWORD' });
        expect(
            (await call(DISABLE, { password: PASSWORD, code: '000000' }, { token })).data.disableBdTwoFactor,
        ).toEqual({ ok: false, error: 'INVALID_CODE' });
        // A recovery code will do here: this is how someone with a new phone starts over.
        expect(
            (await call(DISABLE, { password: PASSWORD, code: codes[0] }, { token })).data.disableBdTwoFactor,
        ).toEqual({ ok: true, error: null });
        expect(codeOf(await call(PRODUCTS, {}, { token }))).toBe('TWO_FACTOR_SETUP_REQUIRED');
        // The password alone signs in again (into setup), and setup gives a new key.
        const back = await signIn({ username: email });
        expect(back.ok).toBe(true);
        const begin = await enrol('owner', back.token!);
        expect(begin.data.beginBdTwoFactor.secret).not.toBe(secret);
        await expectEvent({
            type: 'StaffTwoFactorEvent',
            input: expect.objectContaining({ action: 'disabled' }),
        });
    });

    it('can be reset for a staff member by an owner, never by other staff', async () => {
        const RESET = 'mutation ($id: ID!) { resetBdStaffTwoFactor(administratorId: $id) }';
        const rahim = await signIn({ username: staff.rahim!.email, code: freshCode(staff.rahim!.secret!) });
        expect(rahim.ok).toBe(true);
        const karim = await signIn({ username: staff.karim!.email });
        expect(codeOf(await call(RESET, { id: staff.rahim!.administratorId }, { token: karim.token }))).toBe(
            'FORBIDDEN',
        );
        const owner = await ownerToken();
        const security = await call(
            '{ bdStaffSecurity { administratorId identifier twoFactorEnabled sessions } }',
            {},
            {
                token: owner,
            },
        );
        expect(security.data.bdStaffSecurity).toContainEqual({
            administratorId: staff.rahim!.administratorId,
            identifier: staff.rahim!.email,
            twoFactorEnabled: true,
            sessions: expect.any(Number),
        });
        // An owner can't reset the superadmin's (support's) two-factor, nor their own this way.
        const all = await call(
            '{ bdStaffSecurity { administratorId identifier } }',
            {},
            { token: await superToken() },
        );
        const admins = all.data.bdStaffSecurity as Array<{ administratorId: string; identifier: string }>;
        const superId = admins.find(admin => admin.identifier === 'superadmin')!.administratorId;
        // (Vendure doesn't even show the superadmin to anyone else.)
        expect((await call(RESET, { id: superId }, { token: owner })).errors).toBeDefined();
        expect(
            (await call(RESET, { id: staff.owner!.administratorId }, { token: owner })).errors,
        ).toBeDefined();

        const reset = await call(RESET, { id: staff.rahim!.administratorId }, { token: owner });
        expect(reset.data.resetBdStaffTwoFactor).toBe(true);
        // His sessions ended with it, and the password alone signs him in again.
        expect(codeOf(await call(PRODUCTS, {}, { token: rahim.token }))).toBe('FORBIDDEN');
        const back = await signIn({ username: staff.rahim!.email });
        expect(back.ok).toBe(true);
        expect((await call(MY_TWO_FACTOR, {}, { token: back.token })).data.bdMyTwoFactor.enabled).toBe(false);
        await expectEvent({
            type: 'StaffTwoFactorEvent',
            input: expect.objectContaining({ action: 'reset' }),
        });
        await expectEvent({
            type: 'StaffSessionRevokedEvent',
            input: expect.objectContaining({ reason: 'twoFactorReset' }),
        });
    });
});

describe('wrong tries', () => {
    /** Five wrong tries with the waits between them, as the limits of this suite ask. */
    async function fiveWrongTries(username: string) {
        const answers: Array<string | undefined> = [];
        const wrong = async () =>
            answers.push((await signIn({ username, password: 'wrong-password' })).error);
        await wrong();
        await wrong();
        await wrong();
        // From the third wrong try the next one must wait: 2 seconds, then 4.
        answers.push((await signIn({ username })).error);
        clock.advance(2100);
        await wrong();
        answers.push((await signIn({ username })).error);
        clock.advance(2100);
        answers.push((await signIn({ username })).error);
        clock.advance(2100);
        await wrong();
        // The fifth locked it: even the right password is refused now.
        answers.push((await signIn({ username })).error);
        return answers;
    }

    it('makes the next try wait, then locks; a name nobody has behaves the same', async () => {
        const expected = [
            '',
            '',
            '',
            'TOO_MANY_ATTEMPTS',
            '',
            'TOO_MANY_ATTEMPTS',
            'TOO_MANY_ATTEMPTS',
            '',
            'ACCOUNT_LOCKED',
        ];
        const smsBefore = (await securitySms()).length;
        expect(await fiveWrongTries(staff.karim!.email)).toEqual(expected);
        for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) await guard.forgetIp(ip);
        expect(await fiveWrongTries('ghost@staff.example.com')).toEqual(expected);

        await expectEvent({
            type: 'StaffLockedEvent',
            input: expect.objectContaining({ identifier: staff.karim!.email, userId: expect.anything() }),
        });
        await expectEvent({
            type: 'StaffLockedEvent',
            input: expect.objectContaining({ identifier: 'ghost@staff.example.com', userId: null }),
        });
        await expectEvent({
            type: 'StaffLoginFailedEvent',
            input: expect.objectContaining({ identifier: staff.karim!.email, reason: 'locked' }),
        });
        // The owner is told about the real account, once; not about the name nobody has.
        const sms = await waitFor(securitySms, list => list.length > smsBefore);
        expect(sms.length).toBe(smsBefore + 1);
        const last = sms.find(message => message.idempotencyKey.startsWith('staff-lock:'))!;
        expect(last.to).toBe(OWNER_PHONE);
        expect(last.body).toContain('Karim Test');
        expect(last.body).toContain('15');
    });

    it('is unlocked by an owner, not by other staff; a lock also ends by itself', async () => {
        const UNLOCK = 'mutation ($id: ID!) { unlockBdStaffLogin(administratorId: $id) }';
        const owner = await ownerToken();
        const security = await call('{ bdStaffSecurity { identifier lockedUntil } }', {}, { token: owner });
        const karim = security.data.bdStaffSecurity.find(
            (row: { identifier: string }) => row.identifier === staff.karim!.email,
        );
        const minutes = (new Date(karim.lockedUntil).getTime() - clock.now().getTime()) / MINUTE;
        expect(minutes).toBeGreaterThan(14);
        expect(minutes).toBeLessThanOrEqual(15);

        const salma = await signIn({ username: staff.salma!.email });
        expect(codeOf(await call(UNLOCK, { id: staff.karim!.administratorId }, { token: salma.token }))).toBe(
            'FORBIDDEN',
        );
        expect((await signIn({ username: staff.karim!.email })).error).toBe('ACCOUNT_LOCKED');

        const unlocked = await call(UNLOCK, { id: staff.karim!.administratorId }, { token: owner });
        expect(unlocked.data.unlockBdStaffLogin).toBe(true);
        expect((await signIn({ username: staff.karim!.email })).ok).toBe(true);
        expect(
            (await call(UNLOCK, { id: staff.karim!.administratorId }, { token: owner })).data
                .unlockBdStaffLogin,
        ).toBe(false);
        await expectEvent({ type: 'StaffUnlockedEvent', input: expect.anything() });

        // The other name is still locked, until its 15 minutes are over.
        expect((await signIn({ username: 'ghost@staff.example.com' })).error).toBe('ACCOUNT_LOCKED');
        clock.advance(16 * MINUTE);
        expect((await signIn({ username: 'ghost@staff.example.com' })).error).toBe('');
    });

    it('counts wrong two-factor codes the same way', async () => {
        const { email } = staff.owner as { email: string };
        const answers: Array<string | undefined> = [];
        for (let attempt = 0; attempt < 3; attempt++) {
            answers.push((await signIn({ username: email, code: '000000' })).error);
        }
        answers.push((await signIn({ username: email, code: '000000' })).error);
        expect(answers).toEqual([
            'TWO_FACTOR_INVALID',
            'TWO_FACTOR_INVALID',
            'TWO_FACTOR_INVALID',
            'TOO_MANY_ATTEMPTS',
        ]);
        await guard.unlock(email);
    });

    it('refuses an address after too many wrong tries, whatever the names', async () => {
        for (let attempt = 0; attempt < 12; attempt++) {
            const answer = await signIn({ username: `guess-${attempt}@staff.example.com` });
            expect(answer.error).toBe('');
        }
        const next = await signIn({ username: 'guess-next@staff.example.com' });
        expect(next.error).toBe('TOO_MANY_ATTEMPTS');
        // A real account with its right password is refused from there too.
        expect((await signIn({ username: staff.salma!.email })).error).toBe('TOO_MANY_ATTEMPTS');
        for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) await guard.forgetIp(ip);
        expect((await signIn({ username: staff.salma!.email })).ok).toBe(true);
    });

    it('never lets a staff account in through the Shop API', async () => {
        const shop = await call(
            'mutation ($u: String!, $p: String!) { login(username: $u, password: $p) { __typename } }',
            { u: staff.salma!.email, p: PASSWORD },
            { url: SHOP_API },
        );
        expect(shop.data.login.__typename).toBe('InvalidCredentialsError');
        expect(shop.token).toBeNull();
    });
});

describe('sessions', () => {
    it('lists a user’s sessions with device and address, and ends one at once', async () => {
        const { email } = staff.salma as { email: string };
        const desk = await signIn({ username: email }, { userAgent: CHROME_WINDOWS });
        const phone = await signIn({ username: email }, { userAgent: SAFARI_IPHONE });
        await call(PRODUCTS, {}, { token: phone.token, userAgent: SAFARI_IPHONE });
        const listed = await call(MY_SESSIONS, {}, { token: desk.token, userAgent: CHROME_WINDOWS });
        const sessions = listed.data.bdMySessions as Array<Record<string, Json>>;
        expect(sessions.length).toBeGreaterThanOrEqual(2);
        expect(sessions[0]).toMatchObject({
            current: true,
            device: 'Chrome on Windows',
            userAgent: CHROME_WINDOWS,
        });
        expect(sessions[0]!.ip).toMatch(/127\.0\.0\.1|::1/);
        expect(sessions.filter(session => session.current)).toHaveLength(1);
        const other = sessions.find(session => session.device === 'Safari on iPhone/iPad')!;
        expect(other).toMatchObject({ current: false, userAgent: SAFARI_IPHONE });
        const left = (new Date(other.expiresAt).getTime() - clock.now().getTime()) / HOUR;
        expect(left).toBeGreaterThan(11.9);
        expect(left).toBeLessThanOrEqual(12);

        const REVOKE = 'mutation ($id: ID!) { revokeBdSession(id: $id) }';
        // Not somebody else's.
        const karim = await signIn({ username: staff.karim!.email });
        expect(codeOf(await call(REVOKE, { id: other.id }, { token: karim.token }))).toBe('FORBIDDEN');
        expect((await call(PRODUCTS, {}, { token: phone.token })).errors).toBeUndefined();

        const ended = await call(REVOKE, { id: other.id }, { token: desk.token });
        expect(ended.data.revokeBdSession).toBe(true);
        // The very next request of that session is refused; the other one goes on.
        expect(codeOf(await call(PRODUCTS, {}, { token: phone.token }))).toBe('FORBIDDEN');
        expect((await call(PRODUCTS, {}, { token: desk.token })).errors).toBeUndefined();
        expect((await call(REVOKE, { id: other.id }, { token: desk.token })).data.revokeBdSession).toBe(
            false,
        );
        await expectEvent({
            type: 'StaffSessionRevokedEvent',
            input: expect.objectContaining({ reason: 'user', sessions: 1 }),
        });
    });

    it('ends all the others, and lets an owner see and end a staff member’s', async () => {
        const { email, administratorId } = staff.salma as { email: string; administratorId: string };
        const one = await signIn({ username: email });
        const two = await signIn({ username: email });
        const three = await signIn({ username: email });
        const ended = await call('mutation { revokeBdOtherSessions }', {}, { token: one.token });
        expect(ended.data.revokeBdOtherSessions).toBeGreaterThanOrEqual(2);
        expect(codeOf(await call(PRODUCTS, {}, { token: two.token }))).toBe('FORBIDDEN');
        expect(codeOf(await call(PRODUCTS, {}, { token: three.token }))).toBe('FORBIDDEN');
        const mine = await call(MY_SESSIONS, {}, { token: one.token });
        expect(mine.data.bdMySessions).toHaveLength(1);

        const STAFF_SESSIONS =
            'query ($id: ID!) { bdStaffSessions(administratorId: $id) { id current device ip } }';
        expect(
            codeOf(await call(STAFF_SESSIONS, { id: staff.karim!.administratorId }, { token: one.token })),
        ).toBe('FORBIDDEN');
        const owner = await ownerToken();
        const seen = await call(STAFF_SESSIONS, { id: administratorId }, { token: owner });
        expect(seen.data.bdStaffSessions).toEqual([
            {
                id: mine.data.bdMySessions[0].id,
                current: false,
                device: 'Chrome on Windows',
                ip: expect.any(String),
            },
        ]);
        const all = await call(
            'mutation ($id: ID!) { revokeBdStaffSessions(administratorId: $id) }',
            {
                id: administratorId,
            },
            { token: owner },
        );
        expect(all.data.revokeBdStaffSessions).toBe(1);
        expect(codeOf(await call(PRODUCTS, {}, { token: one.token }))).toBe('FORBIDDEN');
        expect((await call(PRODUCTS, {}, { token: owner })).errors).toBeUndefined();
        await expectEvent({
            type: 'StaffSessionRevokedEvent',
            input: expect.objectContaining({ reason: 'manager' }),
        });
        // Nothing of the ended sessions is left in our table.
        const rows = await connection.rawConnection.getRepository(BdStaffSession).find();
        const open = await connection.rawConnection.query('SELECT id FROM session');
        const openIds = new Set(open.map((row: { id: number }) => String(row.id)));
        for (const row of rows) expect(openIds.has(String(row.sessionId))).toBe(true);
    });

    it('ends a session after 12 hours without a request', async () => {
        const session = await signIn({ username: staff.salma!.email });
        expect((await call(PRODUCTS, {}, { token: session.token })).errors).toBeUndefined();
        clock.advance(11 * HOUR + 50 * MINUTE);
        expect((await call(PRODUCTS, {}, { token: session.token })).errors).toBeUndefined();
        clock.advance(12 * HOUR + MINUTE);
        expect(codeOf(await call(PRODUCTS, {}, { token: session.token }))).toBe('FORBIDDEN');
        // Gone for good, not only refused once.
        clock.advance(-6 * HOUR);
        expect(codeOf(await call(PRODUCTS, {}, { token: session.token }))).toBe('FORBIDDEN');
        clock.advance(6 * HOUR);
        await expectEvent({
            type: 'StaffSessionRevokedEvent',
            input: expect.objectContaining({ reason: 'idle', byUserId: null }),
        });
    });

    it('ends a session 7 days after sign-in, however busy it is', async () => {
        const session = await signIn({ username: staff.salma!.email });
        expect((await call(PRODUCTS, {}, { token: session.token })).errors).toBeUndefined();
        for (let step = 0; step < 15; step++) {
            clock.advance(11 * HOUR);
            expect(
                (await call(PRODUCTS, {}, { token: session.token })).errors,
                `after ${(step + 1) * 11} hours`,
            ).toBeUndefined();
        }
        clock.advance(4 * HOUR);
        expect(codeOf(await call(PRODUCTS, {}, { token: session.token }))).toBe('FORBIDDEN');
        await expectEvent({
            type: 'StaffSessionRevokedEvent',
            input: expect.objectContaining({ reason: 'absolute' }),
        });
        // The daily clean-up ends what ran out of time unasked, and leaves no row without a session.
        const unused = await signIn({ username: staff.salma!.email });
        await call(PRODUCTS, {}, { token: unused.token });
        const busy = await signIn({ username: staff.salma!.email });
        clock.advance(13 * HOUR);
        expect((await call(PRODUCTS, {}, { token: busy.token })).errors).toBeDefined();
        const fresh = await signIn({ username: staff.salma!.email });
        await call(PRODUCTS, {}, { token: fresh.token });
        expect(await server.app.get(StaffSessionService).prune()).toBeGreaterThanOrEqual(1);
        expect(codeOf(await call(PRODUCTS, {}, { token: unused.token }))).toBe('FORBIDDEN');
        expect((await call(PRODUCTS, {}, { token: fresh.token })).errors).toBeUndefined();
        const rows = await connection.rawConnection.query(
            'SELECT count(*)::int AS n FROM bd_staff_session WHERE "sessionId" NOT IN (SELECT id FROM session)',
        );
        expect(rows[0].n).toBe(0);
        // Signing in again just works.
        expect((await signIn({ username: staff.salma!.email })).ok).toBe(true);
    });
});

describe('new-device alert', () => {
    it('sends the owner one SMS per new device, and never holds the sign-in up', async () => {
        const { email } = staff.salma as { email: string };
        const count = async () =>
            (await securitySms()).filter(message => message.idempotencyKey.startsWith('staff-device:'))
                .length;
        // Earlier sign-ins in this suite each came without a cookie: let their SMS settle first.
        await new Promise(resolve => setTimeout(resolve, 500));
        const before = await count();

        const first = await signIn({ username: email }, { userAgent: SAFARI_IPHONE });
        expect(first.ok).toBe(true);
        expect(first.cookie).toMatch(/^bd-staff-device=/);
        const cookie = first.cookie!.split(';')[0]!;
        await waitFor(count, value => value > before);
        expect(await count()).toBe(before + 1);
        const sms = (await securitySms()).sort((a, b) => Number(b.id) - Number(a.id))[0]!;
        expect(sms.to).toBe(OWNER_PHONE);
        expect(sms.language).toBe('bn');
        expect(sms.body).toContain('Salma Test');
        expect(sms.body).toContain('Safari on iPhone/iPad');

        // The same browser again: no SMS. Another user on it: one for them.
        expect((await signIn({ username: email }, { cookie, userAgent: SAFARI_IPHONE })).ok).toBe(true);
        expect((await signIn({ username: email }, { cookie, userAgent: SAFARI_IPHONE })).ok).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(await count()).toBe(before + 1);
        expect((await signIn({ username: staff.karim!.email }, { cookie })).ok).toBe(true);
        await waitFor(count, value => value > before + 1);
        expect(await count()).toBe(before + 2);

        const devices = await connection.rawConnection.getRepository(BdStaffDevice).find();
        // Only a hash of the cookie's ID is kept.
        for (const device of devices) expect(cookie).not.toContain(device.deviceHash);
    });
});

describe('logs', () => {
    it('hold no secret, code, full phone number or address', () => {
        const text = logLines.join('\n');
        for (const name of Object.keys(staff)) {
            const { secret, codes } = staff[name]!;
            if (secret) expect(text).not.toContain(secret);
            for (const code of codes ?? []) expect(text).not.toContain(code);
        }
        expect(text).not.toContain(OWNER_PHONE);
        expect(text).not.toContain('01912345678');
        expect(text).not.toContain(PASSWORD);
    });
});
