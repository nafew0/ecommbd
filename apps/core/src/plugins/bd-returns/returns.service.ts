import {
    bdStatusOf,
    cleanText,
    dhakaDateKey,
    exchangeDeliveryCharge,
    formatOrderNumber,
    isReturnReason,
    isWholeTaka,
    normalizeOrderNumberSearch,
    RETURN_LIMITS,
    returnWindowPassed,
    type ReturnKind,
    textLength,
    validReturnSplit,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
    EventBus,
    FulfillmentLine,
    type ID,
    isGraphQlErrorResult,
    Logger,
    Order,
    OrderLine,
    OrderService,
    Payment,
    Refund,
    RequestContext,
    TransactionalConnection,
    TranslatorService,
    UserInputError,
} from '@vendure/core';
import { In } from 'typeorm';
import { AccountService, AccountSettingsService, insertTransaction } from '../bd-accounts';
import { StockService } from '../bd-catalog';
import { CustomerStatsService } from '../bd-checkout/customer-stats.service';
import { BdActivityEvent } from '../bd-core';
import { ManualOrderService } from '../bd-manual-orders';
import { OrderSettingsService, settledAmount } from '../bd-orders';
import { BdCourierBooking } from '../couriers/entities';
import { COD_METHOD_CODE, PaymentChecksService, RETURN_REFUND_REASON } from '../payments-bd';
import { loggerCtx, RETURN_SEQUENCE } from './constants';
import { BdOrderReturn, type ReturnRecordLine } from './entities';
import type { ReturnMessage } from './i18n';

const refuse = (code: ReturnMessage) => new UserInputError(`message.bd-returns.${code}`);

export interface ReceiveInput {
    returnId: ID;
    lines: Array<{ orderLineId: ID; restock: number; damaged: number; branchId?: ID | null }>;
    reason: string;
    returnCharge?: number | null;
    note?: string | null;
}

export interface PartialDeliveryInput {
    orderId: ID;
    lines: Array<{ orderLineId: ID; delivered: number }>;
    /** Poisha: what the courier collected for what the customer kept. */
    collected: number;
    note?: string | null;
}

export interface ReturnItemsInput {
    orderId: ID;
    lines: Array<{ orderLineId: ID; quantity: number }>;
    /** Poisha the customer is owed back; a pending refund is recorded for it. */
    refundAmount: number;
    reason: string;
    note?: string | null;
    /** Staff confirm the goods really came back (a delivered order is being reversed). */
    confirm: boolean;
    /** Staff accept a return that comes after the store's return window. */
    confirmLate?: boolean | null;
    /** Why a late return is accepted (phase 27): required then, written in the order's timeline. */
    lateReason?: string | null;
}

export interface ExchangeInput {
    orderId: ID;
    lines: Array<{ variantId: ID; quantity: number; unitPrice?: number | null }>;
    note?: string | null;
}

/**
 * Returns and exchanges (roadmap phase 25).
 *
 * - A return record (`BdOrderReturn`) is made when goods start their way back: the order is marked
 *   Returned (by staff or the courier), a partial delivery is recorded, or items of a delivered
 *   order are returned.
 * - Staff receive it in "Returned parcels" (scan the sticker): each unit is restocked, at the
 *   branch its sale came out of or one they choose, or written off as damaged. Receiving twice
 *   changes nothing.
 * - Money follows phase 08's rules: nothing is ever refunded by itself. A pending refund ("refund
 *   due") is recorded and staff complete it.
 */
@Injectable()
export class ReturnsService {
    constructor(
        private connection: TransactionalConnection,
        private orderService: OrderService,
        private stock: StockService,
        private settings: OrderSettingsService,
        private translator: TranslatorService,
        private events: EventBus,
        private moduleRef: ModuleRef,
    ) {}

    // ── Reading ─────────────────────────────────────────────────────────────────────────────

    /** Parcels on their way back, oldest first; `received` shows the latest received ones instead. */
    async list(ctx: RequestContext, options: { status?: string | null; take?: number | null }) {
        const status = options.status === 'received' ? 'received' : 'awaiting';
        const records = await this.connection.getRepository(ctx, BdOrderReturn).find({
            where: { status },
            order: status === 'awaiting' ? { createdAt: 'ASC' } : { receivedAt: 'DESC' },
            take: Math.min(Math.max(options.take ?? 100, 1), 200),
        });
        return this.views(ctx, records);
    }

