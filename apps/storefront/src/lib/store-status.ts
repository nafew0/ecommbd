import { hasDefaultColours, themeAttributes, themeVersion, type ThemeSettings } from '@ecommbd/sections';
import { formatBdPhone } from '@ecommbd/shared/phone';
import {
    retryAfterSeconds,
    STORE_PREVIEW_COOKIE,
    STORE_PREVIEW_MAX_AGE,
    STORE_PREVIEW_PARAM,
    upcomingBackBy,
} from '@ecommbd/shared/store-status';
import { formatDhaka } from '@ecommbd/shared/time';
import { type Lang, otherLang, t } from './i18n';
import { imageAttributes } from './images';
import type { StorefrontStatus, StoreSettings } from './store';
import { sameOriginAssetUrl } from './urls';

/**
 * Store controls on the storefront (roadmap phase 27): the "back soon" page of maintenance mode,
 * the staff preview link and its cookie, and robots.txt when the store is hidden from search
 * engines. The middleware decides when each applies; these build the answers.
 *
 * Caching (phase 17): the "back soon" page is `no-store` for browsers and carries
 * `X-Store-Maintenance`, which Varnish recognises: it keeps the page 10 seconds, never lets a stale
 * copy stand in for it, and the purge that opens the store removes it (infra/varnish/default.vcl).
 * A browser with the preview cookie is always passed to the storefront and answered `private,
 * no-store`, so a staff view is never stored for shoppers.
 */

/**
 * Paths that keep answering while the store is closed (without the language prefix):
 * - robots.txt, the theme's stylesheet and the sitemaps, which search engines and the page itself
 *   use (images, the core's paths and `/health` never reach this code);
 * - pages about an order already placed: the thank-you pages and a tracking link, so a shopper who
 *   paid online just before sees their order.
 * The cart and checkout are closed: no new order is started or sent from the store.
 */
export function openWhileClosed(path: string): boolean {
    return (
        /^\/(?:robots\.txt|theme\.css|sitemap[a-z-]*\.xml)$/.test(path) ||
        /^\/(?:checkout\/thank-you|t\/[^/]+|s\/[^/]+\/thank-you)\/$/.test(path)
    );
}

