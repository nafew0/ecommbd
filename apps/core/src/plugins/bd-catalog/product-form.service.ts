import {
    allUnits,
    autoSku,
    BRAND_FACET_CODE,
    compareKinds,
    isStoreKindCode,
    kindTypeOfCode,
    nameCode,
    optionKey,
    optionsLabel,
    OWN_KIND_NAMES,
    parseProductForm,
    type ProductForm,
    type ProductKind,
    productStatusOf,
    type SettingsFieldError,
    slugify,
    uniqueCode,
    withLegacyFields,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    Collection,
    ConfigService,
    EventBus,
    FacetValue,
    type ID,
    idsAreEqual,
    isGraphQlErrorResult,
    LanguageCode,
    Product,
    ProductOption,
    ProductOptionGroup,
    ProductOptionGroupService,
    ProductOptionService,
    ProductService,
    ProductVariant,
    ProductVariantService,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { IsNull } from 'typeorm';
import { BdActivityEvent } from '../bd-core';
import { readCostPermission } from '../bd-cost/constants';
import { ProductSettingsService } from './product-settings.service';
import { StockService } from './stock.service';
import { byPosition, namesOf, nameTranslations, VariationKindService } from './variation-kinds.service';

/** A pre-order variant can go this far below zero. */
const BACKORDER_THRESHOLD = -1_000_000;

export type SaveProductResult =
    { product: ProductForm; errors: [] } | { product: null; errors: SettingsFieldError[] };

type Bilingual = { bn: string; en: string };

/** Translations for the languages that have text; Vendure falls back to the other one. */
function translations<T extends object>(value: Bilingual, extra: (language: 'bn' | 'en') => T) {
    return (['bn', 'en'] as const)
        .filter(language => value[language])
        .map(language => ({
            languageCode: LanguageCode[language],
            name: value[language],
            ...extra(language),
        }));
}

/**
 * The form's IDs (product, images, category, variants) through `map`. Vendure's API already
 * encodes keys named `id` inside JSON results (not the others, and nothing in JSON arguments), so
 * `idKeys: false` leaves those to it.
 */
function mapIds(form: ProductForm, map: (id: string) => string, idKeys: boolean): ProductForm {
    const one = (id: string | null) => (id ? map(id) : null);
    const key = (id: string | null) => (idKeys ? one(id) : id);
    return {
        ...form,
        id: key(form.id),
        featuredAssetId: one(form.featuredAssetId),
        galleryAssetIds: form.galleryAssetIds.map(map),
        feedbackAssetIds: form.feedbackAssetIds.map(map),
        categoryId: one(form.categoryId),
        brandId: one(form.brandId),
        kinds: form.kinds.map(kind => ({
            ...kind,
            kindId: one(kind.kindId),
            options: kind.options.map(option => ({ ...option, optionId: one(option.optionId) })),
        })),
        variants: form.variants.map(variant => ({
            ...variant,
            id: key(variant.id),
            assetId: one(variant.assetId),
        })),
    };
}

/** A variant's price in the request's channel (a repository load doesn't fill `variant.price`). */
export function channelPrice(ctx: RequestContext, variant: ProductVariant): number {
    const prices = variant.productVariantPrices ?? [];
    return (prices.find(price => String(price.channelId) === String(ctx.channelId)) ?? prices[0])?.price ?? 0;
}

const pick = (list: Array<{ languageCode: string }> | undefined, language: 'bn' | 'en') =>
    list?.find(item => item.languageCode === language) as Record<string, unknown> | undefined;

/**
 * The one-page product form (phase 05): load a product as the form's shape, and save the whole form
 * (product, variation group and options, variants, stock) in one transaction. Bangla and English go
 * into Vendure's translations; one variation dimension (size, colour, pack or custom) as the
 * reference store uses.
 */
@Injectable()
export class ProductFormService {
    constructor(
        private connection: TransactionalConnection,
        private products: ProductService,
        private variants: ProductVariantService,
        private groups: ProductOptionGroupService,
        private options: ProductOptionService,
        private stock: StockService,
        private configService: ConfigService,
        private productSettings: ProductSettingsService,
        private events: EventBus,
        private kinds: VariationKindService,
    ) {}

    /**
     * The form is JSON, which Vendure's API doesn't translate IDs inside, so the configured ID
     * strategy is applied here: IDs leave encoded and come back decoded, like every other API field.
     */
    async load(ctx: RequestContext, productId: ID): Promise<ProductForm | null> {
        const form = await this.loadRaw(ctx, productId);
        const strategy = this.configService.entityOptions.entityIdStrategy!;
        return form && mapIds(form, id => String(strategy.encodeId(id as never)), false);
    }

    private async loadRaw(ctx: RequestContext, productId: ID): Promise<ProductForm | null> {
        const product = await this.connection.getRepository(ctx, Product).findOne({
            where: { id: productId, deletedAt: IsNull() },
            relations: {
                translations: true,
                featuredAsset: true,
                assets: { asset: true },
                optionGroups: { translations: true },
                variants: {
                    translations: true,
                    options: { translations: true },
                    featuredAsset: true,
                    productVariantPrices: true,
                },
                customFields: { category: true, feedbackAssets: true },
            } as never,
        });
        if (!product) return null;
        const status = productStatusOf({
            enabled: product.enabled,
            status: product.customFields.status,
            trashedAt: product.customFields.trashedAt,
        });
        // A product in the trash is restored from the list, not edited.
        if (status === 'trash') return null;
        // Its own small query: one more to-many join in the load above multiplies its rows.
        const brand = await this.brandOf(ctx, product.id);
        const text = (field: string, language: 'bn' | 'en') => {
            const translation = pick(product.translations, language);
            const value = field.startsWith('cf:')
                ? (translation?.customFields as Record<string, unknown> | undefined)?.[field.slice(3)]
                : translation?.[field];
            return typeof value === 'string' ? value : '';
        };
        const bilingual = (field: string) => ({ bn: text(field, 'bn'), en: text(field, 'en') });
        const fields = product.customFields;
        const variants = product.variants
            .filter(variant => !variant.deletedAt)
            .sort((a, b) => Number(a.id) - Number(b.id));
        const canSeeCost = ctx.userHasPermissions([readCostPermission.Permission]);
        // Every kind of variation (phase 29), the product's own lists first, each with the options
        // this product's variations use, in the kind's order.
        const groups = product.optionGroups.filter(group => !group.deletedAt).sort(compareKinds);
        const optionOf = (variant: ProductVariant, group: ProductOptionGroup) =>
            variant.options.find(option => idsAreEqual(option.groupId, group.id));
        const kinds: ProductKind[] = groups.map(group => {
            const used = new Map<string, ProductOption>();
            for (const variant of variants) {
                const option = optionOf(variant, group);
                if (option && !used.has(String(option.id))) used.set(String(option.id), option);
            }
            return {
                kindId: String(group.id),
                shared: isStoreKindCode(group.code),
                type: kindTypeOfCode(group.code),
                name: namesOf(group.translations),
                options: [...used.values()]
                    .sort(byPosition)
                    .map(option => ({ optionId: String(option.id), name: namesOf(option.translations) })),
            };
        });
        const form = {
            id: String(product.id),
            name: bilingual('name'),
            shortDescription: bilingual('cf:shortDescription'),
            description: bilingual('description'),
            enabled: product.enabled,
            status,
            brandId: brand ? String(brand.id) : null,
            unit: fields.unit ?? null,
            shippingClass: fields.shippingClass ?? null,
            featuredAssetId: product.featuredAsset ? String(product.featuredAsset.id) : null,
            galleryAssetIds: product.assets
                .sort((a, b) => a.position - b.position)
                .map(item => String(item.assetId))
                .filter(id => id !== String(product.featuredAssetId)),
            feedbackAssetIds: ((fields.feedbackAssets as Array<{ id: ID }> | undefined) ?? []).map(asset =>
                String(asset.id),
            ),
            youtubeUrl: fields.youtubeUrl ?? '',
            featured: fields.featured ?? false,
            isNew: fields.isNew ?? false,
            categoryId: (fields.category as { id: ID } | null | undefined)?.id
                ? String((fields.category as { id: ID }).id)
                : null,
            delivery: {
                free: fields.freeDelivery ?? false,
                insideDhaka: fields.deliveryInsideDhaka ?? null,
                outsideDhaka: fields.deliveryOutsideDhaka ?? null,
                surcharge: fields.deliverySurcharge ?? 0,
            },
            seo: { title: bilingual('cf:seoTitle'), description: bilingual('cf:seoDescription') },
            // Phase 05's fields are filled from the kinds below.
            variationType: 'none' as const,
            variationName: { bn: '', en: '' },
            kinds,
            variants: await Promise.all(
                variants.map(async variant => {
                    const stockOnHand = await this.stock.onHand(ctx, variant.id);
                    return {
                        id: String(variant.id),
                        option: { bn: '', en: '' },
                        options: groups.map(group => namesOf(optionOf(variant, group)?.translations)),
                        sku: variant.sku,
                        price: channelPrice(ctx, variant),
                        oldPrice: variant.customFields.oldPrice ?? null,
                        stock: stockOnHand,
                        assetId: variant.featuredAsset ? String(variant.featuredAsset.id) : null,
                        isDefault: variant.customFields.isDefault ?? false,
                        enabled: variant.enabled,
                        allowBackorder:
                            !variant.useGlobalOutOfStockThreshold && variant.outOfStockThreshold < 0,
                        stockAlert: variant.customFields.stockAlertQuantity ?? null,
                        weightGrams: variant.customFields.weightGrams ?? null,
                        lengthCm: variant.customFields.lengthCm ?? null,
                        widthCm: variant.customFields.widthCm ?? null,
                        heightCm: variant.customFields.heightCm ?? null,
                        unitCost: canSeeCost ? (variant.customFields.unitCost ?? null) : null,
                    };
                }),
            ),
        };
        return withLegacyFields(form);
    }

    async save(ctx: RequestContext, input: unknown): Promise<SaveProductResult> {
        const parsed = parseProductForm(input);
        if (!parsed.ok) {
            return { product: null, errors: parsed.errors };
        }
        const strategy = this.configService.entityOptions.entityIdStrategy!;
        // Decoded IDs keep the strategy's own type (numbers by default): TypeORM treats "1" and 1 as
        // different rows when saving, and would try to insert instead of update.
        const form = mapIds(parsed.product, id => strategy.decodeId(id) as unknown as string, true);
        const refused = (await this.checkPhase55(ctx, form)) ?? (await this.checkKinds(ctx, form));
        if (refused) return { product: null, errors: [refused] };
        if (form.categoryId) {
            const category = await this.connection
                .getRepository(ctx, Collection)
                .findOne({ where: { id: form.categoryId } });
            if (!category?.customFields.bdCategory) {
                return { product: null, errors: [{ path: 'categoryId', code: 'notFound' }] };
            }
        }
        const productId = await this.connection.withTransaction(ctx, txCtx => this.write(txCtx, form));
        return { product: (await this.load(ctx, productId))!, errors: [] };
    }

    /** Brand, unit and shipping class must exist; a product in the trash can't be saved (phase 55). */
    private async checkPhase55(ctx: RequestContext, form: ProductForm): Promise<SettingsFieldError | null> {
        if (form.id) {
            const current = await this.connection.getRepository(ctx, Product).findOne({
                where: { id: form.id, deletedAt: IsNull() },
                select: { id: true, customFields: { trashedAt: true } } as never,
            });
            if (!current || current.customFields.trashedAt) return { path: 'id', code: 'notFound' };
        }
        const settings = await this.productSettings.get(ctx);
        if (form.unit && !allUnits(settings).some(unit => unit.code === form.unit)) {
            return { path: 'unit', code: 'notFound' };
        }
        if (form.shippingClass && !settings.shippingClasses.some(item => item.code === form.shippingClass)) {
            return { path: 'shippingClass', code: 'notFound' };
        }
        if (form.brandId) {
            const brand = await this.connection.getRepository(ctx, FacetValue).findOne({
                where: { id: form.brandId, facet: { code: BRAND_FACET_CODE } },
                relations: { facet: true },
            });
            if (!brand) return { path: 'brandId', code: 'notFound' };
        }
        return null;
    }

    /**
     * The kinds the form names exist (phase 29): a store kind of this channel, or a list this
     * product already has; and each saved option belongs to its kind.
     */
    private async checkKinds(ctx: RequestContext, form: ProductForm): Promise<SettingsFieldError | null> {
        if (!form.kinds.some(kind => kind.kindId)) return null;
        const own = form.id
            ? ((
                  await this.connection.getRepository(ctx, Product).findOne({
                      where: { id: form.id },
                      relations: { optionGroups: { options: true } },
                  })
              )?.optionGroups ?? [])
            : [];
        const store = await this.kinds.storeKinds(ctx);
        for (const [index, kind] of form.kinds.entries()) {
            if (!kind.kindId) continue;
            const group =
                own.find(item => !item.deletedAt && idsAreEqual(item.id, kind.kindId!)) ??
                store.find(item => idsAreEqual(item.id, kind.kindId!));
            if (!group) return { path: `kinds.${index}.kindId`, code: 'notFound' };
            const options = group.options ?? [];
            const missing = kind.options.findIndex(
                option => option.optionId && !options.some(item => idsAreEqual(item.id, option.optionId!)),
            );
            if (missing >= 0) return { path: `kinds.${index}.options.${missing}.optionId`, code: 'notFound' };
        }
        return null;
    }

    private async brandOf(ctx: RequestContext, productId: ID): Promise<FacetValue | undefined> {
        const [row] = (await this.connection.getRepository(ctx, FacetValue).query(
            `SELECT fv.id FROM product_facet_values_facet_value pf
             JOIN facet_value fv ON fv.id = pf."facetValueId"
             JOIN facet f ON f.id = fv."facetId"
             WHERE pf."productId" = $1 AND f.code = $2
             ORDER BY fv.id LIMIT 1`,
            [productId, BRAND_FACET_CODE],
        )) as Array<{ id: number }>;
        return row ? ({ id: row.id } as FacetValue) : undefined;
    }

    /** The product's facet values with its brand replaced (tags and other facets stay). */
    private async facetValueIds(
        ctx: RequestContext,
        productId: ID | null,
        brandId: ID | null,
    ): Promise<ID[]> {
        const current = productId
            ? await this.connection.getRepository(ctx, Product).findOne({
                  where: { id: productId },
                  relations: { facetValues: { facet: true } },
              })
            : null;
        const kept = (current?.facetValues ?? [])
            .filter(value => value.facet?.code !== BRAND_FACET_CODE)
            .map(value => value.id);
        return brandId ? [...kept, brandId] : kept;
    }

    private async write(ctx: RequestContext, form: ProductForm): Promise<ID> {
        const slug = slugify(form.name.en) || slugify(form.seo.title.en) || `p-${Date.now().toString(36)}`;
        const productInput = {
            enabled: form.status === 'published',
            facetValueIds: await this.facetValueIds(ctx, form.id, form.brandId),
            featuredAssetId: form.featuredAssetId ?? undefined,
            assetIds: [
                ...new Set(
                    [form.featuredAssetId, ...form.galleryAssetIds].filter((id): id is string => !!id),
                ),
            ],
            translations: translations(form.name, language => ({
                slug,
                description: form.description[language] || form.description.bn || form.description.en,
                customFields: {
                    shortDescription: form.shortDescription[language] || null,
                    seoTitle: form.seo.title[language] || null,
                    seoDescription: form.seo.description[language] || null,
                },
            })),
            customFields: {
                featured: form.featured,
                isNew: form.isNew,
                youtubeUrl: form.youtubeUrl || null,
                categoryId: form.categoryId,
                feedbackAssetsIds: form.feedbackAssetIds,
                freeDelivery: form.delivery.free,
                deliveryInsideDhaka: form.delivery.insideDhaka,
                deliveryOutsideDhaka: form.delivery.outsideDhaka,
                deliverySurcharge: form.delivery.surcharge,
                status: form.status,
                unit: form.unit,
                shippingClass: form.shippingClass,
            },
        };
        let productId: ID;
        if (form.id) {
            await this.products.update(ctx, { id: form.id, ...productInput });
            productId = form.id;
        } else {
            productId = (await this.products.create(ctx, productInput)).id;
        }
        const { optionIds, order } = await this.syncOptions(ctx, productId, form);
        await this.syncVariants(ctx, productId, form, optionIds, order);
        return productId;
    }

    /**
     * The kinds of variation and their options (phase 29); returns each variation's option IDs (by
     * index, in the order of the kinds). Variations left out of the form are removed first, so
     * taking a kind away can't leave two variations the same. A kind this product no longer uses
     * is taken off it (a store kind stays in the store). A store kind's names and order are kept on
     * the kinds screen; an option new to it is added at its end. A list of the product's own is
     * renamed and ordered as the form says.
     */
    private async syncOptions(
        ctx: RequestContext,
        productId: ID,
        form: ProductForm,
    ): Promise<{ optionIds: ID[][]; order: number[] }> {
        const product = await this.connection.getRepository(ctx, Product).findOneOrFail({
            where: { id: productId },
            relations: {
                optionGroups: { options: { translations: true }, translations: true },
                variants: true,
            },
        });
        const current = product.optionGroups.filter(group => !group.deletedAt);
        const named = (kindIndex: number) => form.kinds[kindIndex]!.kindId;
        const resolved: ProductOptionGroup[] = [];
        for (const [index, kind] of form.kinds.entries()) {
            let group: ProductOptionGroup | undefined;
            if (kind.kindId) {
                group =
                    current.find(item => idsAreEqual(item.id, kind.kindId!)) ??
                    (await this.kinds.storeKind(ctx, kind.kindId));
            } else {
                // An older caller (or a list made new): the product's own list of that kind, if it
                // has one nobody else in the form claims. This is how phase 05 kept a list.
                const free = current.filter(
                    item =>
                        !resolved.includes(item) &&
                        !form.kinds.some(
                            (_, other) =>
                                other !== index && named(other) && idsAreEqual(named(other)!, item.id),
                        ),
                );
                group =
                    free.find(item => item.code === `${productId}:${kind.type}`) ??
                    (form.kinds.length === 1 &&
                    free.length === 1 &&
                    kindTypeOfCode(free[0]!.code) === kind.type
                        ? free[0]
                        : undefined);
            }
            if (!group) {
                const name =
                    kind.type === 'custom' || kind.name.bn || kind.name.en
                        ? kind.name
                        : OWN_KIND_NAMES[kind.type];
                const created = await this.groups.create(ctx, {
                    code: uniqueCode(
                        `${productId}:${kind.type}`,
                        current.map(item => item.code),
                    ),
                    translations: nameTranslations(name),
                });
                group = (await this.connection.getRepository(ctx, ProductOptionGroup).findOneOrFail({
                    where: { id: created.id },
                    relations: { options: { translations: true }, translations: true },
                })) as ProductOptionGroup;
            }
            resolved.push(group);
        }

        const kept = new Set(form.variants.filter(variant => variant.id).map(variant => String(variant.id)));
        for (const variant of product.variants.filter(v => !v.deletedAt && !kept.has(String(v.id)))) {
            await this.variants.softDelete(ctx, variant.id);
        }
        for (const group of current.filter(item => !resolved.includes(item))) {
            const removed = await this.products.removeOptionGroupFromProduct(ctx, productId, group.id, true);
            if (isGraphQlErrorResult(removed)) throw new Error(removed.message);
        }
        for (const group of resolved.filter(item => !current.includes(item))) {
            await this.products.addOptionGroupToProduct(ctx, productId, group.id);
        }

        const optionIds: Array<Map<string, ID>> = [];
        for (const [index, kind] of form.kinds.entries()) {
            const group = resolved[index]!;
            const shared = isStoreKindCode(group.code);
            if (!shared) {
                const name =
                    kind.type === 'custom' || kind.name.bn || kind.name.en
                        ? kind.name
                        : OWN_KIND_NAMES[kind.type];
                const before = namesOf(group.translations);
                if (before.bn !== name.bn || before.en !== name.en) {
                    await this.groups.update(ctx, { id: group.id, translations: nameTranslations(name) });
                }
            }
            const existing = (group.options ?? []).filter(option => !option.deletedAt).sort(byPosition);
            const claimed = new Set(kind.options.filter(o => o.optionId).map(o => String(o.optionId)));
            let next = existing.reduce(
                (max, option) => Math.max(max, (option.customFields?.position ?? 0) + 1),
                0,
            );
            const ids = new Map<string, ID>();
            for (const [position, option] of kind.options.entries()) {
                let found = option.optionId
                    ? existing.find(item => idsAreEqual(item.id, option.optionId!))
                    : existing.find(
                          item => !claimed.has(String(item.id)) && item.code === nameCode(option.name),
                      );
                if (found) {
                    claimed.add(String(found.id));
                    const before = namesOf(found.translations);
                    if (
                        !shared &&
                        (before.bn !== option.name.bn ||
                            before.en !== option.name.en ||
                            (found.customFields?.position ?? 0) !== position)
                    ) {
                        await this.options.update(ctx, {
                            id: found.id,
                            translations: nameTranslations(option.name),
                            customFields: { position },
                        });
                    }
                } else {
                    found = await this.options.create(ctx, group, {
                        code: uniqueCode(
                            nameCode(option.name),
                            existing.map(item => item.code),
                        ),
                        translations: nameTranslations(option.name),
                        customFields: { position: shared ? next++ : position },
                    });
                    existing.push(found);
                }
                ids.set(optionKey(option.name), found.id);
            }
            optionIds.push(ids);
        }
        return {
            optionIds: form.variants.map(variant =>
                variant.options.map((option, kindIndex) => optionIds[kindIndex]!.get(optionKey(option))!),
            ),
            // The kinds in the order the form will load them (names are written in that order).
            order: resolved.map((_, index) => index).sort((a, b) => compareKinds(resolved[a]!, resolved[b]!)),
        };
    }

    /**
     * Saved variations are updated first (with their options, so a kind added or an option renamed
     * keeps their IDs, stock and history), then new ones are made: Vendure refuses a new variation
     * whose combination another one still has.
     */
    private async syncVariants(
        ctx: RequestContext,
        productId: ID,
        form: ProductForm,
        optionIds: ID[][],
        order: number[],
    ) {
        const current = await this.connection
            .getRepository(ctx, ProductVariant)
            .find({ where: { productId, deletedAt: IsNull() }, relations: { productVariantPrices: true } });
        const { skuPrefix } = await this.productSettings.get(ctx);
        const updatesFirst = [
            ...form.variants.map((variant, index) => ({ variant, index })).filter(item => item.variant.id),
            ...form.variants.map((variant, index) => ({ variant, index })).filter(item => !item.variant.id),
        ];
        for (const { variant, index } of updatesFirst) {
            const name = (language: 'bn' | 'en') => {
                const base = form.name[language] || form.name.bn || form.name.en;
                const options = optionsLabel(
                    order.map(kindIndex => variant.options[kindIndex]!),
                    language,
                );
                return options ? `${base} - ${options}` : base;
            };
            const options = form.kinds.length ? { optionIds: optionIds[index]! } : {};
            const common = {
                sku: variant.sku || autoSku(skuPrefix, String(productId), index + 1),
                price: variant.price,
                enabled: variant.enabled,
                featuredAssetId: variant.assetId ?? undefined,
                assetIds: variant.assetId ? [variant.assetId] : [],
                useGlobalOutOfStockThreshold: !variant.allowBackorder,
                outOfStockThreshold: variant.allowBackorder ? BACKORDER_THRESHOLD : 0,
                translations: (['bn', 'en'] as const)
                    .filter(language => form.name[language] || language === 'bn')
                    .map(language => ({ languageCode: LanguageCode[language], name: name(language) })),
                customFields: {
                    oldPrice: variant.oldPrice,
                    isDefault: variant.isDefault,
                    stockAlertQuantity: variant.stockAlert,
                    weightGrams: variant.weightGrams,
                    lengthCm: variant.lengthCm,
                    widthCm: variant.widthCm,
                    heightCm: variant.heightCm,
                    // Without ReadCost the field is left as it is, so a save can't clear or set it.
                    ...(ctx.userHasPermissions([readCostPermission.Permission])
                        ? { unitCost: variant.unitCost }
                        : {}),
                },
            };
            if (variant.id) {
                const stockOnHand = await this.stock.onHand(ctx, variant.id);
                await this.variants.update(ctx, [{ id: variant.id, ...common, ...options }]);
                const was = current.find(candidate => String(candidate.id) === String(variant.id));
                const oldPrice = was ? channelPrice(ctx, was) : null;
                if (oldPrice !== null && oldPrice !== variant.price) {
                    // For the activity log (phase 24); delivered once the save has committed.
                    await this.events.publish(
                        new BdActivityEvent(ctx, {
                            action: 'product.price',
                            entityType: 'ProductVariant',
                            entityId: variant.id,
                            before: { price: oldPrice },
                            after: { price: variant.price, sku: common.sku },
                        }),
                    );
                }
                if (stockOnHand !== variant.stock) {
                    await this.stock.adjust(ctx, {
                        variantId: variant.id,
                        change: variant.stock - stockOnHand,
                        reason: 'recount',
                    });
                }
            } else {
                await this.variants.create(ctx, [
                    {
                        productId,
                        ...common,
                        optionIds: optionIds[index] ?? [],
                        stockOnHand: variant.stock,
                    },
                ]);
            }
        }
    }
}
