import { PermissionDefinition } from '@vendure/core';

export const loggerCtx = 'BdBulkPlugin';

/** Importing products from a CSV file (roadmap phase 26). Owner and manager by default. */
export const importProductsPermission = new PermissionDefinition({
    name: 'ImportProducts',
    description: 'Import products from a CSV file',
});

/** An export holds at most this many lines. */
export const EXPORT_LIMIT = 50_000;
/** Lines shown in an import's preview and kept in its report (errors first). */
export const REPORT_LIMIT = 5_000;
