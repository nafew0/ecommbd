import { FEED_KINDS, isMarketingPlatform, TIKTOK_API_VERSION } from '@ecommbd/shared';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, Permission, RequestContext } from '@vendure/core';
import { updateStoreSettingsPermission } from '../bd-core';
import { manageTrackingPermission } from '../meta-capi';
import { FEED_REBUILD_WAIT_MS } from './constants';
import { FeedService } from './feed.service';
import { MarketingEventsService } from './marketing-events.service';
import { MarketingSettingsService } from './marketing-settings.service';

@Resolver()
export class MarketingShopResolver {
    constructor(private settings: MarketingSettingsService) {}

    /** Only what the browser scripts need, only for integrations that are on. Never a secret. */
    @Query()
    @Allow(Permission.Public)
    async bdMarketingConfig(@Ctx() ctx: RequestContext) {
        const { ga4, tiktok, gtm } = await this.settings.get(ctx);
        return {
            ga4:
                ga4.enabled && ga4.measurementId
                    ? { measurementId: ga4.measurementId, browserTag: ga4.browserTag }
                    : null,
            tiktok:
                tiktok.enabled && tiktok.pixelCode
                    ? { pixelCode: tiktok.pixelCode, browserPixel: tiktok.browserPixel }
                    : null,
            gtm: gtm.enabled && gtm.containerId ? { containerId: gtm.containerId } : null,
        };
    }
}

/**
 * Reading follows Meta's screens (`ReadSettings`); changing anything needs `ManageTracking` or
 * `UpdateStoreSettings`. The feed addresses carry the feed token, so they are read with the
 * tracking permission too.
 */
@Resolver()
export class MarketingAdminResolver {
    constructor(
        private settings: MarketingSettingsService,
        private marketing: MarketingEventsService,
        private feeds: FeedService,
    ) {}

    @Query()
    @Allow(Permission.ReadSettings)
    async bdMarketingSetup(@Ctx() ctx: RequestContext) {
        const settings = await this.settings.get(ctx);
        return {
            settings,
            tiktokTokenSaved: await this.settings.secretSaved(ctx, 'tiktok', settings.tiktok.pixelCode),
            ga4SecretSaved: await this.settings.secretSaved(ctx, 'ga4', settings.ga4.measurementId),
            holds: await this.settings.holds(ctx),
            keyringConfigured: this.settings.keyringConfigured,
            tiktokApiVersion: TIKTOK_API_VERSION,
        };
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission, manageTrackingPermission.Permission)
    async updateBdMarketingSettings(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        const before = await this.settings.get(ctx);
        const saved = await this.settings.update(ctx, args.input);
        if (saved.value?.feeds.enabled) {
            // Private feeds need a token from the first moment they are on.
            if (!(await this.settings.feedToken(ctx))) await this.settings.newFeedToken(ctx);
            // Just turned on: the first files are built by the next run of the task.
            if (!before.feeds.enabled) await this.feeds.markDirty();
        }
        return { settings: saved.value, errors: saved.errors };
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission, manageTrackingPermission.Permission)
    async saveBdMarketingSecret(
        @Ctx() ctx: RequestContext,
        @Args() args: { platform: string; secret: string },
    ) {
        if (!isMarketingPlatform(args.platform)) return [{ path: 'platform', code: 'invalid' }];
        return this.settings.saveSecret(ctx, args.platform, args.secret);
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission, manageTrackingPermission.Permission)
    sendBdMarketingTestEvent(@Ctx() ctx: RequestContext, @Args() args: { platform: string }) {
        return this.marketing.sendTest(ctx, args.platform);
    }

    @Query()
    @Allow(Permission.ReadSettings)
    bdMarketingEvents(
        @Ctx() ctx: RequestContext,
        @Args()
        args: {
            platform?: string | null;
            eventName?: string | null;
            status?: string | null;
            order?: string | null;
            skip?: number | null;
            take?: number | null;
        },
    ) {
        return this.marketing.events(ctx, args);
    }

    @Query()
    @Allow(updateStoreSettingsPermission.Permission, manageTrackingPermission.Permission)
    bdProductFeeds(@Ctx() ctx: RequestContext) {
        return this.feedSetup(ctx);
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission, manageTrackingPermission.Permission)
    async rebuildBdProductFeeds(@Ctx() ctx: RequestContext) {
        // A large catalogue takes a while: answer after 20 seconds and let the build carry on.
        const outcome = await Promise.race([
            this.feeds.build().then(result => result.outcome as string),
            new Promise<string>(resolve =>
                setTimeout(() => resolve('running'), FEED_REBUILD_WAIT_MS).unref(),
            ),
        ]);
        return { outcome, feeds: await this.feedSetup(ctx) };
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission, manageTrackingPermission.Permission)
    async newBdFeedToken(@Ctx() ctx: RequestContext) {
        await this.settings.newFeedToken(ctx);
        return this.feedSetup(ctx);
    }

    private async feedSetup(ctx: RequestContext) {
        const { feeds } = await this.settings.get(ctx);
        const token = await this.settings.feedToken(ctx);
        const status = await this.feeds.status(ctx);
        return {
            enabled: feeds.enabled,
            access: feeds.access,
            token,
            feeds: FEED_KINDS.map(kind => ({
                ...status.find(item => item.kind === kind)!,
                url: feeds.enabled ? this.feeds.address(kind, feeds.access, token) : null,
            })),
        };
    }
}
