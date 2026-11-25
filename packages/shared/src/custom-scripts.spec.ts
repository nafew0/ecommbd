import { describe, expect, it } from 'vitest';
import {
    checkStoredCustomScript,
    CUSTOM_SCRIPT_LIMITS,
    customScriptsCost,
    defaultCustomScriptsSettings,
    httpsUrl,
    parseCustomScriptHtml,
    parseScriptDomain,
    scriptDomainCovers,
    scriptDomainSource,
} from './custom-scripts';

const entries = (html: string) => {
    const result = parseCustomScriptHtml(html);
    if (!result.ok) throw new Error(`refused: ${result.error.code}`);
    return result.entries;
};
const refused = (html: string) => {
    const result = parseCustomScriptHtml(html);
    return result.ok ? 'accepted' : [result.error.code, result.error.detail].filter(Boolean).join(':');
};

describe('custom scripts: what is accepted', () => {
    it('starts empty, with safe mode and checkout off', () => {
        expect(defaultCustomScriptsSettings()).toEqual({
            safeMode: false,
            allowCheckout: false,
            domains: [],
            entries: [],
        });
    });

    it('takes a tag manager snippet: comment, inline script, noscript frame', () => {
        const html = `
            <!-- Google Tag Manager -->
            <script>(function(w,d){w.dataLayer=w.dataLayer||[];})(window,document);</script>
            <!-- End -->
            <noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-ABC&amp;x=1"
              height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`;
        expect(entries(html)).toEqual([
            {
                kind: 'script',
                attrs: {},
                body: '(function(w,d){w.dataLayer=w.dataLayer||[];})(window,document);',
            },
            {
                kind: 'noscript',
                items: [
                    {
                        tag: 'iframe',
                        attrs: {
                            src: 'https://www.googletagmanager.com/ns.html?id=GTM-ABC&x=1',
                            height: '0',
                            width: '0',
                        },
                    },
                ],
            },
        ]);
    });

    it('takes external scripts with their attributes, and reads //host as https', () => {
        expect(
            entries(
                `<SCRIPT async defer src='//cdn.example.com/a.js' data-site=abc crossorigin="anonymous" type="module"></SCRIPT >
                 <script src="https://Widget.Example.com/w.js" ID="w"/>   </script>`,
            ),
        ).toEqual([
            {
                kind: 'script',
                attrs: {
                    async: '',
                    defer: '',
                    src: 'https://cdn.example.com/a.js',
                    'data-site': 'abc',
                    crossorigin: 'anonymous',
                    type: 'module',
                },
                body: '',
            },
            { kind: 'script', attrs: { src: 'https://widget.example.com/w.js', id: 'w' }, body: '' },
        ]);
    });

    it('takes meta tags by name or property, and a noscript pixel', () => {
        expect(
            entries(
                `<meta name="google-site-verification" content="abc&quot;&lt;&gt;&#39;"/>
                 <meta property="fb:app_id" content="123">
                 <noscript><!-- pixel --><img height="1" width="1" alt="" border="0" src="https://www.facebook.com/tr?id=1&ev=PageView" /></noscript>`,
            ),
        ).toEqual([
            { kind: 'meta', attrs: { name: 'google-site-verification', content: `abc"<>'` } },
            { kind: 'meta', attrs: { property: 'fb:app_id', content: '123' } },
            {
                kind: 'noscript',
                items: [
                    {
                        tag: 'img',
                        attrs: {
                            height: '1',
                            width: '1',
                            alt: '',
                            src: 'https://www.facebook.com/tr?id=1&ev=PageView',
                        },
                    },
                ],
            },
        ]);
    });
});

