import {
    BULK_EDIT_LIMITS,
    type BulkEditChange,
    type BulkEditField,
    type BulkEditValues,
    changedBulkEditFields,
    checkBulkEditChange,
    cleanText,
    type ProductStatus,
    productStatusOf,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    EventBus,
    type ID,
    ProductService,
    ProductVariant,
    ProductVariantService,
    RequestContext,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
import { In } from 'typeorm';
import { channelPrice, StockService } from '../bd-catalog';
import { BdActivityEvent } from '../bd-core';
import { BdBulkEditBatch, type BulkEditCell } from './entities';

export interface BulkChangeInput {
    variantId: ID;
    price?: number | null;
    oldPrice?: number | null;
    /** Removes the old price (a null `oldPrice` means "not changed"). */
    clearOldPrice?: boolean | null;
    stock?: number | null;
    status?: string | null;
}

export interface BulkEditError {
    variantId: ID;
    field: string;
    code: string;
}

/**
 * Bulk edit (roadmap phase 26): price, old price, stock and status of many variations in one save.
 * - Every row is checked first; one bad cell and nothing is written.
 * - Stock goes through the catalog's own adjustment (reason "recount", at the store's original
 *   branch, like the product form's stock box), so the stock history and branch rules hold.
 * - Each save is a batch with before and after per cell, and the last batch can be undone.
 * - Cost is not edited here.
 */
@Injectable()
export class BulkEditService {
    constructor(
        private connection: TransactionalConnection,
        private variants: ProductVariantService,
        private products: ProductService,
        private stock: StockService,
        private events: EventBus,
    ) {}

    /** The grid's rows: variations of products not in the trash, newest product first. */
    async rows(
        ctx: RequestContext,
        args: { search?: string | null; categoryId?: ID | null; skip?: number | null; take?: number | null },
    ) {
        const search = cleanText(args.search ?? '');
        const params = [
            ctx.channelId,
            args.categoryId ?? null,
            search ? `%${search.replace(/[%_\\]/g, '\\$&')}%` : null,
        ];
        const where = `FROM product_variant v
            JOIN product p ON p.id = v."productId"
            JOIN product_variant_channels_channel c ON c."productVariantId" = v.id AND c."channelId" = $1
            WHERE v."deletedAt" IS NULL AND p."deletedAt" IS NULL AND p."customFieldsTrashedat" IS NULL
              AND ($2::int IS NULL OR p."customFieldsCategoryid" = $2::int)
              AND ($3::text IS NULL OR v.sku ILIKE $3 OR EXISTS (
                    SELECT 1 FROM product_translation t WHERE t."baseId" = p.id AND t.name ILIKE $3))`;
        const repository = this.connection.getRepository(ctx, ProductVariant);
        const take = Math.max(1, Math.min(args.take ?? BULK_EDIT_LIMITS.pageSize, 200));
        const skip = Math.max(0, args.skip ?? 0);
        const [{ count }] = (await repository.query(`SELECT COUNT(*)::int AS count ${where}`, params)) as [
            { count: number },
        ];
        const ids = (
            (await repository.query(
                `SELECT v.id ${where} ORDER BY p.id DESC, v.id ASC LIMIT ${take} OFFSET ${skip}`,
                params,
            )) as Array<{ id: ID }>
        ).map(row => row.id);
        const loaded = await this.load(ctx, ids);
        const items = [];
        for (const id of ids) {
            const variant = loaded.find(candidate => String(candidate.id) === String(id));
            if (!variant) continue;
            const pick = <T extends { languageCode: string }>(list: T[] | undefined) =>
                list?.find(item => item.languageCode === ctx.languageCode) ?? list?.[0];
            items.push({
                variantId: variant.id,
                productId: variant.productId,
                productName: pick(variant.product.translations)?.name ?? '',
                // Every kind's option (phase 29), in the kinds' order: "M / লাল".
                option: [...(variant.options ?? [])]
                    .sort((a, b) => Number(a.groupId) - Number(b.groupId))
                    .map(option => pick(option.translations)?.name ?? '')
                    .filter(Boolean)
                    .join(' / '),
                sku: variant.sku,
                ...(await this.current(ctx, variant)),
            });
        }
        return { items, totalItems: Number(count) };
    }

    /**
     * Checks every change, then writes them all (the caller's transaction). Returns the batch, or
     * the errors and nothing written. A save that changes nothing makes no batch.
     */
    async apply(
        ctx: RequestContext,
        input: BulkChangeInput[],
    ): Promise<{ batch: BdBulkEditBatch | null; errors: BulkEditError[] }> {
        if (!Array.isArray(input) || input.length === 0) throw new UserInputError('message.bd-bulk.nothing');
        if (input.length > BULK_EDIT_LIMITS.changes) throw new UserInputError('message.bd-bulk.too-many');
        const ids = input.map(change => String(change.variantId));
        if (new Set(ids).size !== ids.length) throw new UserInputError('message.bd-bulk.duplicate');
        const loaded = await this.load(ctx, ids);
        const errors: BulkEditError[] = [];
        const plan: Array<{ variant: ProductVariant; current: BulkEditValues; next: BulkEditValues }> = [];
        const statusOf = new Map<string, ProductStatus>();
        for (const change of input) {
            const variant = loaded.find(candidate => String(candidate.id) === String(change.variantId));
            if (!variant) {
                errors.push({ variantId: change.variantId, field: 'row', code: 'notFound' });
                continue;
            }
            const current = await this.current(ctx, variant);
            const wanted: BulkEditChange = {
                ...(change.price != null ? { price: change.price } : {}),
                ...(change.clearOldPrice
                    ? { oldPrice: null }
                    : change.oldPrice != null
                      ? { oldPrice: change.oldPrice }
                      : {}),
                ...(change.stock != null ? { stock: change.stock } : {}),
                ...(change.status != null ? { status: change.status as ProductStatus } : {}),
            };
            const checked = checkBulkEditChange(current, wanted);
            for (const error of checked.errors) errors.push({ variantId: change.variantId, ...error });
            // One status per product: two of its rows can't ask for different ones.
            if (wanted.status !== undefined && !checked.errors.length) {
                const product = String(variant.productId);
                if (statusOf.has(product) && statusOf.get(product) !== checked.next.status) {
                    errors.push({ variantId: change.variantId, field: 'status', code: 'conflict' });
                }
                statusOf.set(product, checked.next.status);
            }
            if (changedBulkEditFields(current, wanted).length)
                plan.push({ variant, current, next: checked.next });
        }
        if (errors.length) return { batch: null, errors };
        const cells: BulkEditCell[] = [];
        const statusDone = new Set<string>();
        for (const { variant, current, next } of plan) {
            for (const field of changedBulkEditFields(current, next)) {
                if (field === 'status') {
                    // The product's other rows carry the same status: one cell, one write.
                    if (statusDone.has(String(variant.productId))) continue;
                    statusDone.add(String(variant.productId));
                }
                await this.write(ctx, variant, field, next[field]);
                cells.push({
                    variantId: String(variant.id),
                    productId: String(variant.productId),
                    sku: variant.sku,
                    field,
                    before: current[field],
                    after: next[field],
                });
            }
        }
        if (!cells.length) return { batch: null, errors: [] };
        const batch = await this.connection.getRepository(ctx, BdBulkEditBatch).save(
            new BdBulkEditBatch({
                staffName: await this.staffName(ctx),
                cells,
                undoneAt: null,
                skipped: [],
            }),
        );
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'product.bulkEdit',
                entityType: 'BulkEdit',
                entityId: batch.id,
                after: { cells: cells.length, ...countByField(cells) },
            }),
        );
        return { batch, errors: [] };
    }

    /** The newest batch: only that one can be undone, and only once. */
    async last(ctx: RequestContext): Promise<BdBulkEditBatch | null> {
        const [batch] = await this.connection
            .getRepository(ctx, BdBulkEditBatch)
            .find({ order: { id: 'DESC' }, take: 1 });
        return batch ?? null;
    }

    /**
     * Puts back what the last batch changed. A cell that someone has changed since (its value is no
     * longer what the batch set) is left alone and reported.
     */
    async undo(ctx: RequestContext, id: ID): Promise<{ restored: number; skipped: BulkEditCell[] }> {
        const batch = await this.last(ctx);
        if (!batch || String(batch.id) !== String(id) || batch.undoneAt) {
            throw new UserInputError('message.bd-bulk.undo-not-last');
        }
        const loaded = await this.load(ctx, [...new Set(batch.cells.map(cell => cell.variantId))]);
        const skipped: BulkEditCell[] = [];
        let restored = 0;
        for (const cell of batch.cells) {
            const variant = loaded.find(candidate => String(candidate.id) === cell.variantId);
            // Read now, not once up front: an earlier cell of this undo may have changed the row.
            const current = variant && (await this.current(ctx, variant, true));
            if (!variant || !current || current[cell.field] !== cell.after) {
                skipped.push(cell);
                continue;
            }
            await this.write(ctx, variant, cell.field, cell.before);
            restored++;
        }
        await this.connection
            .getRepository(ctx, BdBulkEditBatch)
            .update(batch.id, { undoneAt: new Date(), skipped });
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'product.bulkUndo',
                entityType: 'BulkEdit',
                entityId: batch.id,
                after: { restored, skipped: skipped.length },
            }),
        );
        return { restored, skipped };
    }

    private load(ctx: RequestContext, ids: ID[]): Promise<ProductVariant[]> {
        if (!ids.length) return Promise.resolve([]);
        return this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('variant')
            .innerJoinAndSelect('variant.product', 'product')
            .leftJoinAndSelect('product.translations', 'productTranslation')
            .leftJoinAndSelect('variant.options', 'option')
            .leftJoinAndSelect('option.translations', 'optionTranslation')
            .leftJoinAndSelect('variant.productVariantPrices', 'price')
            .where({ id: In(ids) })
            .andWhere('variant.deletedAt IS NULL')
            .andWhere('product.deletedAt IS NULL')
            .andWhere('product."customFieldsTrashedat" IS NULL')
            .getMany();
    }

    /** A row as it is now. `fresh` reads the price and product again (an undo writes as it goes). */
    private async current(
        ctx: RequestContext,
        variant: ProductVariant,
        fresh = false,
    ): Promise<BulkEditValues> {
        const row = fresh ? ((await this.load(ctx, [variant.id]))[0] ?? variant) : variant;
        return {
            price: channelPrice(ctx, row),
            oldPrice: row.customFields.oldPrice ?? null,
            stock: await this.stock.onHand(ctx, row.id),
            status: productStatusOf({
                enabled: row.product.enabled,
                status: row.product.customFields.status,
                trashedAt: row.product.customFields.trashedAt,
            }) as ProductStatus,
        };
    }

    private async write(
        ctx: RequestContext,
        variant: ProductVariant,
        field: BulkEditField,
        value: number | string | null,
    ) {
        if (field === 'price') {
            await this.variants.update(ctx, [{ id: variant.id, price: value as number }]);
        } else if (field === 'oldPrice') {
            await this.variants.update(ctx, [{ id: variant.id, customFields: { oldPrice: value } }]);
        } else if (field === 'stock') {
            const onHand = await this.stock.onHand(ctx, variant.id);
            if (onHand !== value) {
                await this.stock.adjust(ctx, {
                    variantId: variant.id,
                    change: (value as number) - onHand,
                    reason: 'recount',
                    note: 'Bulk edit',
                });
            }
        } else {
            await this.products.update(ctx, {
                id: variant.productId,
                enabled: value === 'published',
                customFields: { status: value as string },
            });
        }
    }

    private async staffName(ctx: RequestContext): Promise<string> {
        if (!ctx.activeUserId) return '';
        const [row] = (await this.connection
            .getRepository(ctx, ProductVariant)
            .query('SELECT "firstName", "lastName" FROM "administrator" WHERE "userId" = $1', [
                ctx.activeUserId,
            ])) as Array<{ firstName: string; lastName: string }>;
        return row ? `${row.firstName} ${row.lastName}`.trim().slice(0, 120) : '';
    }
}

function countByField(cells: BulkEditCell[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const cell of cells) counts[cell.field] = (counts[cell.field] ?? 0) + 1;
    return counts;
}
