import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Time-based one-time codes (RFC 6238: HMAC-SHA1, 6 digits, 30 seconds: what every authenticator
 * app expects), recovery codes and the signed device cookie. Pure functions, no database.
 */

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(bytes: Buffer): string {
    let bits = '';
    for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
    let output = '';
    for (let index = 0; index < bits.length; index += 5) {
        output += BASE32[parseInt(bits.slice(index, index + 5).padEnd(5, '0'), 2)];
    }
    return output;
}

export function base32Decode(text: string): Buffer {
    let bits = '';
    for (const character of text.toUpperCase().replace(/[\s=-]/g, '')) {
        const value = BASE32.indexOf(character);
        if (value < 0) throw new Error('Not base32');
        bits += value.toString(2).padStart(5, '0');
    }
    const bytes: number[] = [];
    for (let index = 0; index + 8 <= bits.length; index += 8) {
        bytes.push(parseInt(bits.slice(index, index + 8), 2));
    }
    return Buffer.from(bytes);
}

/** A new authenticator secret: 160 random bits, as base32 (what the app and the QR code take). */
export function generateTotpSecret(): string {
    return base32Encode(randomBytes(20));
}

export function totpStep(at: Date): number {
    return Math.floor(at.getTime() / 1000 / TOTP_PERIOD_SECONDS);
}

/** The code for one 30-second step (RFC 4226 truncation). */
export function totpCode(secret: string, step: number): string {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
    const offset = digest[digest.length - 1]! & 0x0f;
    const binary = digest.readUInt32BE(offset) & 0x7fffffff;
    return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/** Same length or not, the comparison takes the same time. */
export function safeEqual(a: string, b: string): boolean {
    const left = createHmac('sha256', 'compare').update(a).digest();
    const right = createHmac('sha256', 'compare').update(b).digest();
    return timingSafeEqual(left, right);
}

/**
 * Which step the code belongs to: this one, the one before or the one after (clocks drift), or
 * null. Every candidate is compared, so the time taken says nothing about which one matched.
 */
export function matchTotp(secret: string, code: string, at: Date): number | null {
    const typed = code.replace(/\s/g, '');
    const current = totpStep(at);
    let matched: number | null = null;
    for (const step of [current - 1, current, current + 1]) {
        if (safeEqual(totpCode(secret, step), typed) && matched === null) matched = step;
    }
    return /^\d{6}$/.test(typed) ? matched : null;
}

/** The address a QR code carries, so the authenticator app adds the account in one scan. */
export function otpauthUri(secret: string, account: string, issuer: string): string {
    const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
    const query = `secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
    return `otpauth://totp/${label}?${query}`;
}

/** A recovery code: 80 random bits as `xxxx-xxxx-xxxx-xxxx` (letters and digits that can't be mixed up). */
export function generateRecoveryCode(): string {
    const text = base32Encode(randomBytes(10)).toLowerCase();
    return text.match(/.{4}/g)!.join('-');
}

/** What the user typed, without spaces, dashes or capitals. */
export function normalizeRecoveryCode(code: string): string {
    return code.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Recovery codes are stored only as this keyed hash (the key is the server's secret). */
export function hashRecoveryCode(code: string, userId: string | number, secret: string): string {
    return createHmac('sha256', secret)
        .update(`bd-staff-recovery:${userId}:${normalizeRecoveryCode(code)}`)
        .digest('hex');
}

const sign = (value: string, secret: string) =>
    createHmac('sha256', secret).update(`bd-staff-device:${value}`).digest('base64url');

/** A new device cookie value: a random ID and its signature. */
export function newDeviceToken(secret: string): { token: string; device: string } {
    const device = randomBytes(24).toString('base64url');
    return { token: `${device}.${sign(device, secret)}`, device };
}

/** The device ID of a cookie we signed, or null for anything else. */
export function readDeviceToken(token: string | undefined, secret: string): string | null {
    const [device, signature, ...rest] = (token ?? '').split('.');
    if (!device || !signature || rest.length) return null;
    return safeEqual(sign(device, secret), signature) ? device : null;
}

/** "Chrome on Windows" from a user agent: enough to recognise a device in a list, never exact. */
export function describeDevice(userAgent: string | undefined | null): string {
    const agent = userAgent ?? '';
    if (!agent) return 'Unknown device';
    const browser =
        (/Edg\//.test(agent) && 'Edge') ||
        (/OPR\/|Opera/.test(agent) && 'Opera') ||
        (/SamsungBrowser/.test(agent) && 'Samsung Internet') ||
        (/Firefox\/|FxiOS/.test(agent) && 'Firefox') ||
        (/Chrome\/|CriOS/.test(agent) && 'Chrome') ||
        (/Safari\//.test(agent) && 'Safari') ||
        'Browser';
    const system =
        (/Android/.test(agent) && 'Android') ||
        (/iPhone|iPad|iPod/.test(agent) && 'iPhone/iPad') ||
        (/Windows/.test(agent) && 'Windows') ||
        (/Mac OS X|Macintosh/.test(agent) && 'Mac') ||
        (/Linux/.test(agent) && 'Linux') ||
        '';
    if (browser === 'Browser' && !system) return 'Unknown device';
    return system ? `${browser} on ${system}` : browser;
}
