/// <reference types="astro/client" />

declare namespace App {
    interface Locals {
        /** The page's language (from the `/en/` or `/bn/` prefix, or the store's default). */
        lang: import('./lib/i18n').Lang;
        defaultLang: import('./lib/i18n').Lang;
        settings: import('./lib/store').StoreSettings;
        /** Meta tracking (phase 20): Pixels, browser script, Purchase trigger. */
        meta: import('./lib/store').MetaConfig;
        /** TikTok, GA4 and Tag Manager (phase 31); each null when off. */
        marketing: import('./lib/store').MarketingConfig;
        /** The path exactly as requested (with the language prefix), to compare with the canonical one. */
        requestPath: string;
        /** The store's theme (phase 15), read by the middleware for every page. */
        theme: import('@ecommbd/sections').ThemeSettings;
        /** Set when the page shows a draft for a valid preview token (phase 15). */
        preview?: import('./lib/sections').Preview;
        /** The URL had a preview token that is wrong or expired: the live page shows, with a notice. */
        previewExpired?: boolean;
        /** The preview token's lookup, shared by the layouts one page shows (phase 60). */
        previewLookup?: Promise<
            import('./lib/core').ResultOf<typeof import('./lib/queries').LAYOUT_PREVIEW>['bdLayoutPreview']
        >;
        /** The header and footer layouts (phase 60), loaded by the middleware. */
        chrome?: import('./lib/sections').Chrome;
        /** The merchant's custom scripts this page carries (phase 26); absent or null for none. */
        customScripts?: import('./lib/custom-scripts').PageScripts | null;
        /** SHA-256 hashes of the page's generated <style> (phase 16's Design options), for the CSP. */
        styleHashes?: string[];
        /** Maintenance mode and "hide from search engines" (phase 27), read by the middleware. */
        storeStatus?: import('./lib/store').StorefrontStatus;
        /** This browser has the staff preview cookie (phase 27): the live store while it is closed. */
        staffPreview?: boolean;
    }
}
