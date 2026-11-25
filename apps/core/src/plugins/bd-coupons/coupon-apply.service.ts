import { normalizeCouponCode, parseBdMobile, type RateLimitRule } from '@ecommbd/shared';
import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
    ActiveOrderService,
    HistoryService,
    type ID,
    isGraphQlErrorResult,
    Order,
    OrderService,
    Promotion,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { HistoryEntryType } from '@vendure/common/lib/generated-types';
import { CheckoutRateLimiter } from '../bd-checkout';
import {
    BD_COUPONS_PLUGIN_OPTIONS,
    type BdCouponsPluginOptions,
    type CouponRateLimits,
    DEFAULT_COUPON_RATE_LIMITS,
} from './constants';
import { CouponRulesService, readRules } from './coupon-rules.service';
import { BdCouponError, type CouponMiss } from './errors';

export interface AppliedCoupon {
    code: string;
    /** Poisha off the items and delivery. */
    discount: number;
    freeDelivery: boolean;
}

/**
 * Applying a coupon code to an order (roadmap phase 26): the shopper's cart, a manual order, and
 * the check after an order edit. At most one code per order. Shoppers are rate-limited and told
 * nothing about a code that isn't valid for them.
 */
@Injectable()
export class CouponApplyService {
    readonly limits: CouponRateLimits;

    constructor(
        private connection: TransactionalConnection,
        private orders: OrderService,
        private activeOrders: ActiveOrderService,
        private rules: CouponRulesService,
        private history: HistoryService,
        private moduleRef: ModuleRef,
        @Inject(BD_COUPONS_PLUGIN_OPTIONS) options: BdCouponsPluginOptions,
    ) {
        this.limits = { ...DEFAULT_COUPON_RATE_LIMITS, ...options.rateLimits };
    }

    /** The shopper's own cart. `phone`: what they typed in the checkout form so far, if anything. */
    async applyToActiveOrder(
        ctx: RequestContext,
        rawCode: string,
        typedPhone?: string | null,
    ): Promise<Order | BdCouponError> {
        const order = ctx.authorizedAsOwnerOnly
            ? await this.activeOrders.getActiveOrder(ctx, undefined)
            : undefined;
        if (!order) return new BdCouponError('NO_ACTIVE_ORDER');
        const parsed = typedPhone ? parseBdMobile(typedPhone) : null;
        const phone = order.customer?.customFields?.phone ?? (parsed?.ok ? parsed.phone.e164 : null);
        // Every try counts, right or wrong, before anything is looked up.
        const wait = Math.max(
            await this.hit(`session:${String(ctx.session?.id ?? 'none')}`, this.limits.perSession),
            await this.hit(`ip:${ctx.req?.ip ?? 'unknown'}`, this.limits.perIp),
            phone ? await this.hit(`phone:${phone}`, this.limits.perPhone) : 0,
        );
        if (wait) return new BdCouponError('RATE_LIMITED', null, null, wait);
        const result = await this.connection.withTransaction(ctx, txCtx =>
            this.apply(txCtx, order, rawCode, phone),
        );
        if (typeof result !== 'string') return (await this.orders.findOne(ctx, order.id))!;
        const rules = (await this.promotionFor(ctx, normalizeCouponCode(rawCode)))?.rules;
        switch (result) {
            case 'MINIMUM_NOT_REACHED':
                return new BdCouponError(result, rules?.minimumOrder ?? null);
            case 'QUANTITY_NOT_REACHED':
                return new BdCouponError(result, null, rules?.buyQuantity ?? null);
            case 'NOT_FOR_THESE_ITEMS':
                return new BdCouponError(result);
            default:
                return new BdCouponError('NOT_VALID');
        }
    }

    async removeFromActiveOrder(ctx: RequestContext): Promise<Order | null> {
        const order = ctx.authorizedAsOwnerOnly
            ? await this.activeOrders.getActiveOrder(ctx, undefined)
            : undefined;
        if (!order) return null;
        for (const code of [...order.couponCodes]) {
            await this.orders.removeCouponCode(ctx, order.id, code);
        }
        return (await this.orders.findOne(ctx, order.id)) ?? null;
    }

