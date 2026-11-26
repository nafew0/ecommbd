import {
    decryptSecret,
    defaultMarketingSettings,
    encryptSecret,
    GA4_API_SECRET_PATTERN,
    type Keyring,
    type MarketingPlatform,
    type MarketingSettings,
    marketingTarget,
    parseKeyring,
    parseMarketingSettings,
    type SettingsFieldError,
} from '@ecommbd/shared';
import { Inject, Injectable } from '@nestjs/common';
import {
    EventBus,
    Logger,
    RequestContext,
    RequestContextCacheService,
    SettingsStoreService,
} from '@vendure/core';
import { randomBytes } from 'node:crypto';
import { mergeDefaults } from '../bd-core';
import { StorefrontChangedEvent } from '../cache-purge';
import {
    FEED_TOKEN_KEY,
    loggerCtx,
    MARKETING_OPTIONS,
    MARKETING_SECRETS_KEY,
    MARKETING_SETTINGS_KEY,
    MARKETING_STATUS_KEY,
} from './constants';
import type { BdMarketingPluginOptions } from './types';

/**
 * A platform whose events are held: it refused the token (`token`) or the Pixel (`pixel`: a wrong
 * code, or a token without permission for it). Nothing is sent to it until a new token is saved or
 * "Send test event" works again; its events wait.
 */
export interface MarketingHold {
    platform: MarketingPlatform;
    /** The Pixel code or measurement ID that was refused. */
    target: string;
    kind: 'token' | 'pixel';
    /** The platform's own message (English), shown inside our bilingual warning. */
    message: string;
    at: string;
}

/** A platform's secret, encrypted, with the ID it was saved for. */
interface StoredSecret {
    target: string;
    value: string;
}

type StoredSecrets = Partial<Record<MarketingPlatform, StoredSecret>>;

/**
 * Settings of TikTok, GA4, GTM and the product feeds; TikTok's access token and GA4's API secret,
 * encrypted with SECRETS_KEYRING and never sent back; the held platforms; and the feed token.
 * A secret belongs to the ID it was saved for: after the Pixel code or measurement ID changes, the
 * old secret is no longer used and a new one is asked for.
 */
@Injectable()
export class MarketingSettingsService {
    private readonly keyring: Keyring | null;

    constructor(
        @Inject(MARKETING_OPTIONS) options: BdMarketingPluginOptions,
        private settingsStore: SettingsStoreService,
        private requestCache: RequestContextCacheService,
        private events: EventBus,
    ) {
        this.keyring = options.keyring ? parseKeyring(options.keyring) : null;
    }

    get keyringConfigured(): boolean {
        return !!this.keyring;
    }

    get(ctx: RequestContext): Promise<MarketingSettings> {
        return this.requestCache.get(ctx, MARKETING_SETTINGS_KEY, async () => {
            const stored = await this.settingsStore.get<MarketingSettings>(ctx, MARKETING_SETTINGS_KEY);
            return mergeDefaults(defaultMarketingSettings(), stored ?? undefined);
        });
    }

    async update(
        ctx: RequestContext,
        input: unknown,
    ): Promise<{ value: MarketingSettings | null; errors: SettingsFieldError[] }> {
        const parsed = parseMarketingSettings(input);
        if (!parsed.ok) return { value: null, errors: parsed.errors };
        const saved = await this.settingsStore.set(ctx, MARKETING_SETTINGS_KEY, parsed.settings);
        if (!saved.result) throw new Error(`Could not save the marketing settings: ${saved.error}`);
        this.requestCache.set(ctx, MARKETING_SETTINGS_KEY, Promise.resolve(parsed.settings));
        // The storefront's pages carry the browser scripts' IDs: refresh them.
        await this.events.publish(new StorefrontChangedEvent(ctx, ['settings']));
        return { value: parsed.settings, errors: [] };
    }

    private async secrets(ctx: RequestContext): Promise<StoredSecrets> {
        return (await this.settingsStore.get<StoredSecrets>(ctx, MARKETING_SECRETS_KEY)) ?? {};
    }