    async forOrder(ctx: RequestContext, orderId: ID) {
        const order = await this.connection.getRepository(ctx, Order).findOne({ where: { id: orderId } });
        if (!order?.orderPlacedAt) throw refuse('order-not-found');
        const records = await this.connection
            .getRepository(ctx, BdOrderReturn)
            .find({ where: { orderId: order.id }, order: { createdAt: 'ASC' } });
        const { returns } = await this.settings.get(ctx);
        const deliveredAt = await this.deliveredAt(ctx, order.id);
        const fields = order.customFields;
        const linked = await this.connection.getRepository(ctx, Order).find({
            where: [
                ...(fields.replacementOfId ? [{ id: fields.replacementOfId }] : []),
                { customFields: { replacementOfId: Number(order.id) } },
            ],
            order: { id: 'ASC' },
        });
        const ref = (other: Order) => ({
            orderId: other.id,
            orderNumber: other.customFields.orderNumber ?? other.code,
            status: bdStatusOf(other.state),
        });
        return {
            returns: await this.views(ctx, records),
            replacementOf:
                linked.filter(other => String(other.id) === String(fields.replacementOfId)).map(ref)[0] ??
                null,
            replacements: linked
                .filter(other => String(other.id) !== String(fields.replacementOfId))
                .map(ref),
            deliveredAt,
            returnWindowDays: returns.returnWindowDays,
            returnWindowPassed: returnWindowPassed(deliveredAt, returns.returnWindowDays),
            keptTotal: fields.keptTotal ?? null,
        };
    }

    /**
     * What a scan or a typed code points at: a consignment ID or tracking code, our order number,
     * or a return number. Says what to do next: receive, already received, or not marked returned yet.
     */
    async lookup(ctx: RequestContext, input: string) {
        const code = cleanText(input).slice(0, 80);
        if (!code) return { state: 'unknown', order: null, returns: [] };
        const orderId = await this.findOrderId(ctx, code);
        if (!orderId) return { state: 'unknown', order: null, returns: [] };
        const order = await this.connection
            .getRepository(ctx, Order)
            .findOneOrFail({ where: { id: orderId } });
        const records = await this.connection
            .getRepository(ctx, BdOrderReturn)
            .find({ where: { orderId }, order: { createdAt: 'ASC' } });
        const awaiting = records.filter(record => record.status === 'awaiting');
        const views = await this.views(ctx, awaiting.length ? awaiting : records.slice(-1));
        return {
            state: awaiting.length ? 'awaiting' : records.length ? 'received' : 'notReturned',
            order: views[0]?.order ?? (await this.orderSummary(ctx, order)),
            returns: views,
        };
    }

    private async findOrderId(ctx: RequestContext, code: string): Promise<ID | null> {
        const record = await this.connection
            .getRepository(ctx, BdOrderReturn)
            .findOne({ where: { returnNumber: code.toUpperCase() } });
        if (record) return record.orderId;
        const bookings = this.connection.getRepository(ctx, BdCourierBooking);
        const booking = await bookings
            .createQueryBuilder('booking')
            .where('LOWER(booking.consignmentId) = :code OR LOWER(booking.trackingCode) = :code', {
                code: code.toLowerCase(),
            })
            .orderBy('booking.id', 'DESC')
            .getOne();
        if (booking) return booking.orderId;
        const orders = this.connection.getRepository(ctx, Order);
        const number = normalizeOrderNumberSearch(code);
        const order =
            (number && (await orders.findOne({ where: { customFields: { orderNumber: number } } }))) ||
            (await orders.findOne({ where: { code: code.toUpperCase() } }));
        return order?.orderPlacedAt ? order.id : null;
    }

    // ── Receiving ───────────────────────────────────────────────────────────────────────────

