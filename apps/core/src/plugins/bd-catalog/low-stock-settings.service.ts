import {
    defaultLowStockSettings,
    LOW_STOCK_SETTINGS_KEY,
    type LowStockSettings,
    parseLowStockSettings,
    type SettingsFieldError,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { RequestContext, RequestContextCacheService, SettingsStoreService } from '@vendure/core';
import { mergeDefaults } from '../bd-core';

export type UpdateLowStockSettingsResult =
    { settings: LowStockSettings; errors: [] } | { settings: null; errors: SettingsFieldError[] };

/**
 * The store's stock alert quantity and where the daily digest goes (phase 26), in Vendure's
 * settings store. Read once per request.
 */
@Injectable()
export class LowStockSettingsService {
    constructor(
        private settingsStore: SettingsStoreService,
        private requestCache: RequestContextCacheService,
    ) {}

    get(ctx: RequestContext): Promise<LowStockSettings> {
        return this.requestCache.get(ctx, LOW_STOCK_SETTINGS_KEY, async () => {
            const stored = await this.settingsStore.get<LowStockSettings>(ctx, LOW_STOCK_SETTINGS_KEY);
            return mergeDefaults(defaultLowStockSettings(), stored ?? undefined);
        });
    }

    async update(ctx: RequestContext, input: unknown): Promise<UpdateLowStockSettingsResult> {
        const parsed = parseLowStockSettings(input);
        if (!parsed.ok) return { settings: null, errors: parsed.errors };
        const saved = await this.settingsStore.set(ctx, LOW_STOCK_SETTINGS_KEY, parsed.settings);
        if (!saved.result) throw new Error(`Could not save the stock alert settings: ${saved.error}`);
        this.requestCache.set(ctx, LOW_STOCK_SETTINGS_KEY, Promise.resolve(parsed.settings));
        return { settings: parsed.settings, errors: [] };
    }
}
