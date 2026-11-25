import { PermissionDefinition } from '@vendure/core';

export const BD_STAFF_AUTH_PLUGIN_OPTIONS = Symbol('BD_STAFF_AUTH_PLUGIN_OPTIONS');
export const loggerCtx = 'BdStaffAuthPlugin';

/** Managing other staff members' sign-in: their sessions, two-factor reset, unlocking. Owners have it. */
export const manageStaffPermission = new PermissionDefinition({
    name: 'ManageStaff',
    description: 'Manage staff sign-in: see and end their sessions, reset two-factor, unlock an account',
});

/** The store's staff sign-in settings in Vendure's settings store. Written only by our service. */
export const STAFF_AUTH_SETTINGS_KEY = 'bdStaffAuth.settings';

/** An admin session ends after this long without a request, and this long after sign-in at the latest. */
export const SESSION_IDLE_MS = 12 * 3_600_000;
export const SESSION_ABSOLUTE_MS = 7 * 24 * 3_600_000;
/** "Remember this device": no code is asked on it for this long. */
export const TRUSTED_DEVICE_MS = 30 * 24 * 3_600_000;
/** How long the device cookie itself lives (it only says "this browser"; trust is kept on the server). */
export const DEVICE_COOKIE_MS = 365 * 24 * 3_600_000;
export const DEVICE_COOKIE = 'bd-staff-device';
/** A session's "last active" time is written at most this often. */
export const TOUCH_EVERY_MS = 60_000;
/** A session that was just checked is not looked up again for this long (ending one is instant anyway). */
export const CHECK_EVERY_MS = 15_000;
export const RECOVERY_CODES = 10;

/** What `authenticationError` says when sign-in is refused for a reason the sign-in page shows. */
export const LOGIN_ERRORS = {
    /** The password was right; now send the code from the authenticator app (or a recovery code). */
    codeRequired: 'TWO_FACTOR_REQUIRED',
    codeInvalid: 'TWO_FACTOR_INVALID',
    /** Wait a little before the next try (the wait doubles with each wrong try), or too many from this IP. */
    throttled: 'TOO_MANY_ATTEMPTS',
    /** Too many wrong tries: locked for a while. The same for names that don't exist. */
    locked: 'ACCOUNT_LOCKED',
} as const;

export interface LoginLimits {
    /** Wrong tries (password or code) on one account before it locks. */
    maxFailures: number;
    lockMs: number;
    /** Wrong tries are counted over this long. */
    failureWindowMs: number;
    /** From this many wrong tries on, the next try must wait: baseDelayMs, then double each time. */
    delayAfter: number;
    baseDelayMs: number;
    /** Wrong tries from one IP address (any account) per window before that address is refused. */
    perIp: { limit: number; windowMs: number };
}

export const DEFAULT_LOGIN_LIMITS: LoginLimits = {
    maxFailures: 10,
    lockMs: 15 * 60_000,
    failureWindowMs: 15 * 60_000,
    delayAfter: 3,
    baseDelayMs: 1000,
    perIp: { limit: 30, windowMs: 15 * 60_000 },
};

export interface BdStaffAuthPluginOptions {
    /** The cache Redis, for wrong-try counters and locks. */
    redis: { host?: string; port?: number; username?: string; password?: string };
    redisKeyPrefix: string;
    /** SECRETS_KEYRING: encrypts authenticator secrets. Without it two-factor can't be turned on. */
    keyring?: string;
    /** Signs the device cookie and peppers recovery-code hashes (COOKIE_SECRET). */
    secret: string;
    /** The device cookie is sent over HTTPS only (staging and production). */
    secureCookies: boolean;
    /**
     * STAFF_2FA_ENFORCE. On: owners (and all staff, when the store says so) without two-factor can
     * only reach the calls that set it up. Off: two-factor is optional for everyone; whoever turned
     * it on is still asked for a code.
     */
    enforceTwoFactor: boolean;
    /** SMS the owner when a staff member signs in on a new device (default on). */
    newDeviceAlerts?: boolean;
    /** The name shown in the authenticator app when the store has no name yet. */
    issuer?: string;
    limits?: Partial<LoginLimits>;
}
