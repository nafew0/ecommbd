import type { CouponErrorCode, CouponMiss } from './errors';

/**
 * Coupon messages: for shoppers by error code (`errorResult.BD_COUPON.<code>`), and for staff the
 * exact reason (`message.bd-coupon.<miss>`). Terms follow docs/glossary.md.
 */
const en: Record<CouponErrorCode, string> = {
    NOT_VALID: 'This code can’t be used.',
    MINIMUM_NOT_REACHED: 'Your order is below the minimum for this code.',
    NOT_FOR_THESE_ITEMS: 'This code is not for the products in your cart.',
    QUANTITY_NOT_REACHED: 'Add more of the offer’s products to use this code.',
    RATE_LIMITED: 'Too many attempts. Please wait a few minutes and try again.',
    NO_ACTIVE_ORDER: 'Your cart is empty.',
};

const bn: Record<CouponErrorCode, string> = {
    NOT_VALID: 'এই কোডটি ব্যবহার করা যাচ্ছে না।',
    MINIMUM_NOT_REACHED: 'এই কোডের জন্য আপনার অর্ডার সর্বনিম্ন পরিমাণের চেয়ে কম।',
    NOT_FOR_THESE_ITEMS: 'এই কোডটি আপনার কার্টের পণ্যের জন্য নয়।',
    QUANTITY_NOT_REACHED: 'এই কোড ব্যবহার করতে অফারের পণ্য আরও যোগ করুন।',
    RATE_LIMITED: 'অনেকবার চেষ্টা করা হয়েছে। কয়েক মিনিট পরে আবার চেষ্টা করুন।',
    NO_ACTIVE_ORDER: 'আপনার কার্ট খালি।',
};

const staffEn: Record<CouponMiss, string> = {
    MINIMUM_NOT_REACHED: 'the order is below the coupon’s minimum',
    NOT_FOR_THESE_ITEMS: 'the coupon is for other products',
    QUANTITY_NOT_REACHED: 'the order has too few of the coupon’s products',
    USED_UP: 'the coupon has been used as many times as it allows',
    CUSTOMER_LIMIT: 'this customer has used the coupon as many times as it allows',
    NOT_FIRST_ORDER: 'the coupon is for a first order, and this customer has ordered before',
    SALES_PAGE: 'coupons are not used on sales page orders',
    BETTER_OFFER: 'a larger offer already applies',
    NOT_ACTIVE: 'there is no such coupon running now',
    UNKNOWN: 'the coupon gives nothing on this order',
};

const staffBn: Record<CouponMiss, string> = {
    MINIMUM_NOT_REACHED: 'অর্ডারটি কুপনের সর্বনিম্ন পরিমাণের চেয়ে কম',
    NOT_FOR_THESE_ITEMS: 'কুপনটি অন্য পণ্যের জন্য',
    QUANTITY_NOT_REACHED: 'অর্ডারে কুপনের পণ্য যথেষ্ট নেই',
    USED_UP: 'কুপনটি যতবার ব্যবহার করা যায় ততবার ব্যবহার হয়ে গেছে',
    CUSTOMER_LIMIT: 'এই কাস্টমার কুপনটি যতবার পারেন ততবার ব্যবহার করেছেন',
    NOT_FIRST_ORDER: 'কুপনটি প্রথম অর্ডারের জন্য, আর এই কাস্টমার আগে অর্ডার করেছেন',
    SALES_PAGE: 'সেলস পেজের অর্ডারে কুপন ব্যবহার হয় না',
    BETTER_OFFER: 'এর চেয়ে বড় একটি অফার আগেই প্রযোজ্য',
    NOT_ACTIVE: 'এই নামে এখন কোনো কুপন চালু নেই',
    UNKNOWN: 'এই অর্ডারে কুপনটি কোনো ছাড় দেয় না',
};

export const couponTranslations = {
    en: { errorResult: { BD_COUPON: en }, message: { 'bd-coupon': staffEn } },
    bn: { errorResult: { BD_COUPON: bn }, message: { 'bd-coupon': staffBn } },
};
