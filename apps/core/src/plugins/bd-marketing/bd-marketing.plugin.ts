import { type OnApplicationBootstrap } from '@nestjs/common';
import {
    AssetEvent,
    type CustomFieldConfig,
    EventBus,
    FacetValueEvent,
    LanguageCode,
    Logger,
    Permission,
    PluginCommonModule,
    ProductChannelEvent,
    ProductEvent,
    ProductVariantChannelEvent,
    ProductVariantEvent,
    ProductVariantPriceEvent,
    ScheduledTask,
    StockMovementEvent,
    type Type,
    VendurePlugin,
    type VendureEvent,
} from '@vendure/core';
import { BdCorePlugin } from '../bd-core';
import { BulkImportFinishedEvent } from '../cache-purge';
import { MetaCapiPlugin, MetaService, onPurchaseTrigger } from '../meta-capi';
import { WooImportCompletedEvent } from '../woo-import/context';
import { marketingAdminApiExtensions, marketingShopApiExtensions } from './api';
import { loggerCtx, MARKETING_OPTIONS, SEND_TASK_TIMEOUT_MS } from './constants';
import { BdMarketingEvent, BdMarketingFeed } from './entities';
import { FeedController } from './feed.controller';
import { FeedService } from './feed.service';
import { MarketingEventsService } from './marketing-events.service';
import { MarketingSettingsService } from './marketing-settings.service';
import { PlatformClients } from './platform-clients';
import { MarketingAdminResolver, MarketingShopResolver } from './resolvers';
import type { BdMarketingPluginOptions } from './types';

const text = (en: string, bn: string) => [
    { languageCode: LanguageCode.en, value: en },
    { languageCode: LanguageCode.bn, value: bn },
];

const hidden = { type: 'string' as const, nullable: true, public: false, readonly: true, internal: true };
const orderFields: CustomFieldConfig[] = [
    { ...hidden, name: 'tiktokTtp', length: 64, label: text('TikTok browser ID', 'টিকটক ব্রাউজার আইডি') },
    { ...hidden, name: 'tiktokTtclid', length: 1000, label: text('TikTok click ID', 'টিকটক ক্লিক আইডি') },
    {
        ...hidden,
        name: 'gaClientId',
        length: 50,
        label: text('Google Analytics client ID', 'গুগল অ্যানালিটিক্স ক্লায়েন্ট আইডি'),
    },
    {
        ...hidden,
        name: 'gaSessionId',
        length: 20,
        label: text('Google Analytics session ID', 'গুগল অ্যানালিটিক্স সেশন আইডি'),
    },
];

const sendTask = new ScheduledTask({
    id: 'bd-send-marketing-events',
    description: 'Send queued TikTok and GA4 events',
    schedule: '* * * * *',
    // As Meta's task: a run stops starting batches after 40 s, and events are leased anyway.
    timeout: SEND_TASK_TIMEOUT_MS,
    async execute({ injector }) {
        return { sent: await injector.get(MarketingEventsService).send() };
    },
});

const retentionTask = new ScheduledTask({
    id: 'bd-marketing-retention',
    description: 'Delete old TikTok and GA4 events',
    schedule: '40 2 * * *',
    async execute({ injector }) {
        return { removed: await injector.get(MarketingEventsService).retention() };
    },
});

const feedTask = new ScheduledTask({
    id: 'bd-product-feeds',
    description: 'Rebuild the product feeds when the catalogue has changed',
    schedule: '*/10 * * * *',
    timeout: 30 * 60_000,
    async execute({ injector }) {
        return (await injector.get(FeedService).buildIfDirty()) ?? { outcome: 'upToDate' };
    },
});

const feedNightlyTask = new ScheduledTask({
    id: 'bd-product-feeds-nightly',
    description: 'Rebuild the product feeds once a night, whatever changed',
    // 21:20 UTC is 03:20 in Dhaka.
    schedule: '20 21 * * *',
    timeout: 30 * 60_000,
    async execute({ injector }) {
        return injector.get(FeedService).build();
    },
});

