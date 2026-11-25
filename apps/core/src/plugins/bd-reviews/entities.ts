import type { ReviewHoldReason, ReviewSource, ReviewStatus } from '@ecommbd/shared';
import { type DeepPartial, type ID, VendureEntity } from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/**
 * A product review (roadmap phase 26). The text is plain text; the phone is kept for the merchant
 * (masked for staff without ReadCustomerContact) and is in no Shop API type.
 */
@Entity('bd_review')
@Index(['productId', 'status', 'reviewedAt'])
export class BdReview extends VendureEntity {
    constructor(input?: DeepPartial<BdReview>) {
        super(input);
    }

    @Column({ type: 'int' })
    productId: ID;

    /** The delivered order it was written from; null for staff-written and imported reviews. */
    @Column({ type: 'int', nullable: true })
    orderId: ID | null;

    @Column({ type: 'smallint' })
    rating: number;

    @Column({ type: 'text' })
    text: string;

    @Column({ type: 'varchar', length: 60 })
    name: string;

    /** E.164; never shown to shoppers. */
    @Column({ type: 'varchar', length: 20, nullable: true })
    phone: string | null;

    @Index()
    @Column({ type: 'varchar', length: 12 })
    status: ReviewStatus;

    /** Why it was held for a person: link, phone, profanity. */
    @Column({ type: 'jsonb', default: [] })
    holdReasons: ReviewHoldReason[];

    /** Written from the link of a delivered order that has this product. */
    @Column({ type: 'boolean', default: false })
    verified: boolean;

    @Column({ type: 'varchar', length: 12 })
    source: ReviewSource;

    /** An imported review's key (`woo:<source>:<id>`), so an import can be repeated. */
    @Index({ unique: true })
    @Column({ type: 'varchar', length: 100, nullable: true })
    sourceKey: string | null;

    /** Photos, as Vendure assets made by the image pipeline (phase 09). */
    @Column({ type: 'jsonb', default: [] })
    assetIds: number[];

    /** When it was written: an imported review keeps its original date. */
    @Column({ type: 'timestamp' })
    reviewedAt: Date;
}

/**
 * The review link sent after delivery: one per order. Only the token's SHA-256 is kept; it works
 * once and until `expiresAt`.
 */
@Entity('bd_review_request')
export class BdReviewRequest extends VendureEntity {
    constructor(input?: DeepPartial<BdReviewRequest>) {
        super(input);
    }

    @Index({ unique: true })
    @Column({ type: 'int' })
    orderId: ID;

    @Index({ unique: true })
    @Column({ type: 'varchar', length: 64 })
    tokenHash: string;

    @Column({ type: 'timestamp' })
    expiresAt: Date;

    @Column({ type: 'timestamp', nullable: true })
    usedAt: Date | null;
}
