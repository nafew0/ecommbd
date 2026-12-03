import { findDistrict, findThana } from '@ecommbd/bd-geo';
import { bdStatusOf, isPlaceholderEmail, legacyOrderStatus, parseBdMobile } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    Administrator,
    Customer,
    EventBus,
    type ID,
    Logger,
    type RequestContext,
    SessionService,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { BdActivityEvent } from '../bd-core';
import { AccountService } from './account.service';
import { DELETED_NAME, loggerCtx } from './constants';
import { BdLoginCode, BdPrivacyRequest } from './entities';

const REMOVED = '[removed]';
type Row = Record<string, unknown>;

/** Columns on `order` that hold personal data or identifiers: cleared on deletion (when present). */
const ORDER_COLUMNS_TO_CLEAR = [
    'customFieldsContactemail',
    'customFieldsCustomernote',
    'customFieldsMetauseragent',
    'customFieldsMetaclientip',
    'customFieldsMetafbc',
    'customFieldsMetafbp',
    'customFieldsGaclientid',
    'customFieldsGasessionid',
    'customFieldsTiktokttp',
    'customFieldsTiktokttclid',
    'customFieldsDevicehash',
    'customFieldsDraftinput',
    'customFieldsAddresscheck',
    'customFieldsReferrer',
    'customFieldsFbclid',
    'customFieldsGclid',
    'customFieldsTtclid',
];

/** Free-text columns tied to the customer's orders, where staff may have written their details. */
const ORDER_TEXT_COLUMNS: Array<[table: string, column: string, json: boolean]> = [
    ['"order"', '"customFieldsCancelnote"', false],
    ['order_modification', 'note', false],
    ['bd_courier_booking', 'events', true],
    ['bd_courier_claim', 'notes', false],
    ['bd_order_return', 'note', false],
    ['bd_order_reconciliation', '"decisionNote"', false],
    ['bd_payment_attempt', 'events', true],
    ['bd_payment_attempt', '"reviewNote"', false],
    ['payment', 'metadata', false],
    ['history_entry', 'data', false],
];

/** WooCommerce snapshot keys kept on an imported order after deletion: the money and the items. */
const LEGACY_KEEP = [
    'id',
    'number',
    'status',
    'currency',
    'date_created',
    'date_created_gmt',
    'date_paid',
    'date_completed',
    'total',
    'total_tax',
    'shipping_total',
    'discount_total',
    'payment_method',
    'payment_method_title',
    '_refunds',
];

/** Every way a Bangladeshi number may be written in stored text. */
function phoneForms(phone: string): string[] {
    const parsed = parseBdMobile(phone);
    if (!parsed.ok) return phone.length >= 6 ? [phone] : [];
    const e164 = parsed.phone.e164;
    const national = `0${e164.slice(4)}`;
    return [e164, e164.slice(1), national, e164.slice(4), `${national.slice(0, 5)}-${national.slice(5)}`];
}

/**
 * "Download my data" and "Delete my account" (roadmap phase 32). Deleting anonymizes: the
 * customer's personal fields everywhere (record, account, orders, imported orders, messages, codes,
 * addresses, payment and courier details, staff notes) are cleared or replaced, while orders keep
 * their items, amounts, payments and district for the merchant's accounts and reports.
 */
@Injectable()
export class PrivacyService {
    constructor(
        private connection: TransactionalConnection,
        private accounts: AccountService,
        private sessions: SessionService,
        private eventBus: EventBus,
    ) {}

    private async record(
        ctx: RequestContext,
        customerId: ID,
        kind: 'export' | 'delete',
        requestedBy: 'shopper' | 'staff',
        summary: Record<string, number>,
    ) {
        let staffName: string | null = null;
        if (requestedBy === 'staff' && ctx.activeUserId) {
            const admin = await this.connection
                .getRepository(ctx, Administrator)
                .findOne({ where: { user: { id: ctx.activeUserId } } });
            staffName = admin ? `${admin.firstName} ${admin.lastName}`.trim().slice(0, 120) : null;
        }
        await this.connection
            .getRepository(ctx, BdPrivacyRequest)
            .save(
                new BdPrivacyRequest({
                    customerId: Number(customerId),
                    kind,
                    requestedBy,
                    staffName,
                    summary,
                }),
            );
        await this.eventBus.publish(
            new BdActivityEvent(ctx, {
                action: kind === 'export' ? 'customer.dataExported' : 'customer.anonymized',
                entityType: 'Customer',
                entityId: customerId,
                after: { by: requestedBy, ...summary },
            }),
        );
    }

