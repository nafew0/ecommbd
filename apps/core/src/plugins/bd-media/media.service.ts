import { withoutAsset } from '@ecommbd/sections';
import { cleanAlt, cleanText, MEDIA_LIMITS } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { DeletionResult } from '@vendure/common/lib/generated-types';
import {
    Asset,
    AssetService,
    CollectionService,
    ConfigService,
    EventBus,
    FacetValueService,
    type ID,
    ProductService,
    ProductVariantService,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { BdActivityEvent } from '../bd-core';
import { assetUrl } from '../bd-catalog/asset-url';
import { BdReview } from '../bd-reviews/entities';
import { BdSalesPage } from '../bd-sales-pages/entities';
import { BdPageLayout, BdSavedSection } from '../bd-sections/entities';
import { ALT_COLUMNS } from './custom-fields';
import { LOGO_KINDS, type MediaUse, MediaUsageService } from './media-usage.service';

export interface MediaItem {
    id: number;
    name: string;
    preview: string;
    mimeType: string;
    width: number;
    height: number;
    fileSize: number;
    createdAt: Date;
    alt: { bn: string; en: string };
    status: string | null;
    usageCount: number;
}

export interface MediaListInput {
    search?: string | null;
    unused?: boolean | null;
    skip?: number | null;
    take?: number | null;
}

export type MediaDeleteError = 'IN_USE' | 'LOGO' | 'NOT_FOUND';

interface ItemRow {
    id: number;
    name: string | null;
    preview: string;
    mimeType: string;
    width: number;
    height: number;
    fileSize: number;
    createdAt: Date;
    altBn: string | null;
    altEn: string | null;
    status: string | null;
}

/**
 * What the library lists: pictures uploaded to this channel. Receipts and supplier bills (accounts,
 * purchases) are private papers, not shop pictures, so they are left out; so are Vendure's system
 * assets.
 */
const IN_LIBRARY = `
    a."type" = 'IMAGE' AND a."usage" = 'LIBRARY'
    AND EXISTS (SELECT 1 FROM "asset_channels_channel" ac WHERE ac."assetId" = a."id" AND ac."channelId" = $1)
    AND a."id" NOT IN (SELECT "receiptAssetId" FROM "bd_expense" WHERE "receiptAssetId" IS NOT NULL)
    AND a."id" NOT IN (SELECT "billAssetId" FROM "bd_purchase" WHERE "billAssetId" IS NOT NULL)`;

/** A library item's columns; `language` is the parameter holding the admin's language (for the file name). */
const itemColumns = (language: string) => `
    a."id", a."preview", a."mimeType", a."width", a."height", a."fileSize", a."createdAt",
    a."${ALT_COLUMNS.bn}" AS "altBn", a."${ALT_COLUMNS.en}" AS "altEn", i."status",
    (SELECT t."name" FROM "asset_translation" t WHERE t."baseId" = a."id"
        ORDER BY (t."languageCode" = ${language}) DESC, t."id" LIMIT 1) AS "name"`;

const FROM = `FROM "asset" a LEFT JOIN "bd_image" i ON i."id" = a."customFieldsBdimageid"`;

const escapeLike = (text: string) => text.replace(/[\\%_]/g, match => `\\${match}`);

/**
 * The media library (roadmap phase 29): every uploaded picture in one place, with its description
 * (alt text) and where it is used. Uploading stays Vendure's `createAssets`, so phase 09's checks,
 * cleaning and WebP sizes apply to every picture whichever screen it came from.
 */
@Injectable()
export class MediaService {
    constructor(
        private connection: TransactionalConnection,
        private config: ConfigService,
        private usage: MediaUsageService,
        private assets: AssetService,
        private products: ProductService,
        private variants: ProductVariantService,
        private collections: CollectionService,
        private facetValues: FacetValueService,
        private events: EventBus,
    ) {}

    /** Newest first; searched by file name and description (Bangla or English); "not used" on request. */
    async list(
        ctx: RequestContext,
        input: MediaListInput,
    ): Promise<{ items: MediaItem[]; totalItems: number }> {
        const take = Math.min(
            Math.max(Math.trunc(input.take ?? MEDIA_LIMITS.pageSize), 1),
            MEDIA_LIMITS.maxTake,
        );
        const skip = Math.max(Math.trunc(input.skip ?? 0), 0);
        const params: unknown[] = [ctx.channelId];
        const where = [IN_LIBRARY];
        const search = cleanText(input.search ?? '').slice(0, MEDIA_LIMITS.searchMax);
        if (search) {
            params.push(`%${escapeLike(search)}%`);
            const n = `$${params.length}`;
            where.push(`(EXISTS (SELECT 1 FROM "asset_translation" t WHERE t."baseId" = a."id" AND t."name" ILIKE ${n})
                OR a."${ALT_COLUMNS.bn}" ILIKE ${n} OR a."${ALT_COLUMNS.en}" ILIKE ${n})`);
        }
        if (input.unused) {
            params.push([...(await this.usage.counts(ctx)).keys()]);
            where.push(`a."id" <> ALL($${params.length}::int[])`);
        }
        const db = this.connection.getRepository(ctx, Asset);
        const filter = where.join(' AND ');
        const [{ total }] = (await db.query(
            `SELECT count(*)::int AS "total" FROM "asset" a WHERE ${filter}`,
            params,
        )) as [{ total: number }];
        const rows = (await db.query(
            `SELECT ${itemColumns(`$${params.length + 1}`)} ${FROM}
             WHERE ${filter} ORDER BY a."createdAt" DESC, a."id" DESC LIMIT ${take} OFFSET ${skip}`,
            [...params, ctx.languageCode],
        )) as ItemRow[];
        const counts = await this.usage.counts(
            ctx,
            rows.map(row => row.id),
        );
        return { items: rows.map(row => this.toItem(ctx, row, counts.get(row.id) ?? 0)), totalItems: total };
    }

    /** One picture with every place it is used. */
    async details(ctx: RequestContext, id: ID): Promise<{ item: MediaItem; uses: MediaUse[] } | null> {
        const row = await this.findRow(ctx, id);
        if (!row) return null;
        const uses = await this.usage.uses(ctx, [row.id]);
        return { item: this.toItem(ctx, row, uses.length), uses };
    }

    /** Saves a picture's description in both languages. */
    async updateAlt(
        ctx: RequestContext,
        id: ID,
        alt: { bn?: unknown; en?: unknown },
    ): Promise<MediaItem | null> {
        const row = await this.findRow(ctx, id);
        if (!row) return null;
        // Vendure's own update: it publishes AssetEvent, which refreshes the storefront and the search index.
        await this.assets.update(ctx, {
            id: row.id,
            customFields: { altBn: cleanAlt(alt.bn), altEn: cleanAlt(alt.en) },
        });
        return (await this.details(ctx, row.id))?.item ?? null;
    }

    /**
     * Deletes a picture. In use, it needs `confirm` (the answer lists the places), and it is then
     * removed from each of them first. A store logo, favicon or invoice logo is never deleted here:
     * the logo is changed in the settings first. Phase 09's clean-up removes the WebP sizes 7 days
     * after no asset uses them.
     */
    async delete(
        ctx: RequestContext,
        id: ID,
        confirm: boolean,
    ): Promise<{ deleted: boolean; error: MediaDeleteError | null; uses: MediaUse[] }> {
        const row = await this.findRow(ctx, id);
        if (!row) return { deleted: false, error: 'NOT_FOUND', uses: [] };
        const uses = await this.usage.uses(ctx, [row.id]);
        if (uses.some(use => LOGO_KINDS.includes(use.kind))) return { deleted: false, error: 'LOGO', uses };
        if (uses.length && !confirm) return { deleted: false, error: 'IN_USE', uses };
        await this.removeEverywhere(ctx, row.id, uses);
        const result = await this.assets.delete(ctx, [row.id], true);
        if (result.result !== DeletionResult.DELETED) return { deleted: false, error: 'NOT_FOUND', uses };
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'media.deleted',
                entityType: 'Asset',
                entityId: row.id,
                before: { name: row.name ?? '', places: uses.length },
            }),
        );
        return { deleted: true, error: null, uses };
    }

    private async findRow(ctx: RequestContext, id: ID): Promise<ItemRow | undefined> {
        const assetId = Number(id);
        if (!Number.isInteger(assetId) || assetId <= 0) return undefined;
        const [row] = (await this.connection
            .getRepository(ctx, Asset)
            .query(`SELECT ${itemColumns('$2')} ${FROM} WHERE ${IN_LIBRARY} AND a."id" = $3`, [
                ctx.channelId,
                ctx.languageCode,
                assetId,
            ])) as ItemRow[];
        return row;
    }

    private toItem(ctx: RequestContext, row: ItemRow, usageCount: number): MediaItem {
        return {
            id: row.id,
            name: row.name ?? '',
            preview: assetUrl(this.config, ctx, row.preview) ?? '',
            mimeType: row.mimeType,
            width: row.width,
            height: row.height,
            fileSize: row.fileSize,
            createdAt: row.createdAt,
            alt: { bn: row.altBn ?? '', en: row.altEn ?? '' },
            status: row.status,
            usageCount,
        };
    }

    /** Takes the picture off every place that shows it, through Vendure's services where it has them. */
    private async removeEverywhere(ctx: RequestContext, assetId: number, uses: MediaUse[]) {
        const refs = (kind: MediaUse['kind']) => [
            ...new Set(uses.filter(use => use.kind === kind && use.ref !== null).map(use => use.ref!)),
        ];
        const db = this.connection.getRepository(ctx, Asset);
        const ids = async (sql: string, ref: number) =>
            ((await db.query(sql, [ref])) as Array<{ assetId: number }>).map(row => Number(row.assetId));
        const featured = async (table: string, ref: number) =>
            Number(
                (
                    (await db.query(`SELECT "featuredAssetId" FROM "${table}" WHERE "id" = $1`, [
                        ref,
                    ])) as Array<{
                        featuredAssetId: number | null;
                    }>
                )[0]?.featuredAssetId ?? 0,
            );
        /**
         * The photos of a product, variation or category without the picture. When it was the main
         * photo, the next one takes its place; no photos left clears the main photo too (Vendure's rule).
         */
        const without = (list: number[], main: number) => {
            const rest = list.filter(other => other !== assetId);
            // Another main photo that isn't in the list is kept by putting it first.
            if (main && main !== assetId && !rest.includes(main)) rest.unshift(main);
            const assetIds = rest.map(String);
            return { assetIds, featuredAssetId: main === assetId ? assetIds[0] : undefined };
        };

        for (const productId of refs('product')) {
            const photos = await ids(
                `SELECT "assetId" FROM "product_asset" WHERE "productId" = $1 ORDER BY "position"`,
                productId,
            );
            const main = await featured('product', productId);
            const feedback = await ids(
                `SELECT "assetId" FROM "product_custom_fields_feedback_assets_asset" WHERE "productId" = $1`,
                productId,
            );
            const changed = photos.includes(assetId) || main === assetId;
            if (changed || feedback.includes(assetId)) {
                await this.products.update(ctx, {
                    id: productId,
                    ...(changed ? without(photos, main) : {}),
                    ...(feedback.includes(assetId)
                        ? {
                              customFields: {
                                  feedbackAssetsIds: feedback.filter(other => other !== assetId).map(String),
                              },
                          }
                        : {}),
                });
            }
            const variants = (await db.query(
                `SELECT v."id" FROM "product_variant" v WHERE v."productId" = $1 AND v."deletedAt" IS NULL
                   AND (v."featuredAssetId" = $2 OR EXISTS (SELECT 1 FROM "product_variant_asset" va
                        WHERE va."productVariantId" = v."id" AND va."assetId" = $2))`,
                [productId, assetId],
            )) as Array<{ id: number }>;
            for (const { id } of variants) {
                const list = await ids(
                    `SELECT "assetId" FROM "product_variant_asset" WHERE "productVariantId" = $1 ORDER BY "position"`,
                    id,
                );
                await this.variants.update(ctx, [
                    { id, ...without(list, await featured('product_variant', id)) },
                ]);
            }
        }
        for (const collectionId of refs('category')) {
            const list = await ids(
                `SELECT "assetId" FROM "collection_asset" WHERE "collectionId" = $1 ORDER BY "position"`,
                collectionId,
            );
            await this.collections.update(ctx, {
                id: collectionId,
                ...without(list, await featured('collection', collectionId)),
            });
        }
        for (const facetValueId of refs('brand')) {
            await this.facetValues.update(ctx, { id: facetValueId, customFields: { logoId: null } });
        }
        const reviews = this.connection.getRepository(ctx, BdReview);
        for (const reviewId of refs('review')) {
            const review = await reviews.findOne({ where: { id: reviewId } });
            if (review) {
                review.assetIds = review.assetIds.filter(other => Number(other) !== assetId);
                await reviews.save(review);
            }
        }
        // Layouts (drafts and published), saved sections and sales page settings: wherever the JSON holds it.
        const key = String(assetId);
        const layouts = this.connection.getRepository(ctx, BdPageLayout);
        for (const layout of await layouts.find()) {
            const draft = withoutAsset(layout.draft, key);
            const published = withoutAsset(layout.published, key);
            if (!draft.changed && !published.changed) continue;
            layout.draft = draft.value;
            layout.published = published.value;
            // An editor open on the old draft is told it changed, instead of saving the picture back.
            if (draft.changed) layout.draftRevision++;
            await layouts.save(layout);
        }
        const saved = this.connection.getRepository(ctx, BdSavedSection);
        for (const entry of await saved.find()) {
            const section = withoutAsset(entry.section, key);
            const document = withoutAsset(entry.document, key);
            if (section.changed || document.changed) {
                entry.section = section.value;
                entry.document = document.value;
                await saved.save(entry);
            }
        }
        const salesPages = this.connection.getRepository(ctx, BdSalesPage);
        for (const page of await salesPages.find()) {
            const settings = withoutAsset(page.settings, key);
            if (settings.changed) {
                page.settings = settings.value;
                await salesPages.save(page);
            }
        }
    }
}
