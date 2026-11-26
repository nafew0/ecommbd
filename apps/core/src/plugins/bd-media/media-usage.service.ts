import type { PrintSettings, StoreSettings } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    Asset,
    ConfigService,
    RequestContext,
    SettingsStoreService,
    TransactionalConnection,
} from '@vendure/core';
import { rawId } from '../bd-branches/ids';
import { SETTINGS_KEYS } from '../bd-core/constants';
import { PRINT_SETTINGS_KEY } from '../bd-print/constants';

/**
 * Where a picture shows (phase 29). Store-wide places have no `ref`:
 * - `product`: a product's main photo, gallery or customer feedback photos, or a variation's photo
 * - `category`, `brand` (its logo), `review` (a shopper's photo; `name` is the product's)
 * - `home`, `page`, `salesPage`, `systemPage` (`name` is its type: header, footer, product…), and
 *   `savedSection` (My library): anywhere in a layout's draft or published sections, or in a sales
 *   page's settings (its share image)
 * - `storeLogo`, `favicon`, `invoiceLogo`
 */
export type MediaUseKind =
    | 'product'
    | 'category'
    | 'brand'
    | 'review'
    | 'home'
    | 'page'
    | 'salesPage'
    | 'systemPage'
    | 'savedSection'
    | 'storeLogo'
    | 'favicon'
    | 'invoiceLogo';

export interface MediaUse {
    /** The picture (the asset's own ID). */
    assetId: number;
    kind: MediaUseKind;
    /** The product, category, brand, review, page, sales page or saved section it's on. */
    ref: number | null;
    /** Its name in the admin's language (for a system page, its type). */
    name: string;
}

/** A logo is changed in the settings first: deleting the picture is refused while it is one. */
export const LOGO_KINDS: readonly MediaUseKind[] = ['storeLogo', 'favicon', 'invoiceLogo'];

/** A translation's text in the request's language ($2), else any. */
const translated = (table: string, column: string, owner: string, ownerColumn = 'baseId') =>
    `(SELECT t."${column}" FROM "${table}" t WHERE t."${ownerColumn}" = ${owner}
      ORDER BY (t."languageCode" = $2) DESC, t."id" LIMIT 1)`;

/** Every `assetId` in a JSON column, as text. */
const picturesIn = (column: string) =>
    `SELECT jsonb_path_query(coalesce(${column}, '{}'::jsonb), 'lax $.**.assetId') #>> '{}' AS "assetId"`;

/** `$1` is null for every picture, or the asset IDs asked about. */
const ASKED = (column: string) => `($1::int[] IS NULL OR ${column} = ANY($1::int[]))`;
const ASKED_TEXT = (column: string) => `($1::int[] IS NULL OR ${column} = ANY($1::int[]::text[]))`;

const PRODUCTS = `
    SELECT DISTINCT u."assetId", p."id" AS "ref", ${translated('product_translation', 'name', 'p."id"')} AS "name"
    FROM (
        SELECT "featuredAssetId" AS "assetId", "id" AS "productId" FROM "product" WHERE "featuredAssetId" IS NOT NULL
        UNION SELECT "assetId", "productId" FROM "product_asset"
        UNION SELECT "assetId", "productId" FROM "product_custom_fields_feedback_assets_asset"
        UNION SELECT "featuredAssetId", "productId" FROM "product_variant"
            WHERE "featuredAssetId" IS NOT NULL AND "deletedAt" IS NULL
        UNION SELECT va."assetId", v."productId" FROM "product_variant_asset" va
            JOIN "product_variant" v ON v."id" = va."productVariantId" WHERE v."deletedAt" IS NULL
    ) u
    JOIN "product" p ON p."id" = u."productId" AND p."deletedAt" IS NULL
    WHERE ${ASKED('u."assetId"')}`;

const CATEGORIES = `
    SELECT DISTINCT u."assetId", c."id" AS "ref", ${translated('collection_translation', 'name', 'c."id"')} AS "name"
    FROM (
        SELECT "featuredAssetId" AS "assetId", "id" AS "collectionId" FROM "collection" WHERE "featuredAssetId" IS NOT NULL
        UNION SELECT "assetId", "collectionId" FROM "collection_asset"
    ) u
    JOIN "collection" c ON c."id" = u."collectionId" AND NOT c."isRoot"
    WHERE ${ASKED('u."assetId"')}`;

const BRANDS = `
    SELECT fv."customFieldsLogoid" AS "assetId", fv."id" AS "ref",
        ${translated('facet_value_translation', 'name', 'fv."id"')} AS "name"
    FROM "facet_value" fv
    WHERE fv."customFieldsLogoid" IS NOT NULL AND ${ASKED('fv."customFieldsLogoid"')}`;

const REVIEWS = `
    SELECT DISTINCT a."value" AS "assetId", r."id" AS "ref",
        ${translated('product_translation', 'name', 'r."productId"')} AS "name"
    FROM "bd_review" r, jsonb_array_elements_text(r."assetIds") a("value")
    WHERE ${ASKED_TEXT('a."value"')}`;

