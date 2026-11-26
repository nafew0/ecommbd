import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, type ID, Permission, RequestContext } from '@vendure/core';
import { editOrderPermission } from '../bd-manual-orders';
import { type AddressFixInput, AddressFixRefusal, AddressCheckService } from './address-check.service';

@Resolver()
export class AddressCheckAdminResolver {
    constructor(private service: AddressCheckService) {}

    /** Anyone who sees the order sees the suggestion: street and places only, as on the order itself. */
    @Query()
    @Allow(Permission.ReadOrder)
    bdAddressCheck(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        return this.service.check(ctx, args.orderId);
    }

    /** The same permission as changing an order's address in "Edit order". */
    @Mutation()
    @Allow(editOrderPermission.Permission)
    async applyBdAddressFix(
        @Ctx() ctx: RequestContext,
        @Args() args: { orderId: ID; input: AddressFixInput; source?: string | null },
    ) {
        try {
            return {
                order: await this.service.apply(ctx, args.orderId, args.input, args.source ?? 'staff'),
                error: null,
            };
        } catch (error) {
            if (error instanceof AddressFixRefusal) return { order: null, error: error.code };
            throw error;
        }
    }

    @Mutation()
    @Allow(editOrderPermission.Permission)
    async dismissBdAddressCheck(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        try {
            await this.service.dismiss(ctx, args.orderId);
            return { order: null, error: null };
        } catch (error) {
            if (error instanceof AddressFixRefusal) return { order: null, error: error.code };
            throw error;
        }
    }
}
