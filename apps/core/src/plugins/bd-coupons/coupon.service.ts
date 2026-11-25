import {
    COUPON_LIMITS,
    COUPON_TYPES,
    type CouponStatus,
    couponStatus,
    type CouponType,
    cleanText,
    dateToDhakaInput,
    dhakaInputToDate,
    isWholeTaka,
    normalizeCouponCode,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    Collection,
    EventBus,
    type ID,
    isGraphQlErrorResult,
    LanguageCode,
    Product,
    Promotion,
    PromotionService,
    RequestContext,
    TransactionalConnection,
    TranslatorService,
} from '@vendure/core';
import { In, IsNull } from 'typeorm';
import { BdActivityEvent } from '../bd-core';
import { WooMapping, WooSource } from '../woo-import/entities';
import { WooExtra } from '../woo-import/helper-entities';
import {
    CouponRulesService,
    NO_RULES,
    readRules,
    readVendureRules,
    type StoredRules,
    toOperations,
} from './coupon-rules.service';

export interface CouponInput {
    id?: ID | null;
    /** A WooCommerce coupon being reviewed: saving marks it as done. */
    wooId?: ID | null;
    automatic: boolean;
    code?: string | null;
    name?: string | null;
    type: string;
    value: number;
    buyQuantity?: number | null;
    minimumOrder?: number | null;
    productIds?: ID[] | null;
    collectionIds?: ID[] | null;
    firstOrderOnly?: boolean | null;
    perPhoneLimit?: number | null;
    totalLimit?: number | null;
    enabled?: boolean | null;
    /** `2026-11-25T23:59`, Dhaka time; empty: no date. */
    startsAtDhaka?: string | null;
    endsAtDhaka?: string | null;
}

export interface CouponView extends StoredRules {
    id: ID | null;
    wooId: ID | null;
    code: string | null;
    name: string;
    automatic: boolean;
    products: Array<{ id: ID; name: string }>;
    collections: Array<{ id: ID; name: string }>;
    used: number;
    enabled: boolean;
    startsAt: Date | null;
    endsAt: Date | null;
    startsAtDhaka: string;
    endsAtDhaka: string;
    status: CouponStatus;
    /** False: made elsewhere (the Dashboard) with rules our form can't show. */
    editable: boolean;
    /** A WooCommerce coupon's rules that couldn't be copied, for the merchant to look at. */
    reviewNotes: string[];
}

export interface FieldError {
    path: string;
    code: string;
}

export interface CouponListOptions {
    search?: string | null;
    /** coupon or automatic; anything else: both. */
    kind?: string | null;
    skip?: number | null;
    take?: number | null;
}

/** WooCommerce coupon fields we have no rule for; each is listed for the merchant when it is set. */
const WOO_UNMAPPED = [
    'excluded_product_ids',
    'excluded_product_categories',
    'email_restrictions',
    'individual_use',
    'exclude_sale_items',
    'maximum_amount',
    'limit_usage_to_x_items',
    'meta_data',
] as const;

const MAX_LISTED = 1000;

/**
 * Coupons and automatic promotions for the merchant admin (roadmap phase 26): a simple view of
 * Vendure promotions. Every rule is kept in one condition of ours (`StoredRules`); Vendure's own
 * per-customer and total limits are left empty, because ours count by phone and leave cancelled
 * orders out.
 */
@Injectable()
export class CouponService {
    constructor(
        private connection: TransactionalConnection,
        private promotions: PromotionService,
        private rules: CouponRulesService,
        private translator: TranslatorService,
        private events: EventBus,
    ) {}

