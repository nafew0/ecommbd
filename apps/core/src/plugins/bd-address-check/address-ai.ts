import { getDistricts } from '@ecommbd/bd-geo';
import { createHttpClient, type HttpClient } from '@ecommbd/shared';
import { Logger } from '@vendure/core';
import { type AddressAiOptions, DEFAULT_ADDRESS_AI_MODEL, loggerCtx, OPENROUTER_BASE_URL } from './constants';

/**
 * The AI fallback of the address clean-up (roadmap phase 28), behind a small driver so another
 * provider can replace it. It gets only the address text: no name, phone, order number or email.
 * Its answer is a guess in names; the caller checks both names against bd-geo and drops what it
 * doesn't know.
 */
export interface AddressAiGuess {
    district: string;
    /** Empty when the model isn't sure. */
    thana: string;
}

export interface AddressAiDriver {
    /** False without an API key: the fallback is off. */
    readonly enabled: boolean;
    /** Null when the model gives no usable answer; throws when the provider can't be reached. */
    guess(addressText: string): Promise<AddressAiGuess | null>;
    close(): Promise<void>;
}

export class AddressAiError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'AddressAiError';
    }
}

/** Longest address text sent; longer is cut (a pasted note isn't an address). */
const MAX_TEXT = 400;

const SYSTEM_PROMPT = [
    'You read one delivery address in Bangladesh, written in Bangla, English or Banglish, often misspelt.',
    'Say which district (zila) and which thana or upazila it is in.',
    'Answer only with JSON: {"district": "<English district name>", "thana": "<English thana or upazila name>"}.',
    'Leave "thana" empty when you are not sure. Never invent a place.',
    `The 64 districts: ${getDistricts()
        .map(district => district.en)
        .join(', ')}.`,
].join('\n');

interface ChatAnswer {
    choices?: Array<{ message?: { content?: unknown } }>;
}

/**
 * OpenRouter (https://openrouter.ai), OpenAI-style `POST /chat/completions` with a Bearer key and a
 * JSON answer. One try (no retries), a short timeout and a circuit breaker: a slow provider only
 * means no AI suggestion. Neither the key nor the address is ever logged.
 */
export class OpenRouterAddressAi implements AddressAiDriver {
    private readonly apiKey: string;
    private readonly model: string;
    private readonly baseUrl: string;
    private readonly http: HttpClient;

    constructor(options: AddressAiOptions = {}, testing: { circuitBreaker?: false } = {}) {
        this.apiKey = options.apiKey?.trim() ?? '';
        this.model = options.model?.trim() || DEFAULT_ADDRESS_AI_MODEL;
        this.baseUrl = (options.baseUrl?.trim() || OPENROUTER_BASE_URL).replace(/\/+$/, '');
        this.http = createHttpClient({
            timeoutMs: options.timeoutMs ?? 8_000,
            maxRetries: 0,
            maxResponseBytes: 256 * 1024,
            // A fixed host we configure; tests point ADDRESS_AI_BASE_URL at a mock on this machine.
            ssrfProtection: this.baseUrl === OPENROUTER_BASE_URL,
            circuitBreaker: testing.circuitBreaker ?? { failureThreshold: 5, cooldownMs: 5 * 60_000 },
            userAgent: 'EcommBD-Address',
            onEvent: event => {
                if (event.type !== 'response') {
                    Logger.warn(
                        `Address AI ${event.method} ${event.url}: ${event.type} (${event.errorKind ?? event.status})`,
                        loggerCtx,
                    );
                }
            },
        });
    }

    get enabled(): boolean {
        return this.apiKey !== '';
    }

    close() {
        return this.http.close();
    }

    async guess(addressText: string): Promise<AddressAiGuess | null> {
        const text = addressText.trim().slice(0, MAX_TEXT);
        if (!this.enabled || !text) return null;
        const response = await this.http.request(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
            body: JSON.stringify({
                model: this.model,
                temperature: 0,
                max_tokens: 100,
                response_format: { type: 'json_object' },
                messages: [
                    { role: 'system', content: SYSTEM_PROMPT },
                    { role: 'user', content: text },
                ],
            }),
        });
        if (response.status !== 200)
            throw new AddressAiError(`The address AI answered HTTP ${response.status}`);
        let content: unknown;
        try {
            content = response.json<ChatAnswer>().choices?.[0]?.message?.content;
        } catch {
            throw new AddressAiError('The address AI answered without JSON');
        }
        return typeof content === 'string' ? readGuess(content) : null;
    }
}

/** The model's JSON (sometimes inside a ```json fence), or null when it isn't the shape asked for. */
export function readGuess(content: string): AddressAiGuess | null {
    const json = /\{[\s\S]*\}/.exec(content)?.[0];
    if (!json) return null;
    let value: unknown;
    try {
        value = JSON.parse(json);
    } catch {
        return null;
    }
    const { district, thana } = (value ?? {}) as Record<string, unknown>;
    const text = (input: unknown) => (typeof input === 'string' ? input.trim().slice(0, 80) : '');
    return text(district) ? { district: text(district), thana: text(thana) } : null;
}
