import { type DeepPartial, VendureEntity } from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/**
 * An invitation to join the staff (roadmap phase 24). The link's token is never stored: only its
 * SHA-256. It works once, until `expiresAt`.
 */
@Entity('bd_staff_invite')
export class BdStaffInvite extends VendureEntity {
    constructor(input?: DeepPartial<BdStaffInvite>) {
        super(input);
    }

    @Index({ unique: true })
    @Column({ type: 'varchar', length: 64 })
    tokenHash: string;

    /** An email address, or a mobile number as E.164. It becomes the staff member's sign-in name. */
    @Column({ type: 'varchar', length: 254 })
    contact: string;

    @Column({ type: 'varchar', length: 8 })
    channel: 'email' | 'sms';

    @Column({ type: 'varchar', length: 40 })
    roleId: string;

    @Column({ type: 'varchar', length: 40 })
    invitedByAdministratorId: string;

    @Column({ type: 'timestamp', precision: 6 })
    expiresAt: Date;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    acceptedAt: Date | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    cancelledAt: Date | null;

    /** How many times it was sent (a resend makes a new link; the old one stops working). */
    @Column({ type: 'int', default: 1 })
    sends: number;
}

export type TransferStatus = 'offered' | 'accepted' | 'completed' | 'cancelled';

/**
 * Handing the store to a new owner (roadmap phase 24): the owner offers, the new owner accepts,
 * and 24 hours later (`completeAfter`) a scheduled task swaps the roles, unless it was cancelled.
 */
@Entity('bd_ownership_transfer')
export class BdOwnershipTransfer extends VendureEntity {
    constructor(input?: DeepPartial<BdOwnershipTransfer>) {
        super(input);
    }

    @Column({ type: 'varchar', length: 40 })
    fromAdministratorId: string;

    @Column({ type: 'varchar', length: 40 })
    toAdministratorId: string;

    @Index()
    @Column({ type: 'varchar', length: 12 })
    status: TransferStatus;

    /** An offer nobody accepted by then lapses. */
    @Column({ type: 'timestamp', precision: 6 })
    offerExpiresAt: Date;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    acceptedAt: Date | null;

    /** 24 hours after it was accepted: the earliest it is carried out. */
    @Column({ type: 'timestamp', precision: 6, nullable: true })
    completeAfter: Date | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    endedAt: Date | null;

    /** Why it ended without completing: cancelled, declined, expired, or someone was removed meanwhile. */
    @Column({ type: 'varchar', length: 40, default: '' })
    endReason: string;
}
