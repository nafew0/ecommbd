import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import {
    Allow,
    Ctx,
    ForbiddenError,
    type ID,
    isGraphQlErrorResult,
    Order,
    OrderService,
    Permission,
    RequestContext,
    Transaction,
} from '@vendure/core';
import { CouponCodeInvalidError } from '@vendure/core/dist/common/error/generated-graphql-shop-errors';
import { CouponApplyService } from './coupon-apply.service';
import { type CouponInput, type CouponListOptions, CouponService } from './coupon.service';

@Resolver()
export class CouponShopResolver {
    constructor(private coupons: CouponApplyService) {}

    @Mutation()
    @Allow(Permission.Owner)
    applyBdCoupon(@Ctx() ctx: RequestContext, @Args() args: { code: string; phone?: string | null }) {
        return this.coupons.applyToActiveOrder(ctx, args.code, args.phone);
    }

    @Mutation()
    @Allow(Permission.Owner)
    removeBdCoupon(@Ctx() ctx: RequestContext) {
        return this.coupons.removeFromActiveOrder(ctx);
    }

    /**
     * Vendure's own mutation, replaced: the same rules, rate limit and one-coupon-per-order as
     * ours, and one answer ("invalid") for every refusal, so it can't be used to try codes.
     */
    @Mutation()
    @Allow(Permission.Owner)
    async applyCouponCode(@Ctx() ctx: RequestContext, @Args() args: { couponCode: string }) {
        const result = await this.coupons.applyToActiveOrder(ctx, args.couponCode);
        return isGraphQlErrorResult(result)
            ? new CouponCodeInvalidError({ couponCode: String(args.couponCode).slice(0, 40) })
            : result;
    }
}

@Resolver('BdApplyCouponResult')
export class BdApplyCouponResultResolver {
    @ResolveField()
    __resolveType(value: unknown): string {
        return isGraphQlErrorResult(value) ? (value as { __typename: string }).__typename : 'Order';
    }
}

/** `Order.bdCoupon`, in both APIs. */
@Resolver('Order')
export class CouponOrderResolver {
    constructor(
        private coupons: CouponApplyService,
        private orders: OrderService,
    ) {}

    @ResolveField()
    async bdCoupon(@Ctx() ctx: RequestContext, @Parent() order: Order) {
        if (!order.couponCodes?.length) return null;
        const full =
            order.promotions && order.lines?.every(line => line.adjustments) && order.shippingLines
                ? order
                : await this.orders.findOne(ctx, order.id, ['promotions', 'lines', 'shippingLines']);
        return full ? this.coupons.applied(full) : null;
    }
}

@Resolver()
export class CouponAdminResolver {
    constructor(private coupons: CouponService) {}

    @Query()
    @Allow(Permission.ReadPromotion)
    bdCoupons(@Ctx() ctx: RequestContext, @Args() args: CouponListOptions) {
        return this.coupons.list(ctx, args);
    }

    @Query()
    @Allow(Permission.ReadPromotion)
    bdCoupon(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.coupons.get(ctx, args.id);
    }

    @Query()
    @Allow(Permission.ReadPromotion)
    bdWooCoupon(@Ctx() ctx: RequestContext, @Args() args: { wooId: ID }) {
        return this.coupons.wooCoupon(ctx, args.wooId);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.CreatePromotion, Permission.UpdatePromotion)
    saveBdCoupon(@Ctx() ctx: RequestContext, @Args() args: { input: CouponInput }) {
        // Either permission opens the call; the one for this save is checked here.
        const needed = args.input.id ? Permission.UpdatePromotion : Permission.CreatePromotion;
        if (!ctx.userHasPermissions([needed])) throw new ForbiddenError();
        return this.coupons.save(ctx, args.input);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.UpdatePromotion)
    setBdCouponEnabled(@Ctx() ctx: RequestContext, @Args() args: { id: ID; enabled: boolean }) {
        return this.coupons.setEnabled(ctx, args.id, args.enabled);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.DeletePromotion)
    deleteBdCoupon(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.coupons.delete(ctx, args.id);
    }
}
