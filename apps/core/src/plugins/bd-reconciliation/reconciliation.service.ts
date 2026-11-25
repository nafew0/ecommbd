import {
    cleanText,
    type ClaimStatus,
    dhakaDateKey,
    discrepancyOf,
    type DiscrepancyKind,
    isClaimStatus,
    isDiscrepancyKind,
    isStatementFormat,
    isWholeTaka,
    matchStatementRows,
    normalizeOrderNumberSearch,
    parseStatementCsv,
    RECONCILE_DECISIONS,
    type ReconcileDecision,
    reconcileOrder,
    RETURN_LIMITS,
    type StatementErrorCode,
    textLength,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
    EventBus,
    ForbiddenError,
    type ID,
    Order,
    Payment,
    RequestContext,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
import { createHash, randomUUID } from 'node:crypto';
import { In, IsNull, Not } from 'typeorm';
import {
    AccountService,
    AccountSettingsService,
    insertTransaction,
    manageAccountsPermission,
} from '../bd-accounts';
import { BdActivityEvent } from '../bd-core';
import { OrderSettingsService } from '../bd-orders';
import { courierChargeKey } from '../bd-returns';
import { BdCourierBooking } from '../couriers/entities';
import { COD_METHOD_CODE, PaymentChecksService } from '../payments-bd';
import { BdCourierClaim, BdOrderReconciliation, BdPayoutRow, BdPayoutStatement } from './entities';
import { ReconciliationSettingsService } from './settings.service';

const refuse = (code: string) => new UserInputError(`message.bd-reconciliation.${code}`);
const DAY_MS = 24 * 60 * 60 * 1000;
const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

export interface ImportInput {
    format: string;
    fileName: string;
    mimeType?: string | null;
    bytes: Uint8Array;
    /** Post the payout to this account straight away (needs ManageAccounts). */
    accountId?: ID | null;
}

export interface DiscrepancyItem {
    key: string;
    kind: DiscrepancyKind;
    orderId: ID | null;
    orderNumber: string | null;
    courier: string;
    consignmentId: string;
    expected: number | null;
    collected: number;
    charges: number;
    paidOut: number;
    difference: number | null;
    date: string;
    note: string;
    rowId: ID | null;
    statementId: ID | null;
}

/**
 * COD reconciliation (roadmap phase 25): courier payout statements are imported, each line is
 * matched to a booking by consignment ID, and every order gets its numbers: expected COD against
 * collected and paid out, minus the courier's charges. What doesn't add up is the discrepancies
 * queue. A matched statement can be posted to phase 53's ledger: the payout moves from the
 * courier's balance to the bank, and the courier's charges leave the courier's balance.
 */
@Injectable()
export class ReconciliationService {
    constructor(
        private connection: TransactionalConnection,
        private settings: ReconciliationSettingsService,
        private orderSettings: OrderSettingsService,
        private events: EventBus,
        private moduleRef: ModuleRef,
    ) {}

    // ── Importing ───────────────────────────────────────────────────────────────────────────

    /**
     * Reads and matches a statement. A file that fails any check is refused whole, with the line.
     * The same file again (same bytes) gives back the first import: nothing is counted twice, and
     * a line that was in an earlier file is kept as a duplicate.
     */
    async importStatement(
        ctx: RequestContext,
        input: ImportInput,
    ): Promise<{
        statement: Awaited<ReturnType<ReconciliationService['statement']>>;
        alreadyImported: boolean;
        error: {
            code: StatementErrorCode | 'UNKNOWN_FORMAT';
            line: number | null;
            detail: string | null;
        } | null;
    }> {
        const failed = (code: StatementErrorCode | 'UNKNOWN_FORMAT', line?: number, detail?: string) => ({
            statement: null,
            alreadyImported: false,
            error: { code, line: line ?? null, detail: detail ?? null },
        });
        if (!isStatementFormat(input.format)) return failed('UNKNOWN_FORMAT');
        const format = input.format;
        const { columns } = await this.settings.get(ctx);
        const fileName = cleanText(input.fileName).slice(0, 200);
        const parsed = parseStatementCsv(input.bytes, {
            fileName,
            mimeType: input.mimeType,
            columns: columns[format],
        });
        if (!parsed.ok) return failed(parsed.code, parsed.line, parsed.detail);
        const fileHash = sha256(input.bytes);
        const statements = this.connection.getRepository(ctx, BdPayoutStatement);
        const before = await statements.findOne({ where: { fileHash } });
        if (before)
            return { statement: await this.statement(ctx, before.id), alreadyImported: true, error: null };

        const statementId = await this.connection.withTransaction(ctx, async txCtx => {
            // One import at a time: two uploads of the same file must not both count.
            await this.connection
                .getRepository(txCtx, BdPayoutStatement)
                .query("SELECT pg_advisory_xact_lock(hashtext('bd-payout-import'))");
            const again = await this.connection
                .getRepository(txCtx, BdPayoutStatement)
                .findOne({ where: { fileHash } });
            if (again) return again.id;
            const rows = parsed.rows.map(row => ({ ...row, key: sha256(row.key) }));
            const rowRepo = this.connection.getRepository(txCtx, BdPayoutRow);
            const importedKeys = new Set<string>();
            for (const chunk of chunks(rows.map(row => row.key))) {
                const earlier = await rowRepo.find({
                    where: { rowKey: In(chunk), match: Not('duplicate') },
                    select: { rowKey: true },
                });
                for (const row of earlier) importedKeys.add(row.rowKey);
            }
            const matched = matchStatementRows(rows, await this.bookingsFor(txCtx, rows), importedKeys);
            const counted = matched.filter(item => item.match !== 'duplicate');
            const sum = (pick: (row: (typeof rows)[number]) => number) =>
                counted.reduce((total, item) => total + pick(item.row), 0);
            const statement = await this.connection.getRepository(txCtx, BdPayoutStatement).save(
                new BdPayoutStatement({
                    format,
                    fileName,
                    fileHash,
                    rowCount: rows.length,
                    matchedCount: matched.filter(item => item.match === 'matched').length,
                    unknownCount: matched.filter(item => item.match === 'unknown').length,
                    duplicateCount: matched.filter(item => item.match === 'duplicate').length,
                    collected: sum(row => row.collected),
                    charges: sum(row => row.deliveryFee + row.codFee + row.returnFee),
                    paidOut: sum(row => row.paidOut),
                    importedBy: await this.staffName(txCtx),
                }),
            );
            for (const chunk of chunks(matched, 200)) {
                await rowRepo.save(
                    chunk.map(
                        ({ row, match, booking }) =>
                            new BdPayoutRow({
                                statementId: statement.id,
                                line: row.line,
                                rowKey: row.key,
                                consignmentId: row.consignmentId,
                                invoice: row.invoice,
                                match,
                                orderId: booking?.orderId ?? null,
                                bookingId: booking?.id ?? null,
                                collected: row.collected,
                                deliveryFee: row.deliveryFee,
                                codFee: row.codFee,
                                returnFee: row.returnFee,
                                paidOut: row.paidOut,
                                payoutDate: row.payoutDate,
                                payoutRef: row.payoutRef,
                            }),
                    ),
                );
            }
            const orderIds = new Set(
                matched.filter(item => item.match === 'matched').map(item => String(item.booking!.orderId)),
            );
            for (const orderId of orderIds) await this.refreshOrder(txCtx, orderId);
            await this.events.publish(
                new BdActivityEvent(txCtx, {
                    action: 'reconciliation.imported',
                    entityType: 'PayoutStatement',
                    entityId: statement.id,
                    after: {
                        format,
                        fileName,
                        rows: statement.rowCount,
                        matched: statement.matchedCount,
                        unknown: statement.unknownCount,
                        duplicates: statement.duplicateCount,
                        paidOut: statement.paidOut,
                    },
                }),
            );
            return statement.id;
        });
        if (input.accountId) await this.post(ctx, statementId, input.accountId);
        return { statement: await this.statement(ctx, statementId), alreadyImported: false, error: null };
    }

    /** Bookings by consignment ID or tracking code, and by our invoice (order) number. */
    private async bookingsFor(ctx: RequestContext, rows: Array<{ consignmentId: string; invoice: string }>) {
        const byConsignment = new Map<string, BdCourierBooking>();
        const byInvoice = new Map<string, BdCourierBooking>();
        const repo = this.connection.getRepository(ctx, BdCourierBooking);
        const consignments = [...new Set(rows.map(row => row.consignmentId.toLowerCase()))];
        const invoices = [...new Set(rows.map(row => row.invoice.toLowerCase()).filter(Boolean))];
        for (const chunk of chunks(consignments)) {
            const found = await repo
                .createQueryBuilder('booking')
                .where(
                    'LOWER(booking.consignmentId) IN (:...ids) OR LOWER(booking.trackingCode) IN (:...ids)',
                    { ids: chunk },
                )
                .andWhere("booking.status IN ('booked', 'manual')")
                .orderBy('booking.id', 'ASC')
                .getMany();
            for (const booking of found) {
                if (booking.consignmentId) byConsignment.set(booking.consignmentId.toLowerCase(), booking);
                if (booking.trackingCode) byConsignment.set(booking.trackingCode.toLowerCase(), booking);
            }
        }
        for (const chunk of chunks(invoices)) {
            const found = await repo
                .createQueryBuilder('booking')
                .where('LOWER(booking.invoice) IN (:...ids)', { ids: chunk })
                .andWhere("booking.status IN ('booked', 'manual')")
                .orderBy('booking.id', 'ASC')
                .getMany();
            for (const booking of found)
                if (booking.invoice) byInvoice.set(booking.invoice.toLowerCase(), booking);
        }
        return { byConsignment, byInvoice };
    }

    /**
     * Works an order's numbers out again from every payout line matched to it. The courier's real
     * charges go onto the booking and the order, so profit (phase 51) uses them. With "settle when
     * the payout is received", a payout that covers the order settles its COD payment.
     */
    private async refreshOrder(ctx: RequestContext, orderId: ID): Promise<BdOrderReconciliation> {
        const rows = await this.connection
            .getRepository(ctx, BdPayoutRow)
            .find({ where: { orderId, match: 'matched' }, order: { id: 'ASC' } });
        const order = await this.connection
            .getRepository(ctx, Order)
            .findOneOrFail({ where: { id: orderId }, relations: { payments: true } });
        const bookings = this.connection.getRepository(ctx, BdCourierBooking);
        const booking = rows.length
            ? await bookings.findOne({ where: { id: rows[rows.length - 1]!.bookingId ?? 0 } })
            : await bookings.findOne({
                  where: { orderId, status: In(['booked', 'manual']) },
                  order: { id: 'DESC' },
              });
        const result = reconcileOrder(expectedCod(order), rows);
        const repo = this.connection.getRepository(ctx, BdOrderReconciliation);
        const record =
            (await repo.findOne({ where: { orderId } })) ??
            new BdOrderReconciliation({ orderId, decision: '' });
        Object.assign(record, {
            bookingId: booking?.id ?? null,
            courier: booking ? (booking.courierName ?? booking.courier) : (record.courier ?? ''),
            consignmentId: booking?.consignmentId ?? record.consignmentId ?? '',
            expected: result.expected,
            collected: result.collected,
            deliveryFee: result.deliveryFee,
            codFee: result.codFee,
            returnFee: result.returnFee,
            paidOut: result.paidOut,
            difference: rows.length ? result.difference : 0,
            netRevenue: result.netRevenue,
            status: result.status,
            lastPayoutDate:
                rows
                    .map(row => row.payoutDate)
                    .filter(date => DAY_KEY.test(date))
                    .sort()
                    .pop() ?? '',
        });
        const saved = await repo.save(record);
        if (!rows.length) return saved;
        if (booking && result.deliveryFee > 0)
            await bookings.update(booking.id, { deliveryFee: result.deliveryFee });
        await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder()
            .update(Order)
            .set({
                customFields: {
                    courierCodFee: result.codFee,
                    ...(result.returnFee > 0 ? { courierReturnFee: result.returnFee } : {}),
                },
            } as never)
            .where('id = :id', { id: orderId })
            .execute();
        const paid = result.status === 'matched' || result.status === 'over';
        const { returns } = await this.orderSettings.get(ctx);
        if (
            paid &&
            returns.codSettle === 'payout' &&
            ['Delivered', 'PartiallyDelivered'].includes(order.state)
        ) {
            const waiting = order.payments.find(
                p => p.method === COD_METHOD_CODE && p.state === 'Authorized',
            );
            if (waiting) {
                await this.moduleRef
                    .get(PaymentChecksService, { strict: false })
                    .settleCod(
                        ctx,
                        orderId,
                        order.state === 'PartiallyDelivered' ? waiting.amount : undefined,
                    );
            }
        }
        return saved;
    }

    // ── Posting to the accounts ─────────────────────────────────────────────────────────────

    /**
     * Posts a statement to phase 53's ledger, once: the payout of its matched lines moves from the
     * courier's balance (the COD account) to the account the money arrived in, and each order's
     * courier charges leave the courier's balance. The charges are ledger movements, not expense
     * records: the profit and loss report already counts them per order (phase 51).
     */
    async post(ctx: RequestContext, statementId: ID, accountId: ID) {
        if (!ctx.userHasPermissions([manageAccountsPermission.Permission as never]))
            throw new ForbiddenError();
        const accounts = this.moduleRef.get(AccountService, { strict: false });
        const codKey = (await this.moduleRef.get(AccountSettingsService, { strict: false }).get(ctx))
            .codAccountId;
        if (!codKey) throw refuse('cod-account');
        const courierAccount = accounts.raw(codKey);
        const bankAccount = accounts.raw(accountId);
        if (courierAccount === bankAccount) throw refuse('same-account');
        await this.connection.withTransaction(ctx, async txCtx => {
            const repo = this.connection.getRepository(txCtx, BdPayoutStatement);
            const statement = await repo
                .createQueryBuilder('statement')
                .setLock('pessimistic_write')
                .where('statement.id = :id', { id: statementId })
                .getOne();
            if (!statement) throw refuse('not-found');
            if (statement.postedAt) throw refuse('already-posted');
            const rows = await this.connection
                .getRepository(txCtx, BdPayoutRow)
                .find({ where: { statementId: statement.id, match: 'matched' } });
            const today = dhakaDateKey(new Date());
            const day =
                rows
                    .map(row => row.payoutDate)
                    .filter(date => DAY_KEY.test(date))
                    .sort()
                    .pop() ?? today;
            const paidOut = rows.reduce((sum, row) => sum + row.paidOut, 0);
            if (paidOut > 0) {
                const transferId = randomUUID();
                const note = `Courier payout: ${statement.fileName}`.slice(0, 200);
                const base = {
                    amount: paidOut,
                    day,
                    source: 'courier' as const,
                    sourceId: String(statement.id),
                    note,
                    transferId,
                };
                await insertTransaction(txCtx, this.connection, {
                    ...base,
                    accountId: courierAccount,
                    direction: 'out',
                    idempotencyKey: `payout:${statement.id}:out`,
                });
                await insertTransaction(txCtx, this.connection, {
                    ...base,
                    accountId: bankAccount,
                    direction: 'in',
                    idempotencyKey: `payout:${statement.id}:in`,
                });
            }
            const orderIds = [...new Set(rows.map(row => String(row.orderId)))];
            const records = orderIds.length
                ? await this.connection
                      .getRepository(txCtx, BdOrderReconciliation)
                      .find({ where: { orderId: In(orderIds) } })
                : [];
            for (const record of records) {
                for (const kind of ['delivery', 'cod', 'return'] as const) {
                    const amount = {
                        delivery: record.deliveryFee,
                        cod: record.codFee,
                        return: record.returnFee,
                    }[kind];
                    if (amount <= 0) continue;
                    await insertTransaction(txCtx, this.connection, {
                        accountId: courierAccount,
                        direction: 'out',
                        amount,
                        day,
                        source: 'courier',
                        sourceId: String(record.orderId),
                        note: `Courier ${kind} charge ${record.consignmentId}`,
                        idempotencyKey: courierChargeKey(record.orderId, kind),
                        upsert: true,
                    });
                }
            }
            await repo.update(statement.id, { postedAccountId: bankAccount, postedAt: new Date() });
            await this.events.publish(
                new BdActivityEvent(txCtx, {
                    action: 'reconciliation.posted',
                    entityType: 'PayoutStatement',
                    entityId: statement.id,
                    after: {
                        fileName: statement.fileName,
                        paidOut,
                        accountId: bankAccount,
                        orders: records.length,
                    },
                }),
            );
        });
        return this.statement(ctx, statementId);
    }

    // ── Reading ─────────────────────────────────────────────────────────────────────────────

    async statements(ctx: RequestContext, options: { skip?: number | null; take?: number | null }) {
        const [items, totalItems] = await this.connection.getRepository(ctx, BdPayoutStatement).findAndCount({
            order: { id: 'DESC' },
            skip: Math.max(options.skip ?? 0, 0),
            take: Math.min(Math.max(options.take ?? 25, 1), 100),
        });
        return { items: items.map(statementView), totalItems };
    }

    async statement(ctx: RequestContext, id: ID) {
        const statement = await this.connection
            .getRepository(ctx, BdPayoutStatement)
            .findOne({ where: { id } });
        if (!statement) return null;
        const rows = await this.connection
            .getRepository(ctx, BdPayoutRow)
            .find({ where: { statementId: statement.id }, order: { line: 'ASC' } });
        const numbers = await this.orderNumbers(
            ctx,
            rows.map(row => row.orderId),
        );
        return {
            ...statementView(statement),
            rows: rows.map(row => ({
                id: row.id,
                line: row.line,
                consignmentId: row.consignmentId,
                invoice: row.invoice,
                match: row.match,
                orderId: row.orderId,
                orderNumber: row.orderId ? (numbers.get(String(row.orderId)) ?? null) : null,
                collected: row.collected,
                deliveryFee: row.deliveryFee,
                codFee: row.codFee,
                returnFee: row.returnFee,
                paidOut: row.paidOut,
                payoutDate: row.payoutDate,
                payoutRef: row.payoutRef,
            })),
        };
    }

    /** An order's payout numbers (for the order page and phase 30's reports), or null when no statement names it. */
    async forOrder(ctx: RequestContext, orderId: ID) {
        const record = await this.connection
            .getRepository(ctx, BdOrderReconciliation)
            .findOne({ where: { orderId } });
        return record ? reconciliationView(record) : null;
    }

    /**
     * The discrepancies queue: payouts that never came, short and over payments, orders in
     * dispute, and statement lines we can't place (unknown consignments, duplicates).
     */
    async discrepancies(ctx: RequestContext, options: { kind?: string | null }) {
        const items: DiscrepancyItem[] = [];
        const records = await this.connection.getRepository(ctx, BdOrderReconciliation).find({
            where: [
                { status: In(['short', 'over']), decision: In(['', 'disputed']) },
                { decision: 'disputed' },
            ],
            order: { updatedAt: 'DESC' },
            take: 500,
        });
        const { missingAfterDays } = await this.settings.get(ctx);
        const missing = (await this.connection.getRepository(ctx, BdCourierBooking).query(
            `SELECT b.id AS "bookingId", b."orderId" AS "orderId", b.courier AS courier, b."courierName" AS "courierName",
                    b."consignmentId" AS "consignmentId", b."codAmount" AS "codAmount",
                    COALESCE(b."outcomeAt", o."updatedAt") AS "at"
             FROM bd_courier_booking b
             INNER JOIN "order" o ON o.id = b."orderId"
             LEFT JOIN bd_order_reconciliation r ON r."orderId" = b."orderId"
             WHERE b.status IN ('booked', 'manual') AND b."consignmentId" IS NOT NULL AND b."codAmount" > 0
               AND o.state IN ('Delivered', 'PartiallyDelivered')
               AND COALESCE(b."outcomeAt", o."updatedAt") < $1
               AND (r.id IS NULL OR (r.status = 'unpaid' AND r.decision = ''))
             ORDER BY "at" ASC LIMIT 500`,
            [new Date(Date.now() - missingAfterDays * DAY_MS)],
        )) as Array<{
            bookingId: ID;
            orderId: ID;
            courier: string;
            courierName: string | null;
            consignmentId: string;
            codAmount: number;
            at: Date | string;
        }>;
        const stray = await this.connection.getRepository(ctx, BdPayoutRow).find({
            where: { match: In(['unknown', 'duplicate']), dismissedAt: IsNull() },
            order: { id: 'DESC' },
            take: 500,
        });
        const numbers = await this.orderNumbers(ctx, [
            ...records.map(record => record.orderId),
            ...missing.map(row => row.orderId),
            ...stray.map(row => row.orderId),
        ]);
        for (const record of records) {
            const kind = discrepancyOf(record.status, record.decision);
            if (!kind) continue;
            items.push({
                key: `order:${record.orderId}`,
                kind,
                orderId: record.orderId,
                orderNumber: numbers.get(String(record.orderId)) ?? null,
                courier: record.courier,
                consignmentId: record.consignmentId,
                expected: record.expected,
                collected: record.collected,
                charges: record.deliveryFee + record.codFee + record.returnFee,
                paidOut: record.paidOut,
                difference: record.difference,
                date: record.lastPayoutDate,
                note: record.decisionNote,
                rowId: null,
                statementId: null,
            });
        }
        for (const row of missing) {
            items.push({
                key: `missing:${row.orderId}`,
                kind: 'missing',
                orderId: row.orderId,
                orderNumber: numbers.get(String(row.orderId)) ?? null,
                courier: row.courierName ?? row.courier,
                consignmentId: row.consignmentId,
                expected: Number(row.codAmount),
                collected: 0,
                charges: 0,
                paidOut: 0,
                difference: -Number(row.codAmount),
                date: dhakaDateKey(new Date(row.at)),
                note: '',
                rowId: null,
                statementId: null,
            });
        }
        for (const row of stray) {
            items.push({
                key: `row:${row.id}`,
                kind: row.match as DiscrepancyKind,
                orderId: row.orderId,
                orderNumber: row.orderId ? (numbers.get(String(row.orderId)) ?? null) : null,
                courier: '',
                consignmentId: row.consignmentId,
                expected: null,
                collected: row.collected,
                charges: row.deliveryFee + row.codFee + row.returnFee,
                paidOut: row.paidOut,
                difference: null,
                date: row.payoutDate,
                note: '',
                rowId: row.id,
                statementId: row.statementId,
            });
        }
        const counts = Object.fromEntries(
            (['missing', 'short', 'over', 'unknown', 'duplicate', 'disputed'] as const).map(kind => [
                kind,
                items.filter(item => item.kind === kind).length,
            ]),
        ) as Record<DiscrepancyKind, number>;
        const openClaims = await this.connection
            .getRepository(ctx, BdCourierClaim)
            .count({ where: { status: In(['open', 'claimed']) } });
        return {
            items: isDiscrepancyKind(options.kind) ? items.filter(item => item.kind === options.kind) : items,
            counts: { ...counts, total: items.length, openClaims },
        };
    }

    // ── Deciding ────────────────────────────────────────────────────────────────────────────

    /** Marks an order's payout disputed, resolved or written off, with a note; '' reopens it. */
    async decide(ctx: RequestContext, input: { orderId: ID; decision: string; note?: string | null }) {
        if (!(RECONCILE_DECISIONS as readonly string[]).includes(input.decision))
            throw refuse('invalid-decision');
        const decision = input.decision as ReconcileDecision;
        const note = cleanText(input.note ?? '');
        if (textLength(note) > RETURN_LIMITS.note) throw refuse('note-too-long');
        if (decision !== '' && !note) throw refuse('note-required');
        return this.connection.withTransaction(ctx, async txCtx => {
            const order = await this.connection
                .getRepository(txCtx, Order)
                .findOne({ where: { id: input.orderId } });
            if (!order?.orderPlacedAt) throw refuse('not-found');
            const repo = this.connection.getRepository(txCtx, BdOrderReconciliation);
            const record =
                (await repo.findOne({ where: { orderId: order.id } })) ??
                (await this.refreshOrder(txCtx, order.id));
            const before = record.decision;
            record.decision = decision;
            record.decisionNote = note;
            record.decisionBy = await this.staffName(txCtx);
            record.decisionAt = new Date();
            const saved = await repo.save(record);
            await this.events.publish(
                new BdActivityEvent(txCtx, {
                    action: `reconciliation.${decision || 'reopened'}`,
                    entityType: 'Order',
                    entityId: order.id,
                    before: { decision: before },
                    after: {
                        decision,
                        note,
                        orderNumber: order.customFields.orderNumber ?? order.code,
                        difference: saved.difference,
                    },
                }),
            );
            return reconciliationView(saved);
        });
    }

    /** Takes an unknown or duplicate statement line off the queue, with why. */
    async dismissRow(ctx: RequestContext, input: { rowId: ID; note?: string | null }) {
        const note = cleanText(input.note ?? '');
        if (!note) throw refuse('note-required');
        if (textLength(note) > RETURN_LIMITS.note) throw refuse('note-too-long');
        const repo = this.connection.getRepository(ctx, BdPayoutRow);
        const row = await repo.findOne({ where: { id: input.rowId } });
        if (!row || row.match === 'matched') throw refuse('not-found');
        await repo.update(row.id, {
            dismissedAt: new Date(),
            dismissedNote: note,
            dismissedBy: await this.staffName(ctx),
        });
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'reconciliation.rowDismissed',
                entityType: 'PayoutStatement',
                entityId: row.statementId,
                after: { consignmentId: row.consignmentId, kind: row.match, paidOut: row.paidOut, note },
            }),
        );
        return true;
    }

    // ── Lost parcels ────────────────────────────────────────────────────────────────────────

    async claims(ctx: RequestContext, options: { status?: string | null }) {
        const claims = await this.connection.getRepository(ctx, BdCourierClaim).find({
            where: isClaimStatus(options.status) ? { status: options.status } : {},
            order: { id: 'DESC' },
            take: 500,
        });
        const numbers = await this.orderNumbers(
            ctx,
            claims.map(claim => claim.orderId),
        );
        return claims.map(claim => claimView(claim, numbers.get(String(claim.orderId)) ?? null));
    }

    /**
     * Opens a claim for a lost parcel (by order ID, or by a typed order number or consignment ID),
     * or changes one: status, amount, notes.
     */
    async saveClaim(
        ctx: RequestContext,
        input: {
            id?: ID | null;
            orderId?: ID | null;
            code?: string | null;
            status: string;
            amount: number;
            notes?: string | null;
        },
    ) {
        if (!isClaimStatus(input.status)) throw refuse('invalid-status');
        if (
            !Number.isSafeInteger(input.amount) ||
            input.amount < 0 ||
            input.amount > RETURN_LIMITS.maxCharge ||
            !isWholeTaka(input.amount)
        ) {
            throw refuse('invalid-amount');
        }
        const notes = cleanText(input.notes ?? '', { multiline: true });
        if (textLength(notes) > 1000) throw refuse('note-too-long');
        const repo = this.connection.getRepository(ctx, BdCourierClaim);
        let claim: BdCourierClaim;
        let before: { status: ClaimStatus; amount: number } | null = null;
        if (input.id) {
            const found = await repo.findOne({ where: { id: input.id } });
            if (!found) throw refuse('not-found');
            before = { status: found.status, amount: found.amount };
            claim = found;
        } else {
            const booking = await this.bookingForClaim(ctx, input.orderId ?? null, input.code ?? null);
            if (!booking) throw refuse('no-booking');
            claim = new BdCourierClaim({
                orderId: booking.orderId,
                bookingId: booking.id,
                courier: booking.courierName ?? booking.courier,
                consignmentId: booking.consignmentId ?? '',
            });
        }
        claim.status = input.status;
        claim.amount = input.amount;
        claim.notes = notes;
        claim.updatedBy = await this.staffName(ctx);
        const saved = await repo.save(claim);
        const numbers = await this.orderNumbers(ctx, [saved.orderId]);
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: before ? 'claim.updated' : 'claim.opened',
                entityType: 'Order',
                entityId: saved.orderId,
                before,
                after: {
                    status: saved.status,
                    amount: saved.amount,
                    consignmentId: saved.consignmentId,
                    orderNumber: numbers.get(String(saved.orderId)) ?? null,
                },
            }),
        );
        return claimView(saved, numbers.get(String(saved.orderId)) ?? null);
    }

    private async bookingForClaim(ctx: RequestContext, orderId: ID | null, code: string | null) {
        const repo = this.connection.getRepository(ctx, BdCourierBooking);
        if (orderId) {
            return repo.findOne({
                where: { orderId, status: In(['booked', 'manual']) },
                order: { id: 'DESC' },
            });
        }
        const text = cleanText(code ?? '').slice(0, 80);
        if (!text) return null;
        const byParcel = await repo
            .createQueryBuilder('booking')
            .where('LOWER(booking.consignmentId) = :code OR LOWER(booking.trackingCode) = :code', {
                code: text.toLowerCase(),
            })
            .andWhere("booking.status IN ('booked', 'manual')")
            .orderBy('booking.id', 'DESC')
            .getOne();
        if (byParcel) return byParcel;
        const number = normalizeOrderNumberSearch(text);
        if (!number) return null;
        const order = await this.connection
            .getRepository(ctx, Order)
            .findOne({ where: { customFields: { orderNumber: number } } });
        if (!order) return null;
        return repo.findOne({
            where: { orderId: order.id, status: In(['booked', 'manual']) },
            order: { id: 'DESC' },
        });
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────────────────

    private async orderNumbers(ctx: RequestContext, ids: Array<ID | null>): Promise<Map<string, string>> {
        const wanted = [...new Set(ids.filter((id): id is ID => id != null).map(String))];
        const numbers = new Map<string, string>();
        for (const chunk of chunks(wanted)) {
            const orders = await this.connection.getRepository(ctx, Order).find({ where: { id: In(chunk) } });
            for (const order of orders)
                numbers.set(String(order.id), order.customFields.orderNumber ?? order.code);
        }
        return numbers;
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

/**
 * The COD the courier should have collected: what has settled as cash on delivery, plus, while the
 * parcel is out or delivered, what is still waiting. A parcel that came back undelivered owes nothing.
 */
export function expectedCod(order: Pick<Order, 'state' | 'payments'>): number {
    const cod = (order.payments ?? []).filter((payment: Payment) => payment.method === COD_METHOD_CODE);
    const settled = cod
        .filter(payment => payment.state === 'Settled')
        .reduce((sum, payment) => sum + payment.amount, 0);
    if (!['Shipped', 'PartiallyShipped', 'Delivered', 'PartiallyDelivered'].includes(order.state))
        return settled;
    return (
        settled +
        cod
            .filter(payment => payment.state === 'Authorized')
            .reduce((sum, payment) => sum + payment.amount, 0)
    );
}

function chunks<T>(list: T[], size = 500): T[][] {
    const out: T[][] = [];
    for (let start = 0; start < list.length; start += size) out.push(list.slice(start, start + size));
    return out;
}

function statementView(statement: BdPayoutStatement) {
    return {
        id: statement.id,
        format: statement.format,
        fileName: statement.fileName,
        createdAt: statement.createdAt,
        importedBy: statement.importedBy,
        rowCount: statement.rowCount,
        matchedCount: statement.matchedCount,
        unknownCount: statement.unknownCount,
        duplicateCount: statement.duplicateCount,
        collected: statement.collected,
        charges: statement.charges,
        paidOut: statement.paidOut,
        postedAccountId: statement.postedAccountId,
        postedAt: statement.postedAt,
    };
}

function reconciliationView(record: BdOrderReconciliation) {
    return {
        orderId: record.orderId,
        courier: record.courier,
        consignmentId: record.consignmentId,
        expected: record.expected,
        collected: record.collected,
        deliveryFee: record.deliveryFee,
        codFee: record.codFee,
        returnFee: record.returnFee,
        paidOut: record.paidOut,
        difference: record.difference,
        netRevenue: record.netRevenue,
        status: record.status,
        decision: record.decision,
        decisionNote: record.decisionNote,
        decisionBy: record.decisionBy,
        decisionAt: record.decisionAt,
        lastPayoutDate: record.lastPayoutDate,
    };
}

function claimView(claim: BdCourierClaim, orderNumber: string | null) {
    return {
        id: claim.id,
        orderId: claim.orderId,
        orderNumber,
        courier: claim.courier,
        consignmentId: claim.consignmentId,
        status: claim.status,
        amount: claim.amount,
        notes: claim.notes,
        updatedBy: claim.updatedBy,
        createdAt: claim.createdAt,
        updatedAt: claim.updatedAt,
    };
}
