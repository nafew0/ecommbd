import {
    COUPON_TYPES,
    type CouponType,
    parseBdMobile,
    type PromotionLine,
    promotionOutcome,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    Customer,
    type ID,
    Order,
    type OrderLine,
    ProductVariant,
    Promotion,
    PromotionService,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { DISCOUNT_ACTION_CODE, FREE_DELIVERY_ACTION_CODE, RULES_CONDITION_CODE } from './constants';
import type { CouponMiss } from './errors';

/** The rules of one coupon or automatic promotion, as kept in the promotion's condition. */
export interface StoredRules {
    type: CouponType;
    /** fixed and buyX: poisha off. percent: the percentage. */
    value: number;
    /** buyX: how many of the chosen products the cart needs. */
    buyQuantity: number;
    /** Poisha; 0: none. */
    minimumOrder: number;
    productIds: string[];
    collectionIds: string[];
    firstOrderOnly: boolean;
    /** Uses per customer, by phone; 0: no limit. */
    perPhoneLimit: number;
    /** Uses in total; 0: no limit. */
    totalLimit: number;
}

export type Evaluation =
    | {
          ok: true;
          rules: StoredRules;
          /** Poisha off each line (whole taka). */
          shares: Map<OrderLine, number>;
          total: number;
          freeDelivery: boolean;
      }
    | { ok: false; miss: CouponMiss; rules: StoredRules | null };

type Operation = { code: string; args: Array<{ name: string; value: string }> };

const ids = (value: string | undefined): string[] => {
    try {
        const parsed: unknown = JSON.parse(value || '[]');
        return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
        return [];
    }
};

/** The rules kept in a promotion made by our coupon screens; null for any other promotion. */
export function readRules(promotion: Pick<Promotion, 'conditions'>): StoredRules | null {
    const condition = (promotion.conditions as Operation[]).find(c => c.code === RULES_CONDITION_CODE);
    if (!condition) return null;
    const arg = (name: string) => condition.args.find(a => a.name === name)?.value;
    const type = COUPON_TYPES.find(t => t === arg('type'));
    if (!type) return null;
    const number = (name: string) => Number(arg(name)) || 0;
    return {
        type,
        value: number('value'),
        buyQuantity: number('buyQuantity'),
        minimumOrder: number('minimumOrder'),
        productIds: ids(arg('productIds')),
        collectionIds: ids(arg('collectionIds')),
        firstOrderOnly: arg('firstOrderOnly') === 'true',
        perPhoneLimit: number('perPhoneLimit'),
        totalLimit: number('totalLimit'),
    };
}

/** Rules → the condition and action a Vendure promotion is saved with. */
export function toOperations(rules: StoredRules) {
    const args: Record<keyof StoredRules, string> = {
        type: rules.type,
        value: String(rules.value),
        buyQuantity: String(rules.buyQuantity),
        minimumOrder: String(rules.minimumOrder),
        productIds: JSON.stringify(rules.productIds.map(String)),
        collectionIds: JSON.stringify(rules.collectionIds.map(String)),
        firstOrderOnly: String(rules.firstOrderOnly),
        perPhoneLimit: String(rules.perPhoneLimit),
        totalLimit: String(rules.totalLimit),
    };
    return {
        conditions: [
            {
                code: RULES_CONDITION_CODE,
                arguments: Object.entries(args).map(([name, value]) => ({ name, value })),
            },
        ],
        actions: [
            {
                code: rules.type === 'freeDelivery' ? FREE_DELIVERY_ACTION_CODE : DISCOUNT_ACTION_CODE,
                arguments: [],
            },
        ],
    };
}

export const NO_RULES: StoredRules = {
    type: 'fixed',
    value: 0,
    buyQuantity: 0,
    minimumOrder: 0,
    productIds: [],
    collectionIds: [],
    firstOrderOnly: false,
    perPhoneLimit: 0,
    totalLimit: 0,
};

/**
 * A promotion made with Vendure's own conditions (WooCommerce coupons imported before phase 26, or
 * one made in the Dashboard), read as our rules where it is one we can express: a percentage or a
 * fixed amount off the order, or free delivery, with at most a minimum order. Null for anything else.
 */
export function readVendureRules(
    promotion: Pick<Promotion, 'conditions' | 'actions' | 'usageLimit' | 'perCustomerUsageLimit'>,
): StoredRules | null {
    const conditions = promotion.conditions as Operation[];
    const actions = promotion.actions as Operation[];
    if (actions.length !== 1 || conditions.some(c => c.code !== 'minimum_order_amount')) return null;
    const action = actions[0]!;
    const arg = (operation: Operation | undefined, name: string) =>
        Number(operation?.args.find(a => a.name === name)?.value) || 0;
    const type: CouponType | null =
        action.code === 'order_percentage_discount'
            ? 'percent'
            : action.code === 'order_fixed_discount'
              ? 'fixed'
              : action.code === 'free_shipping'
                ? 'freeDelivery'
                : null;
    if (!type) return null;
    return {
        ...NO_RULES,
        type,
        value: type === 'freeDelivery' ? 0 : arg(action, 'discount'),
        minimumOrder: arg(conditions[0], 'amount'),
        perPhoneLimit: promotion.perCustomerUsageLimit ?? 0,
        totalLimit: promotion.usageLimit ?? 0,
    };
}

/**
 * Inside its dates right now. Vendure's "active promotions" are the enabled ones, whatever their
 * dates (it checks the dates itself when it applies one), so anything that compares promotions
 * must check them too: one that hasn't started or has ended is no rival.
 */
export function isLive(promotion: Pick<Promotion, 'startsAt' | 'endsAt'>, now = new Date()): boolean {
    return (
        (!promotion.startsAt || promotion.startsAt.getTime() <= now.getTime()) &&
        (!promotion.endsAt || promotion.endsAt.getTime() > now.getTime())
    );
}

const memos = new WeakMap<RequestContext, Map<string, Promise<unknown>>>();

/**
 * Works out what a coupon or automatic promotion gives on an order (roadmap phase 26). One place
 * for every rule, used by the promotion condition (so Vendure applies exactly this), by the shop's
 * "apply coupon" (to say why not) and by the admin. Written out in docs/decisions/promotions.md.
 */
@Injectable()
export class CouponRulesService {
    private rivals: Array<(ctx: RequestContext, order: Order) => Promise<number>> = [];

    constructor(
        private connection: TransactionalConnection,
        private promotions: PromotionService,
    ) {}

    /** Database answers that can't change during one request are asked once per request. */
    private memo<T>(ctx: RequestContext, key: string, load: () => Promise<T>): Promise<T> {
        let memo = memos.get(ctx);
        if (!memo) memos.set(ctx, (memo = new Map()));
        let value = memo.get(key) as Promise<T> | undefined;
        if (!value) memo.set(key, (value = load()));
        return value;
    }

    /**
     * @param options.phone The phone typed at checkout, before the order has its customer.
     * @param options.alone Leave out the "only the best automatic promotion" rule (used to compare them).
     */
    async evaluate(
        ctx: RequestContext,
        order: Order,
        promotion: Promotion,
        options: { phone?: string | null; alone?: boolean } = {},
    ): Promise<Evaluation> {
        const rules = readRules(promotion);
        if (!rules) return { ok: false, miss: 'UNKNOWN', rules };
        const miss = (reason: CouponMiss): Evaluation => ({ ok: false, miss: reason, rules });
        // A sales page prices its own packs and add-on (phase 16): nothing else is taken off there.
        if ((order.customFields as { salesPageOffer?: string | null }).salesPageOffer) {
            return miss('SALES_PAGE');
        }
        const lines = order.lines.filter(line => line.quantity > 0);
        const eligible = await this.eligibleLines(ctx, promotion, rules, lines);
        const outcome = promotionOutcome(
            rules,
            lines.map((line): PromotionLine => ({
                price: ctx.channel.pricesIncludeTax ? line.linePriceWithTax : line.linePrice,
                quantity: line.quantity,
                eligible: eligible.has(line),
            })),
        );
        if (outcome.miss) return miss(outcome.miss);
        if (rules.totalLimit && (await this.uses(ctx, promotion.id, order)) >= rules.totalLimit) {
            return miss('USED_UP');
        }
        if (rules.perPhoneLimit || rules.firstOrderOnly) {
            // Before the phone is known (a cart at checkout) the coupon stays; it is checked again
            // as soon as the order has its customer, and when the order is placed.
            const phone = await this.phoneOf(ctx, order, options.phone);
            if (phone && rules.firstOrderOnly && (await this.uses(ctx, null, order, phone)) > 0) {
                return miss('NOT_FIRST_ORDER');
            }
            if (
                phone &&
                rules.perPhoneLimit &&
                (await this.uses(ctx, promotion.id, order, phone)) >= rules.perPhoneLimit
            ) {
                return miss('CUSTOMER_LIMIT');
            }
        }
        // Automatic promotions that take money off the items don't add up: the largest one counts
        // (the older one when equal). A coupon and free delivery come on top.
        if (!options.alone && !promotion.couponCode && !outcome.freeDelivery) {
            for (const rival of await this.promotions.getActivePromotionsInChannel(ctx)) {
                if (rival.couponCode || String(rival.id) === String(promotion.id) || !isLive(rival)) continue;
                const other = await this.evaluate(ctx, order, rival, { ...options, alone: true });
                if (!other.ok || other.freeDelivery) continue;
                if (
                    other.total > outcome.total ||
                    (other.total === outcome.total && Number(rival.id) < Number(promotion.id))
                ) {
                    return miss('BETTER_OFFER');
                }
            }
            // The product page's quantity offers count as one more automatic offer (they win a tie).
            for (const rival of this.rivals) {
                const other = await rival(ctx, order);
                if (other > 0 && other >= outcome.total) return miss('BETTER_OFFER');
            }
        }
        return {
            ok: true,
            rules,
            shares: new Map(lines.map((line, index) => [line, outcome.shares[index] ?? 0])),
            total: outcome.total,
            freeDelivery: outcome.freeDelivery,
        };
    }

    /**
     * The most any one automatic promotion of ours takes off this order's items (0: none applies).
     * For other plugins' automatic offers (quantity offers), which give way to a larger one.
     */
    async bestAutomatic(ctx: RequestContext, order: Order): Promise<number> {
        let best = 0;
        for (const promotion of await this.promotions.getActivePromotionsInChannel(ctx)) {
            if (promotion.couponCode || !readRules(promotion) || !isLive(promotion)) continue;
            const result = await this.evaluate(ctx, order, promotion, { alone: true });
            if (result.ok && !result.freeDelivery) best = Math.max(best, result.total);
        }
        return best;
    }

    /**
     * Another plugin's automatic offer: what it takes off this order's items, in poisha. Our own
     * automatic promotions give way to it when it takes off as much or more.
     */
    registerRival(rival: (ctx: RequestContext, order: Order) => Promise<number>) {
        this.rivals.push(rival);
    }

    /** The lines the promotion is for: all of them, or those of its products and categories. */
    private async eligibleLines(
        ctx: RequestContext,
        promotion: Promotion,
        rules: StoredRules,
        lines: OrderLine[],
    ): Promise<Set<OrderLine>> {
        if (!rules.productIds.length && !rules.collectionIds.length) return new Set(lines);
        const variantIds = lines.map(line => String(line.productVariantId)).sort();
        if (!variantIds.length) return new Set();
        const matching = await this.memo(ctx, `targets:${promotion.id}:${variantIds.join(',')}`, async () => {
            const qb = this.connection
                .getRepository(ctx, ProductVariant)
                .createQueryBuilder('variant')
                .select('variant.id', 'id')
                .where('variant.id IN (:...variantIds)', { variantIds });
            const byProduct = 'variant.productId IN (:...productIds)';
            const byCollection =
                'variant.id IN (SELECT cv."productVariantId" FROM "collection_product_variants_product_variant" cv WHERE cv."collectionId" IN (:...collectionIds))';
            qb.andWhere(
                `(${[rules.productIds.length ? byProduct : '', rules.collectionIds.length ? byCollection : '']
                    .filter(Boolean)
                    .join(' OR ')})`,
                { productIds: rules.productIds, collectionIds: rules.collectionIds },
            );
            const rows = await qb.getRawMany<{ id: ID }>();
            return new Set(rows.map(row => String(row.id)));
        });
        return new Set(lines.filter(line => matching.has(String(line.productVariantId))));
    }

    /** The order's customer's phone, or the one typed at checkout. */
    private async phoneOf(ctx: RequestContext, order: Order, typed?: string | null): Promise<string | null> {
        const onOrder = order.customer?.customFields?.phone;
        if (onOrder) return onOrder;
        if (order.customerId) {
            const customer = await this.memo(ctx, `customer:${order.customerId}`, () =>
                this.connection.getRepository(ctx, Customer).findOne({ where: { id: order.customerId } }),
            );
            if (customer?.customFields?.phone) return customer.customFields.phone;
        }
        const parsed = typed ? parseBdMobile(typed) : null;
        return parsed?.ok ? parsed.phone.e164 : null;
    }

    /**
     * Placed orders, not cancelled, that used the promotion (any order when `promotionId` is null),
     * optionally of one phone. The order itself never counts; for an order that is already placed
     * (an edit), only orders placed before it do.
     */
    uses(ctx: RequestContext, promotionId: ID | null, order: Order, phone?: string): Promise<number> {
        return this.memo(ctx, `uses:${promotionId}:${order.id}:${phone ?? ''}`, () => {
            const qb = this.connection
                .getRepository(ctx, Order)
                .createQueryBuilder('order')
                .where('order.orderPlacedAt IS NOT NULL')
                .andWhere("order.state != 'Cancelled'")
                .andWhere('order.id != :orderId', { orderId: order.id });
            if (promotionId != null) {
                qb.innerJoin('order.promotions', 'promotion', 'promotion.id = :promotionId', { promotionId });
            }
            if (phone) {
                qb.innerJoin('order.customer', 'customer').andWhere('customer.customFields.phone = :phone', {
                    phone,
                });
            }
            if (order.orderPlacedAt) {
                qb.andWhere('order.orderPlacedAt < :placedAt', { placedAt: order.orderPlacedAt });
            }
            return qb.getCount();
        });
    }

    /** How many placed, not cancelled orders used each of these promotions (the admin's "used" column). */
    async useCounts(ctx: RequestContext, promotionIds: ID[]): Promise<Map<string, number>> {
        if (!promotionIds.length) return new Map();
        const rows = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .innerJoin('order.promotions', 'promotion')
            .select('promotion.id', 'id')
            .addSelect('COUNT(*)', 'uses')
            .where('promotion.id IN (:...promotionIds)', { promotionIds })
            .andWhere('order.orderPlacedAt IS NOT NULL')
            .andWhere("order.state != 'Cancelled'")
            .groupBy('promotion.id')
            .getRawMany<{ id: ID; uses: string }>();
        return new Map(rows.map(row => [String(row.id), Number(row.uses)]));
    }
}
