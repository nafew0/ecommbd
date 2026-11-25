import { storePreviewUrl } from '@ecommbd/shared';
import { Inject } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, Permission, RequestContext, Transaction } from '@vendure/core';
import { updateStoreSettingsPermission } from '../bd-core';
import { editStorefrontPermission } from '../bd-sections/constants';
import { BD_STORE_STATUS_OPTIONS, type BdStoreStatusPluginOptions } from './constants';
import { StoreStatusService } from './store-status.service';

const OWNER = updateStoreSettingsPermission.Permission as Permission;
const STOREFRONT = editStorefrontPermission.Permission as Permission;

/**
 * Who (docs/decisions/staff-permissions.md): every role sees whether the store is open
 * (`ReadSettings`), only the owner changes it (`UpdateStoreSettings`, like the other store
 * settings). The preview link is for whoever works on the store while it is closed: the owner and
 * the roles that edit the storefront (manager, marketing).
 */
@Resolver()
export class StoreStatusAdminResolver {
    constructor(
        private service: StoreStatusService,
        @Inject(BD_STORE_STATUS_OPTIONS) private options: BdStoreStatusPluginOptions,
    ) {}

    @Query()
    @Allow(Permission.ReadSettings)
    async bdStoreStatus(@Ctx() ctx: RequestContext) {
        const canPreview = ctx.userHasPermissions([OWNER]) || ctx.userHasPermissions([STOREFRONT]);
        const token = canPreview ? await this.service.previewToken(ctx) : null;
        return {
            settings: await this.service.get(ctx),
            previewUrl: token ? storePreviewUrl(this.options.storefrontUrl, token) : null,
        };
    }

    @Mutation()
    @Transaction()
    @Allow(OWNER)
    updateBdStoreStatus(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        return this.service.update(ctx, args.input);
    }

    @Mutation()
    @Transaction()
    @Allow(OWNER)
    async renewBdStorePreviewLink(@Ctx() ctx: RequestContext) {
        return storePreviewUrl(this.options.storefrontUrl, await this.service.newPreviewToken(ctx));
    }
}

@Resolver()
export class StoreStatusShopResolver {
    constructor(private service: StoreStatusService) {}

    @Query()
    @Allow(Permission.Public)
    async bdStorefrontStatus(@Ctx() ctx: RequestContext) {
        const { maintenance, hideFromSearch } = await this.service.get(ctx);
        return {
            maintenance: maintenance.enabled,
            maintenanceMessage: maintenance.message,
            backBy: maintenance.backBy,
            hideFromSearch,
        };
    }

    @Query()
    @Allow(Permission.Public)
    bdStorePreviewValid(@Ctx() ctx: RequestContext, @Args() args: { token: string }) {
        return this.service.isPreviewToken(ctx, args.token);
    }
}
