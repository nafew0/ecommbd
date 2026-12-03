import { findDistrict, findThana } from '@ecommbd/bd-geo';
import { bdStatusOf, legacyOrderStatus } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { type ID, OrderService, type RequestContext, TransactionalConnection } from '@vendure/core';
import { TrackingService } from '../bd-tracking';
import { AccountService } from './account.service';

type Row = Record<string, unknown>;

export interface AccountOrderSummary {
    /** The order's code, or `old-<id>` for an order imported from WooCommerce. */
    ref: string;
    orderNumber: string;
    placedAt: Date | null;
    status: string;
    total: number;
    itemCount: number;
    firstItem: string;
    imported: boolean;
}

const LEGACY_REF = /^old-(\d{1,12})$/;
const SKIPPED_WOO_STATUSES = ['checkout-draft', 'trash'];

/**
 * The signed-in shopper's orders (roadmap phase 32): live orders and orders imported from
 * WooCommerce, newest first, without the ones the recycled-number rule hides.
 */
@Injectable()
export class AccountOrdersService {
    constructor(
        private connection: TransactionalConnection,
        private accounts: AccountService,
        private orderService: OrderService,
        private moduleRef: ModuleRef,
    ) {}

    async list(ctx: RequestContext, skip = 0, take = 20) {
        const customer = await this.accounts.activeCustomer(ctx);
        if (!customer) return null;
        const { hiddenBefore } = this.accounts.gateOf(customer);
        const params = [customer.id, hiddenBefore, SKIPPED_WOO_STATUSES];
        const base = `
            SELECT o.code AS ref, o."customFieldsOrdernumber" AS number, o."orderPlacedAt" AS "placedAt", o.state AS status,
                   o."subTotalWithTax" + o."shippingWithTax" AS total, false AS imported,
                   (SELECT COALESCE(sum(l.quantity), 0) FROM order_line l WHERE l."orderId" = o.id)::int AS "itemCount",
                   (SELECT pvt.name FROM order_line l JOIN product_variant_translation pvt ON pvt."baseId" = l."productVariantId"
                     WHERE l."orderId" = o.id AND l.quantity > 0 ORDER BY l.id, pvt."languageCode" = $4 DESC LIMIT 1) AS "firstItem"
            FROM "order" o
            WHERE o."customerId" = $1 AND o."orderPlacedAt" IS NOT NULL AND ($2::timestamp IS NULL OR o."orderPlacedAt" >= $2)
            UNION ALL
            SELECT 'old-' || w.id, w.number, w."placedAt", w.status, w.total::bigint, true,
                   COALESCE((SELECT sum((item->>'quantity')::int) FROM jsonb_array_elements(COALESCE(w.snapshot->'line_items', '[]'::jsonb)) item), 0)::int,
                   w.snapshot->'line_items'->0->>'name'
            FROM woo_legacy_order w
            WHERE w."customerId" = $1 AND w."liveOrderId" IS NULL AND NOT (w.status = ANY($3::text[]))
              AND ($2::timestamp IS NULL OR w."placedAt" >= $2)`;
        const language = ctx.languageCode === 'en' ? 'en' : 'bn';
        const rows = (await this.connection.rawConnection.query(
            `SELECT * FROM (${base}) a ORDER BY "placedAt" DESC NULLS LAST LIMIT $5 OFFSET $6`,
            [...params, language, Math.min(Math.max(1, take), 50), Math.max(0, skip)],
        )) as Row[];
        const [{ count }] = (await this.connection.rawConnection.query(
            `SELECT (SELECT count(*) FROM "order" o WHERE o."customerId" = $1 AND o."orderPlacedAt" IS NOT NULL
                       AND ($2::timestamp IS NULL OR o."orderPlacedAt" >= $2))
                  + (SELECT count(*) FROM woo_legacy_order w WHERE w."customerId" = $1 AND w."liveOrderId" IS NULL
                       AND NOT (w.status = ANY($3::text[])) AND ($2::timestamp IS NULL OR w."placedAt" >= $2)) AS count`,
            params,
        )) as Array<{ count: string }>;
        const hiddenCount = hiddenBefore ? await this.hiddenCount(customer.id, hiddenBefore) : 0;
        return {
            totalItems: Number(count),
            hiddenCount,
            items: rows.map((row): AccountOrderSummary => ({
                ref: String(row.ref),
                orderNumber: String(row.number ?? ''),
                placedAt: row.placedAt ? new Date(row.placedAt as string) : null,
                status: row.imported
                    ? legacyOrderStatus(String(row.status))
                    : (bdStatusOf(String(row.status)) ?? 'new'),
                total: Number(row.total ?? 0),
                itemCount: Number(row.itemCount ?? 0),
                firstItem: String(row.firstItem ?? ''),
                imported: !!row.imported,
            })),
        };
    }

    private async hiddenCount(customerId: ID, hiddenBefore: Date): Promise<number> {
        const [{ count }] = (await this.connection.rawConnection.query(
            `SELECT (SELECT count(*) FROM "order" WHERE "customerId" = $1 AND "orderPlacedAt" < $2)
                  + (SELECT count(*) FROM woo_legacy_order WHERE "customerId" = $1 AND "liveOrderId" IS NULL AND ("placedAt" < $2 OR "placedAt" IS NULL)) AS count`,
            [customerId, hiddenBefore],
        )) as Array<{ count: string }>;
        return Number(count);
    }