/**
 * Marketing integrations and product feeds (roadmap phase 31), beside Meta (phase 20, meta-capi):
 * - TikTok Pixel and Events API: the storefront's events and Purchase from the server, deduplicated
 *   against the browser Pixel by event ID;
 * - GA4: `purchase` from the server through the Measurement Protocol, once per order (the browser's
 *   gtag sends everything else and never the purchase);
 * - Google Tag Manager: only the container ID for the storefront;
 * - product feeds for Meta's catalog and Google Merchant Center.
 * Purchase uses Meta's trigger, value and manual-order settings: one choice for every platform.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, MetaCapiPlugin],
    entities: [BdMarketingEvent, BdMarketingFeed],
    controllers: [FeedController],
    providers: [
        { provide: MARKETING_OPTIONS, useFactory: () => BdMarketingPlugin.options },
        MarketingSettingsService,
        PlatformClients,
        MarketingEventsService,
        FeedService,
    ],
    exports: [MarketingEventsService, FeedService],
    shopApiExtensions: { schema: marketingShopApiExtensions, resolvers: [MarketingShopResolver] },
    adminApiExtensions: { schema: marketingAdminApiExtensions, resolvers: [MarketingAdminResolver] },
    configuration: config => {
        config.customFields.Order = [...(config.customFields.Order ?? []), ...orderFields];
        config.schedulerOptions.tasks = [
            ...(config.schedulerOptions.tasks ?? []),
            sendTask,
            retentionTask,
            feedTask,
            feedNightlyTask,
        ];
        const staff = { read: Permission.ReadSettings, write: Permission.SuperAdmin };
        config.settingsStoreFields = {
            ...config.settingsStoreFields,
            bdMarketing: [
                { name: 'settings', readonly: true, requiresPermission: staff },
                {
                    // Encrypted, and readable only by our own service: never through an API.
                    name: 'secrets',
                    readonly: true,
                    requiresPermission: { read: Permission.SuperAdmin, write: Permission.SuperAdmin },
                },
                { name: 'status', readonly: true, requiresPermission: staff },
                {
                    // Read through bdProductFeeds only (ManageTracking or UpdateStoreSettings).
                    name: 'feedToken',
                    readonly: true,
                    requiresPermission: { read: Permission.SuperAdmin, write: Permission.SuperAdmin },
                },
            ],
        };
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdMarketingPlugin implements OnApplicationBootstrap {
    static options: BdMarketingPluginOptions = {};

    static init(options: BdMarketingPluginOptions): Type<BdMarketingPlugin> {
        BdMarketingPlugin.options = options;
        return BdMarketingPlugin;
    }

    constructor(
        private eventBus: EventBus,
        private meta: MetaService,
        private marketing: MarketingEventsService,
        private feeds: FeedService,
    ) {}

    onApplicationBootstrap() {
        // The storefront's events and checkout IDs arrive through Meta's intake, checked once there.
        this.meta.registerSink(this.marketing);
        // The same moments as Meta's Purchase (one shared function).
        onPurchaseTrigger(
            this.eventBus,
            (ctx, orderId, trigger) =>
                void this.marketing
                    .purchase(ctx, orderId, trigger)
                    .catch(error => Logger.error(`Could not queue Purchase: ${String(error)}`, loggerCtx)),
        );
        // Anything a feed shows: products and variants (names, prices, on or off, deleted), stock,
        // pictures, brands, and the end of an import.
        const changes: Array<Type<VendureEvent>> = [
            ProductEvent,
            ProductVariantEvent,
            ProductVariantPriceEvent,
            ProductChannelEvent,
            ProductVariantChannelEvent,
            StockMovementEvent,
            FacetValueEvent,
            WooImportCompletedEvent,
            BulkImportFinishedEvent,
        ];
        for (const type of changes) this.eventBus.ofType(type).subscribe(() => void this.feeds.markDirty());
        // A new upload changes nothing until a product uses it (and that is a product change).
        this.eventBus.ofType(AssetEvent).subscribe(event => {
            if (event.type !== 'created') void this.feeds.markDirty();
        });
    }
}
