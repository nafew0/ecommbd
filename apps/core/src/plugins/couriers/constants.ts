import type { Courier } from '@ecommbd/shared';
import { PermissionDefinition } from '@vendure/core';

export const loggerCtx = 'CouriersPlugin';

export const COURIERS_OPTIONS = Symbol('COURIERS_OPTIONS');

/** Keys in Vendure's settings store. Credentials and webhook secrets are encrypted and never readable through an API. */
export const COURIER_SETTINGS_KEY = 'couriers.settings';
export const COURIER_SECRETS_KEY = 'couriers.credentials';

/** Where couriers send status updates: `<STOREFRONT_URL>/bd-courier/webhook/<courier>/<secret>` (proxied to the core). */
export const COURIER_ROUTE = 'bd-courier';

export const COURIER_NAMES: Record<Courier, string> = {
    steadfast: 'Steadfast',
    pathao: 'Pathao',
    redx: 'RedX',
};

/** Forces Courier is booked by hand (no API integration); the store's own courier is named by the store. */
export const FORCES_COURIER_NAME = 'Forces Courier';

/** The cache of what couriers say about a phone (the courier score card), by a hash of the phone. */
export const SCORE_CACHE_PREFIX = 'bd-courier-score';

/** Order history entry for every booking and courier status. */
export const COURIER_HISTORY_TYPE = 'BD_COURIER' as const;

/** The job that books one order (bulk booking). */
export const BOOK_JOB = 'bd-book-courier';

export const bookCourierPermission = new PermissionDefinition({
    name: 'BookCourier',
    description: 'Book parcels with couriers, mark them booked by hand, and cancel bookings before pickup',
});
