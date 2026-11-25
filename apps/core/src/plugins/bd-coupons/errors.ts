import { ErrorResult } from '@vendure/core';

/**
 * Why a coupon code wasn't applied, for the shopper. `NOT_VALID` is the one answer for everything
 * about the code itself (unknown, off, not started, expired, used up, not for this customer), so
 * trying codes teaches nothing. The others are only given once the code is valid for this shopper.
 */
export const COUPON_ERROR_CODES = [
    'NOT_VALID',
    'MINIMUM_NOT_REACHED',
    'NOT_FOR_THESE_ITEMS',
    'QUANTITY_NOT_REACHED',
    'RATE_LIMITED',
    'NO_ACTIVE_ORDER',
] as const;
export type CouponErrorCode = (typeof COUPON_ERROR_CODES)[number];

/** Everything our rules can say about a promotion and an order (staff see these; shoppers see CouponErrorCode). */
export type CouponMiss =
    | 'MINIMUM_NOT_REACHED'
    | 'NOT_FOR_THESE_ITEMS'
    | 'QUANTITY_NOT_REACHED'
    | 'USED_UP'
    | 'CUSTOMER_LIMIT'
    | 'NOT_FIRST_ORDER'
    | 'SALES_PAGE'
    | 'BETTER_OFFER'
    | 'NOT_ACTIVE'
    | 'UNKNOWN';

/** A Vendure error result, translated from `errorResult.BD_COUPON.<reason>`. */
export class BdCouponError extends ErrorResult {
    readonly __typename = 'BdCouponError';
    readonly errorCode = 'BD_COUPON_ERROR' as never;
    readonly message: string;

    constructor(
        readonly reason: CouponErrorCode,
        /** MINIMUM_NOT_REACHED: the minimum order, in poisha. */
        readonly minimumOrder: number | null = null,
        /** QUANTITY_NOT_REACHED: how many the cart needs. */
        readonly quantity: number | null = null,
        readonly retryAfterSeconds: number | null = null,
    ) {
        super();
        this.message = `BD_COUPON.${reason}`;
    }
}
