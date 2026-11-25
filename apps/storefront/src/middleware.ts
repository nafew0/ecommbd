import { defineMiddleware } from 'astro:middleware';
import { env } from './env';
import { CoreUnavailableError, RateLimitedError } from './lib/core';
import { parseLocalePath } from './lib/urls';
import { getTheme, loadChrome } from './lib/sections';
import { getCustomScripts, getMenus, getMetaConfig, getSettings } from './lib/store';
import { contentSecurityPolicy } from './lib/csp';
import { type PageScripts, scriptsForPage } from './lib/custom-scripts';
import { systemPage } from './lib/system-pages';
import { isLegacyQueryLink, legacyRedirect, legacyUrl } from './lib/migration';
import { tagResponse } from './lib/cache-policy';

/**
 * Every request (roadmap phase 12):
 * - a suspended or maintenance store gets the 503 page;
 * - the language comes from the `/en/` or `/bn/` prefix (the store's default has none);
 * - the path is normalized (trailing slash, case, Unicode, percent-encoding) and the page renders
 *   at that path; each page then 301s once to its canonical URL if the request spelled it otherwise;
 * - security headers on every response.
 */

interface HeaderOptions {
    /** The store loads Meta's own Pixel script. */
    metaPixel?: boolean;
    editorFrame?: boolean;
    /** Previews redraw their sections, and their generated styles, without a reload. */
    preview?: boolean;
    styleHashes?: string[];
    /** The merchant's custom scripts on this page (phase 26). */
    custom?: PageScripts | null;
}

function securityHeaders(options: HeaderOptions = {}): Record<string, string> {
    const editor = options.editorFrame ? env().EDITOR_ORIGIN : undefined;
    const csp = contentSecurityPolicy({
        extra: env().CSP_ALLOWED_ORIGINS,
        metaPixel: options.metaPixel,
        editorOrigin: editor,
        // `astro dev` adds the CSS as inline <style> tags (for live reload); the build serves files.
        looseStyles: import.meta.env.DEV || options.preview,
        styleHashes: options.styleHashes,
        custom: options.custom,
    });
    return {
        'content-security-policy': csp,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
        // Superseded by frame-ancestors where browsers support it; kept for old ones, except on
        // preview pages, which another origin's editor may frame.
        ...(editor ? {} : { 'x-frame-options': 'SAMEORIGIN' }),
    };
}

function withHeaders(response: Response, options: HeaderOptions = {}): Response {
    for (const [name, value] of Object.entries(securityHeaders(options))) response.headers.set(name, value);
    if (!response.headers.has('cache-control')) {
        // Shared HTML stays in Varnish; browsers revalidate so purges take effect immediately.
        response.headers.set('cache-control', 'public, max-age=0, s-maxage=604800, must-revalidate');
    }
    return response;
}

export const onRequest = defineMiddleware(async (context, next) => {
    const state = env().STOREFRONT_STATE;
    if (state !== 'live') return withHeaders(systemPage(state));
    if (context.url.pathname.startsWith('/_astro/')) return next();

    try {
        const [settings, theme, meta, customScripts] = await Promise.all([
            getSettings(),
            // A preview is never cached, and shows the theme as it is now.
            getTheme(context.url.searchParams.has('preview')),
            getMetaConfig(),
            getCustomScripts(),
        ]);
        const defaultLang = settings.locale.defaultLanguage === 'en' ? 'en' : 'bn';
        // The path as sent: Astro's `context.url` has its percent-encoding already redone.
        const requestPath = new URL(context.request.url).pathname;
        const { lang, path } = parseLocalePath(requestPath, defaultLang);
        context.locals.lang = lang;
        context.locals.defaultLang = defaultLang;
        context.locals.settings = settings;
        context.locals.meta = meta;
        context.locals.theme = theme;
        context.locals.requestPath = requestPath;
        // Old WooCommerce links (phases 21–22). The store's own pages always win: a saved redirect is
        // used only when nothing here answers the path (a 404), so an old WordPress page can never
        // take over a live page such as /privacy-policy/. WordPress's query links (`/?p=123`,
        // `/?product=slug`) are the exception: they arrive at the home page, which would answer
        // them with a 200, so they are looked up first.
        const legacyPath = requestPath + context.url.search;
        const canResolve =
            (context.request.method === 'GET' || context.request.method === 'HEAD') &&
            !/^\/(?:_astro|assets|img|health|cart|checkout|track|t|api)(?:\/|$)/.test(path);
        const queryLink = canResolve && isLegacyQueryLink(context.url.searchParams);
        if (queryLink) {
            const redirect = legacyRedirect(await legacyUrl(legacyPath), legacyPath);
            if (redirect) return withHeaders(redirect);
        }
        // The header and footer layouts (phase 60), before the page renders: their generated styles
        // must be in the Content Security Policy, which is written once the page has answered.
        const isPage =
            (context.request.method === 'GET' || context.request.method === 'POST') &&
            !/^\/(?:_astro|assets|img|health|api|cart\/drawer|search\/suggest|theme\.css|robots\.txt|sitemap)/.test(
                path,
            ) &&
            !/\.[a-z0-9]{2,5}$/i.test(path);
        if (isPage) context.locals.chrome = await loadChrome(context);
        // Custom scripts (phase 26): decided here, once, so the page and its CSP can't disagree.
        // A preview token is checked while the page renders, so any `?preview` gets none.
        context.locals.customScripts = isPage
            ? scriptsForPage(customScripts, path, context.url.searchParams.has('preview'))
            : null;
        const response =
            path === context.url.pathname ? await next() : await next(`${path}${context.url.search}`);
        // A preview of the header or footer is never cached or indexed, whatever page shows it.
        try {
            context.locals.chrome?.headers.forEach((value, name) => response.headers.set(name, value));
        } catch {
            // A redirect's headers can't be changed, and needn't be.
        }
        if (canResolve && !queryLink && response.status === 404) {
            // One call looks the path up and, when there's no rule, counts it for the 404 list.
            const redirect = legacyRedirect(await legacyUrl(legacyPath, true), legacyPath);
            if (redirect) return withHeaders(redirect);
        }
        // Cache tags (phase 17): without a header menu, every page's header lists the top
        // categories, so a category change must refresh every page. The menus are in the data
        // cache already (the header just read them).
        const headerMenu = await getMenus(lang).then(
            menus => menus.header.length > 0,
            () => false,
        );
        return tagResponse(
            withHeaders(response, {
                editorFrame: context.locals.preview?.mode === 'editor',
                preview: !!context.locals.preview,
                styleHashes: context.locals.styleHashes,
                metaPixel: meta.browserPixel && meta.pixelIds.length > 0,
                custom: context.locals.customScripts,
            }),
            context.request,
            env().CACHE_STORE_ID ?? env().REDIS_KEY_PREFIX,
            !!context.locals.preview,
            [
                // Any publish refreshes every page: the header and footer layouts are on all of them.
                'layouts',
                ...(headerMenu ? [] : ['collections']),
                ...(context.locals.chrome?.header?.data.tags ?? []),
                ...(context.locals.chrome?.footer?.data.tags ?? []),
            ],
        );
    } catch (error) {
        if (error instanceof CoreUnavailableError) return withHeaders(systemPage('unavailable'));
        if (error instanceof RateLimitedError) return withHeaders(systemPage('busy'));
        console.error(JSON.stringify({ level: 'error', msg: 'render failed', error: String(error) }));
        return withHeaders(systemPage('error'));
    }
});
