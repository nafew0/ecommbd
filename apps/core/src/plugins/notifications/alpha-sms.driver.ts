import { createHttpClient, type HttpClient, type HttpResponse } from '@ecommbd/shared';
import { Logger } from '@vendure/core';
import { loggerCtx } from './constants';
import {
    NoProviderError,
    type SmsAccount,
    type SmsDeliveryStatus,
    type SmsDriver,
    SmsPermanentError,
    type SmsSendRequest,
    type SmsSendResult,
} from './sms-driver';

export const ALPHA_SMS_URL = 'https://api.sms.net.bd';

/** Alpha SMS's error codes (https://sms.bd/api), in our own words: nothing from the answer is logged. */
const ERRORS: Record<number, string> = {
    400: 'a parameter is missing or invalid',
    403: 'the account has no permission for this',
    404: 'not found',
    405: 'the API key was refused',
    409: 'the provider had a server error',
    410: 'the account has expired',
    411: 'the reseller account has expired',
    412: 'invalid schedule',
    413: 'the sender ID is not approved',
    414: 'the message is empty',
    415: 'the message is too long',
    416: 'no valid number',
    417: 'the balance is not enough',
    420: 'the content was blocked',
};

/** Trying again can help with these only: the provider's own "unknown server error". */
const RETRYABLE = new Set([409]);
const SENDER_NOT_APPROVED = 413;

interface AlphaAnswer {
    error?: number | string;
    msg?: string;
    data?: {
        request_id?: number | string;
        request_status?: string;
        balance?: string | number;
        recipients?: Array<{ number?: string; status?: string }>;
    };
}

export class AlphaSmsError extends Error {
    constructor(readonly code: number) {
        super(`Alpha SMS error ${code}: ${ERRORS[code] ?? 'unknown error'}`);
        this.name = 'AlphaSmsError';
    }
}

/** Alpha's status words ("Sent" is documented; the panel also shows Delivered, Pending, Not Delivered). */
export function alphaStatus(value: unknown): SmsDeliveryStatus {
    const status = String(value ?? '')
        .trim()
        .toLowerCase();
    if (status === 'delivered') return 'delivered';
    if (/not delivered|undelivered|fail|reject/.test(status)) return 'failed';
    return 'sent';
}

export interface AlphaSmsDriverOptions {
    /** SMS_ALPHA_BASE_URL: tests point this at a mock server. */
    baseUrl?: string;
    /** One request may take this long (default 10 s). */
    timeoutMs?: number;
    /** Tests turn the circuit breaker off (`false`), so one test's outage doesn't fail the next. */
    circuitBreaker?: false;
}

/**
 * Alpha SMS (sms.net.bd), the provider chosen in phase 23. Each store uses its own API key. A sender
 * ID the provider has not approved is not an error for the customer: the SMS is sent once more from
 * the provider's own number and marked `unmasked`. Wrong key, no balance, bad number or blocked text
 * fail at once (`SmsPermanentError`); timeouts and server errors are thrown for the outbox to retry.
 */
export class AlphaSmsDriver implements SmsDriver {
    readonly code = 'alpha';
    readonly needsKey = true;
    private readonly baseUrl: string;
    private readonly http: HttpClient;

    constructor(options: AlphaSmsDriverOptions = {}) {
        this.baseUrl = (options.baseUrl || ALPHA_SMS_URL).replace(/\/+$/, '');
        this.http = createHttpClient({
            timeoutMs: options.timeoutMs ?? 10_000,
            // The outbox retries a send itself; reads (status, balance) may be retried once here.
            maxRetries: 1,
            // A fixed host we configure, never a URL from data. Tests use a mock on this machine.
            ssrfProtection: !options.baseUrl,
            userAgent: 'EcommBD-SMS',
            ...(options.circuitBreaker === false ? { circuitBreaker: false as const } : {}),
            // The URL in an event has `api_key` redacted (packages/shared `redactUrl`).
            onEvent: event => {
                if (event.type !== 'response') {
                    Logger.warn(
                        `Alpha SMS ${event.method} ${event.url}: ${event.type} (${event.errorKind ?? event.status})`,
                        loggerCtx,
                    );
                }
            },
        });
    }

    close() {
        return this.http.close();
    }

