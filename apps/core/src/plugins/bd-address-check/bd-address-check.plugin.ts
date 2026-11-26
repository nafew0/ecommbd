import { PluginCommonModule, type Type, VendurePlugin } from '@vendure/core';
import { BdCorePlugin } from '../bd-core';
import { AddressCheckService } from './address-check.service';
import { addressCheckAdminApiExtensions } from './api';
import { BD_ADDRESS_CHECK_OPTIONS, type BdAddressCheckPluginOptions } from './constants';
import { addressCheckCustomFields } from './custom-fields';
import { AddressCheckAdminResolver } from './resolvers';
import './types';

/**
 * Address clean-up (roadmap phase 28): a suggested district, thana and tidy street line for orders
 * whose address isn't on bd-geo's lists, on the order page; staff confirm or dismiss, and the
 * order's history keeps the change. Rules first (`matchAddress` in @ecommbd/bd-geo); an AI model
 * (OpenRouter, `ADDRESS_AI_*`) only as a fallback, sent nothing but the address text.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin],
    providers: [
        { provide: BD_ADDRESS_CHECK_OPTIONS, useFactory: () => BdAddressCheckPlugin.options },
        AddressCheckService,
    ],
    adminApiExtensions: { schema: addressCheckAdminApiExtensions, resolvers: [AddressCheckAdminResolver] },
    configuration: config => {
        config.customFields.Order = [...(config.customFields.Order ?? []), ...addressCheckCustomFields];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdAddressCheckPlugin {
    static options: BdAddressCheckPluginOptions = {};

    static init(options: BdAddressCheckPluginOptions): Type<BdAddressCheckPlugin> {
        this.options = options;
        return BdAddressCheckPlugin;
    }
}