describe('custom scripts: what is refused', () => {
    it.each([
        ['<div>hello</div>', 'tag:div'],
        ['<base href="https://evil.example.com/">', 'tag:base'],
        ['<link rel="stylesheet" href="https://a.example.com/a.css">', 'tag:link'],
        ['<style>body{display:none}</style>', 'tag:style'],
        ['<iframe src="https://a.example.com/"></iframe>', 'tag:iframe'],
        ['hello <script>1</script>', 'text'],
        ['<script>1</script> trailing', 'text'],
        ['< script>1</script>', 'malformed'],
        ['<script', 'malformed:script'],
        ['<script "x">1</script>', 'malformed:script'],
        ['<script>alert(1)', 'unclosed:script'],
        ['<noscript><img src="https://a.example.com/p.gif">', 'unclosed:noscript'],
        ['<!-- never ends <script>1</script>', 'unclosed:comment'],
        ['<script onload="x()">1</script>', 'handler:onload'],
        ['<script src="https://a.example.com/a.js" onerror=alert(1)></script>', 'handler:onerror'],
        ['<script nonce="abc">1</script>', 'attribute:nonce'],
        ['<script data_x="1">1</script>', 'malformed:data_x'],
        ['<script src="javascript:alert(1)"></script>', 'url:src'],
        ['<script src="http://a.example.com/a.js"></script>', 'url:src'],
        ['<script src="https://user:pw@a.example.com/a.js"></script>', 'url:src'],
        ['<script src="https://localhost/a.js"></script>', 'url:src'],
        ['<script src="https://exa mple.com/a.js"></script>', 'url:src'],
        ['<script id="java\tscript:alert(1)">1</script>', 'url:id'],
        ['<script id=" DATA:text/html,x">1</script>', 'url:id'],
        ['<script type="text/vbscript">1</script>', 'type:text/vbscript'],
        ['<script src="https://a.example.com/a.js">alert(1)</script>', 'bodyWithSrc'],
        ['<script>   </script>', 'empty'],
        ['<script></script>', 'empty'],
        ['   <!-- only a comment -->  ', 'empty'],
        ['<meta http-equiv="refresh" content="0;url=https://evil.example.com">', 'meta:http-equiv'],
        ['<meta http-equiv="Content-Security-Policy" content="default-src *">', 'meta:http-equiv'],
        ['<meta charset="utf-7">', 'meta:http-equiv'],
        ['<meta content="x">', 'meta:name'],
        ['<meta name="keywords">', 'meta:keywords'],
        ['<meta name="Referrer" content="unsafe-url">', 'meta:referrer'],
        ['<meta name="viewport" content="width=1">', 'meta:viewport'],
        ['<meta name="x" content="y" onclick="z">', 'handler:onclick'],
        ['<meta name="x" content="y" itemprop="z">', 'attribute:itemprop'],
        ['<noscript>please enable JavaScript</noscript>', 'text'],
        ['<noscript><a href="https://a.example.com">x</a></noscript>', 'tag:a'],
        ['<noscript><img src="/pixel.gif"></noscript>', 'url:src'],
        ['<noscript><img></noscript>', 'url:src'],
        ['<noscript><img src="https://a.example.com/p.gif" onerror="x()"></noscript>', 'handler:onerror'],
        ['<noscript><img src="https://a.example.com/p.gif" srcset="x"></noscript>', 'attribute:srcset'],
        ['<noscript>  </noscript>', 'empty'],
        ['<noscript><!-- open</noscript>', 'unclosed:comment'],
    ])('%s → %s', (html, code) => {
        expect(refused(html)).toBe(code);
    });

    it('refuses what is too long or too many', () => {
        expect(refused(`<script>${'a'.repeat(CUSTOM_SCRIPT_LIMITS.body + 1)}</script>`)).toBe(
            'tooLong:script',
        );
        expect(refused('x'.repeat(CUSTOM_SCRIPT_LIMITS.html + 1))).toBe('tooLong');
        expect(refused(`<script id="${'a'.repeat(CUSTOM_SCRIPT_LIMITS.attribute + 1)}">1</script>`)).toBe(
            'tooLong:id',
        );
        expect(refused('<script>1</script>'.repeat(CUSTOM_SCRIPT_LIMITS.entries + 1))).toBe('tooMany');
        const many = Array.from(
            { length: CUSTOM_SCRIPT_LIMITS.attributes + 1 },
            (_, i) => `data-a${i}="1"`,
        ).join(' ');
        expect(refused(`<script ${many}>1</script>`)).toBe('tooMany');
        const pixels = '<img src="https://a.example.com/p.gif">'.repeat(
            CUSTOM_SCRIPT_LIMITS.noscriptItems + 1,
        );
        expect(refused(`<noscript>${pixels}</noscript>`)).toBe('tooMany');
    });
});

