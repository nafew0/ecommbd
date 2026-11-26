import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepDeviceId } from '../src/scripts/device';

/** The checkout script's device ID sync (phase 28), with a fake cookie jar and localStorage. */
function browser({ cookie = '', stored = null as string | null, storage = true, https = false } = {}) {
    const jar = { cookie };
    const items = new Map<string, string>(stored ? [['bd-device', stored]] : []);
    const blocked = () => {
        throw new Error('SecurityError');
    };
    vi.stubGlobal('document', {
        get cookie() {
            return jar.cookie;
        },
        set cookie(line: string) {
            jar.cookie = line;
        },
    });
    vi.stubGlobal('localStorage', {
        getItem: storage ? (key: string) => items.get(key) ?? null : blocked,
        setItem: storage ? (key: string, value: string) => items.set(key, value) : blocked,
    });
    vi.stubGlobal('location', { protocol: https ? 'https:' : 'http:' });
    return { jar, items };
}

const A = 'AAAAAAAAAAAAAAAAAAAAAA';
const B = 'BBBBBBBBBBBBBBBBBBBBBB';

afterEach(() => vi.unstubAllGlobals());

describe('keepDeviceId', () => {
    it('restores a cleared cookie from localStorage (localStorage wins)', () => {
        const { jar, items } = browser({ cookie: `cart_count=1; bd_device=${B}`, stored: A });
        keepDeviceId();
        expect(jar.cookie).toBe(`bd_device=${A}; Path=/; Max-Age=34560000; SameSite=Lax`);
        expect(items.get('bd-device')).toBe(A);
    });

    it('restores cleared localStorage from the cookie, and changes nothing when both agree', () => {
        const { jar, items } = browser({ cookie: `bd_device=${A}` });
        keepDeviceId();
        expect(items.get('bd-device')).toBe(A);
        expect(jar.cookie).toBe(`bd_device=${A}`);
    });

    it('makes one when there is none, Secure on HTTPS', () => {
        const { jar, items } = browser({ https: true });
        keepDeviceId();
        const id = items.get('bd-device')!;
        expect(id).toMatch(/^[\w-]{22}$/);
        expect(jar.cookie).toBe(`bd_device=${id}; Path=/; Max-Age=34560000; SameSite=Lax; Secure`);
    });

    it('works with the cookie alone when storage is blocked', () => {
        const { jar } = browser({ cookie: `bd_device=${A}`, storage: false });
        keepDeviceId();
        expect(jar.cookie).toBe(`bd_device=${A}`);
        const empty = browser({ storage: false });
        keepDeviceId();
        expect(empty.jar.cookie).toMatch(/^bd_device=[\w-]{22}; Path=\//);
    });
});
