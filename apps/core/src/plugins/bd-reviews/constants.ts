import type { RateLimitRule } from '@ecommbd/shared';

export const loggerCtx = 'BdReviewsPlugin';
export const BD_REVIEWS_PLUGIN_OPTIONS = Symbol('BD_REVIEWS_PLUGIN_OPTIONS');

/** The key in Vendure's settings store. */
export const REVIEW_SETTINGS_KEY = 'bdReviews.settings';

export interface ReviewRateLimits {
    /** Review links opened from one address. */
    lookupPerIp: RateLimitRule;
    /** Review forms sent from one address. */
    submitPerIp: RateLimitRule;
}

/** Plenty for a household behind one address; useless for guessing links or flooding the queue. */
export const DEFAULT_REVIEW_RATE_LIMITS: ReviewRateLimits = {
    lookupPerIp: { limit: 60, windowMs: 10 * 60_000 },
    submitPerIp: { limit: 10, windowMs: 10 * 60_000 },
};

export interface BdReviewsPluginOptions {
    /** STOREFRONT_URL: review links are `<url>/r/<token>`; without it no review SMS is sent. */
    storefrontUrl?: string;
    rateLimits?: Partial<ReviewRateLimits>;
}