    /**
     * Receives a returned parcel: per item, how many go back on the shelf and how many are
     * damaged, why it came back, and what the courier charged. A return already received is
     * given back as it is (`alreadyReceived`): nothing moves twice.
     */
    async receive(ctx: RequestContext, input: ReceiveInput) {
        if (!isReturnReason(input.reason)) throw refuse('invalid-reason');
        const note = cleanText(input.note ?? '');
        if (textLength(note) > RETURN_LIMITS.note) throw refuse('note-too-long');
        const charge = input.returnCharge ?? null;
        if (
            charge != null &&
            (!Number.isSafeInteger(charge) ||
                charge < 0 ||
                charge > RETURN_LIMITS.maxCharge ||
                !isWholeTaka(charge))
        ) {
            throw refuse('invalid-charge');
        }
        const result = await this.connection.withTransaction(ctx, async txCtx => {
            const repo = this.connection.getRepository(txCtx, BdOrderReturn);
            const record = await repo
                .createQueryBuilder('ret')
                .setLock('pessimistic_write')
                .where('ret.id = :id', { id: input.returnId })
                .getOne();
            if (!record) throw refuse('return-not-found');
            if (record.status === 'received') return { record, alreadyReceived: true };
            const order = await this.lockOrder(txCtx, record.orderId);
            const label = `${record.returnNumber} · ${order.customFields.orderNumber ?? order.code}`;
            const lines = await this.connection
                .getRepository(txCtx, OrderLine)
                .find({ where: { id: In(record.lines.map(line => line.line)) } });
            let damagedCost: number | null = 0;
            const received: ReturnRecordLine[] = [];
            for (const expected of record.lines) {
                const given = input.lines.find(line => String(line.orderLineId) === expected.line);
                const split = {
                    quantity: expected.quantity,
                    restock: given?.restock ?? -1,
                    damaged: given?.damaged ?? -1,
                };
                if (!given || !validReturnSplit(split)) throw refuse('invalid-split');
                const places = given.branchId
                    ? [{ locationId: given.branchId as ID | null, out: expected.quantity }]
                    : await this.saleLocations(txCtx, expected.line, order);
                // Restocked units go back where their sale came out of, in the order they left.
                let left = given.restock;
                for (const [index, place] of places.entries()) {
                    const here = index === places.length - 1 ? left : Math.min(left, place.out);
                    if (here <= 0) continue;
                    left -= here;
                    await this.stock.adjust(txCtx, {
                        variantId: expected.variant,
                        change: here,
                        reason: 'returned',
                        note: label,
                        stockLocationId: place.locationId,
                    });
                }
                if (given.damaged > 0) {
                    // Came back, then written off: both movements stay in the stock history.
                    const at = places[0]!.locationId;
                    await this.stock.adjust(txCtx, {
                        variantId: expected.variant,
                        change: given.damaged,
                        reason: 'returned',
                        note: label,
                        stockLocationId: at,
                    });
                    await this.stock.adjust(txCtx, {
                        variantId: expected.variant,
                        change: -given.damaged,
                        reason: 'damaged',
                        note: label,
                        stockLocationId: at,
                    });
                    const line = lines.find(candidate => String(candidate.id) === expected.line);
                    const unitCost = line?.customFields.unitCost ?? null;
                    damagedCost =
                        damagedCost == null || unitCost == null
                            ? null
                            : damagedCost + unitCost * given.damaged;
                    if (line) {
                        await this.setLineFields(txCtx, line.id, {
                            damagedQuantity: (line.customFields.damagedQuantity ?? 0) + given.damaged,
                        });
                    }
                }
                received.push({
                    ...expected,
                    restocked: given.restock,
                    damaged: given.damaged,
                    branch: given.branchId ? String(given.branchId) : null,
                });
            }
            const now = new Date();
            record.status = 'received';
            record.reason = input.reason;
            record.note = note || record.note;
            record.returnCharge = charge;
            record.lines = received;
            record.damagedCost = damagedCost;
            record.receivedAt = now;
            record.receivedDay = dhakaDateKey(now);
            record.receivedBy = await this.staffName(txCtx);
            await repo.save(record);
            const stillAwaiting = await repo.count({
                where: { orderId: record.orderId, status: 'awaiting' },
            });
            const returnFee = charge
                ? (order.customFields.courierReturnFee ?? 0) + charge
                : order.customFields.courierReturnFee;
            await this.setOrderFields(txCtx, order.id, {
                returnStockRestored: stillAwaiting === 0,
                ...(charge ? { courierReturnFee: returnFee } : {}),
            });
            if (charge) await this.postReturnCharge(txCtx, order, returnFee ?? charge, record.returnNumber);
            const restocked = received.reduce((sum, line) => sum + line.restocked, 0);
            const damaged = received.reduce((sum, line) => sum + line.damaged, 0);
            await this.orderService.addNoteToOrder(txCtx, {
                id: order.id,
                isPublic: false,
                note: `Return ${record.returnNumber} received: ${restocked} restocked, ${damaged} damaged (${input.reason})${charge ? `, return charge ${charge / 100}` : ''}`,
            });
            await this.events.publish(
                new BdActivityEvent(txCtx, {
                    action: 'return.received',
                    entityType: 'Order',
                    entityId: order.id,
                    after: {
                        returnNumber: record.returnNumber,
                        orderNumber: order.customFields.orderNumber ?? order.code,
                        restocked,
                        damaged,
                        reason: input.reason,
                        returnCharge: charge,
                    },
                }),
            );
            return { record, alreadyReceived: false };
        });
        const [view] = await this.views(ctx, [result.record]);
        return { return: view, alreadyReceived: result.alreadyReceived };
    }

    /** The courier's return charge leaves the courier's balance (phase 53's COD account), once per order. */
    private async postReturnCharge(ctx: RequestContext, order: Order, total: number, note: string) {
        const accountKey = (await this.moduleRef.get(AccountSettingsService, { strict: false }).get(ctx))
            .codAccountId;
        if (!accountKey) return;
        await insertTransaction(ctx, this.connection, {
            accountId: this.moduleRef.get(AccountService, { strict: false }).raw(accountKey),
            direction: 'out',
            amount: total,
            day: dhakaDateKey(new Date()),
            source: 'courier',
            sourceId: String(order.id),
            note: `Return charge ${note}`,
            idempotencyKey: courierChargeKey(order.id, 'return'),
            upsert: true,
        });
    }

