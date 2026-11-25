import { type DeepPartial, type ID, VendureEntity } from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/** A staff user's authenticator. `enabledAt` is empty while they are still setting it up. */
@Entity('bd_staff_two_factor')
export class BdStaffTwoFactor extends VendureEntity {
    constructor(input?: DeepPartial<BdStaffTwoFactor>) {
        super(input);
    }

    @Index({ unique: true })
    @Column({ type: 'int' })
    userId: ID;

    /** The authenticator secret, encrypted with SECRETS_KEYRING. Never returned by any API. */
    @Column({ type: 'text' })
    secret: string;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    enabledAt: Date | null;

    /** The 30-second step of the last code accepted: that code and older ones can't be used again. */
    @Column({ type: 'int', default: 0 })
    lastStep: number;
}

/** One recovery code, as a keyed hash. Used once. */
@Entity('bd_staff_recovery_code')
export class BdStaffRecoveryCode extends VendureEntity {
    constructor(input?: DeepPartial<BdStaffRecoveryCode>) {
        super(input);
    }

    @Index()
    @Column({ type: 'int' })
    userId: ID;

    @Column({ type: 'varchar', length: 64 })
    codeHash: string;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    usedAt: Date | null;
}

/** A browser a staff user has signed in on. `trustedUntil` is "remember this device". */
@Entity('bd_staff_device')
@Index(['userId', 'deviceHash'], { unique: true })
export class BdStaffDevice extends VendureEntity {
    constructor(input?: DeepPartial<BdStaffDevice>) {
        super(input);
    }

    @Column({ type: 'int' })
    userId: ID;

    /** SHA-256 of the device cookie's ID. */
    @Column({ type: 'varchar', length: 64 })
    deviceHash: string;

    @Column({ type: 'varchar', length: 300, default: '' })
    userAgent: string;

    @Column({ type: 'timestamp', precision: 6 })
    lastSeenAt: Date;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    trustedUntil: Date | null;
}

/** What we know about one admin session (Vendure's `session` row): where from, and when last used. */
@Entity('bd_staff_session')
export class BdStaffSession extends VendureEntity {
    constructor(input?: DeepPartial<BdStaffSession>) {
        super(input);
    }

    @Index({ unique: true })
    @Column({ type: 'int' })
    sessionId: ID;

    @Index()
    @Column({ type: 'int' })
    userId: ID;

    @Column({ type: 'varchar', length: 45, default: '' })
    ip: string;

    @Column({ type: 'varchar', length: 300, default: '' })
    userAgent: string;

    /** When the staff member signed in (the session's own creation time). */
    @Column({ type: 'timestamp', precision: 6 })
    startedAt: Date;

    @Column({ type: 'timestamp', precision: 6 })
    lastActiveAt: Date;
}
