import { type OnApplicationBootstrap } from '@nestjs/common';
import { I18nService, PluginCommonModule, ScheduledTask, VendurePlugin } from '@vendure/core';
import { BdCorePlugin } from '../bd-core';
import { BdStaffAuthPlugin } from '../bd-staff-auth';
import { activityLogAdminApiExtensions } from './activity-log.api';
import { ActivityLogResolver } from './activity-log.resolver';
import { ActivityLogService } from './activity-log.service';
import { ActivityRecorder } from './activity-recorder';
import { readActivityLogPermission } from './constants';
import { BdActivityLogAnchor, BdActivityLogEntry } from './entities';

const pruneTask = new ScheduledTask({
    id: 'bd-activity-log-retention',
    description: 'Remove activity log entries older than one year',
    schedule: '40 21 * * *',
    async execute({ injector }) {
        return { removed: await injector.get(ActivityLogService).prune() };
    },
});

const translations = {
    en: {
        'bd-activity-log': {
            'too-many': 'Too many entries for one file. Choose a shorter period.',
            'invalid-date': 'The date must look like 2026-11-25.',
        },
    },
    bn: {
        'bd-activity-log': {
            'too-many': 'এক ফাইলের জন্য এন্ট্রি অনেক বেশি। আরও ছোট সময়সীমা বেছে নিন।',
            'invalid-date': 'তারিখ এভাবে লিখুন: 2026-11-25।',
        },
    },
};

/**
 * The activity log (roadmap phase 24): order status changes, price and stock changes, product
 * edits, settings changes, staff changes, exports, sign-ins and two-factor changes, each with who,
 * when, from which IP address and device, and the values before and after.
 *
 * Append-only: the Admin API has queries only, the service has no update or delete, and the one
 * removal is the daily task that drops entries older than a year. Each entry carries a hash of the
 * one before it (`bdVerifyActivityLog` checks the chain), so a row changed in the database shows.
 * Other plugins record through `BdActivityEvent` (bd-core).
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, BdStaffAuthPlugin],
    entities: [BdActivityLogEntry, BdActivityLogAnchor],
    providers: [ActivityLogService, ActivityRecorder],
    exports: [ActivityLogService],
    adminApiExtensions: { schema: activityLogAdminApiExtensions, resolvers: [ActivityLogResolver] },
    configuration: config => {
        config.authOptions.customPermissions = [
            ...(config.authOptions.customPermissions ?? []),
            readActivityLogPermission,
        ];
        config.schedulerOptions.tasks = [...(config.schedulerOptions.tasks ?? []), pruneTask];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdActivityLogPlugin implements OnApplicationBootstrap {
    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', { error: translations.en });
        this.i18n.addTranslation('bn', { error: translations.bn });
    }
}
