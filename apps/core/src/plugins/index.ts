import type { StoreLanguage } from '@ecommbd/shared';
import type { VendureConfig } from '@vendure/core';
import path from 'node:path';
import { BdBrandsPlugin } from './bd-brands';
import { BdCatalogPlugin } from './bd-catalog';
import { BdManualOrdersPlugin } from './bd-manual-orders';
import { BdCouponsPlugin, type CouponRateLimits } from './bd-coupons';
import { BdTagsPlugin } from './bd-tags';
import { BdQuantityOffersPlugin } from './bd-quantity-offers';
import { BdReviewsPlugin, type ReviewRateLimits } from './bd-reviews';
import { BdCheckoutPlugin, type BdCheckoutPluginOptions, type RedisConnectionOptions } from './bd-checkout';
import { BdContentPlugin } from './bd-content';
import { BdCorePlugin } from './bd-core';
import { BdImagesPlugin } from './bd-images';
import { BdOrdersPlugin } from './bd-orders';
import { BdPrintPlugin } from './bd-print';
import { FraudGuardPlugin } from './fraud-guard';
import { MerchantAdminPlugin } from './merchant-admin/merchant-admin.plugin';
import { NotificationsPlugin, type NotificationsPluginOptions, type SmsDriver } from './notifications';
import { PaymentsBdPlugin } from './payments-bd';
import { PaymentsOnlinePlugin } from './payments-online';
// Before couriers, so the branch-setup store default runs before courier-permissions.
import { BdBranchesPlugin } from './bd-branches';
import { CouriersPlugin } from './couriers';
import { BdCostPlugin } from './bd-cost';
import { BdPurchasesPlugin } from './bd-purchases';
import { BdAccountsPlugin } from './bd-accounts';
import { BdReturnsPlugin } from './bd-returns';
import { BdReconciliationPlugin } from './bd-reconciliation';
import { MetaCapiPlugin } from './meta-capi';
import { BdMarketingPlugin } from './bd-marketing';
import { ShippingBdPlugin } from './shipping-bd';
import { WooImportPlugin } from './woo-import';
// Last: its store-defaults step runs after the others (the order files load in).
import { BdSearchPlugin, type SearchRateLimits } from './bd-search';
import { BdTrackingPlugin, type TrackingRateLimits } from './bd-tracking';
import { BdSectionsPlugin } from './bd-sections';
import { BdSalesPagesPlugin } from './bd-sales-pages';
import { CachePurgePlugin } from './cache-purge';
// Last: its store-defaults step runs after the others.
import { BdStaffAuthPlugin, type LoginLimits } from './bd-staff-auth';
import { BdActivityLogPlugin } from './bd-activity-log';
import { BdStaffPlugin } from './bd-staff';
// Phase 26 (part C): bulk edit and CSV, low-stock digest, custom scripts.
import { BdBulkPlugin } from './bd-bulk';
import { BdCustomScriptsPlugin } from './bd-custom-scripts';
import { BdStockAlertsPlugin } from './bd-stock-alerts';
// Phase 27: maintenance mode and "hide from search engines" (its store-defaults step runs last).
import { BdStoreStatusPlugin } from './bd-store-status';
// Phase 28: address clean-up (the order limit per device is in fraud-guard).
import { type AddressAiOptions, BdAddressCheckPlugin } from './bd-address-check';
// Phase 29: the media library (pictures' descriptions, where each is used, deleting).
import { BdMediaPlugin } from './bd-media';
// Phase 30: reports (its store-defaults step runs after the others).
import { BdReportsPlugin } from './bd-reports';
// Phase 32: shopper accounts (after bd-staff-auth, whose shop sign-in strategy it adds to).
import { type AccountRateLimits, BdCustomerAccountsPlugin } from './bd-customer-accounts';

/** The built merchant admin (`npm run build -w @ecommbd/admin`), from `src/plugins` or `dist/plugins`. */
export const ADMIN_APP_DIR = path.join(__dirname, '../../../admin/dist');

/** Default IMAGES_DIR: `apps/core/static/images`, next to Vendure's assets. */
export const DEFAULT_IMAGES_DIR = path.join(__dirname, '../../static/images');

