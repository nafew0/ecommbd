import { PermissionDefinition } from '@vendure/core';

export const loggerCtx = 'BdReportsPlugin';

/**
 * The reports (roadmap phase 30), with their money figures. Owner, manager and marketing by
 * default. The finance report also needs ReadFinance, the CSV export ExportData, and the staff
 * report keeps its own ReadStaffReport.
 */
export const readReportsPermission = new PermissionDefinition({
    name: 'ReadReports',
    description: 'See the reports: sales, products, orders, delivery, campaigns, customers, usage and speed',
});

/**
 * Bump when `buildOrderFact` (packages/shared/src/reports.ts) or what it is given changes: every
 * summary row built by an older version is then rebuilt by the next catch-up.
 */
export const REPORT_VERSION = 1;
/** Orders loaded and written together. */
export const BATCH = 500;
/** The longest range a report covers, in days. */
export const MAX_DAYS = 366;
/** How long the scheduled catch-up may work, and the "Update now" button. */
export const CATCH_UP_MS = 4 * 60_000;
export const UPDATE_NOW_MS = 20_000;
/** Rows in a ranked list (products, campaigns): the rest are in the totals. */
export const MAX_ROWS = 200;

export const REPORT_KINDS = [
    'SALES',
    'PRODUCTS',
    'ORDERS',
    'DELIVERY',
    'CAMPAIGNS',
    'CUSTOMERS',
    'USAGE',
    'SPEED',
    'FINANCE',
] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const PRODUCTS_BY = ['PRODUCT', 'VARIANT', 'COLLECTION'] as const;
export type ProductsBy = (typeof PRODUCTS_BY)[number];

export const CAMPAIGNS_BY = ['CAMPAIGN', 'SALES_PAGE', 'LANDING_PAGE'] as const;
export type CampaignsBy = (typeof CAMPAIGNS_BY)[number];
