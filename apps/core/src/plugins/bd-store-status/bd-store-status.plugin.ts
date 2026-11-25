import { Permission, PluginCommonModule, type Type, VendurePlugin } from '@vendure/core';
import { BdCorePlugin, registerStoreDefaults, updateStoreSettingsPermission } from '../bd-core';
import {
    BD_STORE_STATUS_OPTIONS,
    type BdStoreStatusPluginOptions,
    STORE_PREVIEW_KEY,
    STORE_STATUS_KEY,
} from './constants';
import { storeStatusAdminApiExtensions, storeStatusShopApiExtensions } from './store-status.api';
import { StoreStatusAdminResolver, StoreStatusShopResolver } from './store-status.resolver';
import { storePreviewTokenStep } from './store-status-defaults';
import { StoreStatusService } from './store-status.service';

registerStoreDefaults(storePreviewTokenStep);

const [namespace, settingsName] = STORE_STATUS_KEY.split('.') as [string, string];
const previewName = STORE_PREVIEW_KEY.split('.')[1]!;

/**
 * Store controls (roadmap phase 27): maintenance mode with a staff preview link, and "hide from
 * search engines". The storefront reads both through the Shop API (`bdStorefrontStatus`) and its
 * data cache; a save purges every page at once. The other phase 27 settings live with their
 * neighbours: VAT and the invoice logo in the print settings (bd-print), number prefixes and the
 * return window in the order settings (bd-orders), the storefront switches in the theme
 * (bd-sections).
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin],
    providers: [
        { provide: BD_STORE_STATUS_OPTIONS, useFactory: () => BdStoreStatusPlugin.options },
        StoreStatusService,
    ],
    exports: [StoreStatusService],
    adminApiExtensions: { schema: storeStatusAdminApiExtensions, resolvers: [StoreStatusAdminResolver] },
    shopApiExtensions: { schema: storeStatusShopApiExtensions, resolvers: [StoreStatusShopResolver] },
    configuration: config => {
        config.settingsStoreFields = {
            ...config.settingsStoreFields,
            [namespace]: [
                {
                    name: settingsName,
                    readonly: true,
                    requiresPermission: {
                        read: Permission.ReadSettings,
                        write: updateStoreSettingsPermission.Permission,
                    },
                },
                {
                    // The preview token: read and written only by our own service.
                    name: previewName,
                    readonly: true,
                    requiresPermission: { read: Permission.SuperAdmin, write: Permission.SuperAdmin },
                },
            ],
        };
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdStoreStatusPlugin {
    static options: BdStoreStatusPluginOptions = {};

    static init(options: BdStoreStatusPluginOptions): Type<BdStoreStatusPlugin> {
        this.options = options;
        return BdStoreStatusPlugin;
    }
}