export interface CustomPluginOptions {
    /** WOO_IMPORT_KEYS: versioned encryption keys for source credentials. */
    wooImportKeys?: string;
    wooPublicUrl?: string;
    /** Storefront cache (phase 17): CACHE_STORE_ID, CACHE_PURGE_URL, CACHE_PURGE_SECRET, CACHE_WARM_UP. */
    cacheStoreId?: string;
    cachePurgeUrl?: string;
    cachePurgeSecret?: string;
    cacheWarmUp?: boolean;
    /** CACHE_LISTING_SETTLE_MS: when listings are refreshed again after a catalog change. */
    cacheListingSettleMs?: number;
    cacheBatchMs?: number;
    cachePollMs?: number;
    /** STORE_DEFAULT_LANGUAGE: the storefront's default language for a new store. */
    defaultLanguage: StoreLanguage;
    /** Set up store defaults on start (default true). */
    initializeOnBootstrap?: boolean;
    /** ASSET_URL_PREFIX, so the admin may show images from the asset server. */
    assetUrlPrefix?: string;
    /** IMAGES_DIR: where the WebP sizes are written. */
    imagesDir?: string;
    /** IMAGE_URL_PREFIX: where they are served from (default `/img`). */
    imageUrlPrefix?: string;
    /** The cache Redis (allkeys-lru), for rate limits. */
    cacheRedis: RedisConnectionOptions;
    /** REDIS_KEY_PREFIX: this store's Redis keys. */
    redisKeyPrefix: string;
    /** Rate limits for checkout (tests set low ones). */
    checkoutRateLimits?: BdCheckoutPluginOptions['rateLimits'];
    /** SMS_DRIVER: the SMS provider (the log driver records instead of sending). */
    smsDriver: SmsDriver;
    /** SMS_WEBHOOK_SECRET: the secret in the SMS delivery-report address. */
    smsWebhookSecret?: string;
    /** The SMTP transport (`SMTP_*`), for "Send a test email"; absent when email is not set up. */
    testEmail?: NotificationsPluginOptions['email'];
    /** STOREFRONT_URL, for SMS tracking links and where payment gateways send shoppers back. */
    storefrontUrl?: string;
    /** SECRETS_KEYRING: encrypts payment gateway (and later courier) credentials. */
    secretsKeyring?: string;
    /** Tests only: payment gateways at a mock server. */
    gatewayBaseUrls?: Partial<Record<'sslcommerz' | 'bkash', string>>;
    /** Tests only (`COURIER_*_BASE_URL`): couriers at a mock server. */
    courierBaseUrls?: Partial<Record<'steadfast' | 'pathao' | 'redx', string>>;
    /** Tests only: how long a courier score lookup may take, and how long the order page waits for it. */
    courierScoreTimeoutMs?: number;
    courierScoreWaitMs?: number;
    /** Tests only: Meta's Graph API at a mock server. */
    metaGraphUrl?: string;
    /** Tests only: TikTok's Events API and GA4's Measurement Protocol at mock servers. */
    tiktokApiUrl?: string;
    ga4ApiUrl?: string;
    /** FEEDS_DIR: where the built product feeds are kept. */
    feedsDir?: string;
    /** Rate limits for search (tests set high ones). */
    searchRateLimits?: Partial<SearchRateLimits>;
    /** How long search reuses a loaded catalog, in ms (tests use 0). */
    searchCatalogCacheMs?: number;
    /** Rate limits for order tracking (tests set low ones). */
    trackingRateLimits?: Partial<TrackingRateLimits>;
    /** Signs page preview links (COOKIE_SECRET). */
    previewSecret: string;
    /** Where preview links point (STOREFRONT_URL, or the storefront's dev address); relative without it. */
    previewStorefrontUrl?: string;
    /** STAFF_2FA_ENFORCE: owners without two-factor can only set it up (default off; on for live stores). */
    staffTwoFactorEnforce?: boolean;
    /** SMS the owner when staff sign in on a new device (default on; tests turn it off). */
    staffNewDeviceAlerts?: boolean;
    /** Staff session and device cookies over HTTPS only (staging and production). */
    secureCookies?: boolean;
    /**
     * Where the merchant admin is reached from outside (staff invitation links). Default:
     * `<STOREFRONT_URL>/admin`, which the storefront's server passes on to the core.
     */
    adminUrl?: string;
    /** Rate limits for trying coupon codes (tests set low ones). */
    couponRateLimits?: Partial<CouponRateLimits>;
    /** Rate limits for the review form behind the SMS link (tests set low ones). */
    reviewRateLimits?: Partial<ReviewRateLimits>;
    /** Limits against password guessing at staff sign-in (tests set low ones). */
    staffLoginLimits?: Partial<LoginLimits>;
    /** ADDRESS_AI_*: the AI fallback of the address clean-up (off without a key; tests use a mock). */
    addressAi?: AddressAiOptions;
    /** Limits for shopper sign-in codes and data downloads (tests set their own). */
    accountRateLimits?: Partial<AccountRateLimits>;
    /** Sign-in codes a store sends a day (tests set a low one). */
    accountCodesPerStorePerDay?: number;
}

