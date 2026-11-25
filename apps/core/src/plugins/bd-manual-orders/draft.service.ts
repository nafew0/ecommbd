import { cleanText, parseBdMobile } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
    CustomerService,
    type ID,
    isGraphQlErrorResult,
    Order,
    OrderService,
    ProductVariant,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { PhoneCustomerService } from '../bd-checkout';
import { canSeeContacts, hidePhone } from '../bd-core';
import { DRAFT_EXPIRY_DAYS } from './constants';
import { BdManualOrderError } from './errors';
import type { ManualOrderInput } from './manual-order.service';

/** What the phone-order form is filled with: from a saved draft, or from an order being duplicated. */
export interface OrderPrefill {
    name: string | null;
    phone: string | null;
    alternatePhone: string | null;
    districtId: string | null;
    thanaId: string | null;
    area: string | null;
    streetLine1: string | null;
    landmark: string | null;
    lines: Array<{ variantId: ID; name: string; quantity: number; unitPrice: number | null }>;
}

export interface ManualDraft {
    id: ID;
    updatedAt: Date;
    /** When the daily clean-up deletes it (7 days after it was last saved). */
    expiresAt: Date;
    itemCount: number;
    /** The items at today's prices; delivery is worked out when the draft is opened. */
    subTotal: number;
    prefill: OrderPrefill;
    /** The rest of the form: discount, coupon, payment, source, note and switches. */
    rest: Record<string, unknown>;
}

const MAX_LINES = 50;
const MAX_QUANTITY = 1000;
const MAX_DRAFT_BYTES = 20_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Draft orders (roadmap phase 26): a phone order saved before it is finished. A draft is a
 * Vendure draft order holding the lines (no stock is kept for it) and the form as staff left it;
 * nothing is checked until it is placed, which is the normal `createBdManualOrder` with the draft's
 * id. Drafts not touched for 7 days are deleted by phase 05's daily clean-up.
 */
@Injectable()
export class ManualDraftService {
    constructor(
        private connection: TransactionalConnection,
        private orders: OrderService,
        private customers: CustomerService,
        private moduleRef: ModuleRef,
    ) {}

