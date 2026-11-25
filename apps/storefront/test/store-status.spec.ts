import { defaultThemeSettings } from '@ecommbd/sections';
import { describe, expect, it } from 'vitest';
import {
    closedPage,
    HIDDEN_ROBOTS_TXT,
    openWhileClosed,
    previewCookie,
    previewCookieToken,
    previewLinkResponse,
} from '../src/lib/store-status';

/** Store controls on the storefront (roadmap phase 27): the "back soon" page and the preview link. */

const NOW = new Date('2026-11-26T06:00:00.000Z');

function settings(overrides: Record<string, unknown> = {}) {
    return {
        profile: {
            storeName: { bn: 'রঙিন <শাড়ি>', en: 'Rongin Saree' },
            logo: null,
            favicon: null,
            phones: ['+8801712345678'],
            whatsapp: '+8801812345678',
            ...overrides,
        },
        locale: { defaultLanguage: 'bn', banglaDigits: true },
    } as never;
}

const status = (patch: Record<string, unknown> = {}) => ({
    maintenance: true,
    maintenanceMessage: { bn: '', en: '' },
    backBy: null,
    hideFromSearch: false,
    ...patch,
});

describe('the "back soon" page', () => {
    it('answers 503 with Retry-After, no-store and the marker Varnish keeps it by', async () => {
        const response = closedPage({
            lang: 'bn',
            settings: settings(),
            theme: defaultThemeSettings('minimal'),
            status: status({ backBy: '2026-11-26T08:00:00.000Z' }),
            storeId: 'store27',
            now: NOW,
        });
        expect(response.status).toBe(503);
        expect(Object.fromEntries(response.headers)).toMatchObject({
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'retry-after': '7200',
            'x-robots-tag': 'noindex',
            'x-store-maintenance': '1',
            xkey: 'store27:store store27:settings',
        });
        const html = await response.text();
        // Bangla first (the page's language), English below; the store's name escaped.
        expect(html).toContain('<html lang="bn" data-theme="minimal"');
        expect(html).toContain('<h1>শিগগিরই ফিরছি</h1>');
        expect(html).toContain('<section class="closed-other" lang="en">');
        expect(html).toContain('We’ll be back soon');
        expect(html).toContain('রঙিন &lt;শাড়ি&gt;');
        // The "back by" time in Dhaka time, with Bangla digits on the Bangla side only.
        expect(html).toContain('২৬/১১/২০২৬ ১৪:০০-এর মধ্যে আবার খুলবে বলে আশা করছি।');
        expect(html).toContain('We expect to be back by 26/11/2026 14:00.');
        // Call and WhatsApp as plain links; no script anywhere.
        expect(html).toContain('href="tel:+8801712345678"');
        expect(html).toContain('কল করুন 01712-345678');
        expect(html).toContain('href="https://wa.me/8801812345678"');
        expect(html).not.toMatch(/<script/i);
        expect(html).toContain('<link rel="stylesheet" href="/store-closed.css">');
        expect(html).not.toContain('/theme.css');
    });

    it("shows the merchant's message, escaped, and an hour's Retry-After without a time", async () => {
        const response = closedPage({
            lang: 'en',
            settings: settings({ phones: [], whatsapp: '' }),
            theme: defaultThemeSettings('bazaar'),
            status: status({
                maintenanceMessage: { bn: 'নতুন কালেকশন <b>আসছে</b>', en: '' },
                backBy: '2026-11-25T08:00:00.000Z',
            }),
            storeId: 'store27',
            now: NOW,
        });
        expect(response.headers.get('retry-after')).toBe('3600');
        const html = await response.text();
        expect(html).toContain('<html lang="en" data-theme="bazaar"');
        expect(html).toContain('নতুন কালেকশন &lt;b&gt;আসছে&lt;/b&gt;');
        // No English message: ours.
        expect(html).toContain('We are working on the shop right now.');
        // A time that has passed isn't shown; no phone, no help line.
        expect(html).not.toContain('expect to be back');
        expect(html).not.toContain('closed-help');
        expect(html).toContain('<span class="closed-name">Rongin Saree</span>');
    });

    it("uses the store's logo and the theme's own colours", async () => {
        const theme = defaultThemeSettings('minimal');
        theme.colours.accent = '#7a1f5c';
        const logo = {
            id: '1',
            name: 'logo',
            preview: 'https://shop.test/assets/preview/logo.png',
            width: 400,
            height: 100,
            customFields: {
                bdImage: {
                    status: 'ready',
                    width: 400,
                    height: 100,
                    srcset: '/img/abc/160.webp 160w, /img/abc/320.webp 320w',
                    variants: [
                        { width: 160, height: 40, url: '/img/abc/160.webp' },
                        { width: 320, height: 80, url: '/img/abc/320.webp' },
                    ],
                },
            },
        };
        const html = await closedPage({
            lang: 'bn',
            settings: settings({ logo, favicon: { preview: 'https://shop.test/assets/preview/icon.png' } }),
            theme,
            status: status(),
            storeId: 's',
            now: NOW,
        }).text();
        expect(html).toContain(
            '<img src="/img/abc/320.webp" srcset="/img/abc/160.webp 160w, /img/abc/320.webp 320w"',
        );
        expect(html).toContain('alt="রঙিন &lt;শাড়ি&gt;"');
        expect(html).toMatch(/<link rel="stylesheet" href="\/theme\.css\?v=\w+">/);
        expect(html).toContain('href="/assets/preview/icon.png?preset=tiny"');
    });

    it('leaves robots.txt, the theme, sitemaps and pages of orders already placed open', () => {
        for (const path of [
            '/robots.txt',
            '/theme.css',
            '/sitemap.xml',
            '/sitemap-products.xml',
            '/checkout/thank-you/',
            '/t/AbC123/',
            '/s/honey/thank-you/',
        ])
            expect(openWhileClosed(path), path).toBe(true);
        for (const path of [
            '/',
            '/cart/',
            '/checkout/',
            '/cart/drawer/',
            '/product/x/',
            '/s/honey/',
            '/track/',
        ])
            expect(openWhileClosed(path), path).toBe(false);
    });
});