/**
 * Our own Vendure plugins: every Bangladesh-specific feature lives in one of these
 * (docs/roadmap). Built here, not inline in vendure-config.ts, so end-to-end tests use exactly
 * the same list.
 */
export function customPlugins(options: CustomPluginOptions): NonNullable<VendureConfig['plugins']> {
    return [
        BdCorePlugin.init({
            defaultLanguage: options.defaultLanguage,
            initializeOnBootstrap: options.initializeOnBootstrap,
            storefrontUrl: options.storefrontUrl,
        }),
        BdCheckoutPlugin.init({
            redis: options.cacheRedis,
            rateLimitKeyPrefix: `${options.redisKeyPrefix}:rl:`,
            rateLimits: options.checkoutRateLimits,
        }),
        BdOrdersPlugin,
        BdPrintPlugin,
        BdContentPlugin,
        BdImagesPlugin.init({
            dir: options.imagesDir ?? DEFAULT_IMAGES_DIR,
            urlPrefix: options.imageUrlPrefix,
        }),
        ShippingBdPlugin,
        PaymentsBdPlugin,
        BdCatalogPlugin,
        BdBrandsPlugin,
        BdManualOrdersPlugin,
        // After checkout (its rate limiter) and before the WooCommerce import, which saves coupons with its rules.
        BdCouponsPlugin.init({ rateLimits: options.couponRateLimits }),
        BdTagsPlugin,
        NotificationsPlugin.init({
            driver: options.smsDriver,
            storefrontUrl: options.storefrontUrl,
            keyring: options.secretsKeyring,
            webhookSecret: options.smsWebhookSecret,
            email: options.testEmail,
        }),
        // After coupons: its offers and the automatic promotions give way to each other.
        BdQuantityOffersPlugin,
        // After images and notifications (photos, the review SMS); before the import, which copies reviews.
        BdReviewsPlugin.init({
            storefrontUrl: options.storefrontUrl,
            rateLimits: options.reviewRateLimits,
        }),
        // COOKIE_SECRET also keys the device ID's hash on orders (phase 28), under its own label.
        FraudGuardPlugin.init({ deviceSecret: options.previewSecret }),
        WooImportPlugin.init({ encryptionKeys: options.wooImportKeys, publicUrl: options.wooPublicUrl }),
        PaymentsOnlinePlugin.init({
            publicUrl: options.storefrontUrl,
            keyring: options.secretsKeyring,
            baseUrls: options.gatewayBaseUrls,
            redis: options.cacheRedis,
            redisKeyPrefix: options.redisKeyPrefix,
        }),
        BdBranchesPlugin,
        CouriersPlugin.init({
            publicUrl: options.storefrontUrl,
            keyring: options.secretsKeyring,
            baseUrls: options.courierBaseUrls,
            scoreTimeoutMs: options.courierScoreTimeoutMs,
            scoreWaitMs: options.courierScoreWaitMs,
        }),
        BdCostPlugin,
        BdPurchasesPlugin,
        BdAccountsPlugin,
        // After orders, couriers, cost and accounts: they use all four.
        BdReturnsPlugin,
        BdReconciliationPlugin,
        MetaCapiPlugin.init({
            publicUrl: options.storefrontUrl,
            keyring: options.secretsKeyring,
            graphUrl: options.metaGraphUrl,
        }),
        // After Meta: TikTok and GA4 use its event intake and Purchase settings (phase 31).
        BdMarketingPlugin.init({
            publicUrl: options.storefrontUrl,
            keyring: options.secretsKeyring,
            feedsDir: options.feedsDir,
            assetUrlPrefix: options.assetUrlPrefix,
            tiktokUrl: options.tiktokApiUrl,
            ga4Url: options.ga4ApiUrl,
        }),
        // After the catalog (they save through its product form and stock) and notifications.
        BdBulkPlugin,
        BdStockAlertsPlugin,
        BdCustomScriptsPlugin,
        BdStoreStatusPlugin.init({ storefrontUrl: options.previewStorefrontUrl ?? options.storefrontUrl }),
        // After orders and order edits (bd-manual-orders): it uses their edit rules.
        BdAddressCheckPlugin.init({ ai: options.addressAi }),
        MerchantAdminPlugin.init({
            appDir: ADMIN_APP_DIR,
            imageOrigins: options.assetUrlPrefix ? [new URL(options.assetUrlPrefix).origin] : [],
            frameOrigins: [options.previewStorefrontUrl ?? options.storefrontUrl]
                .filter((url): url is string => !!url)
                .map(url => new URL(url).origin),
        }),
        // Needs Vendure's DefaultSearchPlugin (vendure-config.ts), whose index it reads.
        BdSearchPlugin.init({
            redis: options.cacheRedis,
            rateLimitKeyPrefix: `${options.redisKeyPrefix}:rl:`,
            rateLimits: options.searchRateLimits,
            catalogCacheMs: options.searchCatalogCacheMs,
        }),
        BdTrackingPlugin.init({
            redis: options.cacheRedis,
            rateLimitKeyPrefix: `${options.redisKeyPrefix}:rl:`,
            rateLimits: options.trackingRateLimits,
        }),
        BdSectionsPlugin.init({
            secret: options.previewSecret,
            storefrontUrl: options.previewStorefrontUrl ?? options.storefrontUrl,
            redis: options.cacheRedis,
            redisKeyPrefix: options.redisKeyPrefix,
        }),
        // Uses bd-sections' layouts and bd-orders' permissions.
        BdSalesPagesPlugin.init({ storefrontUrl: options.previewStorefrontUrl ?? options.storefrontUrl }),
        // Reads the tables of images, catalog, brands, reviews, layouts and sales pages, so after them.
        BdMediaPlugin,
        CachePurgePlugin.init({
            storeId: options.cacheStoreId ?? options.redisKeyPrefix,
            redis: options.cacheRedis,
            redisKeyPrefix: options.redisKeyPrefix,
            purgeUrl: options.cachePurgeUrl,
            purgeSecret: options.cachePurgeSecret,
            warmUp: options.cacheWarmUp,
            storefrontUrl: options.previewStorefrontUrl ?? options.storefrontUrl,
            batchMs: options.cacheBatchMs,
            listingSettleMs: options.cacheListingSettleMs,
            listingCacheMs: options.searchCatalogCacheMs,
            pollMs: options.cachePollMs,
        }),
        BdStaffAuthPlugin.init({
            redis: options.cacheRedis,
            redisKeyPrefix: options.redisKeyPrefix,
            keyring: options.secretsKeyring,
            // COOKIE_SECRET: signs the device cookie (under its own label, so nothing else's signature fits).
            secret: options.previewSecret,
            secureCookies: options.secureCookies ?? false,
            enforceTwoFactor: options.staffTwoFactorEnforce ?? false,
            newDeviceAlerts: options.staffNewDeviceAlerts,
            limits: options.staffLoginLimits,
        }),
        BdActivityLogPlugin,
        BdCustomerAccountsPlugin.init({
            redis: options.cacheRedis,
            redisKeyPrefix: options.redisKeyPrefix,
            secret: options.previewSecret,
            rateLimits: options.accountRateLimits,
            codesPerStorePerDay: options.accountCodesPerStorePerDay,
        }),
        // After every plugin whose tables it reads (orders, couriers, returns, payouts, SMS, speed,
        // incomplete checkouts, WooCommerce, sales pages) and the activity log it writes to.
        BdReportsPlugin,
        // Last of all: its store-defaults step gives the default roles the permissions defined above.
        BdStaffPlugin.init({
            adminUrl:
                options.adminUrl ??
                (options.storefrontUrl ? `${options.storefrontUrl.replace(/\/+$/, '')}/admin` : '/admin'),
        }),
    ];
}