    async list(
        ctx: RequestContext,
        options: CouponListOptions = {},
    ): Promise<{ items: CouponView[]; totalItems: number }> {
        const all = await this.connection.getRepository(ctx, Promotion).find({
            where: { deletedAt: IsNull(), channels: { id: ctx.channelId } },
            relations: { translations: true },
            order: { id: 'DESC' },
            take: MAX_LISTED,
        });
        const term = cleanText(options.search ?? '').toLowerCase();
        const shown = all
            .map(promotion => this.translator.translate(promotion, ctx))
            // Other plugins' own promotions (the sales page offer) are not the merchant's to manage here.
            .filter(promotion => readRules(promotion) || promotion.couponCode || readVendureRules(promotion))
            .filter(promotion =>
                options.kind === 'coupon'
                    ? !!promotion.couponCode
                    : options.kind === 'automatic'
                      ? !promotion.couponCode
                      : true,
            )
            .filter(
                promotion =>
                    !term ||
                    (promotion.couponCode ?? '').toLowerCase().includes(term) ||
                    promotion.name.toLowerCase().includes(term),
            );
        const used = await this.rules.useCounts(
            ctx,
            shown.map(promotion => promotion.id),
        );
        const items: CouponView[] = shown.map(promotion =>
            this.view(promotion, used.get(String(promotion.id)) ?? 0),
        );
        if (options.kind !== 'automatic') {
            const waiting = await this.wooWaiting(ctx);
            items.unshift(...waiting.filter(row => !term || (row.code ?? '').toLowerCase().includes(term)));
        }
        const skip = Math.max(0, options.skip ?? 0);
        const take = Math.min(Math.max(1, options.take ?? 25), 100);
        return { items: items.slice(skip, skip + take), totalItems: items.length };
    }

    async get(ctx: RequestContext, id: ID): Promise<CouponView | null> {
        const promotion = await this.find(ctx, id);
        if (!promotion) return null;
        const used = await this.rules.useCounts(ctx, [promotion.id]);
        return this.withTargets(ctx, this.view(promotion, used.get(String(promotion.id)) ?? 0));
    }

    /** A WooCommerce coupon that needs review, as a form to check and save. */
    async wooCoupon(ctx: RequestContext, wooId: ID): Promise<CouponView | null> {
        const row = (await this.wooWaiting(ctx)).find(item => String(item.wooId) === String(wooId));
        return row ? this.withTargets(ctx, row) : null;
    }

