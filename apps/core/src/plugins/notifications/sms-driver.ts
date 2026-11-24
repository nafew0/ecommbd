import { maskPhone } from '@ecommbd/shared';
import { Logger } from '@vendure/core';
import { loggerCtx } from './constants';

export interface SmsSendRequest {
    /** E.164 Bangladeshi mobile number. */
    to: string;
    text: string;
    /** The approved sender ID (masking), or empty for the provider's number. */
    senderId: string;
    /** Unicode (Bangla) or GSM-7: providers need to know. */
    unicode: boolean;
}

export interface SmsSendResult {
    /** The provider's ID for the message, for delivery reports. */
    providerMessageId: string;
    /** Accepted by the provider (`sent`), or delivered already (`delivered`). */
    status: 'sent' | 'delivered';
    /** The provider refused the sender ID (not approved yet), so the SMS went from its own number. */
    unmasked?: boolean;
}

/** The store's own account with the provider (phase 23): the key is kept encrypted, per store. */
export interface SmsAccount {
    apiKey: string | null;
}

export type SmsDeliveryStatus = 'sent' | 'delivered' | 'failed';

/**
 * An SMS provider (roadmap phase 10). The provider is chosen in phase 23; until then the `log` driver
 * records messages instead of sending them. A real driver is added here, and later the central
 * SMS gateway (phase 46) is one more driver, so nothing that sends SMS changes.
 */
export interface SmsDriver {
    readonly code: string;
    /** The store must enter the provider's API key before anything is sent. */
    readonly needsKey?: boolean;
    send(request: SmsSendRequest, account?: SmsAccount): Promise<SmsSendResult>;
    /** Asks the provider how a message is doing (optional). */
    getStatus?(providerMessageId: string, account?: SmsAccount): Promise<SmsDeliveryStatus>;
    /** Reads the provider's delivery report callback (optional). */
    parseDeliveryReport?(body: unknown): { providerMessageId: string; status: SmsDeliveryStatus } | null;
    /** The account's balance in poisha (optional). */
    getBalance?(account?: SmsAccount): Promise<number>;
}

/**
 * The provider refused the SMS for good (wrong key, no balance, invalid number, blocked text):
 * trying again can't help, so it is marked failed at once. Any other error is retried.
 */
export class SmsPermanentError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SmsPermanentError';
    }
}

export interface SentSms extends SmsSendRequest {
    providerMessageId: string;
    at: Date;
}

/**
 * Development and tests: nothing is sent. Messages are kept in memory (tests read them) and logged
 * with the phone masked. `failNext` makes the next sends fail, to test retries.
 */
export class LogSmsDriver implements SmsDriver {
    readonly code = 'log';
    readonly sent: SentSms[] = [];
    failNext = 0;
    /** What `getStatus` answers: development shows a test SMS going from sent to delivered. */
    statusAnswer: SmsDeliveryStatus = 'delivered';
    /** A pretend balance in poisha (the settings screen says it is a test value). */
    balance = 50_000;
    private counter = 0;

    async send(request: SmsSendRequest): Promise<SmsSendResult> {
        if (this.failNext > 0) {
            this.failNext -= 1;
            throw new Error('Test SMS provider is down');
        }
        this.counter += 1;
        const providerMessageId = `log-${Date.now()}-${this.counter}`;
        this.sent.push({ ...request, providerMessageId, at: new Date() });
        Logger.info(
            `SMS (not sent: log driver) to ${maskPhone(request.to)}: ${request.text.length} characters`,
            loggerCtx,
        );
        return { providerMessageId, status: 'sent' };
    }

    async getStatus(): Promise<SmsDeliveryStatus> {
        return this.statusAnswer;
    }

    async getBalance(): Promise<number> {
        return this.balance;
    }
}

/** Production until a provider is set up: every SMS is recorded as skipped, nothing is sent. */
export class NoSmsDriver implements SmsDriver {
    readonly code = 'none';

    async send(): Promise<SmsSendResult> {
        throw new NoProviderError();
    }
}

export class NoProviderError extends Error {
    constructor(message = 'No SMS provider is set up (SMS_DRIVER=none)') {
        super(message);
    }
}