    /** Where the units of a line were taken from when it shipped; the order's shipping branch when nothing says. */
    private async saleLocations(ctx: RequestContext, orderLineId: string, order: Order) {
        const rows = (await this.connection.getRepository(ctx, Order).query(
            `SELECT "stockLocationId" AS "locationId", -SUM(quantity)::int AS "out"
             FROM stock_movement WHERE "orderLineId" = $1 AND type = 'SALE'
             GROUP BY "stockLocationId" HAVING SUM(quantity) < 0 ORDER BY "stockLocationId"`,
            [orderLineId],
        )) as Array<{ locationId: ID; out: number }>;
        if (rows.length)
            return rows.map(row => ({ locationId: row.locationId as ID | null, out: Number(row.out) }));
        return [
            {
                locationId: (order.customFields.shippingBranchId ?? null) as ID | null,
                out: Number.MAX_SAFE_INTEGER,
            },
        ];
    }

    // ── Partial delivery ────────────────────────────────────────────────────────────────────

    /**
     * The customer kept some items and sent the rest back with the courier. The parcel's
     * fulfillment is cut down to what was kept and marked delivered, so Vendure moves the order
     * to PartiallyDelivered; the lines keep their returned quantities; the COD payment becomes the
     * amount collected; and a return record waits for the rest to arrive.
     */
    async recordPartialDelivery(ctx: RequestContext, input: PartialDeliveryInput): Promise<Order> {
        const note = cleanText(input.note ?? '');
        if (textLength(note) > RETURN_LIMITS.note) throw refuse('note-too-long');
        if (!Number.isSafeInteger(input.collected) || input.collected < 0 || !isWholeTaka(input.collected)) {
            throw refuse('invalid-amount');
        }
        const { returns } = await this.settings.get(ctx);
        await this.connection.withTransaction(ctx, async txCtx => {
            const order = await this.lockOrder(txCtx, input.orderId, [
                'lines',
                'lines.productVariant',
                'payments',
                'payments.refunds',
            ]);
            if (order.state !== 'Shipped') throw refuse('not-shipped');
            if (input.collected > order.totalWithTax) throw refuse('amount-too-large');
            const fulfillments = await this.orderService.getOrderFulfillments(txCtx, order);
            if (fulfillments.length !== 1 || fulfillments[0]!.state !== 'Shipped') throw refuse('one-parcel');
            const lines = order.lines.filter(line => line.quantity > 0);
            const kept = new Map<string, number>();
            for (const line of lines) {
                const given = input.lines.find(
                    candidate => String(candidate.orderLineId) === String(line.id),
                );
                const delivered = given?.delivered ?? -1;
                if (!Number.isSafeInteger(delivered) || delivered < 0 || delivered > line.quantity)
                    throw refuse('invalid-lines');
                kept.set(String(line.id), delivered);
            }
            const keptUnits = [...kept.values()].reduce((sum, quantity) => sum + quantity, 0);
            if (keptUnits === 0) throw refuse('nothing-kept');
            if (keptUnits === lines.reduce((sum, line) => sum + line.quantity, 0))
                throw refuse('everything-kept');

            // The fulfillment now says what was delivered: Vendure reads "partly delivered" from it,
            // and so do profit (phase 51) and the reports.
            const fulfillmentLines = this.connection.getRepository(txCtx, FulfillmentLine);
            for (const row of await fulfillmentLines.find({
                where: { fulfillmentId: fulfillments[0]!.id },
            })) {
                const delivered = kept.get(String(row.orderLineId)) ?? row.quantity;
                if (delivered === 0) await fulfillmentLines.delete(row.id);
                else if (delivered !== row.quantity)
                    await fulfillmentLines.update(row.id, { quantity: delivered });
            }
            let returnedValue = 0;
            const back: ReturnRecordLine[] = [];
            for (const line of lines) {
                const returned = line.quantity - kept.get(String(line.id))!;
                if (returned === 0) continue;
                returnedValue += unitsValue(line, returned);
                await this.setLineFields(txCtx, line.id, { returnedQuantity: returned });
                back.push(this.recordLine(txCtx, line, returned));
            }
            // Set before the state changes, so the customer's stats (phase 03) read it.
            await this.setOrderFields(txCtx, order.id, {
                keptTotal: Math.max(0, order.totalWithTax - returnedValue),
                returnStockRestored: false,
            });
            const delivered = await this.orderService.transitionFulfillmentToState(
                txCtx,
                fulfillments[0]!.id,
                'Delivered',
            );
            if (isGraphQlErrorResult(delivered)) throw refuse('already-changed');
            const after = await this.connection
                .getRepository(txCtx, Order)
                .findOneOrFail({ where: { id: order.id } });
            if (after.state !== 'PartiallyDelivered') throw refuse('already-changed');

            await this.settlePartialCod(txCtx, order, input.collected, returns.codSettle);
            const record = await this.createRecord(txCtx, order, 'partial', back, note);
            await this.orderService.addNoteToOrder(txCtx, {
                id: order.id,
                isPublic: false,
                note: `Partly delivered: ${keptUnits} kept, ${back.reduce((sum, line) => sum + line.quantity, 0)} coming back (${record.returnNumber}); collected ${input.collected / 100}${note ? `. ${note}` : ''}`,
            });
            await this.events.publish(
                new BdActivityEvent(txCtx, {
                    action: 'order.partialDelivery',
                    entityType: 'Order',
                    entityId: order.id,
                    after: {
                        orderNumber: order.customFields.orderNumber ?? order.code,
                        returnNumber: record.returnNumber,
                        kept: keptUnits,
                        collected: input.collected,
                    },
                }),
            );
        });
        return (await this.orderService.findOne(ctx, input.orderId))!;
    }

