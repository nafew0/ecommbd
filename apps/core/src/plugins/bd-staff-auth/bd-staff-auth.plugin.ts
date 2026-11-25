import { type OnApplicationBootstrap } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import {
    I18nService,
    NATIVE_AUTH_STRATEGY_NAME,
    Permission,
    PluginCommonModule,
    RoleService,
    ScheduledTask,
    type Type,
    VendurePlugin,
} from '@vendure/core';
import { BdCorePlugin, registerStoreDefaults, type StoreDefaultsStep } from '../bd-core';
import { NotificationsPlugin } from '../notifications';
import { StaffAlertsService } from './alerts.service';
import { StaffClock } from './clock';
import {
    BD_STAFF_AUTH_PLUGIN_OPTIONS,
    type BdStaffAuthPluginOptions,
    manageStaffPermission,
} from './constants';
import { DeviceService } from './device.service';
import { BdStaffDevice, BdStaffRecoveryCode, BdStaffSession, BdStaffTwoFactor } from './entities';
import { staffAuthTranslations } from './i18n';
import { LoginGuardService } from './login-guard.service';
import { StaffLoginService } from './login.service';
import { StaffSessionInterceptor } from './session.interceptor';
import { StaffSessionService } from './session.service';
import { staffAuthAdminApiExtensions } from './staff-auth.api';
import { StaffAuthResolver } from './staff-auth.resolver';
import { ShopNativeAuthenticationStrategy, StaffNativeAuthenticationStrategy } from './staff-auth.strategy';
import { TwoFactorService } from './two-factor.service';

const staffAuthPermissionsStep: StoreDefaultsStep = {
    id: 'staff-auth-permissions',
    description: 'ManageStaff for the Owner role',
    async run({ ctx, injector }) {
        const roleService = injector.get(RoleService);
        const roles = await roleService.findAll(ctx, { take: 200 });
        const notes: string[] = [];
        const permission = manageStaffPermission.Permission;
        for (const role of roles.items) {
            if (role.code !== 'owner' || role.permissions.includes(permission as never)) continue;
            await roleService.update(ctx, {
                id: role.id,
                permissions: [...role.permissions, permission] as never,
            });
            notes.push(`${role.code}: ${permission}`);
        }
        return notes;
    },
};

registerStoreDefaults(staffAuthPermissionsStep);

const cleanUpTask = new ScheduledTask({
    id: 'bd-staff-auth-clean-up',
    description: 'Remove what is left of ended staff sessions and of browsers unused for a year',
    schedule: '20 21 * * *',
    async execute({ injector }) {
        return {
            sessions: await injector.get(StaffSessionService).prune(),
            devices: await injector.get(DeviceService).prune(),
        };
    },
});

/**
 * Staff sign-in security (roadmap phase 24): two-factor with an authenticator app and recovery
 * codes (mandatory for owners), "remember this device", a list of open sessions that can be ended,
 * idle and absolute session times, an SMS to the owner on a new device, and limits and a lock
 * against password guessing. Staff roles, invitations and the activity log are separate.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, NotificationsPlugin],
    entities: [BdStaffTwoFactor, BdStaffRecoveryCode, BdStaffDevice, BdStaffSession],
    providers: [
        { provide: BD_STAFF_AUTH_PLUGIN_OPTIONS, useFactory: () => BdStaffAuthPlugin.options },
        { provide: APP_INTERCEPTOR, useClass: StaffSessionInterceptor },
        StaffClock,
        LoginGuardService,
        TwoFactorService,
        DeviceService,
        StaffSessionService,
        StaffLoginService,
        StaffAlertsService,
    ],
    exports: [StaffSessionService, TwoFactorService, LoginGuardService, StaffClock],
    adminApiExtensions: { schema: staffAuthAdminApiExtensions, resolvers: [StaffAuthResolver] },
    configuration: config => {
        config.authOptions.customPermissions = [
            ...(config.authOptions.customPermissions ?? []),
            manageStaffPermission,
        ];
        // Our sign-in steps go around Vendure's password check; other strategies stay as they are.
        const notNative = (strategy: { name: string }) => strategy.name !== NATIVE_AUTH_STRATEGY_NAME;
        config.authOptions.adminAuthenticationStrategy = [
            new StaffNativeAuthenticationStrategy(),
            ...config.authOptions.adminAuthenticationStrategy.filter(notNative),
        ];
        config.authOptions.shopAuthenticationStrategy = [
            new ShopNativeAuthenticationStrategy(),
            ...config.authOptions.shopAuthenticationStrategy.filter(notNative),
        ];
        config.customFields.Administrator = [
            ...(config.customFields.Administrator ?? []),
            // Set by staff management (bd-staff): a deactivated staff member can't sign in. Not in
            // the GraphQL API; `bdStaff` says who is deactivated.
            { name: 'deactivatedAt', type: 'datetime', nullable: true, internal: true },
        ];
        config.schedulerOptions.tasks = [...(config.schedulerOptions.tasks ?? []), cleanUpTask];
        config.settingsStoreFields = {
            ...config.settingsStoreFields,
            bdStaffAuth: [
                {
                    // Written only by our service (setBdRequireTwoFactor, which needs ManageStaff).
                    name: 'settings',
                    readonly: true,
                    requiresPermission: { read: Permission.Authenticated, write: Permission.SuperAdmin },
                },
            ],
        };
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdStaffAuthPlugin implements OnApplicationBootstrap {
    static options: BdStaffAuthPluginOptions;

    static init(options: BdStaffAuthPluginOptions): Type<BdStaffAuthPlugin> {
        BdStaffAuthPlugin.options = options;
        return BdStaffAuthPlugin;
    }

    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', staffAuthTranslations.en);
        this.i18n.addTranslation('bn', staffAuthTranslations.bn);
    }
}

declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomAdministratorFields {
        deactivatedAt?: Date | null;
    }
}