const escapeHtml = (text: string) =>
    text.replace(
        /[&<>"']/g,
        char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
    );

export interface ClosedPageInput {
    lang: Lang;
    settings: StoreSettings;
    theme: ThemeSettings;
    status: StorefrontStatus;
    /** The cache tags' prefix (CACHE_STORE_ID), for Varnish's short copy. */
    storeId: string;
    now?: Date;
}

/**
 * The "back soon" page: 503 with `Retry-After` (until the "back by" time, else an hour), the store's
 * name or logo, the merchant's message or ours, in the page's language first and the other below.
 * No script; one small stylesheet of its own, plus the theme's colours when the merchant changed them.
 */
export function closedPage(input: ClosedPageInput): Response {
    const { lang, settings, theme, status, storeId, now = new Date() } = input;
    const other = otherLang(lang);
    const profile = settings.profile;
    const name = (code: Lang) =>
        (code === 'bn'
            ? profile.storeName.bn || profile.storeName.en
            : profile.storeName.en || profile.storeName.bn) || 'Shop';
    const backBy = upcomingBackBy(status.backBy, now);
    const when = (code: Lang) =>
        backBy
            ? t(code).closedBackBy(
                  formatDhaka(backBy, {
                      withTime: true,
                      banglaDigits: code === 'bn' && settings.locale.banglaDigits,
                  }),
              )
            : '';
    const text = (code: Lang) => status.maintenanceMessage[code] || t(code).closedText;
    const s = t(lang);
    const logo = profile.logo ? imageAttributes(profile.logo, 200) : null;
    const phone = profile.phones[0];
    const whatsapp = profile.whatsapp.replace(/\D/g, '');
    const attributes = Object.entries(themeAttributes(theme))
        .map(([key, value]) => ` ${key}="${escapeHtml(value)}"`)
        .join('');
    const brand = logo
        ? `<img src="${escapeHtml(logo.src)}"${logo.srcset ? ` srcset="${escapeHtml(logo.srcset)}" sizes="200px"` : ''}${
              logo.width && logo.height ? ` width="${logo.width}" height="${logo.height}"` : ''
          } alt="${escapeHtml(name(lang))}">`
        : `<span class="closed-name">${escapeHtml(name(lang))}</span>`;
    const contact =
        phone || whatsapp
            ? `<div class="closed-help"><p>${escapeHtml(s.closedHelp)}</p><p class="closed-actions">${
                  phone
                      ? `<a class="closed-button" href="tel:${escapeHtml(phone)}">${escapeHtml(s.closedCall(formatBdPhone(phone)))}</a>`
                      : ''
              }${
                  whatsapp
                      ? `<a class="closed-button closed-button-plain" href="https://wa.me/${whatsapp}" rel="noopener">${escapeHtml(s.chatWhatsapp)}</a>`
                      : ''
              }</p></div>`
            : '';
    const favicon = profile.favicon?.preview;
    const html = `<!doctype html>
<html lang="${lang}"${attributes}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(`${s.closedTitle} · ${name(lang)}`)}</title>
${
    favicon
        ? `<link rel="icon" href="${escapeHtml(sameOriginAssetUrl(favicon))}?preset=tiny">`
        : '<link rel="icon" href="/favicon.svg" type="image/svg+xml">'
}
${hasDefaultColours(theme) ? '' : `<link rel="stylesheet" href="/theme.css?v=${themeVersion(theme)}">\n`}<link rel="stylesheet" href="/store-closed.css">
</head>
<body>
<main class="closed">
<p class="closed-brand">${brand}</p>
<h1>${escapeHtml(s.closedTitle)}</h1>
<p class="closed-text">${escapeHtml(text(lang))}</p>
${backBy ? `<p class="closed-when">${escapeHtml(when(lang))}</p>\n` : ''}${contact}
<section class="closed-other" lang="${other}">
<h2>${escapeHtml(t(other).closedTitle)}</h2>
<p class="closed-text">${escapeHtml(text(other))}</p>
${backBy ? `<p>${escapeHtml(when(other))}</p>\n` : ''}</section>
</main>
</body>
</html>
`;
    return new Response(html, {
        status: 503,
        headers: {
            'content-type': 'text/html; charset=utf-8',
            // Browsers and other caches never keep it; Varnish keeps it a few seconds (see above).
            'cache-control': 'no-store',
            'retry-after': String(retryAfterSeconds(status.backBy, now)),
            'x-robots-tag': 'noindex',
            'x-store-maintenance': '1',
            xkey: `${storeId}:store ${storeId}:settings`,
        },
    });
}

/** The preview cookie's token, if the browser has one. */
export function previewCookieToken(cookieHeader: string | null): string | null {
    for (const part of (cookieHeader ?? '').split(';')) {
        const [name, ...value] = part.trim().split('=');
        if (name === STORE_PREVIEW_COOKIE && value.length) return value.join('=') || null;
    }
    return null;
}

/** `Set-Cookie` for the preview cookie: the token for 12 hours, or (null) its removal. */
export function previewCookie(token: string | null, secure: boolean): string {
    const parts = [
        `${STORE_PREVIEW_COOKIE}=${token ?? ''}`,
        'Path=/',
        `Max-Age=${token ? STORE_PREVIEW_MAX_AGE : 0}`,
        'HttpOnly',
        'SameSite=Lax',
    ];
    if (secure) parts.push('Secure');
    return parts.join('; ');
}

/**
 * The answer to a preview link: back to the same address without the token (so it doesn't stay in
 * the address bar, the history or a `Referer`), with the cookie when the token is the store's
 * current one, or without any cookie when it isn't. Never stored anywhere.
 */
export function previewLinkResponse(url: URL, valid: boolean, secure: boolean): Response {
    const clean = new URL(url);
    clean.searchParams.delete(STORE_PREVIEW_PARAM);
    return new Response(null, {
        status: 302,
        headers: {
            location: `${clean.pathname}${clean.search}`,
            'cache-control': 'private, no-store',
            'referrer-policy': 'no-referrer',
            'set-cookie': previewCookie(
                valid ? (url.searchParams.get(STORE_PREVIEW_PARAM) ?? null) : null,
                secure,
            ),
        },
    });
}

/** robots.txt while the store is hidden from search engines: nothing may be crawled, and no sitemap. */
export const HIDDEN_ROBOTS_TXT = 'User-agent: *\nDisallow: /\n';