    private key(account?: SmsAccount): string {
        if (!account?.apiKey) throw new NoProviderError('The SMS provider key is not set');
        return account.apiKey;
    }

    /** Reads an answer: the body's own `error` code decides, whatever the HTTP status. */
    private read(response: HttpResponse): AlphaAnswer {
        let answer: AlphaAnswer | null = null;
        try {
            answer = response.json<AlphaAnswer>();
        } catch {
            // Not JSON (an error page): decided by the HTTP status below.
        }
        const code = Number(answer?.error ?? (response.status >= 400 ? response.status : Number.NaN));
        if (!answer || typeof answer !== 'object' || Number.isNaN(code)) {
            throw new Error(`Alpha SMS answered ${response.status} without a readable body`);
        }
        if (code === 0) return answer;
        if (response.status >= 500 || RETRYABLE.has(code)) throw new AlphaSmsError(code);
        if (code === SENDER_NOT_APPROVED) throw new AlphaSmsError(code);
        throw new SmsPermanentError(new AlphaSmsError(code).message);
    }

    private async post(body: Record<string, string>): Promise<AlphaAnswer> {
        const response = await this.http.request(`${this.baseUrl}/sendsms`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
        return this.read(response);
    }

    private async get(path: string, account?: SmsAccount): Promise<AlphaAnswer> {
        const url = new URL(`${this.baseUrl}${path}`);
        url.searchParams.set('api_key', this.key(account));
        return this.read(await this.http.request(url));
    }

    async send(request: SmsSendRequest, account?: SmsAccount): Promise<SmsSendResult> {
        const body = {
            api_key: this.key(account),
            msg: request.text,
            // Alpha takes 8801…, without the plus.
            to: request.to.replace(/^\+/, ''),
        };
        let unmasked = false;
        let answer: AlphaAnswer;
        try {
            answer = await this.post(request.senderId ? { ...body, sender_id: request.senderId } : body);
        } catch (error) {
            if (!(error instanceof AlphaSmsError) || error.code !== SENDER_NOT_APPROVED) throw error;
            if (!request.senderId) throw new SmsPermanentError(error.message);
            // The sender ID isn't approved yet: once more, from the provider's own number.
            unmasked = true;
            try {
                answer = await this.post(body);
            } catch (again) {
                if (again instanceof AlphaSmsError && again.code === SENDER_NOT_APPROVED) {
                    throw new SmsPermanentError(again.message);
                }
                throw again;
            }
        }
        const id = answer.data?.request_id;
        if (id === undefined || id === null || id === '') {
            throw new Error('Alpha SMS accepted the message without a request ID');
        }
        return { providerMessageId: String(id), status: 'sent', ...(unmasked ? { unmasked } : {}) };
    }

    async getStatus(providerMessageId: string, account?: SmsAccount): Promise<SmsDeliveryStatus> {
        const answer = await this.get(`/report/request/${encodeURIComponent(providerMessageId)}/`, account);
        // One SMS per request, so one recipient.
        return alphaStatus(answer.data?.recipients?.[0]?.status);
    }

    /**
     * A delivery report sent to us. Alpha publishes no callback format, so this reads the shape of
     * its report API (`data.request_id`, `data.recipients[0].status`) and a flat `request_id` +
     * `status`; anything else is ignored.
     */
    parseDeliveryReport(body: unknown): { providerMessageId: string; status: SmsDeliveryStatus } | null {
        if (!body || typeof body !== 'object') return null;
        const outer = body as Record<string, unknown>;
        const data = (outer.data && typeof outer.data === 'object' ? outer.data : outer) as Record<
            string,
            unknown
        >;
        const id = data.request_id;
        if (typeof id !== 'string' && typeof id !== 'number') return null;
        const recipients = Array.isArray(data.recipients)
            ? (data.recipients as Array<{ status?: unknown }>)
            : [];
        const status = recipients[0]?.status ?? data.status;
        if (typeof status !== 'string' || !/^[\w-]{1,80}$/.test(String(id))) return null;
        return { providerMessageId: String(id), status: alphaStatus(status) };
    }

    async getBalance(account?: SmsAccount): Promise<number> {
        const answer = await this.get('/user/balance/', account);
        const taka = Number(answer.data?.balance);
        if (!Number.isFinite(taka)) throw new Error('Alpha SMS answered without a balance');
        return Math.round(taka * 100);
    }
}
