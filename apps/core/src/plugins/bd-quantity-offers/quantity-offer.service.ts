import {
    cleanText,
    type CouponStatus,
    couponStatus,
    dateToDhakaInput,
    dhakaInputToDate,
    parseQuantityOffer,
    pickQuantityOffer,
    prorateWholeTaka,
    QUANTITY_OFFER_LIMITS,
    quantityOfferDiscount,
    type QuantityOfferRules,
} from '@ecommbd/shared';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import {
    Collection,
    EventBus,
    type ID,
    isGraphQlErrorResult,
    LanguageCode,
    type Order,
    type OrderLine,
    Product,
    Promotion,
    PromotionService,
    RequestContext,
    TransactionalConnection,
    TranslatorService,
} from '@vendure/core';
import { In, IsNull } from 'typeorm';
import { CouponRulesService, isLive } from '../bd-coupons';
import { BdActivityEvent } from '../bd-core';
import { readOffer, toOperations } from './offer-rules';

export interface QuantityOfferInput {
    id?: ID | null;
    name: string;
    scope: string;
    priceType: string;
    productIds?: ID[] | null;
    collectionIds?: ID[] | null;
    options: Array<{
        quantity: number;
        value: number;
        labelBn?: string | null;
        labelEn?: string | null;
        isDefault?: boolean | null;
    }>;
    enabled?: boolean | null;
    /** `2026-11-25T23:59`, Dhaka time; empty: no date. */
    startsAtDhaka?: string | null;
    endsAtDhaka?: string | null;
}

export interface QuantityOfferView extends QuantityOfferRules {
    id: ID;
    name: string;
    enabled: boolean;
    startsAt: Date | null;
    endsAt: Date | null;
    startsAtDhaka: string;
    endsAtDhaka: string;
    status: CouponStatus;
    /** The product or the categories it is for, by name; empty for "every product". */
    targets: Array<{ id: ID; name: string }>;
}

export interface FieldError {
    path: string;
    code: string;
}

/** What one quantity offer takes off an order: poisha off each line (whole taka). */
export type OfferEvaluation = {
    /** By order line ID: the same order is loaded more than once in a request. */
    shares: Map<string, number>;
    total: number;
};

interface ActiveOffer extends QuantityOfferRules {
    id: string;
}

const memos = new WeakMap<RequestContext, Map<string, Promise<unknown>>>();

/**
 * Quantity offers (roadmap phase 26): "1 piece / 2 pieces / 4 pieces" on the product page. Each
 * offer is a Vendure promotion with one condition of ours that holds the whole offer, the way
 * coupons are (bd-coupons) and with the price-rule idea of sales page packs (phase 16): the order
 * holds N of the product at its normal price and the promotion takes off the difference. So the
 * cart, checkout, manual orders and order edits all charge the same, and the browser never sends a
 * price. The rules are written out in docs/decisions/promotions.md.
 */
@Injectable()
export class QuantityOfferService implements OnApplicationBootstrap {
    constructor(
        private connection: TransactionalConnection,
        private promotions: PromotionService,
        private couponRules: CouponRulesService,
        private translator: TranslatorService,
        private events: EventBus,
    ) {}

    onApplicationBootstrap() {
        // Our automatic promotions give way when the quantity offers take off as much or more.
        this.couponRules.registerRival(async (ctx, order) => (await this.onOrder(ctx, order)).total);
    }

    /** Database answers that can't change during one request are asked once per request. */
    private memo<T>(ctx: RequestContext, key: string, load: () => Promise<T>): Promise<T> {
        let memo = memos.get(ctx);
        if (!memo) memos.set(ctx, (memo = new Map()));
        let value = memo.get(key) as Promise<T> | undefined;
        if (!value) memo.set(key, (value = load()));
        return value;
    }

    /** The offers that are on right now (enabled, inside their dates). */
    private active(ctx: RequestContext): Promise<ActiveOffer[]> {
        return this.memo(ctx, 'active', async () => {
            const offers: ActiveOffer[] = [];
            for (const promotion of await this.promotions.getActivePromotionsInChannel(ctx)) {
                const rules = readOffer(promotion);
                // Vendure's list is "enabled", whatever the dates.
                if (rules && !promotion.couponCode && isLive(promotion)) {
                    offers.push({ ...rules, id: String(promotion.id) });
                }
            }
            return offers;
        });
    }

