import { DEVICE_HEADER, isDeviceId } from '@ecommbd/shared';
import type { RequestContext } from '@vendure/core';
import { createHmac } from 'node:crypto';

/**
 * The order limit per device (roadmap phase 28). The storefront sends the browser's first-party
 * device ID in a header; the core keeps only a keyed hash of it on the order, so the ID itself never
 * reaches the database or a log.
 */

/** The device ID sent with this request, when it has the right shape; otherwise null. */
export function deviceIdOf(ctx: RequestContext): string | null {
    const value = ctx.req?.headers[DEVICE_HEADER];
    return isDeviceId(value) ? value : null;
}

/** HMAC-SHA256 under the server's secret (COOKIE_SECRET), with a label of its own; 64 hex characters. */
export function deviceHashOf(secret: string, id: string): string {
    return createHmac('sha256', secret).update(`order-device:${id}`).digest('hex');
}