describe('the staff preview link', () => {
    it('reads its cookie among others', () => {
        expect(previewCookieToken('cart_count=2; bd-store-preview=abc_-9; x=1')).toBe('abc_-9');
        expect(previewCookieToken('bd-store-preview=')).toBeNull();
        expect(previewCookieToken(null)).toBeNull();
        expect(previewCookieToken('other-bd-store-preview=abc')).toBeNull();
    });

    it('sets an HttpOnly cookie for 12 hours, or removes it', () => {
        expect(previewCookie('abc', false)).toBe(
            'bd-store-preview=abc; Path=/; Max-Age=43200; HttpOnly; SameSite=Lax',
        );
        expect(previewCookie(null, true)).toBe(
            'bd-store-preview=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure',
        );
    });

    it('goes back to the address without the token, never stored, with the cookie only when valid', () => {
        const url = new URL('http://shop.test/en/product/x/?store-preview=tok123&color=red');
        const valid = previewLinkResponse(url, true, true);
        expect(valid.status).toBe(302);
        expect(Object.fromEntries(valid.headers)).toMatchObject({
            location: '/en/product/x/?color=red',
            'cache-control': 'private, no-store',
            'referrer-policy': 'no-referrer',
            'set-cookie': 'bd-store-preview=tok123; Path=/; Max-Age=43200; HttpOnly; SameSite=Lax; Secure',
        });
        const wrong = previewLinkResponse(new URL('http://shop.test/?store-preview=old'), false, false);
        expect(wrong.headers.get('location')).toBe('/');
        expect(wrong.headers.get('set-cookie')).toContain('Max-Age=0');
    });
});

describe('hidden from search engines', () => {
    it('disallows everything in robots.txt and names no sitemap', () => {
        expect(HIDDEN_ROBOTS_TXT).toBe('User-agent: *\nDisallow: /\n');
        expect(HIDDEN_ROBOTS_TXT).not.toContain('Sitemap');
    });
});
