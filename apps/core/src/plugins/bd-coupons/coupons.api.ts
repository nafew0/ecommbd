import gql from 'graphql-tag';
import { COUPON_ERROR_CODES } from './errors';

const appliedCoupon = `
    "The order's coupon and what it took off"
    type BdAppliedCoupon {
        code: String!
        "Poisha off the items and the delivery charge"
        discount: Money!
        freeDelivery: Boolean!
    }

    extend type Order {
        "Null without a coupon, and when the coupon gives nothing on this order"
        bdCoupon: BdAppliedCoupon
    }
`;

/** Shop API (roadmap phase 26): one coupon per cart. Codes can't be listed or looked up. */
export const couponShopApiExtensions = gql`
    ${appliedCoupon}

    enum BdCouponErrorCode {
        ${COUPON_ERROR_CODES.join('\n')}
    }

    "NOT_VALID is the one answer for a code that is unknown, off, not started, over, used up or not for this customer"
    type BdCouponError implements ErrorResult {
        errorCode: ErrorCode!
        message: String!
        reason: BdCouponErrorCode!
        "MINIMUM_NOT_REACHED: the items' total the order needs"
        minimumOrder: Money
        "QUANTITY_NOT_REACHED: how many the cart needs"
        quantity: Int
        retryAfterSeconds: Int
    }

    union BdApplyCouponResult = Order | BdCouponError

    extend type Mutation {
        "Puts the code on the cart in place of any other. phone: what the shopper typed at checkout so far."
        applyBdCoupon(code: String!, phone: String): BdApplyCouponResult!
        removeBdCoupon: Order
    }
`;

/** Admin API: coupons and automatic promotions as the merchant admin shows them. Amounts are poisha. */
export const couponAdminApiExtensions = gql`
    ${appliedCoupon}

    type BdCouponTarget {
        id: ID!
        name: String!
    }

    type BdCoupon {
        "Null for a WooCommerce coupon that needs review (see wooId)"
        id: ID
        wooId: ID
        "Null for an automatic promotion"
        code: String
        name: String!
        automatic: Boolean!
        "fixed, percent, freeDelivery or buyX"
        type: String!
        "fixed and buyX: poisha off. percent: the percentage."
        value: Float!
        buyQuantity: Int!
        minimumOrder: Money!
        productIds: [ID!]!
        collectionIds: [ID!]!
        products: [BdCouponTarget!]!
        collections: [BdCouponTarget!]!
        firstOrderOnly: Boolean!
        "Uses per customer, by phone; 0: no limit"
        perPhoneLimit: Int!
        "0: no limit"
        totalLimit: Int!
        "Placed orders that used it, not counting cancelled ones"
        used: Int!
        enabled: Boolean!
        startsAt: DateTime
        endsAt: DateTime
        "The same moments as Dhaka date and time (2026-11-25T23:59); empty: none"
        startsAtDhaka: String!
        endsAtDhaka: String!
        "active, scheduled, expired, usedUp, off or needsReview"
        status: String!
        "False: made elsewhere with rules this form can't show"
        editable: Boolean!
        "WooCommerce rules that couldn't be copied"
        reviewNotes: [String!]!
    }

    type BdCouponList {
        items: [BdCoupon!]!
        totalItems: Int!
    }

    input BdCouponInput {
        id: ID
        "The WooCommerce coupon being reviewed"
        wooId: ID
        automatic: Boolean!
        code: String
        name: String
        type: String!
        value: Float!
        buyQuantity: Int
        minimumOrder: Money
        productIds: [ID!]
        collectionIds: [ID!]
        firstOrderOnly: Boolean
        perPhoneLimit: Int
        totalLimit: Int
        enabled: Boolean
        "Dhaka date and time, 2026-11-25T23:59"
        startsAtDhaka: String
        endsAtDhaka: String
    }

    type BdSaveCouponResult {
        coupon: BdCoupon
        "code: required, invalid, duplicate, tooLong, tooMany, notFound, beforeStart"
        errors: [BdSettingsFieldError!]!
    }

    extend type Query {
        "kind: coupon or automatic (default both). WooCommerce coupons that need review come first."
        bdCoupons(search: String, kind: String, skip: Int, take: Int): BdCouponList!
        bdCoupon(id: ID!): BdCoupon
        "A WooCommerce coupon that needs review, filled in as far as its rules map"
        bdWooCoupon(wooId: ID!): BdCoupon
    }

    extend type Mutation {
        saveBdCoupon(input: BdCouponInput!): BdSaveCouponResult!
        setBdCouponEnabled(id: ID!, enabled: Boolean!): BdCoupon
        deleteBdCoupon(id: ID!): Boolean!
    }
`;
