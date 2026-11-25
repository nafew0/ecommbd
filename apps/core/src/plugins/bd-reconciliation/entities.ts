import type { ClaimStatus, ReconcileDecision, ReconcileStatus, RowMatch } from '@ecommbd/shared';
import { type DeepPartial, type ID, VendureEntity } from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/** One payout statement file from a courier (roadmap phase 25). The same file is never imported twice. */
@Entity('bd_payout_statement')
export class BdPayoutStatement extends VendureEntity {
    constructor(input?: DeepPartial<BdPayoutStatement>) {
        super(input);
    }

    /** steadfast, pathao, redx or generic: whose column titles the file was read by. */
    @Column({ type: 'varchar', length: 16 })
    format: string;

    @Column({ type: 'varchar', length: 200 })
    fileName: string;

    /** SHA-256 of the file's bytes. */
    @Index({ unique: true })
    @Column({ type: 'varchar', length: 64 })
    fileHash: string;

    @Column({ type: 'int' })
    rowCount: number;

    @Column({ type: 'int', default: 0 })
    matchedCount: number;

    @Column({ type: 'int', default: 0 })
    unknownCount: number;

    @Column({ type: 'int', default: 0 })
    duplicateCount: number;

    /** Poisha, over the rows that count (not the duplicates). */
    @Column({ type: 'int', default: 0 })
    collected: number;

    @Column({ type: 'int', default: 0 })
    charges: number;

    @Column({ type: 'int', default: 0 })
    paidOut: number;

    @Column({ type: 'varchar', length: 120, nullable: true })
    importedBy: string | null;

    /** The bank or cash account the payout went into, once posted to the ledger (phase 53). */
    @Column({ type: 'int', nullable: true })
    postedAccountId: number | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    postedAt: Date | null;
}

/** One line of a statement. */
@Entity('bd_payout_row')
export class BdPayoutRow extends VendureEntity {
    constructor(input?: DeepPartial<BdPayoutRow>) {
        super(input);
    }

    @Index()
    @Column({ type: 'int' })
    statementId: ID;

    @Column({ type: 'int' })
    line: number;

    /** SHA-256 of the line's facts: the same payout line in any file has the same key. */
    @Index()
    @Column({ type: 'varchar', length: 64 })
    rowKey: string;

    @Index()
    @Column({ type: 'varchar', length: 60 })
    consignmentId: string;

    @Column({ type: 'varchar', length: 40, default: '' })
    invoice: string;

    /** matched, unknown (no booking has this consignment) or duplicate (counted before). */
    @Index()
    @Column({ type: 'varchar', length: 12 })
    match: RowMatch;

    @Index()
    @Column({ type: 'int', nullable: true })
    orderId: ID | null;

    @Column({ type: 'int', nullable: true })
    bookingId: ID | null;

    @Column({ type: 'int' })
    collected: number;

    @Column({ type: 'int' })
    deliveryFee: number;

    @Column({ type: 'int' })
    codFee: number;

    @Column({ type: 'int' })
    returnFee: number;

    @Column({ type: 'int' })
    paidOut: number;

    @Column({ type: 'varchar', length: 40, default: '' })
    payoutDate: string;

    @Column({ type: 'varchar', length: 60, default: '' })
    payoutRef: string;

    /** An unknown or duplicate line staff took off the discrepancies queue, with why. */
    @Column({ type: 'timestamp', precision: 6, nullable: true })
    dismissedAt: Date | null;

    @Column({ type: 'varchar', length: 500, nullable: true })
    dismissedNote: string | null;

    @Column({ type: 'varchar', length: 120, nullable: true })
    dismissedBy: string | null;
}

/**
 * What an order's parcel brought in, from every payout line matched to it: expected COD against
 * collected and paid out, minus the courier's charges. `netRevenue` is for phase 30's reports.
 */
@Entity('bd_order_reconciliation')
export class BdOrderReconciliation extends VendureEntity {
    constructor(input?: DeepPartial<BdOrderReconciliation>) {
        super(input);
    }

    @Index({ unique: true })
    @Column({ type: 'int' })
    orderId: ID;

    @Column({ type: 'int', nullable: true })
    bookingId: ID | null;

    @Column({ type: 'varchar', length: 60, default: '' })
    courier: string;

    @Column({ type: 'varchar', length: 60, default: '' })
    consignmentId: string;

    /** Poisha: the COD we expected the courier to collect. */
    @Column({ type: 'int' })
    expected: number;

    @Column({ type: 'int', default: 0 })
    collected: number;

    @Column({ type: 'int', default: 0 })
    deliveryFee: number;

    @Column({ type: 'int', default: 0 })
    codFee: number;

    @Column({ type: 'int', default: 0 })
    returnFee: number;

    @Column({ type: 'int', default: 0 })
    paidOut: number;

    /** Paid out plus charges, minus expected. Negative: money is missing. */
    @Column({ type: 'int', default: 0 })
    difference: number;

    /** Collected minus the courier's charges. */
    @Column({ type: 'int', default: 0 })
    netRevenue: number;

    /** unpaid, matched, short or over: what the numbers say. */
    @Index()
    @Column({ type: 'varchar', length: 12 })
    status: ReconcileStatus;

    /** '', disputed, resolved or writtenOff: what staff decided. */
    @Index()
    @Column({ type: 'varchar', length: 12, default: '' })
    decision: ReconcileDecision;

    @Column({ type: 'varchar', length: 500, default: '' })
    decisionNote: string;

    @Column({ type: 'varchar', length: 120, nullable: true })
    decisionBy: string | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    decisionAt: Date | null;

    /** The Dhaka day of the latest payout line. */
    @Column({ type: 'varchar', length: 40, default: '' })
    lastPayoutDate: string;
}

/** A claim against a courier for a parcel it lost or damaged. */
@Entity('bd_courier_claim')
export class BdCourierClaim extends VendureEntity {
    constructor(input?: DeepPartial<BdCourierClaim>) {
        super(input);
    }

    @Index()
    @Column({ type: 'int' })
    orderId: ID;

    @Column({ type: 'int', nullable: true })
    bookingId: ID | null;

    @Column({ type: 'varchar', length: 60, default: '' })
    courier: string;

    @Column({ type: 'varchar', length: 60, default: '' })
    consignmentId: string;

    /** open, claimed, paid or rejected. */
    @Index()
    @Column({ type: 'varchar', length: 12, default: 'open' })
    status: ClaimStatus;

    /** Poisha: what is claimed (and, once paid, what the courier paid). */
    @Column({ type: 'int', default: 0 })
    amount: number;

    @Column({ type: 'varchar', length: 1000, default: '' })
    notes: string;

    @Column({ type: 'varchar', length: 120, nullable: true })
    updatedBy: string | null;
}