    /** The COD payment follows what was really collected; with nothing collected it is cancelled. */
    private async settlePartialCod(ctx: RequestContext, order: Order, collected: number, rule: string) {
        const cod = order.payments.filter(
            payment => payment.method === COD_METHOD_CODE && payment.state === 'Authorized',
        );
        if (!cod.length) return;
        if (collected === 0 || rule === 'delivery') {
            await this.moduleRef
                .get(PaymentChecksService, { strict: false })
                .settleCod(ctx, order.id, collected);
            return;
        }
        // "Settle when the payout arrives": it waits, for the collected amount.
        await this.connection.getRepository(ctx, Payment).update(cod[0]!.id, { amount: collected });
    }

    // ── Returned after delivery ─────────────────────────────────────────────────────────────

    /**
     * Goods that come back after the order was delivered: all of them (the order becomes Returned,
     * a reversal staff confirm) or some items (the order stays as it is). The money the customer
     * is owed is recorded as a pending refund; staff complete it when they have paid it back.
     */
    async returnItems(ctx: RequestContext, input: ReturnItemsInput): Promise<Order> {
        if (!input.confirm) throw refuse('confirm-required');
        if (!isReturnReason(input.reason)) throw refuse('invalid-reason');
        const note = cleanText(input.note ?? '');
        if (textLength(note) > RETURN_LIMITS.note) throw refuse('note-too-long');
        const lateReason = cleanText(input.lateReason ?? '');
        if (textLength(lateReason) > RETURN_LIMITS.lateReason) throw refuse('late-reason-too-long');
        const refundAmount = input.refundAmount ?? 0;
        if (!Number.isSafeInteger(refundAmount) || refundAmount < 0 || !isWholeTaka(refundAmount))
            throw refuse('invalid-amount');
        const { returns } = await this.settings.get(ctx);
        const customerId = await this.connection.withTransaction(ctx, async txCtx => {
            const order = await this.lockOrder(txCtx, input.orderId, [
                'lines',
                'lines.productVariant',
                'payments',
                'payments.refunds',
            ]);
            if (order.state !== 'Delivered' && order.state !== 'PartiallyDelivered')
                throw refuse('not-delivered');
            const deliveredAt = await this.deliveredAt(txCtx, order.id);
            // After the return window, staff may still accept it, with a reason (phase 27).
            const late = returnWindowPassed(deliveredAt, returns.returnWindowDays);
            if (late && !input.confirmLate) throw refuse('return-window');
            if (late && !lateReason) throw refuse('late-reason-required');
            const lines = order.lines.filter(line => line.quantity > 0);
            const back: Array<{ line: OrderLine; quantity: number }> = [];
            for (const given of input.lines) {
                const line = lines.find(candidate => String(candidate.id) === String(given.orderLineId));
                const keptNow = line ? line.quantity - (line.customFields.returnedQuantity ?? 0) : 0;
                if (
                    !line ||
                    !Number.isSafeInteger(given.quantity) ||
                    given.quantity < 0 ||
                    given.quantity > keptNow
                ) {
                    throw refuse('invalid-lines');
                }
                if (given.quantity > 0) back.push({ line, quantity: given.quantity });
            }
            if (!back.length) throw refuse('nothing-to-return');
            if (refundAmount > settledAmount(order)) throw refuse('refund-too-large');
            await this.refundDue(txCtx, order, refundAmount);

            const keptUnits = lines.reduce(
                (sum, line) => sum + line.quantity - (line.customFields.returnedQuantity ?? 0),
                0,
            );
            const backUnits = back.reduce((sum, item) => sum + item.quantity, 0);
            let record: BdOrderReturn;
            if (backUnits === keptUnits) {
                // Everything came back: the order is reversed. The order process makes the record.
                const moved = await this.orderService.transitionToState(txCtx, order.id, 'Returned' as never);
                if (isGraphQlErrorResult(moved)) throw refuse('already-changed');
                record = await this.connection.getRepository(txCtx, BdOrderReturn).findOneOrFail({
                    where: { orderId: order.id, status: 'awaiting' },
                    order: { id: 'DESC' },
                });
            } else {
                let salesReversed = 0;
                let costReversed: number | null = 0;
                for (const { line, quantity } of back) {
                    salesReversed += unitsValue(line, quantity);
                    const unitCost = line.customFields.unitCost ?? null;
                    costReversed =
                        costReversed == null || unitCost == null ? null : costReversed + unitCost * quantity;
                    await this.setLineFields(txCtx, line.id, {
                        returnedQuantity: (line.customFields.returnedQuantity ?? 0) + quantity,
                    });
                }
                await this.setOrderFields(txCtx, order.id, {
                    keptTotal: Math.max(
                        0,
                        (order.customFields.keptTotal ?? order.totalWithTax) - salesReversed,
                    ),
                    returnStockRestored: false,
                });
                record = await this.createRecord(
                    txCtx,
                    order,
                    'afterDelivery',
                    back.map(item => this.recordLine(txCtx, item.line, item.quantity)),
                    note,
                    { salesReversed, costReversed },
                );
            }
            await this.connection.getRepository(txCtx, BdOrderReturn).update(record.id, {
                reason: input.reason,
                note: note || record.note,
                refundDue: refundAmount,
            });
            await this.orderService.addNoteToOrder(txCtx, {
                id: order.id,
                isPublic: false,
                note: `Returned after delivery: ${backUnits} of ${keptUnits} items (${record.returnNumber}, ${input.reason}); refund due ${refundAmount / 100}${note ? `. ${note}` : ''}${late ? `. Accepted after the ${returns.returnWindowDays}-day return window: ${lateReason}` : ''}`,
            });
            await this.events.publish(
                new BdActivityEvent(txCtx, {
                    action: backUnits === keptUnits ? 'order.deliveryReversed' : 'order.itemsReturned',
                    entityType: 'Order',
                    entityId: order.id,
                    after: {
                        orderNumber: order.customFields.orderNumber ?? order.code,
                        returnNumber: record.returnNumber,
                        items: backUnits,
                        refundDue: refundAmount,
                        reason: input.reason,
                        ...(late ? { lateReason } : {}),
                    },
                }),
            );
            return order.customerId ?? null;
        });
        // The order's state may not have changed (some items only): the stats are refreshed here.
        if (customerId) {
            await this.moduleRef
                .get(CustomerStatsService, { strict: false })
                .refresh(customerId)
                .catch(error => Logger.warn(`Customer stats not refreshed: ${String(error)}`, loggerCtx));
        }
        return (await this.orderService.findOne(ctx, input.orderId))!;
    }

