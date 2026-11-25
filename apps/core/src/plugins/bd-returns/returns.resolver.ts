import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, type ID, Permission, RequestContext } from '@vendure/core';
import { createManualOrderPermission } from '../bd-manual-orders/constants';
import {
    type ExchangeInput,
    type PartialDeliveryInput,
    type ReceiveInput,
    type ReturnItemsInput,
    ReturnsService,
} from './returns.service';

/**
 * Returns use the permission that marks orders delivered or returned (Vendure's UpdateOrder):
 * order staff and packers both hold it, so both may receive a parcel. An exchange is a new order:
 * CreateManualOrder.
 */
@Resolver()
export class ReturnsAdminResolver {
    constructor(private returns: ReturnsService) {}

    @Query()
    @Allow(Permission.UpdateOrder)
    bdReturnedParcels(
        @Ctx() ctx: RequestContext,
        @Args() args: { status?: string | null; take?: number | null },
    ) {
        return this.returns.list(ctx, args);
    }

    @Query()
    @Allow(Permission.UpdateOrder)
    bdReturnLookup(@Ctx() ctx: RequestContext, @Args() args: { code: string }) {
        return this.returns.lookup(ctx, args.code);
    }

    @Query()
    @Allow(Permission.ReadOrder)
    bdOrderReturnInfo(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        return this.returns.forOrder(ctx, args.orderId);
    }

    @Mutation()
    @Allow(Permission.UpdateOrder)
    receiveBdReturn(@Ctx() ctx: RequestContext, @Args() args: { input: ReceiveInput }) {
        return this.returns.receive(ctx, args.input);
    }

    @Mutation()
    @Allow(Permission.UpdateOrder)
    recordBdPartialDelivery(@Ctx() ctx: RequestContext, @Args() args: { input: PartialDeliveryInput }) {
        return this.returns.recordPartialDelivery(ctx, args.input);
    }

    @Mutation()
    @Allow(Permission.UpdateOrder)
    returnBdOrderItems(@Ctx() ctx: RequestContext, @Args() args: { input: ReturnItemsInput }) {
        return this.returns.returnItems(ctx, args.input);
    }

    @Mutation()
    @Allow(createManualOrderPermission.Permission)
    createBdExchangeOrder(@Ctx() ctx: RequestContext, @Args() args: { input: ExchangeInput }) {
        return this.returns.createExchange(ctx, args.input);
    }
}
