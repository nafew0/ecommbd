import { type OnApplicationBootstrap } from '@nestjs/common';
import { I18nService, PluginCommonModule, ScheduledTask, VendurePlugin } from '@vendure/core';
import { BdCorePlugin, registerStoreDefaults } from '../bd-core';
import { CATCH_UP_MS, readReportsPermission } from './constants';
import { reportsPermissionStep } from './defaults';
import { BdReportLine, BdReportOrder, BdReportVitals } from './entities';
import { reportAdminApiExtensions } from './report.api';
import { ReportResolver } from './report.resolver';
import { ReportService } from './report.service';
import { ReportFactsService } from './report-facts.service';

registerStoreDefaults(reportsPermissionStep);

/**
 * Every 5 minutes, on the worker (Vendure runs scheduled tasks there only): the report tables
 * catch up with new and changed orders, and yesterday's speed samples are rolled up.
 */
export const reportRefreshTask = new ScheduledTask({
    id: 'bd-report-refresh',
    description: 'Bring the report tables up to date with new and changed orders',
    schedule: '*/5 * * * *',
    timeout: CATCH_UP_MS + 60_000,
    async execute({ injector }) {
        return injector.get(ReportFactsService).catchUp(CATCH_UP_MS);
    },
});

const translations = {
    en: {
        'bd-reports': {
            'invalid-range': 'Choose real dates, the end not before the start, at most 366 days apart.',
        },
    },
    bn: {
        'bd-reports': {
            'invalid-range': 'সঠিক তারিখ বেছে নিন: শেষের তারিখ শুরুর আগে নয়, আর সর্বোচ্চ ৩৬৬ দিন।',
        },
    },
};

/**
 * Reports and analytics (roadmap phase 30): sales, products, orders, delivery success, campaigns
 * (delivered revenue by campaign), customers, SMS usage, real-user speed and finance, in Dhaka
 * time, each with a CSV export. They read summary tables (one row per order, its lines, the daily
 * speed) that a scheduled task keeps up to date, so they answer in well under a second on a store
 * with 100,000 orders. The staff report stays in bd-orders, profit and loss in bd-accounts.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin],
    entities: [BdReportOrder, BdReportLine, BdReportVitals],
    providers: [ReportFactsService, ReportService],
    exports: [ReportFactsService, ReportService],
    adminApiExtensions: { schema: reportAdminApiExtensions, resolvers: [ReportResolver] },
    configuration: config => {
        config.authOptions.customPermissions = [
            ...(config.authOptions.customPermissions ?? []),
            readReportsPermission,
        ];
        config.schedulerOptions.tasks = [...(config.schedulerOptions.tasks ?? []), reportRefreshTask];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdReportsPlugin implements OnApplicationBootstrap {
    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', { error: translations.en });
        this.i18n.addTranslation('bn', { error: translations.bn });
    }
}
