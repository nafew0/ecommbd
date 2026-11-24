export const loggerCtx = 'NotificationsPlugin';
export const NOTIFICATIONS_PLUGIN_OPTIONS = Symbol('NOTIFICATIONS_PLUGIN_OPTIONS');

/** Key in Vendure's settings store. */
export const SMS_SETTINGS_KEY = 'notifications.sms';

/** A failing provider is retried this many times (with backoff) before the SMS is marked failed. */
export const SMS_RETRIES = 4;

/** The provider's API key, encrypted (never readable through an API), and what the provider last told us. */
export const SMS_SECRETS_KEY = 'notifications.smsSecrets';
export const SMS_STATUS_KEY = 'notifications.smsStatus';

/** Delivery reports: `POST <STOREFRONT_URL>/bd-sms/delivery-report/<SMS_WEBHOOK_SECRET>` (proxied to the core). */
export const SMS_ROUTE = 'bd-sms';

/**
 * When a sent SMS is asked about again, counted from the moment it was sent. After the last check
 * it stays "sent": the provider never said more.
 */
export const DELIVERY_CHECK_AFTER_MS = [
    60_000,
    5 * 60_000,
    30 * 60_000,
    3 * 3_600_000,
    12 * 3_600_000,
    24 * 3_600_000,
];
/** Status checks per run of the task, so a run stays short. */
export const DELIVERY_CHECKS_PER_RUN = 200;

/** The provider's balance is asked for at most this often. */
export const BALANCE_CACHE_MS = 5 * 60_000;
