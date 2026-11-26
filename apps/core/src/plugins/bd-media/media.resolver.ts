import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, type ID, Permission, RequestContext, Transaction } from '@vendure/core';
import { editStorefrontPermission } from '../bd-sections';
import { type MediaListInput, MediaService } from './media.service';

/**
 * The media library (roadmap phase 29), on Vendure's asset permissions:
 * - seeing it: `ReadAsset` (or `ReadCatalog`), as Vendure's own `assets` list (every default role)
 * - a picture's description: `UpdateAsset` or `UpdateCatalog`, or `EditStorefront` (marketing, who
 *   builds the pages and sales pages, writes descriptions too)
 * - deleting: `DeleteAsset` or `DeleteCatalog` (owner and manager)
 * Uploading is Vendure's `createAssets` (`CreateAsset`: owner, manager, marketing).
 */
@Resolver()
export class MediaAdminResolver {
    constructor(private media: MediaService) {}

    @Query()
    @Allow(Permission.ReadAsset, Permission.ReadCatalog)
    bdMediaLibrary(@Ctx() ctx: RequestContext, @Args() args: MediaListInput) {
        return this.media.list(ctx, args);
    }

    @Query()
    @Allow(Permission.ReadAsset, Permission.ReadCatalog)
    bdMedia(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.media.details(ctx, args.id);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.UpdateAsset, Permission.UpdateCatalog, editStorefrontPermission.Permission)
    updateBdMediaAlt(@Ctx() ctx: RequestContext, @Args() args: { id: ID; alt: { bn: string; en: string } }) {
        return this.media.updateAlt(ctx, args.id, args.alt);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.DeleteAsset, Permission.DeleteCatalog)
    deleteBdMedia(@Ctx() ctx: RequestContext, @Args() args: { id: ID; confirm?: boolean | null }) {
        return this.media.delete(ctx, args.id, args.confirm === true);
    }
}
