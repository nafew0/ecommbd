import { print } from '@0no-co/graphql.web';
import { DEVICE_HEADER } from '@ecommbd/shared/device-id';
import { initGraphQLTada, type ResultOf, type TadaDocumentNode, type VariablesOf } from 'gql.tada';
import { env } from '../env';
import type { introspection } from '../gql/graphql-env.d.ts';
import type { Lang } from './i18n';
import type { ShopSession } from './session';

/** Shop API documents, typed from the schema in `src/gql` (`npm run gql:schema` refreshes it). */
export const graphql = initGraphQLTada<{
    introspection: introspection;
    scalars: { DateTime: string; Money: number; JSON: unknown; ID: string };
}>();

export type { ResultOf, VariablesOf };

/** The core can't be reached (down, restarting, too slow): pages answer 503. */
export class CoreUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CoreUnavailableError';
    }
}

/** Too many searches from this shopper's address: pages answer 429. */
export class RateLimitedError extends Error {
    constructor(readonly retryAfterSeconds = 60) {
        super('Rate limited');
        this.name = 'RateLimitedError';
    }
}

/**
 * The core answered with a GraphQL error: usually a bug on our side, pages answer 500. `code` is
 * the error's own code (Vendure's `FORBIDDEN`…), for the few answers a page expects and handles.
 */
export class CoreQueryError extends Error {
    constructor(
        message: string,
        readonly code?: string,
    ) {
        super(message);
        this.name = 'CoreQueryError';
    }
}

export interface ShopQueryOptions {
    /** The shopper's IP, passed on for the core's per-address rate limits (search, checkout, tracking). */
    clientIp?: string;
    /** The shopper's session (cart and checkout): its cookies go to the core, the core's come back. */
    session?: ShopSession;
    /** The browser's device ID (phase 28), for the core's order limit per device. Never logged. */
    device?: string;
}

/**
 * Runs a Shop API query against the local core. Node's fetch keeps connections alive; every call
 * has a timeout. No URL here comes from a request, so there is nothing to forge (no SSRF).
 */
export async function shopQuery<Result, Variables extends Record<string, unknown>>(
    document: TadaDocumentNode<Result, Variables>,
    variables: Variables,
    lang: Lang,
    options: ShopQueryOptions = {},
): Promise<Result> {
    const { CORE_URL, CORE_TIMEOUT_MS } = env();
    const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
    };
    // The core trusts one proxy hop (`trustProxy: 1`): this storefront is that hop.
    if (options.clientIp) headers['x-forwarded-for'] = options.clientIp;
    if (options.device) headers[DEVICE_HEADER] = options.device;
    const cookie = options.session?.cookieHeader;
    if (cookie) headers.cookie = cookie;
    let response: Response;
    try {
        response = await fetch(`${CORE_URL}/shop-api?languageCode=${lang}`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ query: print(document), variables }),
            signal: AbortSignal.timeout(CORE_TIMEOUT_MS),
        });
    } catch (error) {
        throw new CoreUnavailableError(`The core did not answer: ${(error as Error).name}`);
    }
    if (response.status >= 500) {
        throw new CoreUnavailableError(`The core answered HTTP ${response.status}`);
    }
    options.session?.absorb(response.headers.getSetCookie());
    const json = (await response.json().catch(() => null)) as {
        data?: Result;
        errors?: Array<{ message: string; extensions?: { code?: string; seconds?: number } }>;
    } | null;
    if (json?.errors?.[0]?.extensions?.code === 'RATE_LIMITED') throw new RateLimitedError();
    if (!json || json.errors?.length || !json.data) {
        throw new CoreQueryError(
            json?.errors?.[0]?.message ?? `HTTP ${response.status}`,
            json?.errors?.[0]?.extensions?.code,
        );
    }
    return json.data;
}

/**
 * The shopper's address: `X-Real-IP` as Nginx sets it (it can't be forged through Nginx), else
 * the connection's. Only used for rate limits, never logged.
 */
export function clientIpOf(request: Request, clientAddress: () => string): string | undefined {
    const real = request.headers.get('x-real-ip')?.trim();
    if (real && /^[0-9a-f.:]{3,45}$/i.test(real)) return real;
    try {
        return clientAddress();
    } catch {
        return undefined;
    }
}
