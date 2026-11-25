import {
    LanguageCode,
    PromotionCondition,
    PromotionLineAction,
    PromotionShippingAction,
} from '@vendure/core';
import { DISCOUNT_ACTION_CODE, FREE_DELIVERY_ACTION_CODE, RULES_CONDITION_CODE } from './constants';
import { CouponRulesService, type Evaluation } from './coupon-rules.service';

let rules: CouponRulesService | undefined;

type Passed = Extract<Evaluation, { ok: true }>;

/**
 * The one condition of a coupon or automatic promotion made in our admin. Its arguments are the
 * whole rule (see `StoredRules`); CouponRulesService decides, and hands the actions what to take
 * off each line. Not meant to be edited in Vendure's Dashboard.
 */
export const promotionRulesCondition = new PromotionCondition({
    code: RULES_CONDITION_CODE,
    description: [
        {
            languageCode: LanguageCode.en,
            value: 'Coupon or automatic promotion rules (edit in the merchant admin)',
        },
        {
            languageCode: LanguageCode.bn,
            value: 'কুপন বা অটোমেটিক অফারের নিয়ম (মার্চেন্ট অ্যাডমিনে এডিট করুন)',
        },
    ],
    args: {
        type: { type: 'string' },
        value: { type: 'float' },
        buyQuantity: { type: 'int' },
        minimumOrder: { type: 'int' },
        productIds: { type: 'ID', list: true },
        collectionIds: { type: 'ID', list: true },
        firstOrderOnly: { type: 'boolean' },
        perPhoneLimit: { type: 'int' },
        totalLimit: { type: 'int' },
    },
    init(injector) {
        rules = injector.get(CouponRulesService);
    },
    async check(ctx, order, _args, promotion) {
        if (!rules) return false;
        const result = await rules.evaluate(ctx, order, promotion);
        return result.ok ? result : false;
    },
});

const passed = (state: unknown): Passed | undefined =>
    (state as Record<string, Passed | undefined> | undefined)?.[RULES_CONDITION_CODE];

/**
 * Money off one line: the share the condition worked out (whole taka), never more than the line
 * still costs after the discounts before it.
 */
export const promotionDiscountAction = new PromotionLineAction({
    code: DISCOUNT_ACTION_CODE,
    description: [
        { languageCode: LanguageCode.en, value: 'Money off the items, in whole taka' },
        { languageCode: LanguageCode.bn, value: 'পণ্যের দামে ছাড়, পূর্ণ টাকায়' },
    ],
    args: {},
    conditions: [promotionRulesCondition],
    execute(ctx, line, _args, state) {
        const share = passed(state)?.shares.get(line) ?? 0;
        const left = ctx.channel.pricesIncludeTax
            ? line.discountedLinePriceWithTax
            : line.discountedLinePrice;
        return -Math.min(share, Math.max(0, left));
    },
});

export const promotionFreeDeliveryAction = new PromotionShippingAction({
    code: FREE_DELIVERY_ACTION_CODE,
    description: [
        { languageCode: LanguageCode.en, value: 'Free delivery' },
        { languageCode: LanguageCode.bn, value: 'ফ্রি ডেলিভারি' },
    ],
    args: {},
    conditions: [promotionRulesCondition],
    execute(ctx, shippingLine, _order, _args, state) {
        if (!passed(state)?.freeDelivery) return 0;
        return ctx.channel.pricesIncludeTax ? -shippingLine.priceWithTax : -shippingLine.price;
    },
});
