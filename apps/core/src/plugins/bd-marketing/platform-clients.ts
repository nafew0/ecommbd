import {
    classifyTiktokError,
    createHttpClient,
    GA4_MP_URL,
    type HttpClient,
    type MarketingPlatform,
    redactText,
    TIKTOK_API_URL,
    TIKTOK_API_VERSION,
    TIKTOK_LIMITS,
} from '@ecommbd/shared';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { MARKETING_OPTIONS } from './constants';
import type { BdMarketingEvent, MarketingPayload } from './entities';
import type { BdMarketingPluginOptions } from './types';

export type PostResult =
    | { ok: true; body: MarketingPayload }
    | { ok: false; kind: 'token' | 'pixel' | 'invalid' | 'retry'; message: string };

/** One message of GA4's validation endpoint. */
export interface Ga4ValidationMessage {
    fieldPath: string;
    description: string;
    validationCode: string;
}

/** Events per request: TikTok takes 1,000; a GA4 request is one shopper (one `client_id`). */
export const PLATFORM_BATCH: Record<MarketingPlatform, number> = { tiktok: TIKTOK_LIMITS.batch, ga4: 1 };

/** A message safe to keep and log: no secrets, and never GA4's `api_secret` from a URL. */
function safeMessage(text: string): string {
    return redactText(text.replace(/api_secret=[^&\s"']*/gi, 'api_secret=…')).slice(0, 400);
}

/**
 * The calls to TikTok's Events API and GA4's Measurement Protocol (phase 31), through the shared
 * HTTP client. TikTok's token travels in a header and GA4's secret in the query string (Google's
 * design): neither is ever logged, stored with an event or put in an error message.
 */
@Injectable()
export class PlatformClients implements OnApplicationShutdown {
    private readonly http: HttpClient;

    constructor(@Inject(MARKETING_OPTIONS) private options: BdMarketingPluginOptions) {
        const mocked = !!(options.tiktokUrl || options.ga4Url);
        this.http = createHttpClient({
            timeoutMs: 20_000,
            maxRetries: 1,
            ssrfProtection: !mocked,
            // A platform down or rate-limiting: calls fail fast for a while (the events wait). Not
            // against the tests' mock servers, where one test's "outage" would carry into the next.
            circuitBreaker: mocked ? false : undefined,
            userAgent: 'EcommBD-Marketing',
        });
    }

    async onApplicationShutdown() {
        await this.http.close();
    }

    post(
        platform: MarketingPlatform,
        target: string,
        secret: string,
        events: BdMarketingEvent[],
        testCode: string,
    ): Promise<PostResult> {
        return platform === 'tiktok'
            ? this.tiktok(target, secret, events, testCode)
            : this.ga4(target, secret, events[0]!);
    }

    /**
     * TikTok: `POST /open_api/v1.3/event/track/` with the token in the `Access-Token` header. The
     * shopper's IP and browser are added here, from the event's own columns (kept only until sent).
     * TikTok answers most errors with HTTP 200 and a `code`.
     */
    private async tiktok(
        pixelCode: string,
        token: string,
        events: BdMarketingEvent[],
        testCode: string,
    ): Promise<PostResult> {
        const data = events.map(event => {
            const payload = event.payload as MarketingPayload & { user?: Record<string, unknown> };
            return {
                ...payload,
                event_time: Math.floor(event.eventTime.getTime() / 1000),
                user: {
                    ...payload.user,
                    ...(event.clientIp ? { ip: event.clientIp } : {}),
                    ...(event.userAgent ? { user_agent: event.userAgent } : {}),
                },
            };
        });
        const base = (this.options.tiktokUrl ?? TIKTOK_API_URL).replace(/\/$/, '');
        try {
            const response = await this.http.request(`${base}/${TIKTOK_API_VERSION}/event/track/`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'access-token': token },
                body: JSON.stringify({
                    event_source: 'web',
                    event_source_id: pixelCode,
                    data,
                    ...(testCode ? { test_event_code: testCode } : {}),
                }),
                // TikTok deduplicates by event_id: sending twice is harmless.
                idempotent: true,
            });
            let body: Record<string, unknown> = {};
            try {
                body = response.json<Record<string, unknown>>();
            } catch {
                /* not JSON */
            }
            const code = typeof body.code === 'number' ? body.code : undefined;
            // 0 is success; 20001 "partial success" took the request (its message says what it left).
            if (response.status === 200 && (code === 0 || code === 20001)) {
                return {
                    ok: true,
                    body: { code, message: body.message, request_id: body.request_id },
                };
            }
            return {
                ok: false,
                kind: classifyTiktokError(response.status, code),
                message: safeMessage(`${code ?? response.status}: ${String(body.message ?? 'no message')}`),
            };
        } catch (error) {
            return { ok: false, kind: 'retry', message: safeMessage(String(error)) };
        }
    }

    private ga4Address(path: string, measurementId: string, apiSecret: string): string {
        const base = (this.options.ga4Url ?? GA4_MP_URL).replace(/\/$/, '');
        const query = new URLSearchParams({ measurement_id: measurementId, api_secret: apiSecret });
        return `${base}${path}?${query.toString()}`;
    }

    private ga4Body(event: BdMarketingEvent): string {
        return JSON.stringify({
            ...event.payload,
            // Microseconds; Google takes events up to 72 hours old.
            timestamp_micros: event.eventTime.getTime() * 1000,
        });
    }

    /**
     * GA4: `POST /mp/collect`, one request per purchase. Google answers 2xx to everything it
     * receives, even a wrong secret or a malformed event (those are dropped silently), so only a
     * refused request can be told apart here; "Send test event" checks the event's shape.
     */
    private async ga4(
        measurementId: string,
        apiSecret: string,
        event: BdMarketingEvent,
    ): Promise<PostResult> {
        try {
            const response = await this.http.request(
                this.ga4Address('/mp/collect', measurementId, apiSecret),
                {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: this.ga4Body(event),
                    // One purchase per transaction_id: Google keeps one.
                    idempotent: true,
                },
            );
            if (response.status >= 200 && response.status < 300)
                return { ok: true, body: { status: response.status } };
            const kind =
                response.status === 401 || response.status === 403
                    ? 'token'
                    : response.status === 429 || response.status >= 500
                      ? 'retry'
                      : 'invalid';
            return { ok: false, kind, message: `${response.status}: Google refused the request` };
        } catch (error) {
            return { ok: false, kind: 'retry', message: safeMessage(String(error)) };
        }
    }

    /**
     * GA4's validation endpoint (`/debug/mp/collect`): the same request, checked and not recorded.
     * An empty list means the event is well formed. It does not prove the API secret is right:
     * Google documents no way to check one.
     */
    async ga4Validate(
        measurementId: string,
        apiSecret: string,
        event: BdMarketingEvent,
    ): Promise<{ ok: true; messages: Ga4ValidationMessage[] } | { ok: false; message: string }> {
        try {
            const response = await this.http.request(
                this.ga4Address('/debug/mp/collect', measurementId, apiSecret),
                {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: this.ga4Body(event),
                    idempotent: true,
                },
            );
            if (response.status < 200 || response.status >= 300)
                return { ok: false, message: `${response.status}: Google refused the request` };
            let body: { validationMessages?: unknown } = {};
            try {
                body = response.json<{ validationMessages?: unknown }>();
            } catch {
                /* not JSON */
            }
            const list = Array.isArray(body.validationMessages) ? body.validationMessages : [];
            return {
                ok: true,
                messages: list.slice(0, 20).map((item: Record<string, unknown>) => ({
                    fieldPath: String(item.fieldPath ?? '').slice(0, 200),
                    description: safeMessage(String(item.description ?? '')),
                    validationCode: String(item.validationCode ?? '').slice(0, 60),
                })),
            };
        } catch (error) {
            return { ok: false, message: safeMessage(String(error)) };
        }
    }
}
