import { type DeepPartial, VendureEntity } from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/**
 * A variation the owner has been told is low (roadmap phase 26). It is not named in a digest again
 * while this row exists; the row goes once the variation is back above its alert quantity.
 */
@Entity('bd_low_stock_notice')
export class BdLowStockNotice extends VendureEntity {
    constructor(input?: DeepPartial<BdLowStockNotice>) {
        super(input);
    }

    @Index({ unique: true })
    @Column({ type: 'int' })
    variantId: number;
}
