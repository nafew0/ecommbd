import { isGraphQlErrorResult, Promotion, PromotionService, TransactionalConnection } from '@vendure/core';
import { IsNull } from 'typeorm';
import type { StoreDefaultsStep } from '../bd-core';
import { readRules, readVendureRules, toOperations } from './coupon-rules.service';

/**
 * Store defaults (phase 26): coupons made before our own rules existed (WooCommerce coupons
 * imported in phase 22, with Vendure's "percentage off the order" and "minimum order") are
 * rewritten with them, so their discounts are whole taka and their limits count by phone. A
 * promotion with any other Vendure condition or action is left as it is.
 */
export const convertCouponsStep: StoreDefaultsStep = {
    id: 'coupons-own-rules',
    description: 'Coupons imported with Vendure’s own conditions now use the store’s coupon rules',
    async run({ ctx, injector }) {
        const promotions = await injector
            .get(TransactionalConnection)
            .getRepository(ctx, Promotion)
            .find({ where: { deletedAt: IsNull(), channels: { id: ctx.channelId } } });
        const notes: string[] = [];
        for (const promotion of promotions) {
            if (!promotion.couponCode || readRules(promotion)) continue;
            const rules = readVendureRules(promotion);
            if (!rules) continue;
            const saved = await injector.get(PromotionService).updatePromotion(ctx, {
                id: promotion.id,
                usageLimit: null as unknown as undefined,
                perCustomerUsageLimit: null as unknown as undefined,
                ...toOperations(rules),
            });
            if (!isGraphQlErrorResult(saved)) notes.push(`coupon ${promotion.id} converted`);
        }
        return notes;
    },
};
