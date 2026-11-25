import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, Permission, RequestContext } from '@vendure/core';
import { updateStoreSettingsPermission } from '../bd-core';
import { manageTrackingPermission } from '../meta-capi';
import { CustomScriptsService } from './custom-scripts.service';

const OWNER = updateStoreSettingsPermission.Permission as Permission;
const TRACKING = manageTrackingPermission.Permission as Permission;

/**
 * Who: the people who set up tracking (`ManageTracking`: owner, manager, marketing) or the store
 * settings (`UpdateStoreSettings`: owner). Turning scripts on for the checkout pages needs
 * `UpdateStoreSettings`: those pages hold the customer's phone and address.
 */
@Resolver()
export class CustomScriptsAdminResolver {
    constructor(private scripts: CustomScriptsService) {}

    @Query()
    @Allow(OWNER, TRACKING)
    bdCustomScriptsSettings(@Ctx() ctx: RequestContext) {
        return this.scripts.get(ctx);
    }

    @Query()
    @Allow(OWNER, TRACKING)
    bdCustomScriptsCost(@Ctx() ctx: RequestContext) {
        return this.scripts.cost(ctx);
    }

    @Mutation()
    @Allow(OWNER, TRACKING)
    saveBdCustomScripts(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        return this.scripts.save(ctx, args.input, ctx.userHasPermissions([OWNER]));
    }
}

@Resolver()
export class CustomScriptsShopResolver {
    constructor(private scripts: CustomScriptsService) {}

    @Query()
    @Allow(Permission.Public)
    bdCustomScripts(@Ctx() ctx: RequestContext) {
        return this.scripts.forStorefront(ctx);
    }
}