    async save(
        ctx: RequestContext,
        input: ManualOrderInput,
        draftId?: ID | null,
    ): Promise<ManualDraft | BdManualOrderError> {
        const lines = input.lines ?? [];
        if (lines.length > MAX_LINES) return new BdManualOrderError('NO_ITEMS');
        for (const line of lines) {
            if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_QUANTITY) {
                return new BdManualOrderError('INVALID_QUANTITY');
            }
        }
        // Something to come back to: a product, a name or a number.
        if (
            !lines.length &&
            !cleanText(input.customer?.name ?? '') &&
            !cleanText(input.customer?.phone ?? '')
        ) {
            return new BdManualOrderError('NO_ITEMS');
        }
        const { draftId: _draftId, shippingMethodId: _shippingMethodId, ...form } = input;
        const stored = JSON.stringify(form);
        if (stored.length > MAX_DRAFT_BYTES) return new BdManualOrderError('INVALID_ADDRESS', ['note']);
        const parsed = parseBdMobile(input.customer?.phone ?? '');
        const customer = parsed.ok
            ? await this.moduleRef
                  .get(PhoneCustomerService, { strict: false })
                  .findByPhone(ctx, parsed.phone.e164)
            : null;
        const id = await this.connection.withTransaction(ctx, async txCtx => {
            if (draftId) {
                const old = await this.find(txCtx, draftId);
                if (!old) return null;
                await this.orders.deleteOrder(txCtx, old.id);
            }
            const draft = await this.orders.createDraft(txCtx);
            const variants = this.connection.getRepository(txCtx, ProductVariant);
            for (const line of lines) {
                // A product that is gone or sold out stays in the saved form; placing the order says so.
                const variant = await variants.findOne({ where: { id: line.variantId } });
                if (!variant || variant.deletedAt) continue;
                await this.orders.addItemToOrder(txCtx, draft.id, line.variantId, line.quantity);
            }
            if (customer) {
                const found = await this.customers.findOne(txCtx, customer.id);
                if (found) await this.orders.addCustomerToOrder(txCtx, draft.id, found);
            }
            await this.connection
                .getRepository(txCtx, Order)
                .update(draft.id, { customFields: { draftInput: stored, source: 'other' } });
            return draft.id;
        });
        if (!id) return new BdManualOrderError('DRAFT_NOT_FOUND');
        return (await this.get(ctx, id))!;
    }

    async list(
        ctx: RequestContext,
        page: { skip?: number | null; take?: number | null },
    ): Promise<{ items: ManualDraft[]; totalItems: number }> {
        const [rows, totalItems] = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .innerJoin('order.channels', 'channel', 'channel.id = :channelId', { channelId: ctx.channelId })
            .where("order.state = 'Draft'")
            .andWhere('order.customFields.draftInput IS NOT NULL')
            .orderBy('order.updatedAt', 'DESC')
            .addOrderBy('order.id', 'DESC')
            .skip(Math.max(0, page.skip ?? 0))
            .take(Math.min(Math.max(1, page.take ?? 25), 100))
            .getManyAndCount();
        const items: ManualDraft[] = [];
        for (const row of rows) {
            const draft = await this.get(ctx, row.id);
            if (draft) items.push(draft);
        }
        return { items, totalItems };
    }

    async get(ctx: RequestContext, id: ID): Promise<ManualDraft | null> {
        const draft = await this.find(ctx, id);
        if (!draft) return null;
        const order = (await this.orders.findOne(ctx, draft.id))!;
        let form: Partial<ManualOrderInput> = {};
        try {
            form = JSON.parse(draft.customFields.draftInput ?? '{}') as Partial<ManualOrderInput>;
        } catch {
            // An unreadable form: the draft still lists, with the lines Vendure holds.
        }
        const { customer, address, lines, ...rest } = form;
        const nameOf = (variantId: ID) =>
            order.lines.find(line => String(line.productVariantId) === String(variantId))?.productVariant
                ?.name ?? '';
        const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
        return {
            id: draft.id,
            updatedAt: draft.updatedAt,
            expiresAt: new Date(draft.updatedAt.getTime() + DRAFT_EXPIRY_DAYS * DAY_MS),
            itemCount: (lines ?? []).reduce((sum, line) => sum + line.quantity, 0),
            subTotal: order.subTotalWithTax,
            prefill: {
                name: text(customer?.name),
                // Staff who see masked numbers (phase 24) see them masked here too.
                phone: hidePhone(ctx, text(customer?.phone)),
                alternatePhone: hidePhone(ctx, text(customer?.alternatePhone)),
                districtId: text(address?.districtId),
                thanaId: text(address?.thanaId),
                area: text(address?.area),
                streetLine1: text(address?.streetLine1),
                landmark: text(address?.landmark),
                lines: (lines ?? []).map(line => ({
                    variantId: line.variantId,
                    name: nameOf(line.variantId),
                    quantity: line.quantity,
                    unitPrice: line.unitPrice ?? null,
                })),
            },
            rest,
        };
    }

    async delete(ctx: RequestContext, id: ID): Promise<boolean> {
        const draft = await this.find(ctx, id);
        if (!draft) return false;
        const deleted = await this.orders.deleteOrder(ctx, draft.id);
        return !isGraphQlErrorResult(deleted);
    }

    /**
     * An order's customer, address and items, to start a new phone order from (duplicate). Prices
     * and stock are today's: the form looks each product up again. Removed lines are left out.
     */
    async duplicate(ctx: RequestContext, orderId: ID): Promise<OrderPrefill | null> {
        const order = await this.orders.findOne(ctx, orderId);
        if (!order || !order.orderPlacedAt) return null;
        const address = order.shippingAddress ?? {};
        const fields = (address.customFields ?? {}) as Record<string, string | null | undefined>;
        const contacts = canSeeContacts(ctx);
        const phone = address.phoneNumber ?? order.customer?.customFields?.phone ?? null;
        return {
            name: address.fullName ?? order.customer?.firstName ?? null,
            // Without the right to see numbers the form starts without one (a masked one is no use in it).
            phone: contacts ? phone : null,
            alternatePhone: contacts ? (fields.alternatePhone ?? null) : null,
            districtId: fields.districtId ?? null,
            thanaId: fields.thanaId ?? null,
            area: fields.area ?? null,
            streetLine1: address.streetLine1 ?? null,
            landmark: fields.landmark ?? null,
            lines: order.lines
                .filter(line => line.quantity > 0 && !line.productVariant?.deletedAt)
                .map(line => ({
                    variantId: line.productVariantId,
                    name: line.productVariant?.name ?? '',
                    quantity: line.quantity,
                    unitPrice: null,
                })),
        };
    }

    /** A draft saved by this service, in this channel (never a Dashboard draft or a cart). */
    private async find(ctx: RequestContext, id: ID): Promise<Order | null> {
        const draft = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .innerJoin('order.channels', 'channel', 'channel.id = :channelId', { channelId: ctx.channelId })
            .where('order.id = :id', { id })
            .andWhere("order.state = 'Draft'")
            .andWhere('order.customFields.draftInput IS NOT NULL')
            .getOne();
        return draft ?? null;
    }
}
