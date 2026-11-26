declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomOrderFields {
        /** TikTok's cookie (`_ttp`) and click ID (`ttclid`), saved at checkout (phase 31). */
        tiktokTtp?: string | null;
        tiktokTtclid?: string | null;
        /** Google Analytics' client ID and session ID, from the shopper's GA cookies at checkout. */
        gaClientId?: string | null;
        gaSessionId?: string | null;
    }
}

export interface BdMarketingPluginOptions {
    /** STOREFRONT_URL: page addresses in events and product links in the feeds. */
    publicUrl?: string;
    /** SECRETS_KEYRING: encrypts TikTok's access token and GA4's API secret. */
    keyring?: string;
    /** FEEDS_DIR: where the built feed files are kept (default `apps/core/static/feeds`). */
    feedsDir?: string;
    /** ASSET_URL_PREFIX: where product pictures are served from (default `<publicUrl>/assets/`). */
    assetUrlPrefix?: string;
    /** Tests point TikTok's and Google's APIs at mock servers; never set in production. */
    tiktokUrl?: string;
    ga4Url?: string;
}

export {};