    /** Everything the store keeps about the customer, as one JSON document. */
    async exportData(ctx: RequestContext, customerId: ID, requestedBy: 'shopper' | 'staff') {
        const customer = await this.connection.getRepository(ctx, Customer).findOne({
            where: { id: customerId },
            relations: { addresses: true },
        });
        if (!customer || customer.deletedAt) return null;
        const fields = customer.customFields as Record<string, unknown>;
        const { hiddenBefore } = this.accounts.gateOf(customer);
        const visible = (date: Date | null) => !hiddenBefore || (date && date >= hiddenBefore);
        const language = ctx.languageCode === 'en' ? 'en' : 'bn';
        const place = (districtId?: string, thanaId?: string) => ({
            district: districtId ? (findDistrict(districtId)?.[language] ?? '') : '',
            thana: thanaId && districtId ? (findThana(thanaId)?.[language] ?? '') : '',
        });
        const orders = (await this.connection.rawConnection.query(
            `SELECT o.id, o."customFieldsOrdernumber" AS number, o."orderPlacedAt" AS "placedAt", o.state,
                    o."subTotalWithTax" + o."shippingWithTax" AS total, o."shippingWithTax" AS delivery,
                    o."shippingAddress" AS address, o."customFieldsCustomernote" AS note
             FROM "order" o WHERE o."customerId" = $1 AND o."orderPlacedAt" IS NOT NULL ORDER BY o."orderPlacedAt"`,
            [customerId],
        )) as Row[];
        const lines = (await this.connection.rawConnection.query(
            `SELECT l."orderId", pvt.name, l.quantity, l."listPrice" AS "unitPrice"
             FROM order_line l LEFT JOIN product_variant_translation pvt ON pvt."baseId" = l."productVariantId" AND pvt."languageCode" = $2
             WHERE l."orderId" = ANY($1::int[]) AND l.quantity > 0`,
            [orders.map(order => order.id), language],
        )) as Row[];
        const payments = (await this.connection.rawConnection.query(
            `SELECT "orderId", method, amount, state FROM payment WHERE "orderId" = ANY($1::int[])`,
            [orders.map(order => order.id)],
        )) as Row[];
        const legacy = (await this.connection.rawConnection.query(
            `SELECT number, status, total, "placedAt", snapshot FROM woo_legacy_order WHERE "customerId" = $1 ORDER BY "placedAt"`,
            [customerId],
        )) as Row[];
        const phone = (fields.phone as string | null) ?? null;
        const reviews = phone
            ? ((await this.connection.rawConnection.query(
                  `SELECT r.rating, r.text, r."createdAt", pt.name AS product FROM bd_review r
                   LEFT JOIN product_translation pt ON pt."baseId" = r."productId" AND pt."languageCode" = $2
                   WHERE r.phone = $1 ORDER BY r."createdAt"`,
                  [phone, language],
              )) as Row[])
            : [];
        const requests = await this.connection
            .getRepository(ctx, BdPrivacyRequest)
            .find({ where: { customerId: Number(customerId) }, order: { createdAt: 'ASC' } });
        const taka = (poisha: unknown) => Math.round(Number(poisha ?? 0)) / 100;
        const data = {
            exportedAt: new Date().toISOString(),
            note: 'Amounts are in taka. Times are in UTC.',
            profile: {
                name: `${customer.firstName} ${customer.lastName}`.trim(),
                phone,
                alternatePhone: (fields.alternatePhone as string | null) ?? null,
                email: isPlaceholderEmail(customer.emailAddress) ? null : customer.emailAddress,
                smsOptOut: !!fields.smsOptOut,
                customerSince: customer.createdAt.toISOString(),
            },
            addresses: (customer.addresses ?? [])
                .filter(address => visible(address.createdAt))
                .map(address => {
                    const extra = (address.customFields ?? {}) as Record<string, string | null>;
                    return {
                        name: address.fullName,
                        phone: address.phoneNumber,
                        ...place(extra.districtId ?? undefined, extra.thanaId ?? undefined),
                        area: extra.area ?? '',
                        street: address.streetLine1,
                        landmark: extra.landmark ?? '',
                    };
                }),
            orders: orders
                .filter(order => visible(order.placedAt as Date))
                .map(order => {
                    const address = (
                        typeof order.address === 'string' ? JSON.parse(order.address) : (order.address ?? {})
                    ) as Row;
                    const extra = (address.customFields ?? {}) as Record<string, string>;
                    return {
                        number: order.number,
                        placedAt: new Date(order.placedAt as string).toISOString(),
                        status: bdStatusOf(String(order.state)) ?? String(order.state),
                        items: lines
                            .filter(line => line.orderId === order.id)
                            .map(line => ({
                                name: line.name,
                                quantity: line.quantity,
                                unitPrice: taka(line.unitPrice),
                            })),
                        delivery: taka(order.delivery),
                        total: taka(order.total),
                        payments: payments
                            .filter(payment => payment.orderId === order.id)
                            .map(payment => ({
                                method: payment.method,
                                amount: taka(payment.amount),
                                state: payment.state,
                            })),
                        deliveredTo: {
                            name: address.fullName ?? '',
                            phone: address.phoneNumber ?? '',
                            ...place(extra.districtId, extra.thanaId),
                            area: extra.area ?? '',
                            street: address.streetLine1 ?? '',
                            landmark: extra.landmark ?? '',
                        },
                        note: order.note ?? '',
                    };
                }),
            importedOrders: legacy
                .filter(order => visible(order.placedAt ? new Date(order.placedAt as string) : null))
                .map(order => {
                    const snapshot = (order.snapshot ?? {}) as Row;
                    return {
                        number: order.number,
                        placedAt: order.placedAt ? new Date(order.placedAt as string).toISOString() : null,
                        status: legacyOrderStatus(String(order.status)),
                        total: taka(order.total),
                        items: ((snapshot.line_items as Row[] | undefined) ?? []).map(item => ({
                            name: item.name,
                            quantity: item.quantity,
                            total: item.total,
                        })),
                        billing: snapshot.billing ?? null,
                        shipping: snapshot.shipping ?? null,
                    };
                }),
            reviews: reviews.map(review => ({
                product: review.product,
                rating: review.rating,
                text: review.text,
                at: new Date(review.createdAt as string).toISOString(),
            })),
            requests: requests.map(request => ({ kind: request.kind, at: request.createdAt.toISOString() })),
        };
        await this.record(ctx, customerId, 'export', requestedBy, { orders: data.orders.length });
        return data;
    }