    /** The categories each product is in (any of its variations). */
    private collectionsOf(ctx: RequestContext, productIds: string[]): Promise<Map<string, string[]>> {
        const ids = [...new Set(productIds)].sort();
        return this.memo(ctx, `collections:${ids.join(',')}`, async () => {
            const rows: Array<{ productId: string; collectionId: string }> = ids.length
                ? await this.connection.rawConnection.query(
                      `SELECT DISTINCT pv."productId"::text AS "productId", cv."collectionId"::text AS "collectionId"
                       FROM product_variant pv
                       JOIN collection_product_variants_product_variant cv ON cv."productVariantId" = pv.id
                       WHERE pv."productId" = ANY($1::int[])`,
                      [ids.map(Number)],
                  )
                : [];
            const map = new Map<string, string[]>();
            for (const row of rows)
                map.set(row.productId, [...(map.get(row.productId) ?? []), row.collectionId]);
            return map;
        });
    }

    /**
     * Each line's product. Not every way of building an order loads the variant with its line
     * (a manual order's quote doesn't), so the missing ones are asked for.
     */
    private async productsOf(ctx: RequestContext, lines: OrderLine[]): Promise<Map<string, string>> {
        const map = new Map<string, string>();
        const missing: string[] = [];
        for (const line of lines) {
            const productId = line.productVariant?.productId;
            if (productId != null) map.set(String(line.productVariantId), String(productId));
            else missing.push(String(line.productVariantId));
        }
        if (missing.length) {
            const ids = [...new Set(missing)].sort();
            const rows = await this.memo(
                ctx,
                `products:${ids.join(',')}`,
                () =>
                    this.connection.rawConnection.query(
                        `SELECT id::text AS "variantId", "productId"::text AS "productId" FROM product_variant WHERE id = ANY($1::int[])`,
                        [ids.map(Number)],
                    ) as Promise<Array<{ variantId: string; productId: string }>>,
            );
            for (const row of rows) map.set(row.variantId, row.productId);
        }
        return map;
    }

    /** The offer the product page shows for this product, or null. */
    async forProduct(ctx: RequestContext, productId: ID): Promise<ActiveOffer | null> {
        const offers = await this.active(ctx);
        if (!offers.length) return null;
        const needsCategories = offers.some(offer => offer.scope === 'categories');
        const collections = needsCategories
            ? ((await this.collectionsOf(ctx, [String(productId)])).get(String(productId)) ?? [])
            : [];
        return pickQuantityOffer(offers, String(productId), collections);
    }

    /**
     * What every quantity offer takes off this order: for each product, the one offer it gets
     * (`pickQuantityOffer`), worked out on all its pieces together and split over its lines.
     */
    private onOrder(
        ctx: RequestContext,
        order: Order,
    ): Promise<{ total: number; byOffer: Map<string, Map<string, number>> }> {
        const lines = order.lines.filter(line => line.quantity > 0);
        const price = (line: OrderLine) =>
            ctx.channel.pricesIncludeTax ? line.linePriceWithTax : line.linePrice;
        const key = lines
            .map(line => `${line.id}:${line.productVariantId}:${line.quantity}:${price(line)}`)
            .join(',');
        return this.memo(ctx, `order:${order.id}:${key}`, async () => {
            const byOffer = new Map<string, Map<string, number>>();
            let total = 0;
            const offers = await this.active(ctx);
            // A sales page prices its own packs (phase 16): nothing else is taken off there.
            const salesPage = (order.customFields as { salesPageOffer?: string | null }).salesPageOffer;
            if (!offers.length || salesPage) return { total, byOffer };
            const productOf = await this.productsOf(ctx, lines);
            const byProduct = new Map<string, OrderLine[]>();
            for (const line of lines) {
                const productId = productOf.get(String(line.productVariantId));
                if (!productId) continue;
                byProduct.set(productId, [...(byProduct.get(productId) ?? []), line]);
            }
            const collections = offers.some(offer => offer.scope === 'categories')
                ? await this.collectionsOf(ctx, [...byProduct.keys()])
                : new Map<string, string[]>();
            for (const [productId, productLines] of byProduct) {
                const offer = pickQuantityOffer(offers, productId, collections.get(productId) ?? []);
                if (!offer) continue;
                const prices = productLines.map(price);
                const discount = quantityOfferDiscount(
                    offer.priceType,
                    offer.options,
                    productLines.reduce((sum, line) => sum + line.quantity, 0),
                    prices.reduce((sum, value) => sum + value, 0),
                );
                if (discount <= 0) continue;
                const shares = byOffer.get(offer.id) ?? new Map<string, number>();
                prorateWholeTaka(prices, discount).forEach((share, index) =>
                    shares.set(String(productLines[index]!.id), share),
                );
                byOffer.set(offer.id, shares);
                total += discount;
            }
            return { total, byOffer };
        });
    }

