import type { Courier } from '@ecommbd/shared';
import { pathaoApi } from './pathao';
import { type CourierCall, type CustomerHistory, type FraudCheckDriver, jsonOf } from './types';

/**
 * The couriers' "customer success rate" lookups for the courier score card (phase 25): how many
 * parcels a phone took and how many came back, across all of the courier's merchants.
 *
 * None of the three publishes this in its merchant API documentation (checked 2026-11-25):
 * - **Steadfast:** `GET <api>/fraud_check/<phone>` with the store's API keys, answering
 *   `total_parcels`, `total_delivered`, `total_cancelled`. Used by Steadfast's own plugins and
 *   community packages; not in the public API page.
 * - **Pathao:** its merchant panel asks `POST …/user/success` with `{ phone }` and answers
 *   `data.customer.total_delivery` and `successful_delivery`. That's the panel's own endpoint, not
 *   the merchant ("aladdin") API we hold credentials for: here it is assumed under the same API
 *   and token.
 * - **RedX:** its panel asks `…/customer-success-return-rate?phoneNumber=8801…` and answers
 *   `data.totalParcels` and `data.deliveredParcels`. Also the panel's own endpoint: assumed under
 *   the merchant API and token.
 *
 * So each lookup is off until the merchant turns it on (Settings → Couriers), and the paths and
 * answers are assumptions built against our mock: check them, and each courier's terms, with real
 * credentials before a store relies on them. A failure is never an error for the caller.
 */

const count = (value: unknown): number | null => {
    const number = typeof value === 'string' && value.trim() ? Number(value) : value;
    return typeof number === 'number' && Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
};

/** The answer from a total and a delivered count; anything unreadable is an error. */
function history(total: number | null, delivered: number | null, cancelled?: number | null): CustomerHistory {
    if (total === null || delivered === null) return { status: 'error' };
    if (total === 0) return { status: 'notFound' };
    const done = Math.min(delivered, total);
    return {
        status: 'ok',
        total,
        delivered: done,
        cancelled: Math.min(cancelled ?? total - done, total - done),
    };
}

/** Wraps a lookup: 404 is "not found", 429 "rate limited", every other failure an error. */
function lookup(
    ask: (
        call: CourierCall,
        phone: string,
    ) => Promise<{ status: number; body: () => Record<string, unknown> }>,
    read: (body: Record<string, unknown>) => CustomerHistory,
): FraudCheckDriver {
    return async (call, phone) => {
        try {
            const response = await ask(call, phone);
            if (response.status === 404) return { status: 'notFound' };
            if (response.status === 429) return { status: 'rateLimited' };
            if (response.status < 200 || response.status >= 300) return { status: 'error' };
            return read(response.body());
        } catch {
            // A timeout, a dropped connection, calls paused after failures, an unreadable answer.
            return { status: 'error' };
        }
    };
}

const base = (call: CourierCall) => call.baseUrl.replace(/\/$/, '');

const steadfast = lookup(
    async (call, phone) => {
        const response = await call.http.request(`${base(call)}/fraud_check/${encodeURIComponent(phone)}`, {
            headers: {
                accept: 'application/json',
                'api-key': call.credentials.apiKey ?? '',
                'secret-key': call.credentials.secretKey ?? '',
            },
            idempotent: true,
        });
        return { status: response.status, body: () => jsonOf(response) };
    },
    body => history(count(body.total_parcels), count(body.total_delivered), count(body.total_cancelled)),
);

const pathao = lookup(
    async (call, phone) => {
        const response = await pathaoApi(call, 'user/success', {
            method: 'POST',
            body: { phone },
            idempotent: true,
        });
        return { status: response.status, body: () => response.body };
    },
    body => {
        const data = body.data as Record<string, unknown> | undefined;
        const customer = (data?.customer ?? data) as Record<string, unknown> | undefined;
        return history(count(customer?.total_delivery), count(customer?.successful_delivery));
    },
);

const redx = lookup(
    async (call, phone) => {
        const response = await call.http.request(
            `${base(call)}/customer-success-return-rate?phoneNumber=${encodeURIComponent(`88${phone}`)}`,
            {
                headers: {
                    accept: 'application/json',
                    'api-access-token': `Bearer ${call.credentials.accessToken ?? ''}`,
                },
                idempotent: true,
            },
        );
        return { status: response.status, body: () => jsonOf(response) };
    },
    body => {
        const data = (body.data ?? body) as Record<string, unknown>;
        return history(count(data.totalParcels), count(data.deliveredParcels));
    },
);

export const FRAUD_CHECK_DRIVERS: Record<Courier, FraudCheckDriver> = { steadfast, pathao, redx };
