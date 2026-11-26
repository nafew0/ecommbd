import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { BdCorePlugin } from '../bd-core';
import { assetAltCustomFields } from './custom-fields';
import { mediaAdminApiExtensions } from './media.api';
import { MediaAdminResolver } from './media.resolver';
import { MediaUsageService } from './media-usage.service';
import { MediaService } from './media.service';

/**
 * The media library (roadmap phase 29): every uploaded picture in one place, searchable, with its
 * description (alt text, Bangla and English) kept on the picture, where it is used, and a delete
 * that asks first when it is in use. Pictures are still uploaded through Vendure's `createAssets`,
 * so phase 09's pipeline (bd-images) checks, cleans and sizes every one of them. See
 * docs/decisions.md (rows "Phase 29").
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin],
    providers: [MediaService, MediaUsageService],
    exports: [MediaService],
    adminApiExtensions: { schema: mediaAdminApiExtensions, resolvers: [MediaAdminResolver] },
    configuration: config => {
        config.customFields.Asset = [...(config.customFields.Asset ?? []), ...assetAltCustomFields];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdMediaPlugin {}
