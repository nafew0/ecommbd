import { type DeepPartial, VendureEntity } from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/**
 * One narrow summary row per placed order, or per imported WooCommerce order (roadmap phase 30):
 * every date and label a report needs, so each report is one GROUP BY over this table. Built by
 * `buildOrderFact` / `buildLegacyFact` (packages/shared/src/reports.ts) and nothing else, live
 * and in a backfill alike. A row is rebuilt when its order changes (`sourceUpdatedAt` no longer
 * matches the order's `updatedAt`) or the code that builds it does (`version`).
 *
 * Days are Dhaka calendar days; money is poisha.
 */
@Entity('bd_report_order')
@Index(['customerId', 'placedAt'])
export class BdReportOrder extends VendureEntity {
    constructor(input?: DeepPartial<BdReportOrder>) {
        super(input);
    }

    /** A live order; null for an imported one. */
    @Index({ unique: true })
    @Column({ type: 'int', nullable: true })
    orderId: number | null;

    /** An imported WooCommerce order (`woo_legacy_order`); null for a live one. */
    @Index({ unique: true })
    @Column({ type: 'int', nullable: true })
    legacyOrderId: number | null;

    /** `REPORT_VERSION` of the code that built the row. */
    @Column({ type: 'int' })
    version: number;

    /** When the row was built. */
    @Column({ type: 'timestamp', precision: 6 })
    refreshedAt: Date;

    /** The order's `updatedAt` the row was built from: a different one means the row is out of date. */
    @Column({ type: 'timestamp', precision: 6 })
    sourceUpdatedAt: Date;

    @Column({ type: 'timestamp', precision: 6 })
    placedAt: Date;

    @Index()
    @Column({ type: 'date' })
    placedDay: string;

    /** Vendure's state now (an imported order: its WooCommerce status, mapped). */
    @Column({ type: 'varchar', length: 64 })
    state: string;

    /** Subtotal + delivery. */
    @Column({ type: 'int' })
    value: number;

    /** Delivered revenue: what the customer kept (0 until delivered). */
    @Column({ type: 'int', default: 0 })
    keptValue: number;

    @Column({ type: 'int', default: 0 })
    items: number;

    /** cod or prepaid. */
    @Column({ type: 'varchar', length: 8 })
    payment: string;

    /** web, a manual order's source (phone, facebook…), or woo for an imported order. */
    @Column({ type: 'varchar', length: 20 })
    source: string;

    @Column({ type: 'int', nullable: true })
    customerId: number | null;

    @Column({ type: 'varchar', length: 16, nullable: true })
    districtId: string | null;

    /** A courier's code (steadfast, pathao, redx) or the name of one booked by hand. */
    @Column({ type: 'varchar', length: 60, nullable: true })
    courier: string | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    confirmedAt: Date | null;

    /** The administrator who confirmed it. */
    @Column({ type: 'int', nullable: true })
    confirmedBy: number | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    cancelledAt: Date | null;

    @Column({ type: 'varchar', length: 24, nullable: true })
    cancelReason: string | null;

    /** The first Delivered or PartiallyDelivered status. */
    @Column({ type: 'timestamp', precision: 6, nullable: true })
    deliveredAt: Date | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    returnedAt: Date | null;

    /** The day of the first delivery, or of the return if it was never delivered. */
    @Index()
    @Column({ type: 'date', nullable: true })
    finishedDay: string | null;

    /** delivered, partial or returned; null until it finished. */
    @Column({ type: 'varchar', length: 12, nullable: true })
    outcome: string | null;

    @Column({ type: 'varchar', length: 150, nullable: true })
    utmSource: string | null;

    @Column({ type: 'varchar', length: 150, nullable: true })
    utmMedium: string | null;

    @Column({ type: 'varchar', length: 150, nullable: true })
    utmCampaign: string | null;

    @Column({ type: 'varchar', length: 40, nullable: true })
    salesPageId: string | null;

    @Column({ type: 'varchar', length: 200, nullable: true })
    landingPage: string | null;
}

/** The lines of orders that are not cancelled (lines with nothing in them are left out). */
@Entity('bd_report_line')
export class BdReportLine extends VendureEntity {
    constructor(input?: DeepPartial<BdReportLine>) {
        super(input);
    }

    @Index()
    @Column({ type: 'int' })
    orderId: number;

    @Index()
    @Column({ type: 'date' })
    placedDay: string;

    @Column({ type: 'int' })
    productId: number;

    @Column({ type: 'int' })
    productVariantId: number;

    @Column({ type: 'int' })
    quantity: number;

    /** Poisha, with tax and after order discounts. */
    @Column({ type: 'int' })
    value: number;
}

/**
 * Real shoppers' speed per Dhaka day, kind of page and metric (phase 17's samples), rolled up once
 * the day is over: the raw samples are deleted after 31 days, this stays.
 */
@Entity('bd_report_vitals')
@Index(['day', 'route', 'name'], { unique: true })
export class BdReportVitals extends VendureEntity {
    constructor(input?: DeepPartial<BdReportVitals>) {
        super(input);
    }

    @Column({ type: 'date' })
    day: string;

    /** The kind of page: home, product, category… */
    @Column({ type: 'varchar', length: 16 })
    route: string;

    /** LCP, INP or CLS. */
    @Column({ type: 'varchar', length: 3 })
    name: string;

    @Column({ type: 'int' })
    samples: number;

    /** Milliseconds (LCP, INP) or the layout-shift score (CLS). */
    @Column({ type: 'double precision' })
    p75: number;
}
