import { parseScriptDomain, scriptDomainSource } from '@ecommbd/shared/custom-scripts';

/**
 * The storefront's Content Security Policy (phases 12, 16, 20, 26 and 31), as one pure function so
 * it can be tested. With no custom scripts on the page and none of phase 31's browser scripts on,
 * the result is exactly what it was before those phases.
 */

/** Video sections (phase 15) play YouTube and Facebook in a frame once the shopper presses play. */
const VIDEO_FRAMES = 'https://www.youtube-nocookie.com https://www.facebook.com';

/** Meta's Pixel script and its beacon (phase 20), allowed only when the store turns the browser Pixel on. */
const META_SCRIPT = 'https://connect.facebook.net';
const META_BEACON = 'https://www.facebook.com';

/**
 * TikTok's Pixel script (phase 31), only when the store turns TikTok's browser Pixel on. TikTok
 * publishes no CSP list: these are the hosts its script is seen to use (the script and its beacon,
 * the IPv6 check, and Events Manager's test tools).
 */
const TIKTOK_SCRIPT = 'https://analytics.tiktok.com';
const TIKTOK_CONNECT =
    'https://analytics.tiktok.com https://analytics-ipv6.tiktokw.us https://ads.tiktok.com';
const TIKTOK_IMG = 'https://analytics.tiktok.com https://ads.tiktok.com';

/**
 * Google's tag (phase 31): gtag.js for GA4's browser tag and the Tag Manager container, the same
 * hosts for both, as Google's CSP guide lists them for Analytics without ads features. Tag
 * Manager's Custom HTML tags and Custom JavaScript variables stay blocked (no inline code, no eval).
 */
const GOOGLE_SCRIPT = 'https://www.googletagmanager.com';
const GOOGLE_IMG = 'https://www.googletagmanager.com https://*.google-analytics.com';
const GOOGLE_CONNECT =
    'https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com';

export interface CspOptions {
    /** `CSP_ALLOWED_ORIGINS`: origins the operator allows for every store page. */
    extra?: string[];
    /** The store loads Meta's own Pixel script. */
    metaPixel?: boolean;
    /** The page loads TikTok's own Pixel script (phase 31). */
    tiktokPixel?: boolean;
    /** The page loads Google's gtag.js (GA4's browser tag) or a Tag Manager container (phase 31). */
    googleTag?: boolean;
    /** The page editor's origin, when it frames this preview page. */
    editorOrigin?: string;
    /** `astro dev`, or a preview that redraws its styles: inline styles are allowed. */
    looseStyles?: boolean;
    /** SHA-256 (base64) of the page's own generated stylesheets. */
    styleHashes?: string[];
    /**
     * The merchant's custom scripts on this page (phase 26): the domains they listed, and the
     * SHA-256 (base64) of each inline script. Absent on pages that carry none.
     */
    custom?: { domains: string[]; scriptHashes: string[] } | null;
}

const join = (...parts: string[]) => parts.filter(Boolean).join(' ');

export function contentSecurityPolicy(options: CspOptions = {}): string {
    const extra = (options.extra ?? []).join(' ');
    const meta = options.metaPixel ? ` ${META_SCRIPT}` : '';
    const metaBeacon = options.metaPixel ? ` ${META_BEACON}` : '';
    // Phase 31's platforms, each only when its browser script is on this page.
    const on = (tiktok: string, google: string) =>
        (options.tiktokPixel ? ` ${tiktok}` : '') + (options.googleTag ? ` ${google}` : '');
    // Checked again here: only host names (one leading `*.` at most) ever reach the header.
    const domains = (options.custom?.domains ?? [])
        .map(domain => parseScriptDomain(domain))
        .filter((domain): domain is string => !!domain)
        .map(scriptDomainSource)
        .join(' ');
    const scriptHashes = (options.custom?.scriptHashes ?? [])
        .filter(hash => /^[A-Za-z0-9+/]{43}=$/.test(hash))
        .map(hash => `'sha256-${hash}'`)
        .join(' ');
    const style = options.looseStyles
        ? "style-src 'self' 'unsafe-inline'"
        : // The page's own generated stylesheet (Design options, phase 16), allowed by its hash only.
          ["style-src 'self'", ...(options.styleHashes ?? []).map(hash => `'sha256-${hash}'`)].join(' ');
    return [
        "default-src 'self'",
        // Custom scripts: each inline one by its hash, outside ones from the listed domains only.
        join(`script-src 'self'${meta}${on(TIKTOK_SCRIPT, GOOGLE_SCRIPT)}`, extra, scriptHashes, domains),
        style,
        // YouTube's own thumbnails for video sections.
        join(
            `img-src 'self' data: https://i.ytimg.com${metaBeacon}${on(TIKTOK_IMG, GOOGLE_IMG)}`,
            extra,
            domains,
        ),
        "font-src 'self'",
        join(`connect-src 'self'${meta}${metaBeacon}${on(TIKTOK_CONNECT, GOOGLE_CONNECT)}`, extra, domains),
        // Videos, and the map element's Google Maps embed (phase 61).
        join(`frame-src ${VIDEO_FRAMES} https://www.google.com`, domains),
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        // The page editor (phase 15) previews the store in a frame on the same site; in development
        // the admin runs elsewhere (EDITOR_ORIGIN), allowed only on preview pages.
        `frame-ancestors 'self'${options.editorOrigin ? ` ${options.editorOrigin}` : ''}`,
    ].join('; ');
}
