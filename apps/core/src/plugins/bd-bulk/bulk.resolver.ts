import { PRODUCT_IMPORT_LIMITS } from '@ecommbd/shared';
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import {
    Allow,
    Ctx,
    EventBus,
    ForbiddenError,
    type ID,
    Permission,
    RequestContext,
    Transaction,
    UserInputError,
} from '@vendure/core';
import type { Readable } from 'node:stream';
import { BdActivityEvent, exportDataPermission, readCustomerContactPermission } from '../bd-core';
import { type BulkChangeInput, BulkEditService } from './bulk-edit.service';
import { importProductsPermission } from './constants';
import { BdBulkEditBatch, BdProductImport } from './entities';
import { ProductCsvService } from './product-csv.service';

interface Upload {
    filename?: string;
    mimetype?: string;
    createReadStream: () => Readable;
}

const IMPORT = importProductsPermission.Permission as Permission;

@Resolver()
export class BulkAdminResolver {
    constructor(
        private bulk: BulkEditService,
        private csv: ProductCsvService,
        private events: EventBus,
    ) {}

    @Query()
    @Allow(Permission.UpdateProduct, Permission.UpdateCatalog)
    bdBulkRows(
        @Ctx() ctx: RequestContext,
        @Args()
        args: { search?: string | null; categoryId?: ID | null; skip?: number | null; take?: number | null },
    ) {
        return this.bulk.rows(ctx, args);
    }

    @Query()
    @Allow(Permission.UpdateProduct, Permission.UpdateCatalog)
    bdLastBulkEdit(@Ctx() ctx: RequestContext) {
        return this.bulk.last(ctx);
    }

    /** Price, stock and status are all product edits: the product-edit permission covers the grid. */
    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateProduct, Permission.UpdateCatalog)
    applyBdBulkEdit(@Ctx() ctx: RequestContext, @Args() args: { changes: BulkChangeInput[] }) {
        return this.bulk.apply(ctx, args.changes);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateProduct, Permission.UpdateCatalog)
    undoBdBulkEdit(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.bulk.undo(ctx, args.id);
    }

    @Query()
    @Allow(Permission.ReadProduct, Permission.ReadCatalog)
    async bdProductsCsv(@Ctx() ctx: RequestContext) {
        // Both are needed: @Allow would accept either.
        if (!ctx.userHasPermissions([exportDataPermission.Permission as Permission]))
            throw new ForbiddenError();
        const { csv, rows } = await this.csv.exportCsv(ctx);
        ctx.req?.res?.setHeader('Cache-Control', 'no-store');
        await this.events.publish(
            new BdActivityEvent(ctx, { action: 'export.products', entityType: 'Export', after: { rows } }),
        );
        return csv;
    }

    @Query()
    @Allow(Permission.ReadCustomer)
    async bdCustomersCsv(@Ctx() ctx: RequestContext) {
        // All three are needed: the list, full contacts, and exporting.
        const needed = [
            exportDataPermission.Permission,
            readCustomerContactPermission.Permission,
        ] as Permission[];
        if (!needed.every(permission => ctx.userHasPermissions([permission]))) throw new ForbiddenError();
        const { csv, rows } = await this.csv.customersCsv(ctx);
        ctx.req?.res?.setHeader('Cache-Control', 'no-store');
        await this.events.publish(
            new BdActivityEvent(ctx, { action: 'export.customers', entityType: 'Export', after: { rows } }),
        );
        return csv;
    }

    @Mutation()
    @Allow(IMPORT)
    async previewBdProductImport(
        @Ctx() ctx: RequestContext,
        @Args() args: { input: Array<{ file: Promise<Upload> }> },
    ) {
        if (!Array.isArray(args.input) || args.input.length !== 1) {
            throw new UserInputError('message.bd-bulk.no-file');
        }
        const upload = await args.input[0]!.file;
        return this.csv.preview(ctx, {
            fileName: upload.filename ?? '',
            mimeType: upload.mimetype ?? null,
            bytes: await readCapped(upload.createReadStream()),
        });
    }

    @Mutation()
    @Allow(IMPORT)
    startBdProductImport(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.csv.start(ctx, args.id);
    }

    @Query()
    @Allow(IMPORT)
    bdProductImport(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.csv.get(ctx, args.id);
    }

    @Query()
    @Allow(IMPORT)
    bdProductImportReportCsv(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        ctx.req?.res?.setHeader('Cache-Control', 'no-store');
        return this.csv.reportCsv(ctx, args.id);
    }
}

@Resolver('BdBulkEditBatch')
export class BulkEditBatchResolver {
    @ResolveField()
    cellCount(@Parent() batch: BdBulkEditBatch): number {
        return batch.cells.length;
    }
}

@Resolver('BdProductImport')
export class ProductImportResolver {
    @ResolveField()
    lines(@Parent() found: BdProductImport, @Args() args: { take?: number | null }) {
        return found.lines.slice(0, Math.max(0, Math.min(args.take ?? 200, 1000)));
    }
}

/** Reads the upload, stopping just past the size limit: the reader then refuses it as too large. */
async function readCapped(stream: Readable): Promise<Uint8Array> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
        const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += part.length;
        parts.push(part);
        if (size > PRODUCT_IMPORT_LIMITS.maxBytes) {
            stream.destroy();
            break;
        }
    }
    return new Uint8Array(Buffer.concat(parts));
}
