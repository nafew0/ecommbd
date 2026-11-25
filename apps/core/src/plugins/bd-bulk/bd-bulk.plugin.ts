import { type OnApplicationBootstrap } from '@nestjs/common';
import { I18nService, PluginCommonModule, VendurePlugin } from '@vendure/core';
import { BdCatalogPlugin } from '../bd-catalog';
import { BdCorePlugin, registerStoreDefaults } from '../bd-core';
import { bulkAdminApiExtensions } from './bulk.api';
import { BulkAdminResolver, BulkEditBatchResolver, ProductImportResolver } from './bulk.resolver';
import { BulkEditService } from './bulk-edit.service';
import { importProductsPermission } from './constants';
import { importProductsPermissionStep } from './defaults';
import { BdBulkEditBatch, BdProductImport } from './entities';
import { bulkTranslations } from './i18n';
import { ProductCsvService } from './product-csv.service';

registerStoreDefaults(importProductsPermissionStep);

/**
 * Working on many products at once (roadmap phase 26):
 * - **bulk edit:** a grid for price, old price, stock and status; every save is a batch with
 *   before and after per cell, and the last one can be undone;
 * - **CSV export** of products (and customers), UTF-8 with a byte-order mark and protected against
 *   spreadsheet formulas; needs `ExportData`;
 * - **CSV import** of products: a strict read, a dry run that writes nothing, then a background
 *   job with progress and a report; needs the new `ImportProducts` permission.
 *
 * Everything is saved through the product form's own code (bd-catalog), never around it.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, BdCatalogPlugin],
    entities: [BdBulkEditBatch, BdProductImport],
    providers: [BulkEditService, ProductCsvService],
    adminApiExtensions: {
        schema: bulkAdminApiExtensions,
        resolvers: [BulkAdminResolver, BulkEditBatchResolver, ProductImportResolver],
    },
    configuration: config => {
        config.authOptions.customPermissions = [
            ...(config.authOptions.customPermissions ?? []),
            importProductsPermission,
        ];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdBulkPlugin implements OnApplicationBootstrap {
    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', bulkTranslations.en);
        this.i18n.addTranslation('bn', bulkTranslations.bn);
    }
}
