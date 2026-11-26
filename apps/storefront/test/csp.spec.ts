import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, type CspOptions } from '../src/lib/csp';
import { isSensitivePath, NO_CUSTOM_SCRIPTS, scriptHash, scriptsForPage } from '../src/lib/custom-scripts';

/** The policy exactly as the middleware built it before phase 26, to compare byte for byte. */
function before(options: {
    extra?: string[];
    metaPixel?: boolean;
    editorOrigin?: string;
    looseStyles?: boolean;
    styleHashes?: string[];
}): string {
    const extra = (options.extra ?? []).join(' ');
    const meta = options.metaPixel ? ' https://connect.facebook.net' : '';
    const metaBeacon = options.metaPixel ? ' https://www.facebook.com' : '';
    const style = options.looseStyles
        ? "style-src 'self' 'unsafe-inline'"
        : ["style-src 'self'", ...(options.styleHashes ?? []).map(hash => `'sha256-${hash}'`)].join(' ');
    return [
        "default-src 'self'",
        `script-src 'self'${meta} ${extra}`.trim(),
        style,
        `img-src 'self' data: https://i.ytimg.com${metaBeacon} ${extra}`.trim(),
        "font-src 'self'",
        `connect-src 'self'${meta}${metaBeacon} ${extra}`.trim(),
        `frame-src https://www.youtube-nocookie.com https://www.facebook.com https://www.google.com`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        `frame-ancestors 'self'${options.editorOrigin ? ` ${options.editorOrigin}` : ''}`,
    ].join('; ');
}

const script = (uid: string, body: string, position = 'footer') => ({
    uid,
    position,
    kind: 'script',
    attrs: {},
    body,
});
const config = (entries: unknown[], extra: Partial<typeof NO_CUSTOM_SCRIPTS> = {}) => ({
    active: true,
    checkout: false,
    domains: ['www.googletagmanager.com', '*.tawk.to'],
    entries,
    ...extra,
});

