import type { RateLimitRule } from '@ecommbd/shared';
import type { RedisConnectionOptions } from '../bd-checkout';

export const loggerCtx = 'BdCustomerAccountsPlugin';

export const BD_CUSTOMER_ACCOUNTS_OPTIONS = Symbol('BD_CUSTOMER_ACCOUNTS_OPTIONS');

/** The authentication strategy's name: `authenticate(input: { phoneOtp: { phone, code } })`. */
export const PHONE_OTP_STRATEGY = 'phoneOtp';

/** What a deleted customer's name becomes on their orders and record. */
export const DELETED_NAME = 'Deleted customer';

export interface AccountRateLimits {
    /** Sign-in codes asked for from one IP address (carrier NAT: generous). */
    codesPerIp: RateLimitRule;
    /** "Download my data" per customer. */
    exportsPerCustomer: RateLimitRule;
}

export const DEFAULT_ACCOUNT_RATE_LIMITS: AccountRateLimits = {
    codesPerIp: { limit: 30, windowMs: 60 * 60_000 },
    exportsPerCustomer: { limit: 5, windowMs: 24 * 60 * 60_000 },
};

export interface BdCustomerAccountsOptions {
    /** The cache Redis (allkeys-lru), for per-IP limits. */
    redis: RedisConnectionOptions;
    /** This store's Redis key prefix. */
    redisKeyPrefix: string;
    /** COOKIE_SECRET: keys the HMAC of sign-in codes, under its own label. */
    secret: string;
    rateLimits?: Partial<AccountRateLimits>;
    /** Sign-in codes a store sends in a day (tests set a low one). */
    codesPerStorePerDay?: number;
}

/** A code was refused or a step failed: shown to the shopper in their language. */
export const ACCOUNT_ERROR_CODES = [
    'INVALID_PHONE',
    'COOLDOWN',
    'DAILY_LIMIT',
    'RATE_LIMITED',
    'SMS_UNAVAILABLE',
    'NO_CODE',
    'EXPIRED',
    'WRONG_CODE',
    'TOO_MANY_ATTEMPTS',
    'NOT_SIGNED_IN',
    'PHONE_TAKEN',
    'SAME_PHONE',
    'NEEDS_PHONE',
    'WRONG_PASSWORD',
    'PASSWORD_TOO_SHORT',
    'PASSWORD_TOO_LONG',
    'PASSWORD_TOO_COMMON',
    'CURRENT_PASSWORD_REQUIRED',
    'WRONG_ORDER_NUMBER',
    'NOTHING_HIDDEN',
    'NOT_AVAILABLE',
] as const;
export type AccountErrorCode = (typeof ACCOUNT_ERROR_CODES)[number];
