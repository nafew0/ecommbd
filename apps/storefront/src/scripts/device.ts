import {
    DEVICE_COOKIE,
    DEVICE_MAX_AGE_SECONDS,
    DEVICE_STORAGE_KEY,
    isDeviceId,
    newDeviceId,
} from '@ecommbd/shared/device-id';

/**
 * Keeps the device ID's two copies in step (roadmap phase 28), on the pages where orders are placed
 * (the checkout and sales pages' order forms). Whichever copy is missing is restored from the other.
 * When both exist and differ, localStorage wins: the cookie was cleared and the server just set a
 * new one. Not a fingerprint: a random value, first-party, read only when an order is placed.
 */
export function keepDeviceId(): void {
    let stored: string | null = null;
    try {
        stored = localStorage.getItem(DEVICE_STORAGE_KEY);
    } catch {
        // Storage blocked: the cookie alone still works.
    }
    const cookie = new RegExp(`(?:^|; )${DEVICE_COOKIE}=([^;]*)`).exec(document.cookie)?.[1];
    const id = isDeviceId(stored) ? stored : isDeviceId(cookie) ? cookie : newDeviceId();
    if (id !== stored) {
        try {
            localStorage.setItem(DEVICE_STORAGE_KEY, id);
        } catch {
            // As above.
        }
    }
    if (id !== cookie) {
        const secure = location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${DEVICE_COOKIE}=${id}; Path=/; Max-Age=${DEVICE_MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
    }
}