describe('Content Security Policy', () => {
    const cases: CspOptions[] = [
        {},
        { extra: ['https://cdn.example.com', 'https://img.example.com'] },
        { metaPixel: true },
        { metaPixel: true, extra: ['https://cdn.example.com'], styleHashes: ['abc=', 'def='] },
        { looseStyles: true, editorOrigin: 'http://localhost:3000' },
    ];

    it('is byte-identical to the old policy without custom scripts', () => {
        for (const options of cases) {
            expect(contentSecurityPolicy(options)).toBe(before(options));
            expect(contentSecurityPolicy({ ...options, custom: null })).toBe(before(options));
            // A page that carries none of them: an empty list changes nothing either.
            expect(contentSecurityPolicy({ ...options, custom: { domains: [], scriptHashes: [] } })).toBe(
                before(options),
            );
        }
        expect(contentSecurityPolicy()).toBe(
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://i.ytimg.com; " +
                "font-src 'self'; connect-src 'self'; frame-src https://www.youtube-nocookie.com " +
                "https://www.facebook.com https://www.google.com; object-src 'none'; base-uri 'self'; " +
                "form-action 'self'; frame-ancestors 'self'",
        );
    });

    it('is byte-identical too with TikTok, GA4 and Tag Manager off (phase 31)', () => {
        for (const options of cases) {
            expect(contentSecurityPolicy({ ...options, tiktokPixel: false, googleTag: false })).toBe(
                before(options),
            );
        }
    });

    it('adds TikTok’s and Google’s origins only when that platform’s browser script is on', () => {
        const directives = (options: CspOptions) =>
            Object.fromEntries(
                contentSecurityPolicy(options)
                    .split('; ')
                    .map(part => [part.split(' ')[0], part]),
            );
        const off = directives({ metaPixel: true });

        const tiktok = directives({ metaPixel: true, tiktokPixel: true });
        expect(tiktok['script-src']).toBe(
            "script-src 'self' https://connect.facebook.net https://analytics.tiktok.com",
        );
        expect(tiktok['connect-src']).toBe(
            "connect-src 'self' https://connect.facebook.net https://www.facebook.com " +
                'https://analytics.tiktok.com https://analytics-ipv6.tiktokw.us https://ads.tiktok.com',
        );
        expect(tiktok['img-src']).toBe(
            "img-src 'self' data: https://i.ytimg.com https://www.facebook.com " +
                'https://analytics.tiktok.com https://ads.tiktok.com',
        );
        expect(contentSecurityPolicy({ tiktokPixel: true })).not.toMatch(/googletagmanager|google-analytics/);

        const google = directives({ googleTag: true, extra: ['https://cdn.example.com'] });
        expect(google['script-src']).toBe(
            "script-src 'self' https://www.googletagmanager.com https://cdn.example.com",
        );
        expect(google['connect-src']).toBe(
            "connect-src 'self' https://www.googletagmanager.com https://*.google-analytics.com " +
                'https://*.analytics.google.com https://cdn.example.com',
        );
        expect(google['img-src']).toBe(
            "img-src 'self' data: https://i.ytimg.com https://www.googletagmanager.com " +
                'https://*.google-analytics.com https://cdn.example.com',
        );
        expect(contentSecurityPolicy({ googleTag: true })).not.toMatch(/tiktok/);

        // Nothing else moves, and nothing loose comes in: no inline scripts, no eval, no nonce.
        for (const on of [tiktok, google, directives({ tiktokPixel: true, googleTag: true })]) {
            for (const name of [
                'default-src',
                'style-src',
                'font-src',
                'frame-src',
                'object-src',
                'form-action',
            ])
                expect(on[name]).toBe(directives({})[name]);
            expect(Object.values(on).join('; ')).not.toMatch(
                /unsafe-inline|unsafe-eval|strict-dynamic|nonce-|blob:|\s\*(\s|;|$)/,
            );
        }
        expect(off['script-src']).toBe("script-src 'self' https://connect.facebook.net");
    });

    it('allows exactly the listed domains and each inline script’s hash', () => {
        const hash = scriptHash('window.x = 1;');
        const csp = contentSecurityPolicy({
            custom: { domains: ['www.googletagmanager.com', '*.tawk.to'], scriptHashes: [hash] },
        });
        const directive = (name: string) => csp.split('; ').find(part => part.startsWith(`${name} `));
        expect(directive('script-src')).toBe(
            `script-src 'self' 'sha256-${hash}' https://www.googletagmanager.com https://*.tawk.to`,
        );
        expect(directive('connect-src')).toBe(
            "connect-src 'self' https://www.googletagmanager.com https://*.tawk.to",
        );
        expect(directive('img-src')).toBe(
            "img-src 'self' data: https://i.ytimg.com https://www.googletagmanager.com https://*.tawk.to",
        );
        expect(directive('frame-src')).toBe(
            'frame-src https://www.youtube-nocookie.com https://www.facebook.com https://www.google.com ' +
                'https://www.googletagmanager.com https://*.tawk.to',
        );
        // Nothing else moved, and nothing loose came in.
        expect(directive('style-src')).toBe("style-src 'self'");
        expect(directive('default-src')).toBe("default-src 'self'");
        expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|strict-dynamic|blob:|\s\*(\s|;|$)/);
    });

    it('drops anything that is not a host name or a hash before it reaches the header', () => {
        const csp = contentSecurityPolicy({
            custom: {
                domains: [
                    "'unsafe-inline'",
                    '*',
                    'https://evil.example.com',
                    'ok.example.com; script-src *',
                    'ok.example.com',
                ],
                scriptHashes: ["x' 'unsafe-inline", scriptHash('a')],
            },
        });
        expect(csp).toContain(`script-src 'self' 'sha256-${scriptHash('a')}' https://ok.example.com;`);
        expect(csp).not.toContain('unsafe-inline');
        expect(csp).not.toContain('evil');
        expect(csp.match(/script-src/g)).toHaveLength(1);
    });
});