describe('custom scripts: stored entries are checked again', () => {
    const stored = (entry: object) => checkStoredCustomScript({ uid: 'a1', position: 'head', ...entry });

    it('passes what a paste would pass', () => {
        expect(stored({ kind: 'script', attrs: {}, body: 'x=1' })).toEqual({
            uid: 'a1',
            position: 'head',
            kind: 'script',
            attrs: {},
            body: 'x=1',
        });
        expect(stored({ kind: 'script', attrs: { src: 'https://a.example.com/a.js' } })).toMatchObject({
            body: '',
        });
        expect(
            stored({ kind: 'meta', attrs: { name: 'x', content: 'y' }, position: 'footer' }),
        ).toMatchObject({
            kind: 'meta',
            position: 'footer',
        });
        expect(
            stored({
                kind: 'noscript',
                items: [{ tag: 'img', attrs: { src: 'https://a.example.com/p.gif' } }],
            }),
        ).toMatchObject({ kind: 'noscript' });
    });

    it('drops anything else', () => {
        expect(checkStoredCustomScript(null)).toBeNull();
        expect(checkStoredCustomScript([])).toBeNull();
        expect(
            checkStoredCustomScript({ uid: 5, position: 'head', kind: 'script', attrs: {}, body: 'x' }),
        ).toBeNull();
        expect(stored({ uid: 'bad uid', kind: 'script', attrs: {}, body: 'x' })).toBeNull();
        expect(stored({ position: 'body', kind: 'script', attrs: {}, body: 'x' })).toBeNull();
        expect(stored({ kind: 'style', attrs: {}, body: 'x' })).toBeNull();
        expect(stored({ kind: 'script', attrs: { onload: 'x()' }, body: 'x' })).toBeNull();
        expect(stored({ kind: 'script', attrs: { id: 5 }, body: 'x' })).toBeNull();
        expect(stored({ kind: 'script', attrs: 'src', body: 'x' })).toBeNull();
        expect(stored({ kind: 'script', attrs: {}, body: 'a</ScRipt><b>' })).toBeNull();
        expect(stored({ kind: 'script', attrs: {}, body: 7 })).toBeNull();
        expect(stored({ kind: 'meta', attrs: { 'http-equiv': 'refresh', content: '0' } })).toBeNull();
        expect(stored({ kind: 'noscript', items: [] })).toBeNull();
        expect(stored({ kind: 'noscript', items: 'img' })).toBeNull();
        expect(stored({ kind: 'noscript', items: ['img'] })).toBeNull();
        expect(stored({ kind: 'noscript', items: [{ tag: 'script', attrs: {} }] })).toBeNull();
        expect(
            stored({ kind: 'noscript', items: [{ tag: 'img', attrs: { src: 'http://a.example.com/' } }] }),
        ).toBeNull();
    });
});

describe('custom scripts: domains', () => {
    it('takes host names, with one leading wildcard', () => {
        expect(parseScriptDomain(' WWW.GoogleTagManager.com ')).toBe('www.googletagmanager.com');
        expect(parseScriptDomain('*.tawk.to')).toBe('*.tawk.to');
        expect(parseScriptDomain('cdn-1.example.co.uk')).toBe('cdn-1.example.co.uk');
        expect(scriptDomainSource('*.tawk.to')).toBe('https://*.tawk.to');
    });

    it.each([
        '',
        '*',
        '*.com',
        'com',
        'https://example.com',
        'example.com/path',
        'example.com:8443',
        '*.*.example.com',
        'a.*.example.com',
        'data:',
        'blob:',
        "'unsafe-inline'",
        "'unsafe-eval'",
        'example.com; script-src *',
        'exa mple.com',
        '-a.example.com',
        '10.0.0.1',
        `${'a'.repeat(250)}.com`,
    ])('refuses %s', input => {
        expect(parseScriptDomain(input)).toBeNull();
    });

    it('knows which hosts a domain covers', () => {
        expect(scriptDomainCovers('example.com', 'example.com')).toBe(true);
        expect(scriptDomainCovers('example.com', 'cdn.example.com')).toBe(false);
        expect(scriptDomainCovers('*.example.com', 'cdn.example.com')).toBe(true);
        expect(scriptDomainCovers('*.example.com', 'example.com')).toBe(false);
        expect(scriptDomainCovers('*.example.com', 'evilexample.com')).toBe(false);
    });

    it('reads https addresses only', () => {
        expect(httpsUrl(' https://a.example.com/x?y=1 ')).toBe('https://a.example.com/x?y=1');
        expect(httpsUrl('//a.example.com')).toBe('https://a.example.com/');
        expect(httpsUrl('ftp://a.example.com')).toBeNull();
        expect(httpsUrl('https://')).toBeNull();
    });
});

describe('custom scripts: cost', () => {
    it('counts scripts, inline size and the hosts loaded from', () => {
        const list = entries(
            `<script>var a=1;</script>
             <script type="application/ld+json">{"a":1}</script>
             <script src="https://cdn.example.com/a.js"></script>
             <script src="https://cdn.example.com/b.js"></script>
             <meta name="x" content="y">
             <noscript><img src="https://px.other.net/p.gif"></noscript>`,
        );
        expect(customScriptsCost(list, ['*.example.com'])).toEqual({
            scripts: 3,
            inlineBytes: 15,
            external: ['https://cdn.example.com/a.js', 'https://cdn.example.com/b.js'],
            hosts: ['cdn.example.com', 'px.other.net'],
            uncovered: ['px.other.net'],
        });
        expect(customScriptsCost([], [])).toEqual({
            scripts: 0,
            inlineBytes: 0,
            external: [],
            hosts: [],
            uncovered: [],
        });
    });
});