    /** Whether a secret is saved for this platform's current ID (without decrypting it). */
    async secretSaved(ctx: RequestContext, platform: MarketingPlatform, target: string): Promise<boolean> {
        return !!target && !!this.keyring && (await this.secrets(ctx))[platform]?.target === target;
    }

    /** The platform's secret for this ID, or null: none saved, saved for another ID, or unreadable. */
    async secret(ctx: RequestContext, platform: MarketingPlatform, target: string): Promise<string | null> {
        const stored = (await this.secrets(ctx))[platform];
        if (!stored || !this.keyring || !target || stored.target !== target) return null;
        try {
            return decryptSecret(stored.value, this.keyring, `bdMarketing:${platform}:${target}`);
        } catch (error) {
            Logger.error(`Could not decrypt the ${platform} secret: ${String(error)}`, loggerCtx);
            return null;
        }
    }

    /**
     * Saves TikTok's access token or GA4's API secret for the ID in the settings now (save the ID
     * first). A new secret releases the platform's held events.
     */
    async saveSecret(
        ctx: RequestContext,
        platform: MarketingPlatform,
        secret: string,
    ): Promise<SettingsFieldError[]> {
        if (!this.keyring) return [{ path: 'keyring', code: 'required' }];
        const target = marketingTarget(await this.get(ctx), platform);
        if (!target) return [{ path: 'target', code: 'required' }];
        const trimmed = secret.trim();
        const valid =
            platform === 'ga4'
                ? GA4_API_SECRET_PATTERN.test(trimmed)
                : !!trimmed && trimmed.length <= 1000 && !/\s/.test(trimmed);
        if (!valid) return [{ path: 'secret', code: 'invalid' }];
        const secrets: StoredSecrets = {
            ...(await this.secrets(ctx)),
            [platform]: {
                target,
                value: encryptSecret(trimmed, this.keyring, `bdMarketing:${platform}:${target}`),
            },
        };
        const saved = await this.settingsStore.set(ctx, MARKETING_SECRETS_KEY, secrets);
        if (!saved.result) throw new Error(`Could not save the ${platform} secret: ${saved.error}`);
        await this.release(ctx, platform);
        return [];
    }

    async holds(ctx: RequestContext): Promise<MarketingHold[]> {
        const stored = await this.settingsStore.get<{ holds?: MarketingHold[] }>(ctx, MARKETING_STATUS_KEY);
        return stored?.holds ?? [];
    }

    /** Holds a platform's events (replacing an earlier hold of the same platform). */
    async hold(ctx: RequestContext, hold: MarketingHold): Promise<void> {
        const holds = await this.holds(ctx);
        await this.settingsStore.set(ctx, MARKETING_STATUS_KEY, {
            holds: [...holds.filter(item => item.platform !== hold.platform), hold],
        });
    }

    /** Ends a platform's hold. Returns false when it wasn't held. */
    async release(ctx: RequestContext, platform: MarketingPlatform): Promise<boolean> {
        const holds = await this.holds(ctx);
        const rest = holds.filter(item => item.platform !== platform);
        if (rest.length === holds.length) return false;
        await this.settingsStore.set(ctx, MARKETING_STATUS_KEY, { holds: rest });
        return true;
    }

    /** The feed token, or null when none has been made yet. */
    async feedToken(ctx: RequestContext): Promise<string | null> {
        const stored = await this.settingsStore.get<{ token?: string }>(ctx, FEED_TOKEN_KEY);
        return stored?.token ?? null;
    }

    /** A new feed token: the old feed addresses stop working at once. */
    async newFeedToken(ctx: RequestContext): Promise<string> {
        // 192 random bits, in letters and digits safe in a URL.
        const token = randomBytes(24).toString('base64url');
        const saved = await this.settingsStore.set(ctx, FEED_TOKEN_KEY, {
            token,
            createdAt: new Date().toISOString(),
        });
        if (!saved.result) throw new Error(`Could not save the feed token: ${saved.error}`);
        return token;
    }
}