describe('custom scripts on a page', () => {
    const entries = [
        script('a1', 'window.x = 1;', 'head'),
        {
            uid: 'a2',
            position: 'footer',
            kind: 'script',
            attrs: { src: 'https://www.googletagmanager.com/gtm.js', async: '' },
            body: '',
        },
        {
            uid: 'a3',
            position: 'head',
            kind: 'meta',
            attrs: { name: 'google-site-verification', content: 'abc' },
        },
        {
            uid: 'a4',
            position: 'footer',
            kind: 'noscript',
            items: [{ tag: 'img', attrs: { src: 'https://px.example.com/p.gif' } }],
        },
    ];

    it('splits them into metas, loader scripts and noscripts, with a hash per inline script', () => {
        const page = scriptsForPage(config(entries), '/product/shirt/', false);
        expect(page).toEqual({
            metas: [{ name: 'google-site-verification', content: 'abc' }],
            noscripts: [[{ tag: 'img', attrs: { src: 'https://px.example.com/p.gif' } }]],
            scripts: [
                { p: 'h', a: {}, b: 'window.x = 1;' },
                { p: 'f', a: { src: 'https://www.googletagmanager.com/gtm.js', async: '' }, b: '' },
            ],
            domains: ['www.googletagmanager.com', '*.tawk.to'],
            scriptHashes: [scriptHash('window.x = 1;')],
        });
        expect(scriptHash('window.x = 1;')).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    });

    it('is nothing in safe mode, with no entries, or in the page editor’s preview', () => {
        expect(scriptsForPage(NO_CUSTOM_SCRIPTS, '/', false)).toBeNull();
        expect(scriptsForPage(config(entries, { active: false }), '/', false)).toBeNull();
        expect(scriptsForPage(config([]), '/', false)).toBeNull();
        expect(scriptsForPage(config('not a list' as never), '/', false)).toBeNull();
        expect(scriptsForPage(config(entries), '/', true)).toBeNull();
    });

    it('checks every entry again and drops what the parser would refuse', () => {
        const page = scriptsForPage(
            config([
                script('a1', 'ok()'),
                { uid: 'a2', position: 'footer', kind: 'script', attrs: { onload: 'steal()' }, body: 'x' },
                {
                    uid: 'a3',
                    position: 'footer',
                    kind: 'script',
                    attrs: { src: 'http://insecure.example.com/a.js' },
                    body: '',
                },
                {
                    uid: 'a4',
                    position: 'head',
                    kind: 'meta',
                    attrs: { 'http-equiv': 'refresh', content: '0;url=//evil.example.com' },
                },
                { uid: 'a5', position: 'footer', kind: 'iframe', attrs: {} },
            ]),
            '/',
            false,
        );
        expect(page?.scripts).toEqual([{ p: 'f', a: {}, b: 'ok()' }]);
        expect(page?.metas).toEqual([]);
        expect(
            scriptsForPage(config([{ kind: 'meta', attrs: { 'http-equiv': 'refresh' } }]), '/', false),
        ).toBeNull();
    });

    it('stays off the cart, checkout, tracking, review and account pages unless allowed', () => {
        const sensitive = [
            '/cart/',
            '/checkout/',
            '/checkout/pay/',
            '/checkout/thank-you/',
            '/en/checkout/',
            '/bn/cart',
            '/track/',
            '/t/abc123/',
            '/r/abc123/',
            '/account/',
            '/s/eid-offer/order/',
            '/s/eid-offer/thank-you/',
            '/CHECKOUT/',
        ];
        for (const page of sensitive) {
            expect(isSensitivePath(page), page).toBe(true);
            expect(scriptsForPage(config(entries), page, false), page).toBeNull();
            expect(scriptsForPage(config(entries, { checkout: true }), page, false), page).not.toBeNull();
        }
        for (const page of [
            '/',
            '/product/cart-wheel/',
            '/s/eid-offer/',
            '/search/',
            '/checkout-guide/',
            '/en/',
            '/track-record/',
        ]) {
            expect(isSensitivePath(page), page).toBe(false);
            expect(scriptsForPage(config(entries), page, false), page).not.toBeNull();
        }
    });
});

describe('the custom-scripts loader', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/scripts/custom-scripts.ts'), 'utf8');
    const layout = fs.readFileSync(path.join(__dirname, '../src/layouts/Layout.astro'), 'utf8');

    it('waits for idle or the first touch, and isolates each script', () => {
        expect(source).toContain('requestIdleCallback');
        expect(source).toContain('try {');
        // It never writes HTML: scripts are made as elements, attribute by attribute.
        expect(source).not.toMatch(/innerHTML|document\.write|insertAdjacentHTML|eval\(/);
    });

    it('is loaded only by a page that carries custom scripts, and never written as a script tag', () => {
        expect(layout).toContain('if (document.body.dataset.customScripts)');
        expect(layout).toContain("import('../scripts/custom-scripts')");
        expect(layout).toContain(
            'data-custom-scripts={custom?.scripts.length ? JSON.stringify(custom.scripts) : undefined}',
        );
    });
});
