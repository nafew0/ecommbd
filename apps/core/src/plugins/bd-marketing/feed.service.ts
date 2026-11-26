import {
    BRAND_FACET_CODE,
    buildFeedItem,
    encodeSlug,
    FEED_CLOSE_XML,
    FEED_KINDS,
    feedItemXml,
    type FeedKind,
    feedOpenXml,
    type FeedVariant,
} from '@ecommbd/shared';
import { Inject, Injectable } from '@nestjs/common';
import {
    type Asset,
    GlobalSettingsService,
    Logger,
    Product,
    ProductPriceApplicator,
    ProductVariant,
    type RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { In } from 'typeorm';
import { StoreSettingsService } from '../bd-core';
import { MetaService } from '../meta-capi';
import {
    FEED_BUILD_LEASE_MS,
    FEED_EXCLUDED_LISTED,
    FEED_PAGE_SIZE,
    loggerCtx,
    MARKETING_OPTIONS,
} from './constants';
import { BdMarketingFeed, type FeedExcludedProduct } from './entities';
import { MarketingSettingsService } from './marketing-settings.service';
import type { BdMarketingPluginOptions } from './types';

export const DEFAULT_FEEDS_DIR = path.join(__dirname, '../../../static/feeds');

/**
 * Pictures in the feeds are JPEG, made by the asset server from the uploaded picture: Meta's
 * catalog takes JPEG and PNG only (no WebP; checked 2026-11-26), Google takes JPEG too, and both
 * want at least 500 x 500. One address for both feeds.
 */
const FEED_IMAGE_QUERY = '?w=1200&h=1200&mode=resize&format=jpg';

export type FeedFile =
    | { found: true; handle: fs.promises.FileHandle; size: number; modified: Date; etag: string }
    | { found: false; reason: 'off' | 'forbidden' | 'notBuilt' };

export interface FeedBuildResult {
    /** built, or why not: off (feeds are off), busy (another build is running) or failed. */
    outcome: 'built' | 'off' | 'busy' | 'failed';
    items: number;
    excluded: number;
    ms: number;
}

/** One page of the catalogue, ready for the feeds. */
interface FeedPage {
    lastId: number;
    variants: Array<{ productId: string; productName: string; variant: FeedVariant }>;
}

/**
 * The product feeds for Meta's catalog and Google Merchant Center (roadmap phase 31).
 *
 * Built in one pass over the catalogue, a page of variants at a time (never the whole catalogue in
 * memory), into temporary files that replace the last good files only when the pass has finished
 * (an atomic rename). A platform fetching during a build, a failed build or a release always gets
 * the last good copy. Product, price, stock, picture and brand changes mark the feeds dirty; a task
 * rebuilds dirty feeds every 10 minutes and all feeds once a night.
 */
@Injectable()
export class FeedService {
    private readonly dir: string;
    private marking: Promise<void> | null = null;
    private markAgain = false;
    private rowsMade = false;
    /** The build this process is running, if any (so "rebuild now" and a first fetch don't start two). */
    private running: Promise<FeedBuildResult> | null = null;

    constructor(
        @Inject(MARKETING_OPTIONS) private options: BdMarketingPluginOptions,
        private connection: TransactionalConnection,
        private settings: MarketingSettingsService,
        private meta: MetaService,
        private storeSettings: StoreSettingsService,
        private globalSettings: GlobalSettingsService,
        private priceApplicator: ProductPriceApplicator,
    ) {
        this.dir = options.feedsDir || DEFAULT_FEEDS_DIR;
    }

    private file(kind: FeedKind): string {
        return path.join(this.dir, `${kind}.xml`);
    }

    private get publicUrl(): string {
        return (this.options.publicUrl ?? '').replace(/\/$/, '');
    }

    private async ensureRows(): Promise<void> {
        if (this.rowsMade) return;
        await this.connection.rawConnection.query(
            `INSERT INTO bd_marketing_feed (kind) VALUES ($1), ($2) ON CONFLICT (kind) DO NOTHING`,
            [...FEED_KINDS],
        );
        this.rowsMade = true;
    }

    // ── Dirty flag ───────────────────────────────────────────────────────────────────────────

    /**
     * The catalogue changed: the next 10-minute task rebuilds. Called for every product, stock and
     * picture event; a burst (an import, a bulk edit) is one write at a time, with one more after
     * the last, so the time written is never before the last change.
     */
    markDirty(): Promise<void> {
        if (this.marking) {
            this.markAgain = true;
            return this.marking;
        }
        this.marking = (async () => {
            try {
                do {
                    this.markAgain = false;
                    await this.ensureRows();
                    await this.connection.rawConnection.query(`UPDATE bd_marketing_feed SET "dirtyAt" = $1`, [
                        new Date(),
                    ]);
                } while (this.markAgain);
            } catch (error) {
                Logger.warn(`Could not mark the product feeds dirty: ${String(error)}`, loggerCtx);
            } finally {
                this.marking = null;
            }
        })();
        return this.marking;
    }

    // ── Building ─────────────────────────────────────────────────────────────────────────────

    /** The 10-minute task: rebuilds when the catalogue changed since the last build, or none exists. */
    async buildIfDirty(): Promise<FeedBuildResult | null> {
        const ctx = await this.meta.background();
        if (!(await this.settings.get(ctx)).feeds.enabled) return null;
        await this.ensureRows();
        const rows = await this.connection.getRepository(ctx, BdMarketingFeed).find();
        const due = rows.some(row => row.dirtyAt || !row.builtAt || !fs.existsSync(this.file(row.kind)));
        return due ? this.build() : null;
    }

    /**
     * Builds both feeds now (the nightly task, "Rebuild now", and a first fetch). One build at a
     * time: in this process by `running`, across the server and the worker by a lease in the table.
     */
    build(): Promise<FeedBuildResult> {
        this.running ??= this.runBuild().finally(() => (this.running = null));
        return this.running;
    }

    private async runBuild(): Promise<FeedBuildResult> {
        const started = new Date();
        const none = (outcome: FeedBuildResult['outcome']): FeedBuildResult => ({
            outcome,
            items: 0,
            excluded: 0,
            ms: Date.now() - started.getTime(),
        });
        const ctx = await this.meta.background();
        if (!(await this.settings.get(ctx)).feeds.enabled) return none('off');
        await this.ensureRows();
        const db = this.connection.rawConnection;
        // The lease: taken only when no live build holds it (each row checked as it is updated).
        const leased: Array<{ kind: string }> = (
            await db.query(
                `UPDATE bd_marketing_feed SET "buildingSince" = $1
                 WHERE "buildingSince" IS NULL OR "buildingSince" < $2 RETURNING kind`,
                [started, new Date(started.getTime() - FEED_BUILD_LEASE_MS)],
            )
        )[0];
        if (leased.length < FEED_KINDS.length) {
            if (leased.length)
                await db.query(
                    `UPDATE bd_marketing_feed SET "buildingSince" = NULL WHERE "buildingSince" = $1`,
                    [started],
                );
            return none('busy');
        }
        const temporary = (kind: FeedKind) => `${this.file(kind)}.${process.pid}.${started.getTime()}.tmp`;
        try {
            await fs.promises.mkdir(this.dir, { recursive: true });
            const counted = await this.write(ctx, temporary);
            const bytes = {} as Record<FeedKind, number>;
            for (const kind of FEED_KINDS) {
                bytes[kind] = (await fs.promises.stat(temporary(kind))).size;
                // Atomic on one filesystem: a reader has the old file or the new one, never half.
                await fs.promises.rename(temporary(kind), this.file(kind));
            }
            const ms = Date.now() - started.getTime();
            for (const kind of FEED_KINDS)
                await db.query(
                    `UPDATE bd_marketing_feed SET "builtAt" = $1, "itemCount" = $2, "excludedCount" = $3,
                        excluded = $4::jsonb, bytes = $5, "buildMs" = $6, error = NULL, "errorAt" = NULL,
                        "buildingSince" = NULL, "updatedAt" = $1
                     WHERE kind = $7`,
                    [
                        new Date(),
                        counted.items,
                        counted.excluded,
                        JSON.stringify(counted.listed),
                        bytes[kind],
                        ms,
                        kind,
                    ],
                );
            // Clean only if nothing changed while it was building; otherwise the next task rebuilds.
            await db.query(`UPDATE bd_marketing_feed SET "dirtyAt" = NULL WHERE "dirtyAt" <= $1`, [started]);
            Logger.info(
                `Product feeds built: ${counted.items} items, ${counted.excluded} left out, ${ms} ms`,
                loggerCtx,
            );
            return { outcome: 'built', items: counted.items, excluded: counted.excluded, ms };
        } catch (error) {
            // The last good files stay as they are; the feeds stay dirty, so the next task tries again.
            for (const kind of FEED_KINDS) await fs.promises.rm(temporary(kind), { force: true });
            const message = String(error instanceof Error ? error.message : error).slice(0, 500);
            await db.query(
                `UPDATE bd_marketing_feed SET error = $1, "errorAt" = $2, "buildingSince" = NULL,
                    "dirtyAt" = COALESCE("dirtyAt", $2)`,
                [message, new Date()],
            );
            Logger.error(`Could not build the product feeds: ${message}`, loggerCtx);
            return none('failed');
        }
    }

    /** One pass over the catalogue, writing both files a page at a time. */
    private async write(ctx: RequestContext, temporary: (kind: FeedKind) => string) {
        const store = await this.storeSettings.get(ctx);
        const language = ctx.channel.defaultLanguageCode as string;
        const names = store.profile.storeName as Record<string, string>;
        const storeName = names[language] || names.bn || names.en || 'Store';
        const streams = Object.fromEntries(
            FEED_KINDS.map(kind => [kind, fs.createWriteStream(temporary(kind), { encoding: 'utf8' })]),
        ) as Record<FeedKind, fs.WriteStream>;
        // A stream error (a full disk) would otherwise be an unhandled event; it is rethrown below.
        let failure: Error | null = null;
        for (const kind of FEED_KINDS) streams[kind].on('error', error => (failure ??= error));
        const put = async (kind: FeedKind, text: string) => {
            if (failure) throw failure;
            if (!streams[kind].write(text))
                await new Promise<void>(resolve => {
                    streams[kind].once('drain', resolve);
                    streams[kind].once('error', () => resolve());
                });
        };
        const listed = new Map<string, FeedExcludedProduct>();
        let items = 0;
        let excluded = 0;
        try {
            const open = feedOpenXml({
                title: storeName,
                link: `${this.publicUrl}/`,
                description: storeName,
            });
            for (const kind of FEED_KINDS) await put(kind, open);
            let lastId = 0;
            for (;;) {
                const page = await this.loadPage(ctx, lastId, storeName);
                if (!page) break;
                lastId = page.lastId;
                const chunks: Record<FeedKind, string[]> = { meta: [], google: [] };
                for (const row of page.variants) {
                    let reason: string | null = null;
                    for (const kind of FEED_KINDS) {
                        const built = buildFeedItem(kind, row.variant);
                        if (built.ok) chunks[kind].push(feedItemXml(kind, built.item));
                        else reason = built.reason;
                    }
                    if (!reason) {
                        items += 1;
                        continue;
                    }
                    excluded += 1;
                    if (listed.size < FEED_EXCLUDED_LISTED && !listed.has(row.productId))
                        listed.set(row.productId, {
                            productId: row.productId,
                            name: row.productName.slice(0, 200),
                            reason,
                        });
                }
                for (const kind of FEED_KINDS) await put(kind, chunks[kind].join(''));
            }
            for (const kind of FEED_KINDS) {
                await put(kind, FEED_CLOSE_XML);
                streams[kind].end();
                await finished(streams[kind]);
            }
            if (failure) throw failure;
        } catch (error) {
            for (const kind of FEED_KINDS) streams[kind].destroy();
            throw error;
        }
        return { items, excluded, listed: [...listed.values()] };
    }

    /**
     * The next page of variants shoppers can buy: enabled, not deleted, of an enabled product that
     * isn't deleted, in the store's channel; by ID, so a page is one index range. Null at the end.
     */
    private async loadPage(
        ctx: RequestContext,
        afterId: number,
        storeName: string,
    ): Promise<FeedPage | null> {
        const db = this.connection.rawConnection;
        const rows: Array<{ id: number; productId: number }> = await db.query(
            `SELECT pv.id, pv."productId"
             FROM product_variant pv
             JOIN product p ON p.id = pv."productId"
             JOIN product_variant_channels_channel pvc
               ON pvc."productVariantId" = pv.id AND pvc."channelId" = $1
             WHERE pv.id > $2 AND pv."deletedAt" IS NULL AND pv.enabled = true
               AND p."deletedAt" IS NULL AND p.enabled = true
             ORDER BY pv.id LIMIT $3`,
            [ctx.channelId, afterId, FEED_PAGE_SIZE],
        );
        if (!rows.length) return null;
        const productIds = [...new Set(rows.map(row => row.productId))];
        const [variants, products, counts, global] = await Promise.all([
            this.connection.getRepository(ctx, ProductVariant).find({
                where: { id: In(rows.map(row => row.id)) },
                relations: [
                    'taxCategory',
                    'productVariantPrices',
                    'stockLevels',
                    'featuredAsset',
                    'assets',
                    'assets.asset',
                ],
            }),
            this.connection.getRepository(ctx, Product).find({
                where: { id: In(productIds) },
                relations: ['featuredAsset', 'assets', 'assets.asset', 'facetValues', 'facetValues.facet'],
            }),
            db.query(
                `SELECT "productId", count(*)::int AS count FROM product_variant
                 WHERE "productId" = ANY($1::int[]) AND "deletedAt" IS NULL AND enabled = true
                 GROUP BY "productId"`,
                [productIds],
            ) as Promise<Array<{ productId: number; count: number }>>,
            this.globalSettings.getSettings(ctx),
        ]);
        const language = ctx.channel.defaultLanguageCode as string;
        const inLanguage = <T extends { languageCode: string }>(translations: T[] | undefined) =>
            translations?.find(item => item.languageCode === language) ?? translations?.[0];
        const productById = new Map(products.map(product => [Number(product.id), product]));
        const countById = new Map(counts.map(row => [Number(row.productId), row.count]));
        const page: FeedPage = { lastId: rows[rows.length - 1]!.id, variants: [] };
        for (const variant of variants.sort((a, b) => Number(a.id) - Number(b.id))) {
            const product = productById.get(Number(variant.productId));
            if (!product) continue;
            const productText = inLanguage(product.translations);
            const productName = productText?.name ?? '';
            const brandValue = product.facetValues?.find(value => value.facet?.code === BRAND_FACET_CODE);
            let price: number | null = null;
            try {
                price = (await this.priceApplicator.applyChannelPriceAndTax(variant, ctx)).priceWithTax;
            } catch {
                // No price in this channel: left out as "no price".
            }
            const track =
                variant.trackInventory === 'TRUE' ||
                (variant.trackInventory === 'INHERIT' && global.trackInventory);
            const saleable =
                (variant.stockLevels ?? []).reduce(
                    (sum, level) => sum + level.stockOnHand - level.stockAllocated,
                    0,
                ) -
                (variant.useGlobalOutOfStockThreshold
                    ? global.outOfStockThreshold
                    : variant.outOfStockThreshold);
            const oldPrice = (variant.customFields as { oldPrice?: number | null }).oldPrice ?? null;
            page.variants.push({
                // As stored: the admin's API encodes it (an `ID` field).
                productId: String(product.id),
                productName,
                variant: {
                    // The same ID as `content_ids` in every event (phase 20).
                    id: this.meta.publicId(variant.id),
                    // Never the same as a variant's ID (Meta's rule): product 12 is `p-12`.
                    groupId: `p-${this.meta.publicId(product.id)}`,
                    productName,
                    variantName: inLanguage(variant.translations)?.name ?? '',
                    variantCount: countById.get(Number(product.id)) ?? 1,
                    description: productText?.description ?? '',
                    link: `${this.publicUrl}/product/${encodeSlug((productText?.slug ?? '').toLowerCase())}/`,
                    images: this.images([
                        variant.featuredAsset,
                        ...this.ordered(variant.assets),
                        product.featuredAsset,
                        ...this.ordered(product.assets),
                    ]),
                    brand: inLanguage(brandValue?.translations)?.name || storeName,
                    inStock: !track || saleable > 0,
                    price,
                    oldPrice,
                },
            });
        }
        return page;
    }

    private ordered(assets: Array<{ position: number; asset: Asset }> | undefined): Asset[] {
        return [...(assets ?? [])].sort((a, b) => a.position - b.position).map(item => item.asset);
    }

    /** Absolute JPEG addresses of the pictures, each once, in order. */
    private images(assets: Array<Asset | null | undefined>): string[] {
        const prefix = (this.options.assetUrlPrefix || `${this.publicUrl}/assets/`).replace(/\/?$/, '/');
        const urls = assets
            .filter((asset): asset is Asset => !!asset?.preview && asset.type === 'IMAGE')
            .map(
                asset =>
                    `${prefix}${asset.preview.split('/').map(encodeURIComponent).join('/')}${FEED_IMAGE_QUERY}`,
            );
        return [...new Set(urls)];
    }

    // ── Serving and status ───────────────────────────────────────────────────────────────────

    /**
     * The file to serve, already open (the caller closes it). Off: not found. Private (the default): only with the right token, compared
     * in constant time; without it the answer is the same "not found" as a wrong address. Not built
     * yet: a build starts in the background and the caller says "come back in a minute".
     */
    async serve(kind: FeedKind, token: string | undefined): Promise<FeedFile> {
        const ctx = await this.meta.background();
        const settings = await this.settings.get(ctx);
        if (!settings.feeds.enabled) return { found: false, reason: 'off' };
        if (settings.feeds.access !== 'public') {
            const expected = await this.settings.feedToken(ctx);
            const digest = (value: string) => createHash('sha256').update(value).digest();
            if (!expected || !token || !timingSafeEqual(digest(token), digest(expected)))
                return { found: false, reason: 'forbidden' };
        }
        let handle: fs.promises.FileHandle;
        try {
            handle = await fs.promises.open(this.file(kind), 'r');
        } catch {
            void this.build().catch(() => undefined);
            return { found: false, reason: 'notBuilt' };
        }
        // Size and time come from the open file itself, so they match what is read from it even if
        // a rebuild replaces the file a moment later.
        const stat = await handle.stat();
        return {
            found: true,
            handle,
            size: stat.size,
            modified: stat.mtime,
            etag: `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
        };
    }

    /** For the admin: each feed's last build, what it left out, and whether one is due or running. */
    async status(ctx: RequestContext) {
        await this.ensureRows();
        const rows = await this.connection.getRepository(ctx, BdMarketingFeed).find();
        return FEED_KINDS.map(kind => {
            const row = rows.find(item => item.kind === kind);
            const stale =
                !!row?.buildingSince && row.buildingSince.getTime() < Date.now() - FEED_BUILD_LEASE_MS;
            return {
                kind,
                builtAt: row?.builtAt ?? null,
                itemCount: row?.itemCount ?? 0,
                excludedCount: row?.excludedCount ?? 0,
                excluded: row?.excluded ?? [],
                bytes: row?.bytes ?? 0,
                buildMs: row?.buildMs ?? 0,
                error: row?.error ?? null,
                errorAt: row?.errorAt ?? null,
                dirty: !!row?.dirtyAt,
                building: !!row?.buildingSince && !stale,
            };
        });
    }

    /** The feeds' addresses, with the token when they are private. Null without STOREFRONT_URL. */
    address(kind: FeedKind, access: string, token: string | null): string | null {
        if (!this.publicUrl) return null;
        const url = `${this.publicUrl}/feeds/${kind}.xml`;
        return access === 'public' ? url : token ? `${url}?token=${token}` : null;
    }
}
