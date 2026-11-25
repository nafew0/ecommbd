import type { RateLimitRule } from '@ecommbd/shared';

export const BD_COUPONS_PLUGIN_OPTIONS = Symbol('BD_COUPONS_PLUGIN_OPTIONS');
export const loggerCtx = 'BdCouponsPlugin';

/** Our one promotion condition: it holds every rule of a coupon or automatic promotion. */
export const RULES_CONDITION_CODE = 'bd_promotion_rules';
/** Money off the items (fixed, percent or buy X), as the condition worked it out per line. */
export const DISCOUNT_ACTION_CODE = 'bd_promotion_discount';
export const FREE_DELIVERY_ACTION_CODE = 'bd_promotion_free_delivery';

export interface CouponRateLimits {
    /** Codes tried per shopper session. */
    perSession: RateLimitRule;
    /** Codes tried for one phone number, across sessions. */
    perPhone: RateLimitRule;
    /** Codes tried from one address (many shoppers share one on mobile networks). */
    perIp: RateLimitRule;
}

const MINUTE = 60_000;

/** Plenty for a shopper with a typo; useless for guessing codes. */
export const DEFAULT_COUPON_RATE_LIMITS: CouponRateLimits = {
    perSession: { limit: 10, windowMs: 10 * MINUTE },
    perPhone: { limit: 10, windowMs: 60 * MINUTE },
    perIp: { limit: 60, windowMs: 10 * MINUTE },
};

export interface BdCouponsPluginOptions {
    rateLimits?: Partial<CouponRateLimits>;
}
