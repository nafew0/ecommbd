import { type OnApplicationBootstrap } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { I18nService, PluginCommonModule, ScheduledTask, type Type, VendurePlugin } from '@vendure/core';
import { BdCorePlugin, registerStoreDefaults } from '../bd-core';
import { BdStaffAuthPlugin } from '../bd-staff-auth';
import { NotificationsPlugin } from '../notifications';
import { BD_STAFF_PLUGIN_OPTIONS, type BdStaffPluginOptions } from './constants';
import { BdOwnershipTransfer, BdStaffInvite } from './entities';
import { staffTranslations } from './i18n';
import { InviteService } from './invite.service';
import { NativeStaffGuardInterceptor } from './native-guard.interceptor';
import { staffRolesStep } from './staff-defaults';
import { StaffRoleService } from './staff-role.service';
import { staffAdminApiExtensions } from './staff.api';
import { StaffResolver } from './staff.resolver';
import { StaffService } from './staff.service';
import { TransferService } from './transfer.service';

registerStoreDefaults(staffRolesStep);

const transferTask = new ScheduledTask({
    id: 'bd-staff-ownership-transfers',
    description: 'Carry out ownership transfers whose 24-hour cancellation window is over',
    schedule: '*/10 * * * *',
    async execute({ injector }) {
        return { completed: await injector.get(TransferService).completeDue() };
    },
});

/**
 * Staff management (roadmap phase 24): the staff list, invitations by email or SMS (a single-use
 * link, 48 hours), roles (the five defaults and custom ones), deactivating (which ends every
 * session at once), and handing the store to a new owner with a 24-hour window to cancel.
 * Sign-in security (two-factor, sessions, lockout) is bd-staff-auth; this builds on it.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, BdStaffAuthPlugin, NotificationsPlugin],
    entities: [BdStaffInvite, BdOwnershipTransfer],
    providers: [
        { provide: BD_STAFF_PLUGIN_OPTIONS, useFactory: () => BdStaffPlugin.options },
        { provide: APP_INTERCEPTOR, useClass: NativeStaffGuardInterceptor },
        StaffService,
        InviteService,
        StaffRoleService,
        TransferService,
    ],
    exports: [StaffService],
    adminApiExtensions: { schema: staffAdminApiExtensions, resolvers: [StaffResolver] },
    configuration: config => {
        config.schedulerOptions.tasks = [...(config.schedulerOptions.tasks ?? []), transferTask];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdStaffPlugin implements OnApplicationBootstrap {
    static options: BdStaffPluginOptions;

    static init(options: BdStaffPluginOptions): Type<BdStaffPlugin> {
        BdStaffPlugin.options = options;
        return BdStaffPlugin;
    }

    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', staffTranslations.en);
        this.i18n.addTranslation('bn', staffTranslations.bn);
    }
}
