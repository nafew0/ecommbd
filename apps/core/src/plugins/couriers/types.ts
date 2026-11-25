import type { Courier } from '@ecommbd/shared';

declare module '@vendure/core/dist/service/services/history.service' {
    interface OrderHistoryEntryData {
        BD_COURIER: {
            courier: string;
            /** booked, booking-failed, booking-unconfirmed, status, manual, cancelled, cod-changed */
            event: string;
            consignmentId?: string;
            status?: string;
            outcome?: string;
            message?: string;
        };
    }
}

export interface CouriersPluginOptions {
    /** STOREFRONT_URL: where couriers send status updates (`/bd-courier/…`, proxied to the core). */
    publicUrl?: string;
    /** SECRETS_KEYRING: encrypts courier credentials and webhook secrets. */
    keyring?: string;
    /** Tests point the couriers at a mock server; never set in production. */
    baseUrls?: Partial<Record<Courier, string>>;
    /** How long one courier score lookup may take (default 8 s; tests use less). */
    scoreTimeoutMs?: number;
    /** How long the order page waits for score lookups before showing "checking…" (default 1.5 s). */
    scoreWaitMs?: number;
}

export {};
