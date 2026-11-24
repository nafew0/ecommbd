import type { EmailTransportOptions } from '@vendure/email-plugin';
import type { SmsDriver } from './sms-driver';

export interface NotificationsPluginOptions {
    /** SMS_DRIVER: `log` (development, tests: nothing is sent), `none` (no provider) or `alpha` (Alpha SMS). */
    driver: SmsDriver;
    /** STOREFRONT_URL: tracking links are `<url>/t/<token>`; without it SMS carry no link. */
    storefrontUrl?: string;
    /** SECRETS_KEYRING: encrypts the store's SMS provider key. */
    keyring?: string;
    /** SMS_WEBHOOK_SECRET: the last part of the delivery-report address. Without it the route answers 404. */
    webhookSecret?: string;
    /** The SMTP transport from the `SMTP_*` settings, for "Send a test email". Absent: email is not set up. */
    email?: { transport: EmailTransportOptions; from: string };
}

declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomCustomerFields {
        smsOptOut?: boolean;
    }
    interface CustomOrderFields {
        trackingToken?: string | null;
    }
}
