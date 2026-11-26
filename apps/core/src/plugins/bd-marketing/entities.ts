import type { FeedKind, MarketingPlatform } from '@ecommbd/shared';
import { type DeepPartial, type ID, VendureEntity } from '@vendure/core';
import { Column, Entity, Index, Unique } from 'typeorm';

/** JSON as stored (an object; read it with a cast). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- TypeORM can't type unknown JSON in an update.
export type MarketingPayload = Record<string, any>;

export type MarketingEventStatus = 'queued' | 'sent' | 'failed' | 'skipped';

/**
 * One event for TikTok or GA4, kept like Meta's outbox (`bd_meta_event`, phase 20): written first,
 * sent by a task, with the platform's answer. Unique by platform, target (the Pixel code or the
 * measurement ID) and event ID, so a repeated event (a retried beacon, a second trigger) is sent
 * once. The client's IP and browser are kept only until sent; the payload holds only hashed
 * personal data.
 */
@Entity('bd_marketing_event')
@Unique(['platform', 'target', 'eventId'])
@Index(['platform', 'target', 'status', 'nextAttemptAt'])
export class BdMarketingEvent extends VendureEntity {
    constructor(input?: DeepPartial<BdMarketingEvent>) {
        super(input);
    }

    @Column({ type: 'varchar', length: 10 })
    platform: MarketingPlatform;

    /** TikTok's Pixel code or GA4's measurement ID. */
    @Column({ type: 'varchar', length: 40 })
    target: string;

    /** Our name for it (PageView, ViewContent, AddToCart, InitiateCheckout, Purchase). */
    @Index()
    @Column({ type: 'varchar', length: 30 })
    eventName: string;

    @Column({ type: 'varchar', length: 80 })
    eventId: string;

    /** browser (the storefront's copy), server (Purchase from the order) or test */
    @Column({ type: 'varchar', length: 10 })
    source: 'browser' | 'server' | 'test';

    @Index()
    @Column({ type: 'int', nullable: true })
    orderId: ID | null;

    @Index()
    @Column({ type: 'varchar', length: 10 })
    status: MarketingEventStatus;

    /** When it happened. */
    @Column({ type: 'timestamp', precision: 6 })
    eventTime: Date;

    /** The event as sent, without the client's IP and browser (hashed user data only). */
    @Column({ type: 'jsonb' })
    payload: MarketingPayload;

    @Column({ type: 'varchar', length: 64, nullable: true })
    clientIp: string | null;

    @Column({ type: 'varchar', length: 400, nullable: true })
    userAgent: string | null;

    @Column({ type: 'int', default: 0 })
    attempts: number;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    nextAttemptAt: Date | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    sentAt: Date | null;

    /** The platform's answer. */
    @Column({ type: 'jsonb', nullable: true })
    response: MarketingPayload | null;

    @Column({ type: 'varchar', length: 500, nullable: true })
    error: string | null;
}

/** A product left out of a feed, for the admin's list. */
export interface FeedExcludedProduct {
    /** The product's own ID (not the public form). */
    productId: string;
    name: string;
    /** noImage or noPrice */
    reason: string;
}

/**
 * One product feed (Meta's or Google's): what the last build wrote, whether the catalogue has
 * changed since, and whether a build is running. The file itself is on disk (`FEEDS_DIR`).
 */
@Entity('bd_marketing_feed')
export class BdMarketingFeed extends VendureEntity {
    constructor(input?: DeepPartial<BdMarketingFeed>) {
        super(input);
    }

    @Index({ unique: true })
    @Column({ type: 'varchar', length: 10 })
    kind: FeedKind;

    /** When the file now served was built. Null: never built. */
    @Column({ type: 'timestamp', precision: 6, nullable: true })
    builtAt: Date | null;

    @Column({ type: 'int', default: 0 })
    itemCount: number;

    /** Variants left out (no picture, no price). */
    @Column({ type: 'int', default: 0 })
    excludedCount: number;

    /** The first products left out, by name (at most 50). */
    @Column({ type: 'jsonb', nullable: true })
    excluded: FeedExcludedProduct[] | null;

    @Column({ type: 'int', default: 0 })
    bytes: number;

    @Column({ type: 'int', default: 0 })
    buildMs: number;

    /** Why the last build failed (the file served is still the last good one). Null after a good build. */
    @Column({ type: 'varchar', length: 500, nullable: true })
    error: string | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    errorAt: Date | null;

    /** When the catalogue last changed since a build started; null when the file is up to date. */
    @Column({ type: 'timestamp', precision: 6, nullable: true })
    dirtyAt: Date | null;

    /** Set while a build runs (a lease, so two processes never write the same file). */
    @Column({ type: 'timestamp', precision: 6, nullable: true })
    buildingSince: Date | null;
}
