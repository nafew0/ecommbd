import { type OnApplicationBootstrap } from '@nestjs/common';
import { I18nService, PluginCommonModule, VendurePlugin } from '@vendure/core';
import { registerStoreDefaults } from '../bd-core';
import { BD_COUPONS_PLUGIN_OPTIONS, type BdCouponsPluginOptions } from './constants';
import { CouponApplyService } from './coupon-apply.service';
import { CouponRulesService } from './coupon-rules.service';
import { CouponService } from './coupon.service';
import { couponAdminApiExtensions, couponShopApiExtensions } from './coupons.api';
import { convertCouponsStep } from './coupons-defaults';
import {
    BdApplyCouponResultResolver,
    CouponAdminResolver,
    CouponOrderResolver,
    CouponShopResolver,
} from './coupons.resolver';
import { couponTranslations } from './i18n';
import {
    promotionDiscountAction,
    promotionFreeDeliveryAction,
    promotionRulesCondition,
} from './promotion-operations';

registerStoreDefaults(convertCouponsStep);

/**
 * Coupons and automatic promotions (roadmap phase 26), a simple layer on Vendure's promotions:
 * - one condition of ours holds every rule (type, minimum order, products and categories, first
 *   order only, limits in total and per phone), and two actions apply it in whole taka;
 * - `applyBdCoupon` / `removeBdCoupon` in the Shop API, rate-limited, one coupon per order, with one
 *   answer for every code that isn't valid; Vendure's `applyCouponCode` goes through the same door;
 * - the admin's coupon list and form (`bdCoupons`, `saveBdCoupon`…), with WooCommerce coupons.
 * The rules are written out in docs/decisions/promotions.md.
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    providers: [
        { provide: BD_COUPONS_PLUGIN_OPTIONS, useFactory: () => BdCouponsPlugin.options },
        CouponRulesService,
        CouponApplyService,
        CouponService,
    ],
    exports: [CouponApplyService, CouponRulesService],
    shopApiExtensions: {
        schema: couponShopApiExtensions,
        resolvers: [CouponShopResolver, BdApplyCouponResultResolver, CouponOrderResolver],
    },
    adminApiExtensions: {
        schema: couponAdminApiExtensions,
        resolvers: [CouponAdminResolver, CouponOrderResolver],
    },
    configuration: config => {
        config.promotionOptions.promotionConditions = [
            ...(config.promotionOptions.promotionConditions ?? []),
            promotionRulesCondition,
        ];
        config.promotionOptions.promotionActions = [
            ...(config.promotionOptions.promotionActions ?? []),
            promotionDiscountAction,
            promotionFreeDeliveryAction,
        ];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdCouponsPlugin implements OnApplicationBootstrap {
    static options: BdCouponsPluginOptions = {};

    static init(options: BdCouponsPluginOptions = {}) {
        this.options = options;
        return BdCouponsPlugin;
    }

    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', couponTranslations.en);
        this.i18n.addTranslation('bn', couponTranslations.bn);
    }
}