    /**
     * What this offer's promotion gives on the order; null when nothing. Quantity offers and our
     * automatic promotions don't add up: when one automatic promotion takes off more than all the
     * quantity offers together, the quantity offers step aside (a tie goes to the quantity offer,
     * whose price the product page showed).
     */
    async evaluate(ctx: RequestContext, order: Order, promotion: Promotion): Promise<OfferEvaluation | null> {
        const { total, byOffer } = await this.onOrder(ctx, order);
        const shares = byOffer.get(String(promotion.id));
        if (!shares) return null;
        if ((await this.couponRules.bestAutomatic(ctx, order)) > total) return null;
        return { shares, total: [...shares.values()].reduce((sum, share) => sum + share, 0) };
    }

    // ----- the merchant admin -----

    async list(ctx: RequestContext): Promise<QuantityOfferView[]> {
        const all = await this.connection.getRepository(ctx, Promotion).find({
            where: { deletedAt: IsNull(), channels: { id: ctx.channelId } },
            relations: { translations: true },
            order: { id: 'DESC' },
            take: 1000,
        });
        const views: QuantityOfferView[] = [];
        for (const promotion of all) {
            const view = this.view(this.translator.translate(promotion, ctx));
            if (view) views.push(await this.withTargets(ctx, view));
        }
        return views;
    }

    async get(ctx: RequestContext, id: ID): Promise<QuantityOfferView | null> {
        const promotion = await this.find(ctx, id);
        const view = promotion && this.view(promotion);
        return view ? this.withTargets(ctx, view) : null;
    }

