import { type DeepPartial, VendureEntity } from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/**
 * One line of the activity log (roadmap phase 24). Written once and never changed: no code path
 * updates a row, and only the yearly clean-up deletes any. `hash` chains each entry to the one
 * before it, so a row edited or removed in the database shows up in `bdVerifyActivityLog`.
 */
@Entity('bd_activity_log')
@Index(['at', 'id'])
export class BdActivityLogEntry extends VendureEntity {
    constructor(input?: DeepPartial<BdActivityLogEntry>) {
        super(input);
    }

    /** When it happened (UTC). Part of the hash, so it is ours and not the database's clock. */
    @Column({ type: 'timestamp', precision: 3 })
    at: Date;

    /** The staff member, or null for the system, a shopper, or a sign-in try on a name nobody has. */
    @Index()
    @Column({ type: 'varchar', length: 40, nullable: true })
    administratorId: string | null;

    /** Their name at the time (a later rename or removal doesn't change the log). */
    @Column({ type: 'varchar', length: 120 })
    actorName: string;

    @Index()
    @Column({ type: 'varchar', length: 60 })
    action: string;

    @Column({ type: 'varchar', length: 40 })
    entityType: string;

    @Column({ type: 'varchar', length: 64, default: '' })
    entityId: string;

    /** JSON text, already without secrets and with phones and emails masked. */
    @Column({ type: 'text', nullable: true })
    before: string | null;

    @Column({ type: 'text', nullable: true })
    after: string | null;

    @Column({ type: 'varchar', length: 45, default: '' })
    ip: string;

    /** "Chrome on Windows": a summary of the user agent. */
    @Column({ type: 'varchar', length: 60, default: '' })
    device: string;

    /** The hash of the entry before this one ('' for the very first). */
    @Column({ type: 'varchar', length: 64 })
    prevHash: string;

    /** SHA-256 of `prevHash` and this entry's content. */
    @Column({ type: 'varchar', length: 64 })
    hash: string;
}

/**
 * Where the chain starts after old entries were removed: the hash of the last removed entry. One
 * row at most. Without it, the oldest entry left could not be checked against anything.
 */
@Entity('bd_activity_log_anchor')
export class BdActivityLogAnchor extends VendureEntity {
    constructor(input?: DeepPartial<BdActivityLogAnchor>) {
        super(input);
    }

    @Column({ type: 'varchar', length: 64 })
    hash: string;

    /** The last entry removed. */
    @Column({ type: 'int' })
    throughId: number;

    @Column({ type: 'int', default: 0 })
    removed: number;
}
