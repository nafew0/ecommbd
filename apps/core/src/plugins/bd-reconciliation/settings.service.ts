import {
    defaultReconciliationSettings,
    type ParseReconciliationSettingsResult,
    parseReconciliationSettings,
    type ReconciliationSettings,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { RequestContext, RequestContextCacheService, SettingsStoreService } from '@vendure/core';
import { mergeDefaults } from '../bd-core';
import { RECONCILIATION_SETTINGS_KEY } from './constants';

/** After how many days a payout counts as missing, and the column titles of each courier's file. */
@Injectable()
export class ReconciliationSettingsService {
    constructor(
        private settingsStore: SettingsStoreService,
        private requestCache: RequestContextCacheService,
    ) {}

    get(ctx: RequestContext): Promise<ReconciliationSettings> {
        return this.requestCache.get(ctx, RECONCILIATION_SETTINGS_KEY, async () => {
            const stored = await this.settingsStore.get<ReconciliationSettings>(
                ctx,
                RECONCILIATION_SETTINGS_KEY,
            );
            return mergeDefaults(defaultReconciliationSettings(), stored ?? undefined);
        });
    }

    async update(ctx: RequestContext, input: unknown): Promise<ParseReconciliationSettingsResult> {
        const parsed = parseReconciliationSettings(input);
        if (!parsed.ok) return parsed;
        const saved = await this.settingsStore.set(ctx, RECONCILIATION_SETTINGS_KEY, parsed.settings);
        if (!saved.result) throw new Error(`Could not save reconciliation settings: ${saved.error}`);
        this.requestCache.set(ctx, RECONCILIATION_SETTINGS_KEY, Promise.resolve(parsed.settings));
        return parsed;
    }
}