    /** The strings to look for in free text: the customer's phones, emails, names and address lines. */
    private async needlesFor(
        ctx: RequestContext,
        customer: Customer,
        orders: Row[],
        legacy: Row[],
    ): Promise<string[]> {
        const fields = customer.customFields as Record<string, unknown>;
        const { gate } = this.accounts.gateOf(customer);
        const phones = new Set<string>();
        const words = new Set<string>();
        const addPhone = (value: unknown) => {
            if (typeof value === 'string' && value.trim())
                for (const form of phoneForms(value.trim())) phones.add(form);
        };
        const addWord = (value: unknown) => {
            if (typeof value !== 'string') return;
            const text = value.trim();
            if ([...text].length >= 3 && !isPlaceholderEmail(text)) words.add(text);
        };
        addPhone(fields.phone);
        addPhone(fields.alternatePhone);
        addPhone(customer.phoneNumber);
        addWord(customer.firstName);
        addWord(customer.lastName);
        addWord(`${customer.firstName} ${customer.lastName}`.trim());
        addWord(customer.emailAddress);
        if (gate) {
            addWord(gate.firstName);
            addWord(gate.lastName);
            addWord(gate.emailAddress);
        }
        const user = customer.user;
        if (user) addWord(user.identifier);
        for (const address of customer.addresses ?? []) {
            const extra = (address.customFields ?? {}) as Record<string, unknown>;
            addWord(address.fullName);
            addPhone(address.phoneNumber);
            addPhone(extra.alternatePhone);
            addWord(address.streetLine1);
            addWord(address.streetLine2);
            addWord(extra.area);
            addWord(extra.landmark);
        }
        for (const order of orders) {
            const address = (
                typeof order.address === 'string' ? JSON.parse(order.address) : (order.address ?? {})
            ) as Row;
            const extra = (address.customFields ?? {}) as Row;
            addWord(address.fullName);
            addPhone(address.phoneNumber);
            addPhone(extra.alternatePhone);
            addWord(address.streetLine1);
            addWord(address.streetLine2);
            addWord(extra.area);
            addWord(extra.landmark);
            addWord(order.contactEmail);
        }
        for (const order of legacy) {
            addPhone(order.phone);
            const snapshot = (order.snapshot ?? {}) as Row;
            for (const key of ['billing', 'shipping'] as const) {
                const part = (snapshot[key] ?? {}) as Row;
                addWord(part.first_name);
                addWord(part.last_name);
                addWord(`${String(part.first_name ?? '')} ${String(part.last_name ?? '')}`.trim());
                addWord(part.address_1);
                addWord(part.address_2);
                addWord(part.email);
                addPhone(part.phone);
            }
        }
        // Longest first, so a full name is replaced before its parts.
        return [...phones, ...words].sort((a, b) => b.length - a.length);
    }

