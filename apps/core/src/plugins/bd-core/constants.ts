import { PermissionDefinition } from '@vendure/core';

export const BD_CORE_PLUGIN_OPTIONS = Symbol('BD_CORE_PLUGIN_OPTIONS');
export const loggerCtx = 'BdCorePlugin';

/** Changing store settings (profile, policies, language) needs this, on top of being signed in. */
export const updateStoreSettingsPermission = new PermissionDefinition({
    name: 'UpdateStoreSettings',
    description: 'Change the store settings: profile, policies and language',
});

/** Downloading data as a file (CSV). Owners have it (roadmap phase 24). */
export const exportDataPermission = new PermissionDefinition({
    name: 'ExportData',
    description: 'Export data as files: customers, orders, transactions, the activity log',
});

/**
 * Customers' full phone numbers and email addresses. Without it the Admin API answers with masked
 * ones (packers, marketing): see contact/contact-mask.resolver.ts.
 */
export const readCustomerContactPermission = new PermissionDefinition({
    name: 'ReadCustomerContact',
    description: "See customers' full phone numbers and email addresses",
});

/** Keys in Vendure's settings store (`namespace.field`). */
export const SETTINGS_KEYS = {
    /** The store settings (StoreSettings from @ecommbd/shared). Written only by StoreSettingsService. */
    storeSettings: 'bdStore.settings',
    /** The last changes to the store settings: who, when, which fields (no values). */
    storeSettingsHistory: 'bdStore.history',
    /** Which store-defaults steps have run, so a re-run skips them. */
    storeDefaults: 'bdStore.defaults',
    /** The admin language each staff user picked (per user). */
    adminLanguage: 'bdAdmin.language',
} as const;