    /**
     * Puts the code on the order in place of any other, after checking it against our rules.
     * Returns the order, or why not (for staff as it is; shoppers get it through `applyToActiveOrder`).
     */
    async apply(
        ctx: RequestContext,
        order: Order,
        rawCode: string,
        typedPhone?: string | null,
    ): Promise<Order | CouponMiss> {
        const found = await this.promotionFor(ctx, normalizeCouponCode(rawCode));
        if (!found) return 'NOT_ACTIVE';
        if (found.rules) {
            const fresh = (await this.orders.findOne(ctx, order.id))!;
            const evaluation = await this.rules.evaluate(ctx, fresh, found.promotion, { phone: typedPhone });
            if (!evaluation.ok) return evaluation.miss;
        }
        for (const other of [...order.couponCodes]) {
            await this.orders.removeCouponCode(ctx, order.id, other);
        }
        const applied = await this.orders.applyCouponCode(ctx, order.id, found.promotion.couponCode);
        if (isGraphQlErrorResult(applied)) return 'NOT_ACTIVE';
        // A coupon made elsewhere, with Vendure's own conditions: it counts only if it took something off.
        if (!found.rules && !this.applied(applied)) {
            await this.orders.removeCouponCode(ctx, order.id, found.promotion.couponCode);
            return 'UNKNOWN';
        }
        return applied;
    }

    /** The order's coupon and what it took off; null when it has none (or its coupon gives nothing now). */
    applied(order: Order): AppliedCoupon | null {
        const code = order.couponCodes?.[0];
        if (!code) return null;
        const promotion = (order.promotions ?? []).find(
            p => p.couponCode && p.couponCode.toLowerCase() === code.toLowerCase(),
        );
        if (!promotion) return null;
        const source = `PROMOTION:${promotion.id}`;
        const onLines = (order.lines ?? [])
            .flatMap(line => line.adjustments ?? [])
            .filter(adjustment => adjustment.adjustmentSource === source)
            .reduce((sum, adjustment) => sum - adjustment.amount, 0);
        const onDelivery = (order.shippingLines ?? [])
            .flatMap(line => line.adjustments ?? [])
            .filter(adjustment => adjustment.adjustmentSource === source)
            .reduce((sum, adjustment) => sum - adjustment.amount, 0);
        return {
            code,
            discount: onLines + onDelivery,
            freeDelivery: readRules(promotion)?.type === 'freeDelivery',
        };
    }

    /**
     * After an order edit (phase 05): a coupon that no longer gives anything on the changed order is
     * taken off, with a note in the order's history. Returns the codes removed.
     */
    async dropUnqualified(ctx: RequestContext, orderId: ID): Promise<string[]> {
        const order = await this.orders.findOne(ctx, orderId, ['promotions', 'lines', 'shippingLines']);
        if (!order?.couponCodes?.length) return [];
        const kept = order.couponCodes.filter(code =>
            (order.promotions ?? []).some(p => p.couponCode?.toLowerCase() === code.toLowerCase()),
        );
        const removed = order.couponCodes.filter(code => !kept.includes(code));
        if (!removed.length) return [];
        await this.connection.getRepository(ctx, Order).update(order.id, { couponCodes: kept });
        for (const couponCode of removed) {
            await this.history.createHistoryEntryForOrder({
                ctx,
                orderId: order.id,
                type: HistoryEntryType.ORDER_COUPON_REMOVED,
                // `reason` tells this removal from a shopper taking the code off their own cart.
                data: { couponCode, reason: 'no-longer-qualifies' } as { couponCode: string },
            });
        }
        return removed;
    }

    /** Whether the order's coupon would still give something, from an order as recalculated (a dry run). */
    unqualified(order: Order): string[] {
        return (order.couponCodes ?? []).filter(
            code => !(order.promotions ?? []).some(p => p.couponCode?.toLowerCase() === code.toLowerCase()),
        );
    }

    /** The enabled coupon with this code that is running now, in this channel. */
    private async promotionFor(ctx: RequestContext, code: string | null) {
        if (!code) return null;
        const promotion = await this.connection
            .getRepository(ctx, Promotion)
            .createQueryBuilder('promotion')
            .innerJoin('promotion.channels', 'channel', 'channel.id = :channelId', {
                channelId: ctx.channelId,
            })
            .where('promotion.deletedAt IS NULL')
            .andWhere('promotion.enabled = true')
            .andWhere('LOWER(promotion.couponCode) = LOWER(:code)', { code })
            .getOne();
        if (!promotion) return null;
        const now = Date.now();
        if (promotion.startsAt && promotion.startsAt.getTime() > now) return null;
        if (promotion.endsAt && promotion.endsAt.getTime() <= now) return null;
        return { promotion, rules: readRules(promotion) };
    }

    private hit(key: string, rule: RateLimitRule): Promise<number> {
        return this.moduleRef.get(CheckoutRateLimiter, { strict: false }).hit(`coupon:${key}`, rule);
    }
}