    async save(
        ctx: RequestContext,
        input: CouponInput,
    ): Promise<{ coupon: CouponView | null; errors: FieldError[] }> {
        const existing = input.id ? await this.find(ctx, input.id) : null;
        if (input.id && !existing) return { coupon: null, errors: [{ path: 'id', code: 'notFound' }] };
        // A coupon stays a coupon and an automatic promotion stays automatic: orders already count on it.
        const automatic = existing ? !existing.couponCode : !!input.automatic;
        const { rules, errors, code, name, startsAt, endsAt } = await this.check(
            ctx,
            input,
            automatic,
            existing,
        );
        if (errors.length) return { coupon: null, errors };
        const shown = name || code!;
        const values = {
            couponCode: automatic ? undefined : code!,
            enabled: input.enabled ?? existing?.enabled ?? true,
            startsAt: startsAt as Date | undefined,
            endsAt: endsAt as Date | undefined,
            // Ours count by phone and leave out cancelled orders (the rules): Vendure's stay empty.
            usageLimit: null as unknown as undefined,
            perCustomerUsageLimit: null as unknown as undefined,
            ...toOperations(rules),
            translations: [LanguageCode.bn, LanguageCode.en].map(languageCode => ({
                languageCode,
                name: shown,
                description: '',
            })),
        };
        const saved = existing
            ? await this.promotions.updatePromotion(ctx, { id: existing.id, ...values })
            : await this.promotions.createPromotion(ctx, values);
        if (isGraphQlErrorResult(saved)) return { coupon: null, errors: [{ path: 'type', code: 'invalid' }] };
        if (input.wooId && !existing) await this.markReviewed(ctx, input.wooId, saved.id);
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: existing ? 'coupon.updated' : 'coupon.created',
                entityType: 'Promotion',
                entityId: saved.id,
                before: existing ? this.summary(existing) : null,
                after: this.summary(saved),
            }),
        );
        return { coupon: await this.get(ctx, saved.id), errors: [] };
    }

    async setEnabled(ctx: RequestContext, id: ID, enabled: boolean): Promise<CouponView | null> {
        const promotion = await this.find(ctx, id);
        if (!promotion) return null;
        if (promotion.enabled !== enabled) {
            const saved = await this.promotions.updatePromotion(ctx, { id: promotion.id, enabled });
            if (isGraphQlErrorResult(saved)) return null;
            await this.events.publish(
                new BdActivityEvent(ctx, {
                    action: enabled ? 'coupon.enabled' : 'coupon.disabled',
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
                action: 'coupon.deleted',
                entityType: 'Promotion',
                entityId: promotion.id,
                before: this.summary(promotion),
            }),
        );
        return true;
    }

    /** One of the promotions this screen manages, in this channel. */
    private async find(ctx: RequestContext, id: ID): Promise<Promotion | null> {
        const promotion = await this.promotions.findOne(ctx, id);
        if (!promotion || promotion.deletedAt) return null;
        return readRules(promotion) || promotion.couponCode || readVendureRules(promotion) ? promotion : null;
    }

    private summary(promotion: Promotion) {
        const rules = readRules(promotion);
        return {
            code: promotion.couponCode ?? null,
            name: promotion.name,
            enabled: promotion.enabled,
            type: rules?.type ?? null,
            value: rules?.value ?? null,
            startsAt: promotion.startsAt?.toISOString() ?? null,
            endsAt: promotion.endsAt?.toISOString() ?? null,
        };
    }

    private async check(
        ctx: RequestContext,
        input: CouponInput,
        automatic: boolean,
        existing: Promotion | null,
    ) {
        const errors: FieldError[] = [];
        const fail = (path: string, code: string) => void errors.push({ path, code });
        const code = automatic ? null : normalizeCouponCode(input.code);
        const name = cleanText(input.name ?? '');
        if (!automatic && !code) fail('code', cleanText(input.code ?? '') ? 'invalid' : 'required');
        if (automatic && !name) fail('name', 'required');
        if ([...name].length > COUPON_LIMITS.name) fail('name', 'tooLong');
        if (code) {
            const taken = await this.connection
                .getRepository(ctx, Promotion)
                .createQueryBuilder('promotion')
                .innerJoin('promotion.channels', 'channel', 'channel.id = :channelId', {
                    channelId: ctx.channelId,
                })
                .where('promotion.deletedAt IS NULL')
                .andWhere('LOWER(promotion.couponCode) = LOWER(:code)', { code })
                .getMany();
            if (taken.some(promotion => String(promotion.id) !== String(existing?.id)))
                fail('code', 'duplicate');
        }
        const type = COUPON_TYPES.find(t => t === input.type) ?? null;
        if (!type) fail('type', 'invalid');
        const whole = (value: number | null | undefined, max: number) =>
            value == null || (Number.isSafeInteger(value) && value >= 0 && value <= max);
        const amount = (value: number | null | undefined) =>
            whole(value, COUPON_LIMITS.maxAmount) && isWholeTaka(value ?? 0);
        let value = 0;
        if (type === 'percent') {
            value = Number(input.value);
            // At most two decimals (7.5%, 12.25%).
            if (!(value > 0 && value <= 100) || Math.round(value * 100) !== value * 100)
                fail('value', 'invalid');
        } else if (type === 'fixed' || type === 'buyX') {
            value = Number(input.value);
            if (!amount(value) || value <= 0) fail('value', 'invalid');
        }
        const buyQuantity = type === 'buyX' ? (input.buyQuantity ?? 0) : 0;
        if (type === 'buyX' && !(whole(buyQuantity, COUPON_LIMITS.maxQuantity) && buyQuantity >= 1)) {
            fail('buyQuantity', 'invalid');
        }
        if (!amount(input.minimumOrder)) fail('minimumOrder', 'invalid');
        if (!whole(input.perPhoneLimit, COUPON_LIMITS.maxUses)) fail('perPhoneLimit', 'invalid');
        if (!whole(input.totalLimit, COUPON_LIMITS.maxUses)) fail('totalLimit', 'invalid');
        const productIds = [...new Set((input.productIds ?? []).map(String))];
        const collectionIds = [...new Set((input.collectionIds ?? []).map(String))];
        if (productIds.length > COUPON_LIMITS.targets) fail('productIds', 'tooMany');
        if (collectionIds.length > COUPON_LIMITS.targets) fail('collectionIds', 'tooMany');
        if (!errors.length) {
            const targets = await this.targets(ctx, productIds, collectionIds);
            if (targets.products.length !== productIds.length) fail('productIds', 'notFound');
            if (targets.collections.length !== collectionIds.length) fail('collectionIds', 'notFound');
        }
        const date = (path: 'startsAtDhaka' | 'endsAtDhaka') => {
            const typed = cleanText(input[path] ?? '');
            if (!typed) return null;
            const parsed = dhakaInputToDate(typed);
            if (!parsed) fail(path, 'invalid');
            return parsed;
        };
        const startsAt = date('startsAtDhaka');
        const endsAt = date('endsAtDhaka');
        if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) fail('endsAtDhaka', 'beforeStart');
        const rules: StoredRules = {
            type: type ?? 'fixed',
            value,
            buyQuantity,
            minimumOrder: input.minimumOrder ?? 0,
            productIds,
            collectionIds,
            firstOrderOnly: !!input.firstOrderOnly,
            perPhoneLimit: input.perPhoneLimit ?? 0,
            totalLimit: input.totalLimit ?? 0,
        };
        return { rules, errors, code, name, startsAt, endsAt };
    }

    private view(promotion: Promotion, used: number): CouponView {
        const own = readRules(promotion);
        const rules = own ?? readVendureRules(promotion);
        const state = {
            enabled: promotion.enabled,
            startsAt: promotion.startsAt,
            endsAt: promotion.endsAt,
            used,
            totalLimit: rules?.totalLimit,
        };
        return {
            ...(rules ?? NO_RULES),
            id: promotion.id,
            wooId: null,
            code: promotion.couponCode || null,
            name: promotion.name,
            automatic: !promotion.couponCode,
            products: [],
            collections: [],
            used,
            enabled: promotion.enabled,
            startsAt: promotion.startsAt ?? null,
            endsAt: promotion.endsAt ?? null,
            startsAtDhaka: dateToDhakaInput(promotion.startsAt),
            endsAtDhaka: dateToDhakaInput(promotion.endsAt),
            status: couponStatus(state, new Date()),
            editable: !!rules,
            reviewNotes: [],
        };
    }

    private async withTargets(ctx: RequestContext, view: CouponView): Promise<CouponView> {
        return { ...view, ...(await this.targets(ctx, view.productIds, view.collectionIds)) };
    }

    /** The products and categories that still exist, with their names in the request's language. */
    private async targets(ctx: RequestContext, productIds: string[], collectionIds: string[]) {
        const named = <T extends Product | Collection>(rows: T[]) =>
            rows.map(row => {
                const translated = this.translator.translate(row as Product, ctx);
                return { id: row.id, name: translated.name };
            });
        const products = productIds.length
            ? await this.connection.getRepository(ctx, Product).find({
                  where: { id: In(productIds), deletedAt: IsNull() },
                  relations: { translations: true },
              })
            : [];
        const collections = collectionIds.length
            ? await this.connection
                  .getRepository(ctx, Collection)
                  .find({ where: { id: In(collectionIds) }, relations: { translations: true } })
            : [];
        return { products: named(products), collections: named(collections) };
    }

    /**
     * WooCommerce coupons whose rules the import couldn't copy (phase 22 kept them, and made no
     * coupon): each is shown as "needs review" with what does map filled in, until the merchant
     * saves it as a coupon here.
     */
    private async wooWaiting(ctx: RequestContext): Promise<CouponView[]> {
        const sources = await this.connection
            .getRepository(ctx, WooSource)
            .find({ where: { channelId: Number(ctx.channelId) } as never });
        if (!sources.length) return [];
        const sourceIds = sources.map(source => Number(source.id));
        const extras = await this.connection
            .getRepository(ctx, WooExtra)
            .find({ where: { sourceId: In(sourceIds), kind: 'coupons' }, order: { id: 'DESC' }, take: 500 });
        if (!extras.length) return [];
        const mappings = await this.connection
            .getRepository(ctx, WooMapping)
            .find({ where: { sourceId: In(sourceIds), kind: In(['coupons', 'products', 'categories']) } });
        const target = (sourceId: number, kind: string, key: unknown) =>
            mappings.find(m => m.sourceId === sourceId && m.kind === kind && m.sourceKey === String(key))
                ?.targetId ?? null;
        const waiting: CouponView[] = [];
        for (const extra of extras) {
            if (target(extra.sourceId, 'coupons', extra.sourceKey)) continue;
            const row = extra.data as Record<string, unknown>;
            const list = (key: string) => (Array.isArray(row[key]) ? (row[key] as unknown[]) : []);
            const taka = (value: unknown) => {
                const amount = Math.round(Number(value) * 100);
                return Number.isSafeInteger(amount) && amount > 0 ? amount : 0;
            };
            const notes: string[] = WOO_UNMAPPED.filter(key => {
                const value = row[key];
                return Array.isArray(value) ? value.length > 0 : !!value && Number(value) !== 0;
            });
            const type: CouponType =
                row.discount_type === 'percent'
                    ? 'percent'
                    : row.free_shipping && !Number(row.amount)
                      ? 'freeDelivery'
                      : 'fixed';
            if (!['percent', 'fixed_cart'].includes(String(row.discount_type))) notes.push('discount_type');
            if (row.free_shipping && type !== 'freeDelivery') notes.push('free_shipping');
            const mapped = (key: string, kind: string) => {
                const found = list(key).map(id => target(extra.sourceId, kind, id));
                if (found.some(id => !id)) notes.push(key);
                return found.filter((id): id is string => !!id);
            };
            const usedBefore = Number(row.usage_count) > 0 ? Number(row.usage_count) : 0;
            const limit = Number(row.usage_limit) > 0 ? Number(row.usage_limit) : 0;
            const expires = typeof row.date_expires_gmt === 'string' ? row.date_expires_gmt : '';
            const endsAt =
                expires && !expires.startsWith('0000-') ? new Date(`${expires.replace(/Z$/, '')}Z`) : null;
            const validEnd = endsAt && !Number.isNaN(endsAt.getTime()) ? endsAt : null;
            const code = normalizeCouponCode(String(row.code ?? ''));
            if (!code) notes.push('code');
            waiting.push({
                ...NO_RULES,
                type,
                value: type === 'percent' ? Number(row.amount) || 0 : type === 'fixed' ? taka(row.amount) : 0,
                minimumOrder: taka(row.minimum_amount),
                productIds: mapped('product_ids', 'products'),
                collectionIds: mapped('product_categories', 'categories'),
                perPhoneLimit: Number(row.usage_limit_per_user) > 0 ? Number(row.usage_limit_per_user) : 0,
                // What it has left: WooCommerce's own uses are taken off (as phase 22 does).
                totalLimit: limit ? Math.max(1, limit - usedBefore) : 0,
                id: null,
                wooId: extra.id,
                code: code ?? String(row.code ?? '').slice(0, COUPON_LIMITS.codeMax),
                name: String(row.code ?? ''),
                automatic: false,
                products: [],
                collections: [],
                used: 0,
                enabled: false,
                startsAt: null,
                endsAt: validEnd,
                startsAtDhaka: '',
                endsAtDhaka: dateToDhakaInput(validEnd),
                status: 'needsReview',
                editable: true,
                reviewNotes: notes,
            });
        }
        return waiting;
    }

    /** The reviewed WooCommerce coupon now has its coupon here; a later import leaves it alone. */
    private async markReviewed(ctx: RequestContext, wooId: ID, promotionId: ID) {
        const extra = await this.connection.getRepository(ctx, WooExtra).findOne({ where: { id: wooId } });
        if (!extra || extra.kind !== 'coupons') return;
        const repo = this.connection.getRepository(ctx, WooMapping);
        const current = await repo.findOneBy({
            sourceId: extra.sourceId,
            kind: 'coupons',
            sourceKey: extra.sourceKey,
        });
        await repo.save(
            new WooMapping({
                ...current,
                sourceId: extra.sourceId,
                kind: 'coupons',
                sourceKey: extra.sourceKey,
                targetId: String(promotionId),
                digest: current?.digest ?? 'reviewed',
                metadata: { ...(current?.metadata ?? {}), reviewed: true },
            }),
        );
    }
}
