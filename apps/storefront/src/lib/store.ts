import { env } from '../env';
import { DataCache } from './cache';
import { type ResultOf, shopQuery } from './core';
import type { Lang } from './i18n';
import { type CustomScriptsConfig, NO_CUSTOM_SCRIPTS } from './custom-scripts';
import {
    CUSTOM_SCRIPTS,
    MARKETING_CONFIG,
    MENUS,
    META_CONFIG,
    SETTINGS,
    STORE_STATUS,
    TOP_COLLECTIONS,
} from './queries';

/** Store-wide data every page needs, through the data cache (see cache.ts). */

export type StoreSettings = ResultOf<typeof SETTINGS>['bdStoreSettings'];
export type Menus = ResultOf<typeof MENUS>['bdMenus'];
export type TopCollections = ResultOf<typeof TOP_COLLECTIONS>['collections']['items'];
export type MetaConfig = ResultOf<typeof META_CONFIG>['bdMetaConfig'];
export type MarketingConfig = ResultOf<typeof MARKETING_CONFIG>['bdMarketingConfig'];
export type StorefrontStatus = ResultOf<typeof STORE_STATUS>['bdStorefrontStatus'];

let instance: DataCache | undefined;

export function dataCache(): DataCache {
    if (!instance) {
        const config = env();
        instance = new DataCache({
            ttlSeconds: config.CACHE_TTL_SECONDS,
            prefix: config.REDIS_KEY_PREFIX,
            redis:
                config.REDIS_CACHE_HOST && config.REDIS_CACHE_PORT
                    ? {
                          host: config.REDIS_CACHE_HOST,
                          port: config.REDIS_CACHE_PORT,
                          username: config.REDIS_CACHE_USERNAME,
                          password: config.REDIS_CACHE_PASSWORD,
                      }
                    : undefined,
        });
    }
    return instance;
}

export function getSettings(): Promise<StoreSettings> {
    return dataCache().get(
        'settings',
        ['settings'],
        async () => (await shopQuery(SETTINGS, {}, 'bn')).bdStoreSettings,
    );
}

/**
 * Maintenance mode and "hide from search engines" (phase 27), with the store's settings in the data
 * cache: a save purges it at once, and it expires within `CACHE_TTL_SECONDS` (60) anyway. When the
 * core can't say, the page can't render either: the middleware shows its "unavailable" page.
 */
export function getStoreStatus(): Promise<StorefrontStatus> {
    return dataCache().get(
        'store-status',
        ['settings'],
        async () => (await shopQuery(STORE_STATUS, {}, 'bn')).bdStorefrontStatus,
    );
}

/** Meta tracking (phase 20). Off when the core can't say: tracking never stops a page. */
export function getMetaConfig(): Promise<MetaConfig> {
    return dataCache()
        .get('meta', ['settings'], async () => (await shopQuery(META_CONFIG, {}, 'bn')).bdMetaConfig)
        .catch(() => ({
            pixelIds: [],
            browserPixel: false,
            purchaseTrigger: 'confirmed',
            purchaseValue: 'withoutDelivery',
        }));
}

/** TikTok, GA4 and Tag Manager (phase 31), cached like Meta's. All off when the core can't say. */
export const NO_MARKETING: MarketingConfig = { ga4: null, tiktok: null, gtm: null };

export function getMarketingConfig(): Promise<MarketingConfig> {
    return dataCache()
        .get(
            'marketing',
            ['settings'],
            async () => (await shopQuery(MARKETING_CONFIG, {}, 'bn')).bdMarketingConfig,
        )
        .catch(() => NO_MARKETING);
}

/**
 * Custom scripts (phase 26), with the store's settings in the data cache: a save purges it. None
 * when the core can't say: a merchant's script never stops a page.
 */
export function getCustomScripts(): Promise<CustomScriptsConfig> {
    return dataCache()
        .get(
            'custom-scripts',
            ['settings'],
            async () => (await shopQuery(CUSTOM_SCRIPTS, {}, 'bn')).bdCustomScripts,
        )
        .catch(() => NO_CUSTOM_SCRIPTS);
}

export function getMenus(lang: Lang): Promise<Menus> {
    return dataCache().get(
        `menus:${lang}`,
        ['menus'],
        async () => (await shopQuery(MENUS, {}, lang)).bdMenus,
    );
}

export function getTopCollections(lang: Lang): Promise<TopCollections> {
    return dataCache().get(
        `collections:top:${lang}`,
        ['collections'],
        async () => (await shopQuery(TOP_COLLECTIONS, {}, lang)).collections.items,
    );
}

/** The store's name in a language, falling back to the other. */
export function storeName(settings: StoreSettings, lang: Lang): string {
    const name = settings.profile.storeName;
    return (lang === 'bn' ? name.bn || name.en : name.en || name.bn) || 'Shop';
}

export function bilingual(text: { bn: string; en: string }, lang: Lang): string {
    return lang === 'bn' ? text.bn || text.en : text.en || text.bn;
}
