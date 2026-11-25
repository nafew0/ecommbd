import {
    defaultStoreStatus,
    parseStoreStatus,
    type SettingsFieldError,
    type StoreStatus,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { EventBus, RequestContext, SettingsStoreService } from '@vendure/core';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mergeDefaults } from '../bd-core';
import { StorefrontChangedEvent } from '../cache-purge/events';
import { PREVIEW_TOKEN_MAX, PREVIEW_TOKEN_MIN, STORE_PREVIEW_KEY, STORE_STATUS_KEY } from './constants';

export type UpdateStoreStatusResult =
    { settings: StoreStatus; errors: [] } | { settings: null; errors: SettingsFieldError[] };

/**
 * Maintenance mode and "hide from search engines" (roadmap phase 27), kept in Vendure's settings
 * store. A save is recorded in the activity log like every settings save (phase 24, field names
 * only) and removes every stored page at once (a hard purge): opening, closing or hiding the store
 * changes every page, and no shopper or crawler should get an old copy meanwhile.
 *
 * The staff preview link carries a random token. The storefront asks whether a token is the
 * current one (`isPreviewToken`); the answer compares hashes in constant time.
 */
@Injectable()
export class StoreStatusService {
    constructor(
        private settingsStore: SettingsStoreService,
        private events: EventBus,
    ) {}

    async get(ctx: RequestContext): Promise<StoreStatus> {
        const stored = await this.settingsStore.get<StoreStatus>(ctx, STORE_STATUS_KEY);
        return mergeDefaults(defaultStoreStatus(), stored ?? undefined);
    }

    async update(ctx: RequestContext, input: unknown): Promise<UpdateStoreStatusResult> {
        const parsed = parseStoreStatus(input);
        if (!parsed.ok) return { settings: null, errors: parsed.errors };
        const current = await this.get(ctx);
        if (JSON.stringify(current) === JSON.stringify(parsed.settings)) {
            return { settings: current, errors: [] };
        }
        const saved = await this.settingsStore.set(ctx, STORE_STATUS_KEY, parsed.settings);
        if (!saved.result) throw new Error(`Could not save the store status: ${saved.error}`);
        await this.events.publish(new StorefrontChangedEvent(ctx, ['store'], false, true));
        return { settings: parsed.settings, errors: [] };
    }

    /** The current preview token, or null before one is made (the store-defaults step makes it). */
    async previewToken(ctx: RequestContext): Promise<string | null> {
        const stored = await this.settingsStore.get<{ token?: unknown }>(ctx, STORE_PREVIEW_KEY);
        return typeof stored?.token === 'string' && stored.token.length >= PREVIEW_TOKEN_MIN
            ? stored.token
            : null;
    }

    /** A new token: links shared before stop working at once (their browsers see the closed page). */
    async newPreviewToken(ctx: RequestContext): Promise<string> {
        const token = randomBytes(32).toString('base64url');
        const saved = await this.settingsStore.set(ctx, STORE_PREVIEW_KEY, { token });
        if (!saved.result) throw new Error(`Could not save the preview link: ${saved.error}`);
        return token;
    }

    /** Whether `token` is the store's current preview token. SHA-256 of both, compared in constant time. */
    async isPreviewToken(ctx: RequestContext, token: string): Promise<boolean> {
        if (token.length < PREVIEW_TOKEN_MIN || token.length > PREVIEW_TOKEN_MAX) return false;
        const current = await this.previewToken(ctx);
        if (!current) return false;
        const digest = (value: string) => createHash('sha256').update(value).digest();
        return timingSafeEqual(digest(token), digest(current));
    }
}
