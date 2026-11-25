import type { BulkEditField } from '@ecommbd/shared';
import { type DeepPartial, VendureEntity } from '@vendure/core';
import { Column, Entity } from 'typeorm';

/** One changed cell of a bulk edit: what it was and what it became. Prices in poisha. */
export interface BulkEditCell {
    variantId: string;
    productId: string;
    sku: string;
    field: BulkEditField;
    before: number | string | null;
    after: number | string | null;
}

/** One "Save changes" of the bulk edit grid (roadmap phase 26): who, when, and every cell. */
@Entity('bd_bulk_edit_batch')
export class BdBulkEditBatch extends VendureEntity {
    constructor(input?: DeepPartial<BdBulkEditBatch>) {
        super(input);
    }

    @Column({ type: 'varchar', length: 120, default: '' })
    staffName: string;

    @Column({ type: 'jsonb', default: () => "'[]'" })
    cells: BulkEditCell[];

    /** Set once the batch has been undone; it can't be undone twice. */
    @Column({ type: 'timestamp', precision: 6, nullable: true })
    undoneAt: Date | null;

    /** Cells the undo left alone because they had changed since. */
    @Column({ type: 'jsonb', default: () => "'[]'" })
    skipped: BulkEditCell[];
}

export type ProductImportStatus = 'preview' | 'queued' | 'running' | 'done' | 'failed';
export type ProductImportAction = 'create' | 'update' | 'skip' | 'error';

/** One line of an import's preview or result. */
export interface ProductImportLine {
    line: number;
    sku: string;
    name: string;
    action: ProductImportAction;
    /** `column:code`, e.g. `price:required`. Empty for a line that is fine. */
    errors: string[];
}

/**
 * One uploaded product file (roadmap phase 26): the dry run's preview first, then the background
 * job's progress and result. The file's text is kept until the job has finished.
 */
@Entity('bd_product_import')
export class BdProductImport extends VendureEntity {
    constructor(input?: DeepPartial<BdProductImport>) {
        super(input);
    }

    @Column({ type: 'varchar', length: 200 })
    fileName: string;

    @Column({ type: 'varchar', length: 120, default: '' })
    staffName: string;

    @Column({ type: 'varchar', length: 16 })
    status: ProductImportStatus;

    /** The file as text, read again by the job. Cleared when the job ends. */
    @Column({ type: 'text', nullable: true, select: false })
    content: string | null;

    /** Lines of the file (not counting the titles). */
    @Column({ type: 'int', default: 0 })
    total: number;

    @Column({ type: 'int', default: 0 })
    processed: number;

    @Column({ type: 'int', default: 0 })
    created: number;

    @Column({ type: 'int', default: 0 })
    updated: number;

    @Column({ type: 'int', default: 0 })
    skipped: number;

    @Column({ type: 'int', default: 0 })
    failed: number;

    /** The preview's lines, replaced by the result's when the job ends. */
    @Column({ type: 'jsonb', default: () => "'[]'" })
    lines: ProductImportLine[];

    @Column({ type: 'jsonb', default: () => "'[]'" })
    ignoredColumns: string[];

    @Column({ type: 'timestamp', precision: 6, nullable: true })
    finishedAt: Date | null;
}
