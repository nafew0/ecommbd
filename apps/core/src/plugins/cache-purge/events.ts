import { RequestContext, VendureEvent } from '@vendure/core';

/**
 * "Something the storefront shows has changed": published by our own plugins (pages, menus,
 * settings, theme, layouts, sales pages) with the cache tags to refresh. The cache-purge plugin
 * writes it to its outbox in the same transaction. Server code only: no HTTP request or header can
 * ask for a purge or prevent one.
 */
/**
 * A bulk import other than WooCommerce's has finished (the product CSV import, phase 26). Its
 * changes were made quiet with `markWooImportContext`; this asks for the one purge in their place.
 * Listings are refreshed again once the search index has caught up.
 */
export class BulkImportFinishedEvent extends VendureEvent {
    constructor(public ctx: RequestContext) {
        super();
    }
}

export class StorefrontChangedEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public tags: string[],
        /** Refresh the whole store and warm it up (a theme switch). */
        public all = false,
        /**
         * Remove the stored pages outright instead of marking them stale (phase 27: maintenance mode
         * and "hide from search engines"), so not even one shopper gets an old copy while the new
         * one renders.
         */
        public hard = false,
    ) {
        super();
    }
}
