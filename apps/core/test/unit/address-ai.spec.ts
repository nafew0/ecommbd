import { HttpError } from '@ecommbd/shared';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkedGuess } from '../../src/plugins/bd-address-check/address-check.service';
import {
    AddressAiError,
    OpenRouterAddressAi,
    readGuess,
} from '../../src/plugins/bd-address-check/address-ai';

/**
 * The address clean-up's AI fallback (phase 28) against a mock of OpenRouter's chat completions on
 * this machine: what is sent (the address text only, the key as a Bearer header), how the answer is
 * read, and what happens when the provider is slow, down or makes a place up. No real calls.
 */

interface Seen {
    path: string;
    authorization: string | undefined;
    body: {
        model: string;
        response_format: unknown;
        messages: Array<{ role: string; content: string }>;
    };
}

let server: http.Server;
let baseUrl: string;
let seen: Seen[] = [];
/** What the mock answers next: a status and a body, or a delay longer than the client waits. */
let answer: { status: number; body: unknown; delayMs?: number } = { status: 200, body: {} };

const completion = (content: string) => ({ choices: [{ message: { role: 'assistant', content } }] });

beforeAll(async () => {
    server = http.createServer((request, response) => {
        let raw = '';
        request.on('data', chunk => (raw += chunk));
        request.on('end', () => {
            seen.push({
                path: request.url ?? '',
                authorization: request.headers.authorization,
                body: JSON.parse(raw || '{}'),
            });
            const send = () => {
                response.writeHead(answer.status, { 'content-type': 'application/json' });
                response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
            };
            if (answer.delayMs) setTimeout(send, answer.delayMs);
            else send();
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
});

beforeEach(() => {
    seen = [];
    answer = { status: 200, body: completion('{"district": "Dhaka", "thana": "Rampura"}') };
});

const driver = (options: Partial<{ apiKey: string; model: string; timeoutMs: number }> = {}) =>
    new OpenRouterAddressAi(
        { apiKey: 'sk-or-test-key', baseUrl, timeoutMs: 2000, ...options },
        { circuitBreaker: false },
    );

describe('OpenRouterAddressAi', () => {
    it('is off without a key, and then sends nothing', async () => {
        const ai = driver({ apiKey: '' });
        expect(ai.enabled).toBe(false);
        expect(await ai.guess('Banasree, Block C, Dhaka')).toBeNull();
        expect(new OpenRouterAddressAi().enabled).toBe(false);
        expect(seen).toEqual([]);
        await ai.close();
    });

    it('sends only the address text, with the key as a Bearer header and the default model', async () => {
        const ai = driver();
        expect(await ai.guess('  Banasree, Block C, Dhaka  ')).toEqual({
            district: 'Dhaka',
            thana: 'Rampura',
        });
        expect(seen).toHaveLength(1);
        const [call] = seen;
        expect(call!.path).toBe('/api/v1/chat/completions');
        expect(call!.authorization).toBe('Bearer sk-or-test-key');
        expect(call!.body.model).toBe('anthropic/claude-haiku-5.5');
        expect(call!.body.response_format).toEqual({ type: 'json_object' });
        expect(call!.body.messages.map(message => message.role)).toEqual(['system', 'user']);
        expect(call!.body.messages[1]!.content).toBe('Banasree, Block C, Dhaka');
        // The instructions name the 64 districts, nothing about the customer.
        expect(call!.body.messages[0]!.content).toContain('Chattogram');
        // Nothing to ask about an empty address.
        expect(await ai.guess('   ')).toBeNull();
        expect(seen).toHaveLength(1);
        await ai.close();
    });

    it('uses the model chosen in the settings (the user’s alternative)', async () => {
        const ai = driver({ model: 'openai/gpt-6-luna' });
        await ai.guess('Mirpur 10, Dhaka');
        expect(seen[0]!.body.model).toBe('openai/gpt-6-luna');
        await ai.close();
    });

    it('reads an answer in a code fence; an answer without a district is no answer', async () => {
        const ai = driver();
        answer = { status: 200, body: completion('```json\n{"district":"Gazipur","thana":""}\n```') };
        expect(await ai.guess('Tongi')).toEqual({ district: 'Gazipur', thana: '' });
        answer = { status: 200, body: completion('{"thana": "Mirpur"}') };
        expect(await ai.guess('Mirpur')).toBeNull();
        answer = { status: 200, body: { choices: [] } };
        expect(await ai.guess('Mirpur')).toBeNull();
        await ai.close();
    });

    it('throws when the provider fails, so the caller shows the rules’ suggestion only', async () => {
        const ai = driver({ timeoutMs: 300 });
        answer = { status: 500, body: { error: 'down' } };
        await expect(ai.guess('Mirpur')).rejects.toBeInstanceOf(AddressAiError);
        answer = { status: 200, body: 'not json' };
        await expect(ai.guess('Mirpur')).rejects.toBeInstanceOf(AddressAiError);
        answer = { status: 200, body: completion('{"district":"Dhaka"}'), delayMs: 1000 };
        await expect(ai.guess('Mirpur')).rejects.toMatchObject({
            kind: 'timeout',
        } satisfies Partial<HttpError>);
        await ai.close();
    });
});

describe('readGuess', () => {
    it('keeps only the two names, trimmed and short', () => {
        expect(readGuess('{"district": " Dhaka ", "thana": " Mirpur ", "extra": 1}')).toEqual({
            district: 'Dhaka',
            thana: 'Mirpur',
        });
        expect(readGuess(`{"district": "${'x'.repeat(200)}"}`)?.district).toHaveLength(80);
        expect(readGuess('{"district": 7}')).toBeNull();
        expect(readGuess('{not json}')).toBeNull();
        expect(readGuess('no json at all')).toBeNull();
        expect(readGuess('null')).toBeNull();
    });
});

describe('checking the AI’s guess against bd-geo', () => {
    it('keeps a known district and thana, at most medium confidence, with the rules’ tidy street', () => {
        expect(
            checkedGuess({ district: 'Dhaka', thana: 'Rampura' }, null, 'Banasree, Block C, Dhaka'),
        ).toEqual({
            districtId: 'BD3026',
            thanaId: 'BD3026M34',
            street: 'Banasree, Block C, Dhaka',
            confidence: 'medium',
            reasons: ['aiSuggestion'],
            source: 'ai',
        });
    });

    it('drops a made-up thana, and the whole answer for a made-up district', () => {
        expect(checkedGuess({ district: 'Dhaka', thana: 'Gotham Heights' }, null, 'Banasree')).toMatchObject({
            districtId: 'BD3026',
            thanaId: null,
            confidence: 'low',
            reasons: ['aiSuggestion', 'noThana'],
        });
        // A real thana of another district is made up for this one.
        expect(checkedGuess({ district: 'Dhaka', thana: 'Bhaluka' }, null, 'x')?.thanaId).toBeNull();
        expect(checkedGuess({ district: 'Atlantis', thana: 'Mirpur' }, null, 'x')).toBeNull();
    });

    it('drops an answer that moves the order out of the district it already has', () => {
        expect(checkedGuess({ district: 'Gazipur', thana: 'Gazipur Sadar' }, 'BD3026', 'Tongi')).toBeNull();
        expect(checkedGuess({ district: 'Dhaka', thana: 'Savar' }, 'BD3026', 'Ashulia')?.thanaId).toBe(
            'BD30260072',
        );
    });
});
