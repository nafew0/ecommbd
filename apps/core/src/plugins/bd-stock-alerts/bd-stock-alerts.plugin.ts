import { PluginCommonModule, RequestContextService, ScheduledTask, VendurePlugin } from '@vendure/core';
import { BdCatalogPlugin } from '../bd-catalog';
import { BdCorePlugin } from '../bd-core';
import { NotificationsPlugin } from '../notifications';
import { LowStockDigestService } from './low-stock-digest.service';
import { BdLowStockNotice } from './low-stock-notice.entity';

/** Daily at 09:05 in Dhaka (the core runs in UTC): the owner's morning. */
export const lowStockDigestTask = new ScheduledTask({
    id: 'bd-low-stock-digest',
    description: 'Send the owner the daily low-stock digest',
    schedule: '5 3 * * *',
    async execute({ injector }) {
        const ctx = await injector.get(RequestContextService).create({ apiType: 'admin' });
        return injector.get(LowStockDigestService).run(ctx);
    },
});

/**
 * Low-stock alerts (roadmap phase 26): the daily digest to the owner by SMS and/or email. The
 * alert quantities themselves (per variation, and the store's) and the home widget's list live in
 * bd-catalog, next to the stock list they share a rule with.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, BdCatalogPlugin, NotificationsPlugin],
    entities: [BdLowStockNotice],
    providers: [LowStockDigestService],
    configuration: config => {
        config.schedulerOptions.tasks = [...(config.schedulerOptions.tasks ?? []), lowStockDigestTask];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdStockAlertsPlugin {}
