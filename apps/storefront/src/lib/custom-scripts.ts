import { createHash } from 'node:crypto';
import { checkStoredCustomScript, type StoredCustomScript } from '@ecommbd/shared/custom-scripts';

/**
 * The merchant's custom head and footer scripts (roadmap phase 26), as one page uses them.
 *
 * - `<meta>` tags are written into the head by the server: they run nothing.
 * - `<script>` entries are NOT written as script tags. They travel as data on `<body>`, and a
 *   small loader (scripts/custom-scripts.ts) adds them once the page is interactive, so they can
 *   never slow the first paint. The CSP allows each inline one by its hash and outside ones from
 *   the listed domains only.
 * - `<noscript>` pixels are written at the end of the body, for visitors without JavaScript.
 * - Pages without custom scripts carry none of this, and no loader.
 */

export interface CustomScriptsConfig {
    active: boolean;
    /** Allowed on the cart, checkout, tracking and review-form pages too. */
    checkout: boolean;
    domains: string[];
    entries: unknown;
}

export const NO_CUSTOM_SCRIPTS: CustomScriptsConfig = {
    active: false,
    checkout: false,
    domains: [],
    entries: [],
};

/** One script for the loader: where (`h`ead or `f`ooter), its attributes, its inline text. */
export interface LoaderScript {
    p: 'h' | 'f';
    a: Record<string, string>;
    b: string;
}

export interface PageScripts {
    metas: Array<Record<string, string>>;
    noscripts: Array<Array<{ tag: 'img' | 'iframe'; attrs: Record<string, string> }>>;
    scripts: LoaderScript[];
    /** For the Content Security Policy. */
    domains: string[];
    scriptHashes: string[];
}

/**
 * Pages that hold the shopper's phone, address or a secret link: the cart and checkout (with the
 * payment hand-off and thank-you page), a sales page's own order and thank-you pages, order
 * tracking, the review form and the account. Custom scripts stay off them unless the merchant
 * explicitly allows it.
 */
export function isSensitivePath(pathname: string): boolean {
    const path = pathname.toLowerCase().replace(/^\/(?:en|bn)(?=\/|$)/, '');
    return (
        /^\/(?:cart|checkout|track|t|r|account|bd-pay)(?:\/|$)/.test(path) ||
        /^\/s\/[^/]+\/(?:order|thank-you)(?:\/|$)/.test(path)
    );
}

/** The SHA-256 of an inline script, as the CSP writes it. */
export const scriptHash = (body: string) => createHash('sha256').update(body, 'utf8').digest('base64');

/**
 * What this page carries, or null for nothing at all: safe mode or no entries (`active` false),
 * a preview in the page editor, or a sensitive page the merchant hasn't allowed. Every entry is
 * checked again with the parser's rules before it is used.
 */
export function scriptsForPage(
    config: CustomScriptsConfig,
    pathname: string,
    preview: boolean,
): PageScripts | null {
    if (!config.active || preview) return null;
    if (isSensitivePath(pathname) && !config.checkout) return null;
    const entries = (Array.isArray(config.entries) ? config.entries : [])
        .map(entry => checkStoredCustomScript(entry))
        .filter((entry): entry is StoredCustomScript => !!entry);
    if (!entries.length) return null;
    const page: PageScripts = {
        metas: [],
        noscripts: [],
        scripts: [],
        domains: config.domains,
        scriptHashes: [],
    };
    for (const entry of entries) {
        if (entry.kind === 'meta') page.metas.push(entry.attrs);
        else if (entry.kind === 'noscript') page.noscripts.push(entry.items);
        else {
            page.scripts.push({ p: entry.position === 'head' ? 'h' : 'f', a: entry.attrs, b: entry.body });
            if (entry.body) page.scriptHashes.push(scriptHash(entry.body));
        }
    }
    return page;
}
