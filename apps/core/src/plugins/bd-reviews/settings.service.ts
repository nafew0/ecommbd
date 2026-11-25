import {
    defaultReviewSettings,
    type ParseReviewSettingsResult,
    parseReviewSettings,
    type ReviewSettings,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { RequestContext, RequestContextCacheService, SettingsStoreService } from '@vendure/core';
import { mergeDefaults } from '../bd-core';
import { REVIEW_SETTINGS_KEY } from './constants';

/** "Publish verified reviews automatically" and the store's own blocked words. */
@Injectable()
export class ReviewSettingsService {
    constructor(
        private settingsStore: SettingsStoreService,
        private requestCache: RequestContextCacheService,
    ) {}

    get(ctx: RequestContext): Promise<ReviewSettings> {
        return this.requestCache.get(ctx, REVIEW_SETTINGS_KEY, async () => {
            const stored = await this.settingsStore.get<ReviewSettings>(ctx, REVIEW_SETTINGS_KEY);
            return mergeDefaults(defaultReviewSettings(), stored ?? undefined);
        });
    }

    async update(ctx: RequestContext, input: unknown): Promise<ParseReviewSettingsResult> {
        const parsed = parseReviewSettings(input);
        if (!parsed.ok) return parsed;
        const saved = await this.settingsStore.set(ctx, REVIEW_SETTINGS_KEY, parsed.settings);
        if (!saved.result) throw new Error(`Could not save review settings: ${saved.error}`);
        this.requestCache.set(ctx, REVIEW_SETTINGS_KEY, Promise.resolve(parsed.settings));
        return parsed;
    }
}
