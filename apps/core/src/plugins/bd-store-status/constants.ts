export const loggerCtx = 'BdStoreStatusPlugin';

export const BD_STORE_STATUS_OPTIONS = Symbol('BD_STORE_STATUS_OPTIONS');

/** Settings store key: maintenance mode and "hide from search engines" (StoreStatus in @ecommbd/shared). */
export const STORE_STATUS_KEY = 'bdStoreStatus.settings';

/**
 * Settings store key: the staff preview link's token (`{ token }`). Read only by our own service,
 * never by the generic settings-store API, never logged.
 */
export const STORE_PREVIEW_KEY = 'bdStoreStatus.preview';

/** Tokens are 32 random bytes, base64url (43 characters). Anything far off that is refused unread. */
export const PREVIEW_TOKEN_MIN = 32;
export const PREVIEW_TOKEN_MAX = 128;

export interface BdStoreStatusPluginOptions {
    /** Where the preview link points: STOREFRONT_URL (or the storefront's development address). */
    storefrontUrl?: string;
}
