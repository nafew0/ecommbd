import { Permission, PluginCommonModule, VendurePlugin } from '@vendure/core';
import { BdCorePlugin } from '../bd-core';
import { CUSTOM_SCRIPTS_KEY } from './constants';
import { customScriptsAdminApiExtensions, customScriptsShopApiExtensions } from './custom-scripts.api';
import { CustomScriptsAdminResolver, CustomScriptsShopResolver } from './custom-scripts.resolver';
import { CustomScriptsService } from './custom-scripts.service';

const [namespace, name] = CUSTOM_SCRIPTS_KEY.split('.') as [string, string];

/**
 * Custom head and footer scripts (roadmap phase 26): `<script>`, `<noscript>` and `<meta>` only,
 * parsed strictly and stored as structured entries; the domains the storefront's Content Security
 * Policy may allow; safe mode; and "also on the checkout", off by default. The storefront loads the
 * scripts after the page is interactive. They never reach the merchant admin, whose CSP is its own.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin],
    providers: [CustomScriptsService],
    adminApiExtensions: { schema: customScriptsAdminApiExtensions, resolvers: [CustomScriptsAdminResolver] },
    shopApiExtensions: { schema: customScriptsShopApiExtensions, resolvers: [CustomScriptsShopResolver] },
    configuration: config => {
        config.settingsStoreFields = {
            ...config.settingsStoreFields,
            [namespace]: [
                {
                    name,
                    readonly: true,
                    // Read and written only by our own service, behind its own permission checks.
                    requiresPermission: { read: Permission.SuperAdmin, write: Permission.SuperAdmin },
                },
            ],
        };
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdCustomScriptsPlugin {}
