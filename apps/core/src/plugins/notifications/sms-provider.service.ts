import { decryptSecret, encryptSecret, type Keyring, parseKeyring } from '@ecommbd/shared';
import { Inject, Injectable } from '@nestjs/common';
import { Logger, RequestContext, SettingsStoreService } from '@vendure/core';
import {
    BALANCE_CACHE_MS,
    loggerCtx,
    NOTIFICATIONS_PLUGIN_OPTIONS,
    SMS_SECRETS_KEY,
    SMS_STATUS_KEY,
} from './constants';
import type { SmsAccount } from './sms-driver';
import { SmsSettingsService } from './sms-settings.service';
import type { NotificationsPluginOptions } from './types';

interface SmsProviderStatus {
    /** When an SMS last went out without the sender ID because the provider refused it; null: fine. */
    unmaskedAt: string | null;
}

interface CachedBalance {
    at: number;
    /** Poisha, or null when the provider could not be asked. */
    balance: number | null;
}

/**
 * The store's account with the SMS provider (roadmap phase 23): its API key, encrypted with
 * SECRETS_KEYRING and never returned by any API; the balance, asked for at most every few minutes;
 * and whether the provider refused the sender ID.
 */
@Injectable()
export class SmsProviderService {
    private readonly keyring: Keyring | null;
    private cached: CachedBalance | null = null;

    constructor(
        @Inject(NOTIFICATIONS_PLUGIN_OPTIONS) private options: NotificationsPluginOptions,
        private settingsStore: SettingsStoreService,
        private settings: SmsSettingsService,
    ) {
        this.keyring = options.keyring ? parseKeyring(options.keyring) : null;
    }

    private get context() {
        return `sms:${this.options.driver.code}`;
    }

    private async secrets(ctx: RequestContext): Promise<Record<string, string>> {
        return (await this.settingsStore.get<Record<string, string>>(ctx, SMS_SECRETS_KEY)) ?? {};
    }

    /** The key for the driver. Only ever handed to the driver, never to a resolver. */
    async account(ctx: RequestContext): Promise<SmsAccount> {
        const stored = (await this.secrets(ctx))[this.options.driver.code];
        if (!stored || !this.keyring) return { apiKey: null };
        try {
            return { apiKey: decryptSecret(stored, this.keyring, this.context) };
        } catch (error) {
            Logger.error(`Could not decrypt the SMS provider key: ${String(error)}`, loggerCtx);
            return { apiKey: null };
        }
    }

    /** Saves the provider's API key (an empty one removes it). Returns what's wrong, or null. */
    async saveKey(ctx: RequestContext, input: string): Promise<'keyring' | 'invalid' | 'notNeeded' | null> {
        const driver = this.options.driver;
        if (!driver.needsKey) return 'notNeeded';
        if (!this.keyring) return 'keyring';
        const apiKey = String(input ?? '').trim();
        if (apiKey.length > 200 || /\s/.test(apiKey)) return 'invalid';
        const secrets = await this.secrets(ctx);
        if (apiKey) secrets[driver.code] = encryptSecret(apiKey, this.keyring, this.context);
        else delete secrets[driver.code];
        const saved = await this.settingsStore.set(ctx, SMS_SECRETS_KEY, secrets);
        if (!saved.result) throw new Error(`Could not save the SMS provider key: ${saved.error}`);
        // Another account: its balance and its sender IDs.
        this.cached = null;
        await this.noteMasking(ctx, false);
        return null;
    }

    private async status(ctx: RequestContext): Promise<SmsProviderStatus> {
        const stored = await this.settingsStore.get<SmsProviderStatus>(ctx, SMS_STATUS_KEY);
        return { unmaskedAt: stored?.unmaskedAt ?? null };
    }

    /** After a send: remembers that the sender ID was refused, or forgets it once one is accepted. */
    async noteMasking(ctx: RequestContext, unmasked: boolean): Promise<void> {
        const { unmaskedAt } = await this.status(ctx);
        if (unmasked === !!unmaskedAt) return;
        await this.settingsStore.set(ctx, SMS_STATUS_KEY, {
            unmaskedAt: unmasked ? new Date().toISOString() : null,
        });
    }

    private async balance(account: SmsAccount): Promise<CachedBalance | null> {
        const driver = this.options.driver;
        if (!driver.getBalance || (driver.needsKey && !account.apiKey)) return null;
        if (this.cached && Date.now() - this.cached.at < BALANCE_CACHE_MS) return this.cached;
        let balance: number | null = null;
        try {
            balance = await driver.getBalance(account);
        } catch (error) {
            Logger.warn(`Could not read the SMS balance: ${String(error)}`, loggerCtx);
        }
        this.cached = { at: Date.now(), balance };
        return this.cached;
    }

    /** Tests, and after staff ask to check again. */
    forgetBalance() {
        this.cached = null;
    }

    /** What Settings → SMS and the bell show. The key itself is never part of it. */
    async overview(ctx: RequestContext) {
        const driver = this.options.driver;
        const account = await this.account(ctx);
        const [settings, status, cached] = await Promise.all([
            this.settings.get(ctx),
            this.status(ctx),
            this.balance(account),
        ]);
        const balance = cached?.balance ?? null;
        return {
            code: driver.code,
            needsKey: !!driver.needsKey,
            keySet: !!account.apiKey,
            canStoreKey: !!this.keyring,
            balance,
            balanceFailed: !!cached && cached.balance === null,
            checkedAt: cached ? new Date(cached.at) : null,
            lowBalance: settings.lowBalance,
            low: balance !== null && settings.lowBalance > 0 && balance < settings.lowBalance,
            unmaskedAt: settings.senderId && status.unmaskedAt ? new Date(status.unmaskedAt) : null,
            emailConfigured: !!this.options.email,
        };
    }
}
