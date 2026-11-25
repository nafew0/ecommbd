import { type OnApplicationBootstrap } from '@nestjs/common';
import { I18nService, PluginCommonModule, VendurePlugin } from '@vendure/core';
import { BdCatalogPlugin } from '../bd-catalog';
import { BdCorePlugin } from '../bd-core';
import { BdOrdersPlugin } from '../bd-orders';
import { BdOrderReturn } from './entities';
import { returnTranslations } from './i18n';
import { returnsOrderProcess } from './order-process';
import { returnsAdminApiExtensions } from './returns.api';
import { ReturnsAdminResolver } from './returns.resolver';
import { ReturnsService } from './returns.service';

/**
 * Returns and exchanges (roadmap phase 25):
 * - a return record for every parcel or item on its way back, received in "Returned parcels" by
 *   scanning the sticker: per item restocked (at the branch it left, or a chosen one) or damaged,
 *   with a reason and the courier's return charge;
 * - partial deliveries: what the customer kept and the amount collected;
 * - goods returned after delivery, with the return window as a warning and a pending refund;
 * - exchange orders linked to the original, with the store's delivery-charge rule.
 * The settings (prefixes, return window, exchange rule) are in the order settings.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, BdCatalogPlugin, BdOrdersPlugin],
    entities: [BdOrderReturn],
    providers: [ReturnsService],
    adminApiExtensions: {
        schema: returnsAdminApiExtensions,
        resolvers: [ReturnsAdminResolver],
    },
    configuration: config => {
        config.orderOptions.process = [...(config.orderOptions.process ?? []), returnsOrderProcess()];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdReturnsPlugin implements OnApplicationBootstrap {
    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', returnTranslations.en);
        this.i18n.addTranslation('bn', returnTranslations.bn);
    }
}