    /** Replaces each needle in one column of the rows `where` picks. */
    private async scrub(
        tx: RequestContext,
        table: string,
        column: string,
        json: boolean,
        where: string,
        params: unknown[],
        needles: string[],
    ) {
        const repository = this.connection.getRepository(tx, Customer);
        for (const needle of needles) {
            const term = json ? JSON.stringify(needle).slice(1, -1) : needle;
            const n = params.length + 1;
            const target = json ? `${column}::text` : column;
            const value = json
                ? `replace(${column}::text, $${n}, '${REMOVED}')::jsonb`
                : `replace(${column}, $${n}, '${REMOVED}')`;
            await repository.query(
                `UPDATE ${table} SET ${column} = ${value} WHERE ${where} AND strpos(${target}, $${n}) > 0`,
                [...params, term],
            );
        }
    }

    /** "Delete my account", or staff deleting a customer's data at their request. */
    async anonymize(ctx: RequestContext, customerId: ID, requestedBy: 'shopper' | 'staff') {
        const customer = await this.connection.getRepository(ctx, Customer).findOne({
            where: { id: customerId },
            relations: { user: true, addresses: true },
        });
        if (!customer || customer.deletedAt) return null;
        const orders = (await this.connection.rawConnection.query(
            `SELECT id, code, "shippingAddress" AS address, "billingAddress" AS billing, "customFieldsContactemail" AS "contactEmail"
             FROM "order" WHERE "customerId" = $1`,
            [customerId],
        )) as Row[];
        const legacy = (await this.connection.rawConnection.query(
            `SELECT id, phone, snapshot FROM woo_legacy_order WHERE "customerId" = $1`,
            [customerId],
        )) as Row[];
        const needles = await this.needlesFor(ctx, customer, orders, legacy);
        const phones = needles.filter(needle => parseBdMobile(needle).ok);
        const orderIds = orders.map(order => Number(order.id));
        const user = customer.user && !customer.user.deletedAt ? customer.user : null;
        const summary = {
            orders: orders.length,
            importedOrders: legacy.length,
            addresses: customer.addresses?.length ?? 0,
        };

        await this.connection.withTransaction(ctx, async tx => {
            const q = (sql: string, params: unknown[] = []) =>
                this.connection.getRepository(tx, Customer).query(sql, params);
            const orderColumns = new Set(
                (
                    (await q(
                        `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'order'`,
                    )) as Array<{ column_name: string }>
                ).map(row => row.column_name),
            );
            const clear = ORDER_COLUMNS_TO_CLEAR.filter(column => orderColumns.has(column));
            for (const order of orders) {
                await q(
                    `UPDATE "order" SET "shippingAddress" = $2, "billingAddress" = $3${clear.map(column => `, "${column}" = NULL`).join('')} WHERE id = $1`,
                    [
                        order.id,
                        JSON.stringify(anonymousAddress(order.address)),
                        JSON.stringify(anonymousAddress(order.billing)),
                    ],
                );
            }
            if (orderIds.length) {
                await q(
                    `UPDATE order_modification SET "shippingAddressChange" = NULL, "billingAddressChange" = NULL WHERE "orderId" = ANY($1::int[])`,
                    [orderIds],
                );
                await q(
                    `UPDATE bd_payment_attempt SET "payerAccount" = NULL WHERE "orderId" = ANY($1::int[])`,
                    [orderIds],
                );
                for (const [table, column, json] of ORDER_TEXT_COLUMNS) {
                    const key = table === '"order"' ? 'id' : '"orderId"';
                    await this.scrub(tx, table, column, json, `${key} = ANY($1::int[])`, [orderIds], needles);
                }
                // Refunds hang off the order's payments.
                await this.scrub(
                    tx,
                    'refund',
                    'metadata',
                    false,
                    `"paymentId" IN (SELECT id FROM payment WHERE "orderId" = ANY($1::int[]))`,
                    [orderIds],
                    needles,
                );
                // A payment sent from someone else's bKash or Nagad: its number goes too.
                for (const [table, column] of [
                    ['payment', 'metadata'],
                    ['bd_payment_attempt', 'events'],
                ] as const) {
                    const rows = (await q(
                        `SELECT id, ${column} AS value FROM ${table} WHERE "orderId" = ANY($1::int[])`,
                        [orderIds],
                    )) as Array<{ id: number; value: unknown }>;
                    for (const row of rows) {
                        const parsed = typeof row.value === 'string' ? safeJson(row.value) : row.value;
                        if (parsed === undefined) continue;
                        const cleaned = withoutPhones(parsed);
                        if (JSON.stringify(cleaned) !== JSON.stringify(parsed))
                            await q(`UPDATE ${table} SET ${column} = $2 WHERE id = $1`, [
                                row.id,
                                JSON.stringify(cleaned),
                            ]);
                    }
                }
                // Tracking events still waiting for Meta, TikTok or Google are never sent, and sent ones go.
                await q(`DELETE FROM bd_meta_event WHERE "orderId" = ANY($1::int[])`, [orderIds]);
                await q(`DELETE FROM bd_marketing_event WHERE "orderId" = ANY($1::int[])`, [orderIds]);
                await q(`DELETE FROM bd_otp_code WHERE "orderId" = ANY($1::int[])`, [orderIds]);
                await q(`UPDATE bd_review SET name = $2, phone = NULL WHERE "orderId" = ANY($1::int[])`, [
                    orderIds,
                    DELETED_NAME,
                ]);
            }
            if (phones.length) {
                await q(`DELETE FROM bd_otp_code WHERE phone = ANY($1::text[])`, [phones]);
                await q(`DELETE FROM bd_incomplete_checkout WHERE phone = ANY($1::text[])`, [phones]);
                await q(`DELETE FROM bd_contact_message WHERE phone = ANY($1::text[])`, [phones]);
                await q(`UPDATE bd_review SET name = $2, phone = NULL WHERE phone = ANY($1::text[])`, [
                    phones,
                    DELETED_NAME,
                ]);
                await this.connection
                    .getRepository(tx, BdLoginCode)
                    .createQueryBuilder()
                    .delete()
                    .where('phone = ANY(:phones)', { phones })
                    .execute();
            }
            // SMS kept for the cost report, without who they went to or what they said.
            // (Some events key their message by phone: the key goes too, still unique.)
            await q(
                `UPDATE bd_sms_message SET "to" = '', body = $3,
                        "idempotencyKey" = CASE WHEN strpos("idempotencyKey", '880') > 0 THEN 'removed:' || id ELSE "idempotencyKey" END
                 WHERE "orderId" = ANY($1::int[]) OR "to" = ANY($2::text[])`,
                [orderIds, phones, REMOVED],
            );
            await this.scrub(
                tx,
                'bd_review',
                'text',
                false,
                `"orderId" = ANY($1::int[]) OR name = $2`,
                [orderIds, DELETED_NAME],
                needles,
            );
            await q(`DELETE FROM bd_incomplete_checkout WHERE "orderId" = ANY($1::int[])`, [orderIds]);
            for (const order of legacy) {
                const snapshot = (order.snapshot ?? {}) as Row;
                const kept: Row = {};
                for (const key of LEGACY_KEEP) if (key in snapshot) kept[key] = snapshot[key];
                kept.line_items = ((snapshot.line_items as Row[] | undefined) ?? []).map(item => ({
                    name: item.name,
                    quantity: item.quantity,
                    total: item.total,
                    sku: item.sku,
                    product_id: item.product_id,
                    variation_id: item.variation_id,
                }));
                await q(`UPDATE woo_legacy_order SET phone = NULL, snapshot = $2 WHERE id = $1`, [
                    order.id,
                    JSON.stringify(kept),
                ]);
            }
            await this.scrub(
                tx,
                'woo_mapping',
                'metadata',
                true,
                `kind = 'customers' AND "targetId" = $1`,
                [String(customerId)],
                needles,
            );
            await q(`DELETE FROM woo_legacy_auth WHERE "customerId" = $1`, [customerId]);
            await q(`DELETE FROM history_entry WHERE "customerId" = $1`, [customerId]);
            await q(`DELETE FROM address WHERE "customerId" = $1`, [customerId]);
            if (user) {
                await q(`DELETE FROM authentication_method WHERE "userId" = $1`, [user.id]);
                await this.connection.getRepository(tx, User).update(user.id, {
                    identifier: `deleted-${user.id}@deleted.invalid`,
                    verified: false,
                    deletedAt: new Date(),
                });
            }
            await this.connection.getRepository(tx, Customer).update(customerId, {
                firstName: DELETED_NAME,
                lastName: '',
                title: '',
                emailAddress: `deleted-${customerId}@deleted.invalid`,
                phoneNumber: '',
                deletedAt: new Date(),
                customFields: {
                    phone: null,
                    alternatePhone: null,
                    internalNotes: null,
                    historyHiddenBefore: null,
                    historyGate: null,
                },
            } as never);
        });
        if (user) await this.sessions.deleteSessionsByUser(ctx, user);
        await this.record(ctx, customerId, 'delete', requestedBy, summary);
        Logger.info(`Customer ${customerId} was anonymized (${requestedBy})`, loggerCtx);
        return summary;
    }

