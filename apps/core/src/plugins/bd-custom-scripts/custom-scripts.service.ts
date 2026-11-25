import {
    checkStoredCustomScript,
    createHttpClient,
    CUSTOM_SCRIPT_LIMITS,
    CUSTOM_SCRIPT_POSITIONS,
    type CustomScriptsSettings,
    customScriptsCost,
    defaultCustomScriptsSettings,
    parseCustomScriptHtml,
    parseScriptDomain,
    type StoredCustomScript,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    EventBus,
    ForbiddenError,
    Logger,
    RequestContext,
    RequestContextCacheService,
    SettingsStoreService,
} from '@vendure/core';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { StorefrontChangedEvent } from '../cache-purge';
import { CUSTOM_SCRIPTS_KEY, loggerCtx, MEASURE_MAX_BYTES, MEASURE_TIMEOUT_MS } from './constants';

export interface CustomScriptFieldError {
    path: string;
    code: string;
    /** The tag or attribute a refused paste is about. */
    detail?: string | null;
}

export type SaveCustomScriptsResult =
    { settings: CustomScriptsSettings; errors: [] } | { settings: null; errors: CustomScriptFieldError[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Custom head and footer scripts (roadmap phase 26).
 * - A paste is parsed by the strict parser in `@ecommbd/shared` and kept as structured entries
 *   (kind, attributes, inline text); raw HTML is never stored.
 * - Every entry is checked again each time it is read, so the storefront only ever gets what the
 *   parser would accept today.
 * - Safe mode empties what the storefront gets, at once: a save purges the storefront's cache.
 */
@Injectable()
export class CustomScriptsService {
    constructor(
        private settingsStore: SettingsStoreService,
        private requestCache: RequestContextCacheService,
        private events: EventBus,
    ) {}

    /** The settings as stored, minus anything that no longer passes the checks. */
    get(ctx: RequestContext): Promise<CustomScriptsSettings> {
        return this.requestCache.get(ctx, CUSTOM_SCRIPTS_KEY, async () => {
            const stored = await this.settingsStore.get<Partial<CustomScriptsSettings>>(
                ctx,
                CUSTOM_SCRIPTS_KEY,
            );
            const defaults = defaultCustomScriptsSettings();
            if (!isRecord(stored)) return defaults;
            return {
                safeMode: stored.safeMode === true,
                allowCheckout: stored.allowCheckout === true,
                domains: (Array.isArray(stored.domains) ? stored.domains : [])
                    .map(domain => (typeof domain === 'string' ? parseScriptDomain(domain) : null))
                    .filter((domain): domain is string => !!domain)
                    .slice(0, CUSTOM_SCRIPT_LIMITS.domains),
                entries: (Array.isArray(stored.entries) ? stored.entries : [])
                    .map(entry => checkStoredCustomScript(entry))
                    .filter((entry): entry is StoredCustomScript => !!entry)
                    .slice(0, CUSTOM_SCRIPT_LIMITS.entries),
            };
        });
    }

    /** What the storefront may use. Nothing at all in safe mode. */
    async forStorefront(ctx: RequestContext) {
        const settings = await this.get(ctx);
        const active = !settings.safeMode && settings.entries.length > 0;
        return {
            active,
            checkout: active && settings.allowCheckout,
            domains: active ? settings.domains : [],
            entries: active ? settings.entries : [],
        };
    }

    /**
     * Saves the switches, the domains, the entries to keep (by `uid`) and newly pasted code.
     * `mayAllowCheckout`: turning scripts on for the checkout is the owner's call.
     */
    async save(
        ctx: RequestContext,
        input: unknown,
        mayAllowCheckout: boolean,
    ): Promise<SaveCustomScriptsResult> {
        const current = await this.get(ctx);
        const errors: CustomScriptFieldError[] = [];
        const data = isRecord(input) ? input : {};
        const allowCheckout = data.allowCheckout === true;
        if (allowCheckout && !current.allowCheckout && !mayAllowCheckout) throw new ForbiddenError();

        const domains: string[] = [];
        const typed = Array.isArray(data.domains) ? data.domains : [];
        typed.forEach((value, index) => {
            const domain = typeof value === 'string' ? parseScriptDomain(value) : null;
            if (!domain) errors.push({ path: `domains.${index}`, code: 'invalid' });
            else if (!domains.includes(domain)) domains.push(domain);
        });
        if (typed.length > CUSTOM_SCRIPT_LIMITS.domains) errors.push({ path: 'domains', code: 'tooMany' });

        const keep = new Set(Array.isArray(data.keep) ? data.keep.map(String) : []);
        const entries: StoredCustomScript[] = current.entries.filter(entry => keep.has(entry.uid));
        const added = Array.isArray(data.add) ? data.add : [];
        added.forEach((item, index) => {
            const position = CUSTOM_SCRIPT_POSITIONS.find(value => isRecord(item) && value === item.position);
            const html = isRecord(item) && typeof item.html === 'string' ? item.html : '';
            if (!position) return void errors.push({ path: `add.${index}`, code: 'invalid' });
            const parsed = parseCustomScriptHtml(html);
            if (!parsed.ok) {
                return void errors.push({
                    path: `add.${index}`,
                    code: parsed.error.code,
                    detail: parsed.error.detail ?? null,
                });
            }
            for (const entry of parsed.entries) {
                entries.push({ ...entry, uid: randomBytes(6).toString('hex'), position });
            }
        });
        if (entries.length > CUSTOM_SCRIPT_LIMITS.entries) errors.push({ path: 'entries', code: 'tooMany' });
        const inline = entries.reduce(
            (sum, entry) => sum + (entry.kind === 'script' ? entry.body.length : 0),
            0,
        );
        if (inline > CUSTOM_SCRIPT_LIMITS.totalBody) errors.push({ path: 'entries', code: 'tooLong' });
        if (errors.length) return { settings: null, errors };

        const settings: CustomScriptsSettings = {
            safeMode: data.safeMode === true,
            allowCheckout,
            domains,
            entries,
        };
        const saved = await this.settingsStore.set(ctx, CUSTOM_SCRIPTS_KEY, settings);
        if (!saved.result) throw new Error(`Could not save the custom scripts: ${saved.error}`);
        this.requestCache.set(ctx, CUSTOM_SCRIPTS_KEY, Promise.resolve(settings));
        // Every page carries them (or stops carrying them): the whole store is refreshed.
        await this.events.publish(new StorefrontChangedEvent(ctx, ['settings']));
        return { settings, errors: [] };
    }

    /**
     * The estimated speed cost: what the entries are, and how big each outside script is. Sizes are
     * fetched through the SSRF-protected client with a short timeout; one that can't be fetched is
     * `null` ("unknown"), never a guess.
     */
    async cost(ctx: RequestContext) {
        const settings = await this.get(ctx);
        const cost = customScriptsCost(settings.entries, settings.domains);
        const client = createHttpClient({
            timeoutMs: MEASURE_TIMEOUT_MS,
            connectTimeoutMs: MEASURE_TIMEOUT_MS,
            maxRetries: 0,
            maxResponseBytes: MEASURE_MAX_BYTES,
            circuitBreaker: false,
        });
        try {
            const external = await Promise.all(
                cost.external.slice(0, CUSTOM_SCRIPT_LIMITS.entries).map(async url => {
                    try {
                        const response = await client.request(url, { method: 'GET' });
                        if (response.status !== 200) return { url, bytes: null, gzipBytes: null };
                        return {
                            url,
                            bytes: response.body.length,
                            gzipBytes: gzipSync(response.body).length,
                        };
                    } catch (error) {
                        Logger.debug(
                            `Could not measure a custom script: ${(error as Error).name}`,
                            loggerCtx,
                        );
                        return { url, bytes: null, gzipBytes: null };
                    }
                }),
            );
            return { ...cost, external };
        } finally {
            await client.close();
        }
    }
}
