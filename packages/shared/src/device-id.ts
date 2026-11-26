/**
 * The first-party device ID (roadmap phase 28): 128 random bits, base64url (22 characters), kept in
 * a cookie and in localStorage, so one browser's repeated orders can be counted. It is not a
 * fingerprint: nothing about the device goes into it, and it is never shared. The storefront passes
 * it to the core in a header; the core keeps only a keyed hash of it on the order.
 *
 * Browser-safe (the storefront's checkout script uses it): no Node modules here.
 */

export const DEVICE_COOKIE = 'bd_device';
export const DEVICE_STORAGE_KEY = 'bd-device';
/** The request header the storefront sends it to the core in. */
export const DEVICE_HEADER = 'x-bd-device';
/** 400 days: the longest a browser keeps a cookie. */
export const DEVICE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

export function isDeviceId(value: unknown): value is string {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
}

/** A new device ID. `fill` is for tests (default: the platform's secure random numbers). */
export function newDeviceId(
    fill: (bytes: Uint8Array) => Uint8Array = bytes => crypto.getRandomValues(bytes),
): string {
    let binary = '';
    for (const byte of fill(new Uint8Array(16))) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
