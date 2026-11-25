import type { ReturnKind, ReturnStatus } from '@ecommbd/shared';
import { type DeepPartial, type ID, VendureEntity } from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/** One order line of a return: how many came back, and what staff did with them. */
export interface ReturnRecordLine {
    line: string;
    variant: string;
    name: string;
    sku: string;
    quantity: number;
    restocked: number;
    damaged: number;
    /** The branch staff chose for the restocked units; null: where each sale came out of. */
    branch: string | null;
}

/**
 * Goods on their way back to the shop (roadmap phase 25): a whole parcel that was not delivered,
 * the part the customer did not keep, or items returned after delivery. It waits (`awaiting`) until
 * staff receive it in "Returned parcels" and say, per item, restocked or damaged. Stock moves only
 * then, and only once.
 */
@Entity('bd_order_return')
export class BdOrderReturn extends VendureEntity {
    constructor(input?: DeepPartial<BdOrderReturn>) {
        super(input);
    }

    /** `RT-1001`: the store's return prefix and the next number of `bd_return_number_seq`. */
    @Index({ unique: true })
    @Column({ type: 'varchar', length: 32 })
    returnNumber: string;

    @Index()
    @Column({ type: 'int' })
    orderId: ID;

    /** returned, partial or afterDelivery. */
    @Column({ type: 'varchar', length: 16 })
    kind: ReturnKind;

    /** awaiting or received. */
    @Index()
    @Column({ type: 'varchar', length: 12, default: 'awaiting' })
    status: ReturnStatus;

    @Column({ type: 'varchar', length: 20, nullable: true })
    reason: string | null;

    @Column({ type: 'varchar', length: 500, default: '' })
    note: string;

    /** Poisha: what the courier charged to bring this parcel back. */
    @Column({ type: 'int', nullable: true })
    returnCharge: number | null;

    @Column({ type: 'jsonb', default: () => "'[]'" })
    lines: ReturnRecordLine[];

    /**
     * Poisha: the sale and product cost taken back when only some items of a delivered order were
     * returned (the order stays Delivered, so the profit and loss report reads them from here).
     * Zero when the whole order went to Returned: the report reverses that itself.
     */
    @Column({ type: 'int', default: 0 })
    salesReversed: number;

    /** Null: a returned item has no cost on record. */
    @Column({ type: 'int', nullable: true, default: 0 })
    costReversed: number | null;

    /** Poisha: the cost of the units written off as damaged. Null: a damaged item has no cost on record. */
    @Column({ type: 'int', nullable: true, default: 0 })
    damagedCost: number | null;

    /** Poisha: the refund staff said the customer is owed (a pending refund on the payment). */
    @Column({ type: 'int', default: 0 })
    refundDue: number;

    /** The Dhaka day the return was recorded, and the day it was received. */
    @Column({ type: 'varchar', length: 10 })
    day: string;

    @Column({ type: 'varchar', length: 10, nullable: true })
    receivedDay: string | null;

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    receivedAt: Date | null;

    @Column({ type: 'varchar', length: 120, nullable: true })
    receivedBy: string | null;
}