    /** A pending refund on the money received (cash on delivery first), never more than a payment still holds. */
    private async refundDue(ctx: RequestContext, order: Order, amount: number) {
        let left = amount;
        const settled = order.payments
            .filter(payment => payment.state === 'Settled')
            .sort((a, b) => Number(b.method === COD_METHOD_CODE) - Number(a.method === COD_METHOD_CODE));
        for (const payment of settled) {
            if (left <= 0) break;
            const refunds = await this.connection
                .getRepository(ctx, Refund)
                .find({ where: { paymentId: payment.id, state: In(['Settled', 'Pending']) } });
            const room = payment.amount - refunds.reduce((sum, refund) => sum + refund.total, 0);
            const part = Math.min(left, room);
            if (part <= 0) continue;
            const refund = await this.orderService.refundOrder(ctx, {
                paymentId: payment.id,
                amount: part,
                reason: RETURN_REFUND_REASON,
            } as never);
            if (isGraphQlErrorResult(refund)) throw refuse('refund-failed');
            left -= part;
        }
        if (left > 0) throw refuse('refund-too-large');
    }

    // ── Exchanges ───────────────────────────────────────────────────────────────────────────

    /**
     * A replacement order for the same customer and address, linked to the original both ways.
     * Its delivery charge follows the store's exchange rule (free, the usual charge, or a fixed
     * amount) and its number carries the replacement prefix. It is a normal order from there on:
     * its own stock, cost and profit. The goods coming back are a return of the original order.
     */
    async createExchange(ctx: RequestContext, input: ExchangeInput) {
        const original = await this.orderService.findOne(ctx, input.orderId);
        if (!original?.orderPlacedAt) throw refuse('order-not-found');
        if (!['Delivered', 'PartiallyDelivered', 'Returned'].includes(original.state))
            throw refuse('not-exchangeable');
        const address = original.shippingAddress;
        const fields = (address?.customFields ?? {}) as Record<string, string | null | undefined>;
        if (!address?.phoneNumber || !address.streetLine1 || !fields.districtId || !fields.thanaId) {
            throw refuse('address-missing');
        }
        const { returns } = await this.settings.get(ctx);
        const originalNumber = original.customFields.orderNumber ?? original.code;
        const note = cleanText(input.note ?? '');
        const created = await this.moduleRef.get(ManualOrderService, { strict: false }).create(ctx, {
            customer: {
                name: address.fullName ?? '',
                phone: address.phoneNumber,
                alternatePhone: fields.alternatePhone ?? null,
            },
            address: {
                districtId: fields.districtId,
                thanaId: fields.thanaId,
                area: fields.area ?? null,
                streetLine1: address.streetLine1,
                landmark: fields.landmark ?? null,
            },
            lines: input.lines,
            deliveryCharge: exchangeDeliveryCharge(returns.exchangeDelivery, returns.exchangeDeliveryFixed),
            payment: { type: 'cod' },
            source: 'other',
            note: [`Exchange for ${originalNumber}`, note].filter(Boolean).join('. '),
            confirm: true,
            replacementOfId: original.id,
        });
        if (isGraphQlErrorResult(created)) {
            return {
                order: null,
                error: created.reason,
                message: ctx.translate(`errorResult.${created.message}`),
                details: created.details,
            };
        }
        await this.setOrderFields(ctx, original.id, { replacedById: Number(created.id) });
        const number = created.customFields.orderNumber ?? created.code;
        await this.orderService.addNoteToOrder(ctx, {
            id: original.id,
            isPublic: false,
            note: `Exchange order ${number} created`,
        });
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'order.exchange',
                entityType: 'Order',
                entityId: created.id,
                after: {
                    orderNumber: number,
                    replaces: originalNumber,
                    deliveryRule: returns.exchangeDelivery,
                },
            }),
        );
        return { order: created, error: null, message: null, details: [] };
    }

    // ── From the order process ──────────────────────────────────────────────────────────────

    /**
     * An order became Returned (staff or the courier): everything the customer still had is on its
     * way back. Records it, and marks every unit as returned. Imported orders never moved stock.
     */
    async onReturned(ctx: RequestContext, order: Order, fromState: string) {
        if (order.customFields.imported) return;
        const lines = await this.connection.getRepository(ctx, OrderLine).find({
            where: { order: { id: order.id } },
            relations: { productVariant: { translations: true } },
        });
        // Parcels delivered one by one in the support Dashboard (no partial delivery recorded
        // here): what those parcels delivered stays with the customer (phase 54's rule), and only
        // the rest is coming back. After a partial delivery recorded here, a return means the
        // kept items came back too.
        const recorded = lines.some(line => (line.customFields.returnedQuantity ?? 0) > 0);
        const delivered =
            fromState === 'PartiallyDelivered' && !recorded
                ? await this.deliveredByParcels(ctx, order.id)
                : null;
        const back: ReturnRecordLine[] = [];
        for (const line of lines.filter(candidate => candidate.quantity > 0)) {
            const keeps = delivered?.get(String(line.id)) ?? 0;
            const coming = line.quantity - keeps - (line.customFields.returnedQuantity ?? 0);
            if (coming <= 0) continue;
            back.push(this.recordLine(ctx, line, coming));
            await this.setLineFields(ctx, line.id, { returnedQuantity: line.quantity - keeps });
        }
        if (!back.length) return;
        // Changes to `order` here are saved by Vendure with the new state.
        order.customFields.returnStockRestored = false;
        if (!delivered) order.customFields.keptTotal = 0;
        await this.createRecord(ctx, order, fromState === 'Shipped' ? 'returned' : 'afterDelivery', back, '');
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────────────────

    private async createRecord(
        ctx: RequestContext,
        order: Order,
        kind: ReturnKind,
        lines: ReturnRecordLine[],
        note: string,
        reversed: { salesReversed: number; costReversed: number | null } = {
            salesReversed: 0,
            costReversed: 0,
        },
    ): Promise<BdOrderReturn> {
        const { returns } = await this.settings.get(ctx);
        const [row] = (await this.connection
            .getRepository(ctx, BdOrderReturn)
            .query(`SELECT nextval('"${RETURN_SEQUENCE}"') AS value`)) as Array<{ value: string }>;
        return this.connection.getRepository(ctx, BdOrderReturn).save(
            new BdOrderReturn({
                returnNumber: formatOrderNumber(returns.returnNumberPrefix, Number(row!.value)),
                orderId: order.id,
                kind,
                status: 'awaiting',
                note,
                lines,
                day: dhakaDateKey(new Date()),
                ...reversed,
            }),
        );
    }

    private recordLine(ctx: RequestContext, line: OrderLine, quantity: number): ReturnRecordLine {
        const variant = line.productVariant;
        return {
            line: String(line.id),
            variant: String(line.productVariantId),
            name: variant?.translations?.length
                ? this.translator.translate(variant, ctx).name
                : (variant?.name ?? ''),
            sku: variant?.sku ?? '',
            quantity,
            restocked: 0,
            damaged: 0,
            branch: null,
        };
    }

    private async lockOrder(ctx: RequestContext, orderId: ID, relations: string[] = []): Promise<Order> {
        const locked = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .setLock('pessimistic_write')
            .where('order.id = :id', { id: orderId })
            .getOne();
        if (!locked?.orderPlacedAt) throw refuse('order-not-found');
        const order = await this.orderService.findOne(ctx, locked.id, relations as never);
        if (!order) throw refuse('order-not-found');
        return order;
    }

    private async setOrderFields(
        ctx: RequestContext,
        orderId: ID,
        customFields: Partial<Order['customFields']>,
    ) {
        await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder()
            .update(Order)
            .set({ customFields } as never)
            .where('id = :id', { id: orderId })
            .execute();
    }

    private async setLineFields(
        ctx: RequestContext,
        lineId: ID,
        customFields: Partial<OrderLine['customFields']>,
    ) {
        await this.connection
            .getRepository(ctx, OrderLine)
            .createQueryBuilder()
            .update(OrderLine)
            .set({ customFields } as never)
            .where('id = :id', { id: lineId })
            .execute();
    }

    /** Units per line in parcels (fulfillments) marked delivered. */
    private async deliveredByParcels(ctx: RequestContext, orderId: ID): Promise<Map<string, number>> {
        const rows = (await this.connection.getRepository(ctx, Order).query(
            `SELECT olr."orderLineId" AS "lineId", SUM(olr.quantity)::int AS quantity
             FROM order_line_reference olr
             INNER JOIN fulfillment f ON f.id = olr."fulfillmentId"
             INNER JOIN order_line ol ON ol.id = olr."orderLineId"
             WHERE ol."orderId" = $1 AND olr.discriminator = 'FulfillmentLine' AND f.state = 'Delivered'
             GROUP BY olr."orderLineId"`,
            [orderId],
        )) as Array<{ lineId: ID; quantity: number }>;
        return new Map(rows.map(row => [String(row.lineId), Number(row.quantity)]));
    }

    /** When the order first became (partly) delivered: the start of the return window. */
    private async deliveredAt(ctx: RequestContext, orderId: ID): Promise<Date | null> {
        const rows = (await this.connection.getRepository(ctx, Order).query(
            `SELECT MIN("createdAt") AS "at" FROM history_entry
             WHERE discriminator = 'OrderHistoryEntry' AND type = 'ORDER_STATE_TRANSITION' AND "orderId" = $1
               AND (data::jsonb->>'to') IN ('Delivered', 'PartiallyDelivered')`,
            [orderId],
        )) as Array<{ at: Date | string | null }>;
        const at = rows[0]?.at;
        return at ? new Date(at) : null;
    }

    private async orderSummary(ctx: RequestContext, order: Order) {
        const booking = await this.connection.getRepository(ctx, BdCourierBooking).findOne({
            where: { orderId: order.id, status: In(['booked', 'manual']) },
            order: { id: 'DESC' },
        });
        return {
            orderId: order.id,
            orderNumber: order.customFields.orderNumber ?? order.code,
            status: bdStatusOf(order.state),
            customerName: order.shippingAddress?.fullName ?? '',
            courier: booking ? (booking.courierName ?? booking.courier) : null,
            consignmentId: booking?.consignmentId ?? null,
            shippingBranchId: order.customFields.shippingBranchId ?? null,
        };
    }

    private async views(ctx: RequestContext, records: BdOrderReturn[]) {
        if (!records.length) return [];
        const orders = await this.connection
            .getRepository(ctx, Order)
            .find({ where: { id: In([...new Set(records.map(record => record.orderId))]) } });
        const summaries = new Map<string, Awaited<ReturnType<ReturnsService['orderSummary']>>>();
        for (const order of orders) summaries.set(String(order.id), await this.orderSummary(ctx, order));
        return records.map(record => ({
            id: record.id,
            returnNumber: record.returnNumber,
            kind: record.kind,
            status: record.status,
            reason: record.reason,
            note: record.note,
            returnCharge: record.returnCharge,
            refundDue: record.refundDue,
            createdAt: record.createdAt,
            receivedAt: record.receivedAt,
            receivedBy: record.receivedBy,
            order: summaries.get(String(record.orderId))!,
            lines: record.lines.map(line => ({
                orderLineId: line.line,
                variantId: line.variant,
                name: line.name,
                sku: line.sku,
                quantity: line.quantity,
                restocked: line.restocked,
                damaged: line.damaged,
                branchId: line.branch,
            })),
        }));
    }

    private async staffName(ctx: RequestContext): Promise<string | null> {
        if (!ctx.activeUserId) return null;
        const [row] = (await this.connection
            .getRepository(ctx, Order)
            .query('SELECT "firstName", "lastName" FROM "administrator" WHERE "userId" = $1', [
                ctx.activeUserId,
            ])) as Array<{ firstName: string; lastName: string }>;
        return row ? `${row.firstName} ${row.lastName}`.trim().slice(0, 120) : null;
    }
}

/** The ledger key of one kind of courier charge on an order: a later statement replaces the amount. */
export function courierChargeKey(orderId: ID, kind: 'delivery' | 'cod' | 'return'): string {
    return `courier-charge:${orderId}:${kind}`;
}

/** What the customer paid for `units` of a line, discounts included, in whole taka. */
function unitsValue(line: OrderLine, units: number): number {
    if (units >= line.quantity) return line.proratedLinePriceWithTax;
    return Math.round((line.proratedLinePriceWithTax * units) / line.quantity / 100) * 100;
}