    async list(ctx: RequestContext, skip = 0, take = 50) {
        const [items, totalItems] = await this.connection.getRepository(ctx, BdPrivacyRequest).findAndCount({
            order: { createdAt: 'DESC' },
            skip: Math.max(0, skip),
            take: Math.min(Math.max(1, take), 100),
        });
        return { items, totalItems };
    }
}

/** An order address without the person: the district and thana stay for delivery reports. */
function anonymousAddress(value: unknown): Row {
    const address = (typeof value === 'string' ? (value ? JSON.parse(value) : {}) : (value ?? {})) as Row;
    const extra = (address.customFields ?? {}) as Row;
    return {
        fullName: Object.keys(address).length ? DELETED_NAME : '',
        company: '',
        streetLine1: '',
        streetLine2: '',
        city: address.city ?? '',
        province: address.province ?? '',
        postalCode: '',
        country: address.country ?? undefined,
        countryCode: address.countryCode ?? undefined,
        phoneNumber: '',
        customFields: {
            districtId: extra.districtId ?? null,
            thanaId: extra.thanaId ?? null,
            area: null,
            landmark: null,
            alternatePhone: null,
        },
    };
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** The same JSON with every value that is a Bangladeshi mobile number replaced. */
function withoutPhones(value: unknown): unknown {
    if (typeof value === 'string') return /\d{6}/.test(value) && parseBdMobile(value).ok ? REMOVED : value;
    if (Array.isArray(value)) return value.map(withoutPhones);
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutPhones(item)]));
    return value;
}