    async save(
        ctx: RequestContext,
        input: QuantityOfferInput,
    ): Promise<{ offer: QuantityOfferView | null; errors: FieldError[] }> {
        const existing = input.id ? await this.find(ctx, input.id) : null;
        if (input.id && !existing) return { offer: null, errors: [{ path: 'id', code: 'notFound' }] };
        const errors: FieldError[] = [];
        const name = cleanText(input.name ?? '');
        if (!name) errors.push({ path: 'name', code: 'required' });
        if ([...name].length > QUANTITY_OFFER_LIMITS.name) errors.push({ path: 'name', code: 'tooLong' });
        const parsed = parseQuantityOffer({
            scope: input.scope,
            priceType: input.priceType,
            productIds: input.productIds ?? [],
            collectionIds: input.collectionIds ?? [],
            options: (input.options ?? []).map(option => ({
                quantity: option.quantity,
                value: option.value,
                label: { bn: option.labelBn ?? '', en: option.labelEn ?? '' },
                isDefault: option.isDefault === true,
            })),
        });
        if (!parsed.ok) errors.push(...parsed.errors);
        const date = (path: 'startsAtDhaka' | 'endsAtDhaka') => {
            const typed = cleanText(input[path] ?? '');
            if (!typed) return null;
            const value = dhakaInputToDate(typed);
            if (!value) errors.push({ path, code: 'invalid' });
            return value;
        };
        const startsAt = date('startsAtDhaka');
        const endsAt = date('endsAtDhaka');
        if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
            errors.push({ path: 'endsAtDhaka', code: 'beforeStart' });
        }
        if (parsed.ok && !errors.length) {
            const targets = await this.targets(ctx, parsed.rules);
            if (targets.length !== parsed.rules.productIds.length + parsed.rules.collectionIds.length) {
                errors.push({
                    path: parsed.rules.scope === 'product' ? 'productIds' : 'collectionIds',
                    code: 'notFound',
                });
            }
        }
        if (!parsed.ok || errors.length) return { offer: null, errors };
        const values = {
            enabled: input.enabled ?? existing?.enabled ?? true,
            // Null clears a date (Vendure's input type only says "optional").
            startsAt: startsAt as Date | undefined,
            endsAt: endsAt as Date | undefined,
            ...toOperations(parsed.rules),
            // Shoppers see this name beside the discount at checkout.
            translations: [LanguageCode.bn, LanguageCode.en].map(languageCode => ({
                languageCode,
                name,
                description: '',
            })),
        };
        const saved = existing
            ? await this.promotions.updatePromotion(ctx, { id: existing.id, ...values })
            : await this.promotions.createPromotion(ctx, values);
        if (isGraphQlErrorResult(saved))
            return { offer: null, errors: [{ path: 'options', code: 'invalid' }] };
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: existing ? 'quantityOffer.updated' : 'quantityOffer.created',
                entityType: 'Promotion',
                entityId: saved.id,
                before: existing ? this.summary(existing) : null,
                after: this.summary(saved),
            }),
        );
        return { offer: await this.get(ctx, saved.id), errors: [] };
    }

    async setEnabled(ctx: RequestContext, id: ID, enabled: boolean): Promise<QuantityOfferView | null> {
        const promotion = await this.find(ctx, id);
        if (!promotion) return null;
        if (promotion.enabled !== enabled) {
            const saved = await this.promotions.updatePromotion(ctx, { id: promotion.id, enabled });
            if (isGraphQlErrorResult(saved)) return null;
            await this.events.publish(
                new BdActivityEvent(ctx, {
                    action: enabled ? 'quantityOffer.enabled' : 'quantityOffer.disabled',
                    entityType: 'Promotion',
                    entityId: promotion.id,
                    before: { enabled: promotion.enabled },
                    after: { enabled },
                }),
            );
        }
        return this.get(ctx, id);
    }

    /** Orders that used it keep their discount and its name. */
    async delete(ctx: RequestContext, id: ID): Promise<boolean> {
        const promotion = await this.find(ctx, id);
        if (!promotion) return false;
        await this.promotions.softDeletePromotion(ctx, promotion.id);
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'quantityOffer.deleted',
                entityType: 'Promotion',
                entityId: promotion.id,
                before: this.summary(promotion),
            }),
        );
        return true;
    }

    /** One of the promotions this screen manages. */
    private async find(ctx: RequestContext, id: ID): Promise<Promotion | null> {
        const promotion = await this.promotions.findOne(ctx, id);
        return promotion && !promotion.deletedAt && readOffer(promotion) ? promotion : null;
    }

    private summary(promotion: Promotion) {
        const rules = readOffer(promotion);
        return {
            name: promotion.name,
            enabled: promotion.enabled,
            scope: rules?.scope ?? null,
            priceType: rules?.priceType ?? null,
            options: (rules?.options ?? []).map(option => `${option.quantity}: ${option.value}`).join(', '),
            startsAt: promotion.startsAt?.toISOString() ?? null,
            endsAt: promotion.endsAt?.toISOString() ?? null,
        };
    }

    private view(promotion: Promotion): Omit<QuantityOfferView, 'targets'> | null {
        const rules = readOffer(promotion);
        if (!rules) return null;
        return {
            ...rules,
            id: promotion.id,
            name: promotion.name,
            enabled: promotion.enabled,
            startsAt: promotion.startsAt ?? null,
            endsAt: promotion.endsAt ?? null,
            startsAtDhaka: dateToDhakaInput(promotion.startsAt),
            endsAtDhaka: dateToDhakaInput(promotion.endsAt),
            status: couponStatus(
                {
                    enabled: promotion.enabled,
                    startsAt: promotion.startsAt,
                    endsAt: promotion.endsAt,
                    used: 0,
                },
                new Date(),
            ),
        };
    }

    private async withTargets(
        ctx: RequestContext,
        view: Omit<QuantityOfferView, 'targets'>,
    ): Promise<QuantityOfferView> {
        return { ...view, targets: await this.targets(ctx, view) };
    }

    /** The product or categories that still exist, with their names in the request's language. */
    private async targets(
        ctx: RequestContext,
        rules: Pick<QuantityOfferRules, 'productIds' | 'collectionIds'>,
    ) {
        const products = rules.productIds.length
            ? await this.connection.getRepository(ctx, Product).find({
                  where: { id: In(rules.productIds), deletedAt: IsNull() },
                  relations: { translations: true },
              })
            : [];
        const collections = rules.collectionIds.length
            ? await this.connection
                  .getRepository(ctx, Collection)
                  .find({ where: { id: In(rules.collectionIds) }, relations: { translations: true } })
            : [];
        return [
            ...products.map(row => ({ id: row.id, name: this.translator.translate(row, ctx).name })),
            ...collections.map(row => ({ id: row.id, name: this.translator.translate(row, ctx).name })),
        ];
    }
}
