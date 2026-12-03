/**
 * Shopper accounts (roadmap phase 32): sign-in codes, password rules and the recycled-number rule.
 * Shared by the core (which enforces them) and the storefront (which explains them).
 */

/** Sign-in codes sent by SMS. Separate from phase 11's COD codes, with the same shape. */
export const LOGIN_CODE_RULES = {
    length: 6,
    ttlMs: 5 * 60_000,
    /** Wrong tries per code; then a new code is needed. */
    attempts: 5,
    /** Between two codes to the same phone. */
    cooldownMs: 60_000,
    /** Codes to one phone in a Dhaka day (all purposes together). */
    perPhonePerDay: 6,
    /** Codes asked for from one IP address in an hour (Bangladeshi carriers share IPs: generous). */
    perIpPerHour: 30,
    /** Sign-in codes a store sends in a Dhaka day, against SMS pumping. */
    perStorePerDay: 1000,
} as const;

/** What a code is for: each kind is checked only for its own purpose. */
export const LOGIN_CODE_PURPOSES = ['login', 'delete', 'phoneOld', 'phoneNew', 'addPhone'] as const;
export type LoginCodePurpose = (typeof LOGIN_CODE_PURPOSES)[number];

/**
 * The recycled-number rule (docs/decisions/recycled-phone-numbers.md): an account whose phone
 * hasn't been used here (no sign-in, no order) for this many months hides its earlier orders,
 * addresses and profile after a sign-in by code, until the shopper types one of those orders' numbers.
 */
export const RECYCLED_NUMBER_RULES = {
    inactiveMonths: 12,
    /** Wrong order numbers per Dhaka day before the shopper is told to contact the store. */
    triesPerDay: 5,
} as const;

/** True when the latest activity is older than the rule allows (or there was none and history exists). */
export function isStaleHistory(latestActivity: Date | null, now: Date = new Date()): boolean {
    if (!latestActivity) return false;
    const limit = new Date(now);
    limit.setUTCMonth(limit.getUTCMonth() - RECYCLED_NUMBER_RULES.inactiveMonths);
    return latestActivity.getTime() < limit.getTime();
}

/** Password rules (OWASP ASVS 2.1): at least 8 characters, long passphrases welcome, no common ones. */
export const PASSWORD_RULES = { minLength: 8, maxLength: 128 } as const;

export type PasswordProblem = 'TOO_SHORT' | 'TOO_LONG' | 'TOO_COMMON';

/**
 * The most used passwords (public breach lists), plus ones common in Bangladesh. Compared without
 * case and with digits and spaces around them ignored ("Password123" counts as "password").
 */
const COMMON_PASSWORDS = new Set([
    '123456',
    '12345678',
    '123456789',
    '1234567890',
    '12345678910',
    '0123456789',
    '00000000',
    '11111111',
    '1111111111',
    '11223344',
    '12341234',
    '12344321',
    '22222222',
    '55555555',
    '66666666',
    '77777777',
    '88888888',
    '99999999',
    '87654321',
    '98765432',
    '987654321',
    '147258369',
    '123123123',
    '112233445566',
    'password',
    'passw0rd',
    'password1',
    'passwort',
    'qwerty',
    'qwertyui',
    'qwertyuiop',
    'qwerty123',
    'asdfghjk',
    'asdfghjkl',
    'zxcvbnm',
    'zxcvbnm1',
    '1q2w3e4r',
    '1qaz2wsx',
    'qazwsxedc',
    'abcd1234',
    'abc12345',
    'abcdefgh',
    'iloveyou',
    'sunshine',
    'princess',
    'football',
    'baseball',
    'welcome',
    'letmein',
    'monkey',
    'dragon',
    'master',
    'superman',
    'batman',
    'trustno1',
    'whatever',
    'starwars',
    'computer',
    'internet',
    'shadow',
    'michael',
    'jennifer',
    'charlie',
    'freedom',
    'secret',
    'admin',
    'administrator',
    'changeme',
    'default',
    'login',
    'access',
    'loveyou',
    'lovely',
    'flower',
    'hello',
    'hellohello',
    'google',
    'facebook',
    'whatsapp',
    'samsung',
    'iphone',
    'android',
    'bangladesh',
    'bangla',
    'dhaka',
    'chittagong',
    'sylhet',
    'allah',
    'allahuakbar',
    'bismillah',
    'muhammad',
    'mohammad',
    'mdrahim',
    'mdkarim',
    'rahman',
    'hossain',
    'islam',
    'ahmed',
    'akter',
    'khatun',
    'joybangla',
    'banglades',
    'cricket',
    'shakib',
    'tamim',
    'mashrafe',
    'bkash',
    'nagad',
    'grameen',
    'grameenphone',
    'robi',
    'banglalink',
    'teletalk',
    'ecomm',
    'shop',
    'shopping',
    'online',
    'onlineshop',
]);

/** Why a new password isn't accepted, or null when it is. */
export function passwordProblem(password: string): PasswordProblem | null {
    const length = [...password].length;
    if (length < PASSWORD_RULES.minLength) return 'TOO_SHORT';
    if (length > PASSWORD_RULES.maxLength) return 'TOO_LONG';
    const lower = password.toLowerCase().trim();
    const core = lower.replace(/^[\d\s!@#.]+|[\d\s!@#.]+$/g, '');
    if (COMMON_PASSWORDS.has(lower) || (core && COMMON_PASSWORDS.has(core)) || /^(.)\1+$/.test(lower)) {
        return 'TOO_COMMON';
    }
    return null;
}

/** An order number as a shopper types it, for the history check: trimmed, `#` and spaces removed, upper case. */
export function normalizeTypedOrderNumber(typed: string): string {
    return typed
        .normalize('NFKC')
        .replace(/[০-৯]/g, digit => String(digit.charCodeAt(0) - 0x09e6))
        .replace(/[#\s]/g, '')
        .toUpperCase()
        .slice(0, 40);
}

/**
 * The status a shopper sees for an order imported from WooCommerce: the nearest of ours
 * (`pending` was waiting for payment, `processing` and `on-hold` were being handled).
 */
export function legacyOrderStatus(wooStatus: string): string {
    switch (wooStatus) {
        case 'completed':
            return 'delivered';
        case 'cancelled':
        case 'failed':
            return 'cancelled';
        case 'refunded':
        case 'returned':
            return 'returned';
        case 'pending':
            return 'awaitingPayment';
        case 'processing':
            return 'confirmed';
        case 'shipped':
        case 'shipping':
            return 'shipped';
        default:
            return 'new';
    }
}