const LAYOUTS = `
    SELECT DISTINCT x."assetId", l."type", l."pageId", s."id" AS "salesPageId", s."title" AS "salesPageTitle",
        ${translated('bd_page_translation', 'title', 'l."pageId"', 'pageId')} AS "pageTitle"
    FROM "bd_page_layout" l
    CROSS JOIN LATERAL (${picturesIn('l."draft"')} UNION ${picturesIn('l."published"')}) x
    LEFT JOIN "bd_sales_page" s ON l."type" = 'landing' AND l."key" = 'landing:' || s."id"
    WHERE ${ASKED_TEXT('x."assetId"')}`;

const SAVED_SECTIONS = `
    SELECT DISTINCT x."assetId", s."id" AS "ref", s."name"
    FROM "bd_saved_section" s
    CROSS JOIN LATERAL (${picturesIn('s."section"')} UNION ${picturesIn('s."document"')}) x
    WHERE ${ASKED_TEXT('x."assetId"')}`;

const SALES_PAGE_SETTINGS = `
    SELECT DISTINCT x."assetId", s."id" AS "ref", s."title" AS "name"
    FROM "bd_sales_page" s
    CROSS JOIN LATERAL (${picturesIn('s."settings"')}) x
    WHERE ${ASKED_TEXT('x."assetId"')}`;

interface Row {
    assetId: number | string;
    ref: number | null;
    name: string | null;
}

interface LayoutRow {
    assetId: string;
    type: string;
    pageId: number | null;
    salesPageId: number | null;
    salesPageTitle: string | null;
    pageTitle: string | null;
}

/** Finds where pictures are used, for the library's counts, its "not used" filter and deleting. */
@Injectable()
export class MediaUsageService {
    constructor(
        private connection: TransactionalConnection,
        private settingsStore: SettingsStoreService,
        private config: ConfigService,
    ) {}

    /** Every use of the given pictures (or of every picture), once per place. */
    async uses(ctx: RequestContext, assetIds?: number[]): Promise<MediaUse[]> {
        if (assetIds && assetIds.length === 0) return [];
        const db = this.connection.getRepository(ctx, Asset);
        // The language ($2) only for the queries that pick a translated name.
        const run = async <T>(sql: string) =>
            (await db.query(
                sql,
                sql.includes('$2') ? [assetIds ?? null, ctx.languageCode] : [assetIds ?? null],
            )) as T[];
        const uses: MediaUse[] = [];
        const add = (kind: MediaUseKind, rows: Row[]) => {
            for (const row of rows) {
                const assetId = Number(row.assetId);
                if (Number.isInteger(assetId) && assetId > 0) {
                    uses.push({
                        assetId,
                        kind,
                        ref: row.ref === null ? null : Number(row.ref),
                        name: row.name ?? '',
                    });
                }
            }
        };
        add('product', await run<Row>(PRODUCTS));
        add('category', await run<Row>(CATEGORIES));
        add('brand', await run<Row>(BRANDS));
        add('review', await run<Row>(REVIEWS));
        for (const row of await run<LayoutRow>(LAYOUTS)) {
            const [kind, ref, name]: [MediaUseKind, number | null, string] =
                row.type === 'home'
                    ? ['home', null, '']
                    : row.type === 'page'
                      ? ['page', row.pageId, row.pageTitle ?? '']
                      : row.type === 'landing'
                        ? ['salesPage', row.salesPageId, row.salesPageTitle ?? '']
                        : ['systemPage', null, row.type];
            add(kind, [{ assetId: row.assetId, ref, name }]);
        }
        add('salesPage', await run<Row>(SALES_PAGE_SETTINGS));
        add('savedSection', await run<Row>(SAVED_SECTIONS));
        const wanted = (id: number | null): id is number =>
            id !== null && (!assetIds || assetIds.includes(id));
        const store = await this.settingsStore.get<StoreSettings>(ctx, SETTINGS_KEYS.storeSettings);
        const logo = rawId(this.config, store?.profile?.logoAssetId);
        const favicon = rawId(this.config, store?.profile?.faviconAssetId);
        const print = await this.settingsStore.get<PrintSettings>(ctx, PRINT_SETTINGS_KEY);
        const invoiceLogo = rawId(this.config, print?.invoice?.logoAssetId);
        if (wanted(logo)) uses.push({ assetId: logo, kind: 'storeLogo', ref: null, name: '' });
        if (wanted(favicon)) uses.push({ assetId: favicon, kind: 'favicon', ref: null, name: '' });
        if (wanted(invoiceLogo))
            uses.push({ assetId: invoiceLogo, kind: 'invoiceLogo', ref: null, name: '' });
        // A sales page's sections and its share image are one place; so is a system page's draft and published copy.
        const seen = new Set<string>();
        return uses.filter(use => {
            const key = `${use.assetId}:${use.kind}:${use.ref ?? use.name}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    /** How many places use each picture. */
    async counts(ctx: RequestContext, assetIds?: number[]): Promise<Map<number, number>> {
        const counts = new Map<number, number>();
        for (const use of await this.uses(ctx, assetIds)) {
            counts.set(use.assetId, (counts.get(use.assetId) ?? 0) + 1);
        }
        return counts;
    }
}
