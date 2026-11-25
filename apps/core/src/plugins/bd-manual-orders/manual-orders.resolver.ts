import { Args, Mutation, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, type ID, isGraphQlErrorResult, RequestContext } from '@vendure/core';
import { createManualOrderPermission, editOrderPermission } from './constants';
import { ManualDraftService } from './draft.service';
import { type ManualOrderInput, ManualOrderService } from './manual-order.service';
import { type EditOrderInput, OrderEditService } from './order-edit.service';

@Resolver()
export class ManualOrdersAdminResolver {
    constructor(
        private manualOrders: ManualOrderService,
        private edits: OrderEditService,
        private drafts: ManualDraftService,
    ) {}

    @Query()
    @Allow(editOrderPermission.Permission)
    bdOrderEditQuote(@Ctx() ctx: RequestContext, @Args() args: { input: EditOrderInput }) {
        return this.edits.quote(ctx, args.input);
    }

    @Query()
    @Allow(createManualOrderPermission.Permission)
    bdManualDrafts(@Ctx() ctx: RequestContext, @Args() args: { skip?: number | null; take?: number | null }) {
        return this.drafts.list(ctx, args);
    }

    @Query()
    @Allow(createManualOrderPermission.Permission)
    bdManualDraft(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.drafts.get(ctx, args.id);
    }

    @Query()
    @Allow(createManualOrderPermission.Permission)
    bdOrderDuplicate(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        return this.drafts.duplicate(ctx, args.orderId);
    }

    // No address check here (and no entry in ADDRESS_ARGS): a draft keeps the form as typed,
    // unfinished address included, and writes no address. Placing it is createBdManualOrder.
    @Mutation()
    @Allow(createManualOrderPermission.Permission)
    saveBdManualDraft(
        @Ctx() ctx: RequestContext,
        @Args() args: { input: ManualOrderInput; draftId?: ID | null },
    ) {
        return this.drafts.save(ctx, args.input, args.draftId);
    }

    @Mutation()
    @Allow(createManualOrderPermission.Permission)
    deleteBdManualDraft(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.drafts.delete(ctx, args.id);
    }

    @Query()
    @Allow(createManualOrderPermission.Permission)
    bdManualOrderQuote(@Ctx() ctx: RequestContext, @Args() args: { input: ManualOrderInput }) {
        return this.manualOrders.quote(ctx, args.input);
    }

    @Mutation()
    @Allow(createManualOrderPermission.Permission)
    createBdManualOrder(@Ctx() ctx: RequestContext, @Args() args: { input: ManualOrderInput }) {
        return this.manualOrders.create(ctx, args.input);
    }

    @Mutation()
    @Allow(editOrderPermission.Permission)
    editBdOrder(@Ctx() ctx: RequestContext, @Args() args: { input: EditOrderInput }) {
        return this.edits.edit(ctx, args.input);
    }
}

const resolveType = (typename: string) => (value: unknown) =>
    isGraphQlErrorResult(value) ? (value as { __typename: string }).__typename : typename;

@Resolver('BdManualOrderResult')
export class BdManualOrderResultResolver {
    @ResolveField()
    __resolveType(value: unknown): string {
        return resolveType('Order')(value);
    }
}

@Resolver('BdManualOrderQuoteResult')
export class BdManualOrderQuoteResultResolver {
    @ResolveField()
    __resolveType(value: unknown): string {
        return resolveType('BdManualOrderQuote')(value);
    }
}

@Resolver('BdOrderEditQuoteResult')
export class BdOrderEditQuoteResultResolver {
    @ResolveField()
    __resolveType(value: unknown): string {
        return resolveType('BdOrderEditQuote')(value);
    }
}

@Resolver('BdManualDraftResult')
export class BdManualDraftResultResolver {
    @ResolveField()
    __resolveType(value: unknown): string {
        return resolveType('BdManualDraft')(value);
    }
}