    /** One of the shopper's orders, in full: items, amounts, delivery address and progress. */
    async detail(ctx: RequestContext, ref: string) {
        const customer = await this.accounts.activeCustomer(ctx);
        if (!customer || typeof ref !== 'string' || ref.length > 60) return null;
        const { hiddenBefore } = this.accounts.gateOf(customer);
        const language = ctx.languageCode === 'en' ? 'en' : 'bn';
        const legacy = LEGACY_REF.exec(ref);
        if (legacy) {
            const [row] = (await this.connection.rawConnection.query(
                `SELECT * FROM woo_legacy_order WHERE id = $1 AND "customerId" = $2 AND "liveOrderId" IS NULL`,
                [Number(legacy[1]), customer.id],
            )) as Row[];
            if (!row) return null;
            const placedAt = row.placedAt ? new Date(row.placedAt as string) : null;
            if (hiddenBefore && (!placedAt || placedAt < hiddenBefore)) return null;
            const snapshot = (row.snapshot ?? {}) as Row;
            const shipping = (
                (snapshot.shipping as Row | undefined)?.address_1 ? snapshot.shipping : snapshot.billing
            ) as Row | undefined;
            const toPoisha = (value: unknown) => Math.round(Number(value ?? 0) * 100);
            const items = ((snapshot.line_items as Row[] | undefined) ?? []).map(item => ({
                name: String(item.name ?? ''),
                quantity: Number(item.quantity ?? 0),
                unitPrice: Number(item.quantity)
                    ? Math.round(toPoisha(item.total) / Number(item.quantity))
                    : 0,
                total: toPoisha(item.total),
            }));
            return {
                ref,
                orderNumber: String(row.number),
                placedAt,
                status: legacyOrderStatus(String(row.status)),
                imported: true,
                timeline: [],
                lines: items,
                subTotal: items.reduce((sum, item) => sum + item.total, 0),
                delivery: toPoisha(snapshot.shipping_total),
                discount: toPoisha(snapshot.discount_total),
                total: Number(row.total ?? 0),
                codDue: 0,
                payment: String(snapshot.payment_method_title ?? snapshot.payment_method ?? ''),
                address: {
                    name: `${String(shipping?.first_name ?? '')} ${String(shipping?.last_name ?? '')}`.trim(),
                    phone: String((snapshot.billing as Row | undefined)?.phone ?? row.phone ?? ''),
                    district: String(shipping?.city ?? shipping?.state ?? ''),
                    thana: '',
                    area: '',
                    street: [shipping?.address_1, shipping?.address_2].filter(Boolean).join(', '),
                    landmark: '',
                },
                note: String(snapshot.customer_note ?? ''),
                trackingUrl: null,
            };
        }
        const [found] = (await this.connection.rawConnection.query(
            `SELECT id, "orderPlacedAt" FROM "order" WHERE code = $1 AND "customerId" = $2 AND "orderPlacedAt" IS NOT NULL`,
            [ref, customer.id],
        )) as Array<{ id: number; orderPlacedAt: Date }>;
        if (!found || (hiddenBefore && new Date(found.orderPlacedAt) < hiddenBefore)) return null;
        const tracked = await this.moduleRef.get(TrackingService, { strict: false }).view(ctx, found.id);
        const order = await this.orderService.findOne(ctx, found.id);
        if (!tracked || !order) return null;
        const address = order.shippingAddress ?? {};
        const extra = (address.customFields ?? {}) as Record<string, string | null | undefined>;
        const discount = order.discounts.reduce((sum, item) => sum + item.amountWithTax, 0);
        return {
            ref,
            orderNumber: tracked.orderNumber,
            placedAt: tracked.placedAt,
            status: tracked.status,
            imported: false,
            timeline: tracked.timeline,
            lines: order.lines
                .filter(line => line.quantity > 0)
                .map((line, index) => ({
                    name: tracked.lines[index]?.name ?? line.productVariant?.name ?? '',
                    quantity: line.quantity,
                    unitPrice: line.unitPriceWithTax,
                    total: line.linePriceWithTax,
                })),
            subTotal: order.subTotalWithTax,
            delivery: order.shippingWithTax,
            discount: Math.abs(discount),
            total: order.totalWithTax,
            codDue: tracked.codDue,
            payment: [...new Set((order.payments ?? []).map(payment => payment.method))].join(', '),
            address: {
                name: address.fullName ?? '',
                phone: address.phoneNumber ?? '',
                district: extra.districtId ? (findDistrict(extra.districtId)?.[language] ?? '') : '',
                thana: extra.thanaId ? (findThana(extra.thanaId)?.[language] ?? '') : '',
                area: extra.area ?? '',
                street: address.streetLine1 ?? '',
                landmark: extra.landmark ?? '',
            },
            note: String((order.customFields as { customerNote?: string | null }).customerNote ?? ''),
            trackingUrl: tracked.courierTrackingUrl,
        };
    }
}
