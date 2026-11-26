import {
    csvDocument,
    emptyProductForm,
    emptyVariant,
    isPlaceholderEmail,
    type KindType,
    optionKey,
    OWN_KIND_NAMES,
    parseProductForm,
    type ProductCsvColumn,
    type ProductCsvRow,
    type ProductForm,
    type ProductFormVariant,
    type ProductKind,
    type ProductStatus,
    readProductCsv,
    sameKindName,
    writeProductCsv,
} from '@ecommbd/shared';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
    ConfigService,
    Customer,
    EventBus,
    type ID,
    type JobQueue,
    JobQueueService,
    Logger,
    Product,
    RequestContext,
    type SerializedRequestContext,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
import { In, IsNull, LessThan } from 'typeorm';
import { CatalogService, ProductFormService, VariationKindService } from '../bd-catalog';
import { namesOf } from '../bd-catalog/variation-kinds.service';
import { BdActivityEvent } from '../bd-core';
import { BulkImportFinishedEvent } from '../cache-purge';
import { markWooImportContext } from '../woo-import';
import { EXPORT_LIMIT, loggerCtx, REPORT_LIMIT } from './constants';
import { BdProductImport, type ProductImportAction, type ProductImportLine } from './entities';

type ReadRow = { line: number; row: ProductCsvRow; errors: Array<{ column: string; code: string }> };

interface PlannedProduct {
    action: ProductImportAction;
    /** The whole product as the form's JSON (IDs as the API gives them), ready for `saveBdProduct`'s path. */
    form: ProductForm | null;
    lines: number[];
}

interface Plan {
    lines: ProductImportLine[];
    products: PlannedProduct[];
}

/** The form's fields → the file's columns, for errors. */
const VARIANT_COLUMNS: Record<string, ProductCsvColumn> = {
    price: 'price',
    oldPrice: 'old_price',
    stock: 'stock',
    sku: 'sku',
    option: 'option_bn',
    weightGrams: 'weight_grams',
    stockAlert: 'stock_alert',
};
const PRODUCT_COLUMNS: Record<string, ProductCsvColumn> = {
    name: 'name_bn',
    shortDescription: 'short_description_bn',
    description: 'description_bn',
    variationName: 'variation_name_bn',
    variants: 'variation',
    kinds: 'variation',
    categoryId: 'category',
};

/** The file's columns for kind 1, 2 or 3 (phase 29): `variation`, `variation_2`… */
function kindColumns(index: number) {
    const suffix = index === 0 ? '' : `_${index + 1}`;
    return {
        type: `variation${suffix}` as ProductCsvColumn,
        nameBn: `variation${suffix}_name_bn` as ProductCsvColumn,
        nameEn: `variation${suffix}_name_en` as ProductCsvColumn,
        optionBn: `option${suffix}_bn` as ProductCsvColumn,
        optionEn: `option${suffix}_en` as ProductCsvColumn,
    };
}

type Name = { bn: string; en: string };
const cell = (row: ProductCsvRow, column: ProductCsvColumn) => row[column] as string | undefined;

/**
 * Products as CSV (roadmap phase 26).
 *
 * **Why not Vendure's importer:** its file has one language per import, option groups by name and
 * our custom fields as `variant:field` columns, and it only creates products. Ours has Bangla and
 * English side by side, one variation kind, updates by SKU, and must record stock changes the way
 * the stock screen does. So both directions go through the product form's own code
 * (`ProductFormService`, the path of `saveBdProduct`): the export reads each product as the form's
 * JSON and the import saves that JSON back, checked by the same schema. Images and cost are not in
 * the file.
 */
@Injectable()
export class ProductCsvService implements OnModuleInit {
    private queue: JobQueue<{ importId: ID; ctx: SerializedRequestContext }> | undefined;

    constructor(
        private connection: TransactionalConnection,
        private productForm: ProductFormService,
        private catalog: CatalogService,
        private config: ConfigService,
        private jobs: JobQueueService,
        private events: EventBus,
        private kinds: VariationKindService,
    ) {}

    async onModuleInit() {
        this.queue = await this.jobs.createQueue({
            name: 'bd-product-import',
            process: async job => {
                await this.run(RequestContext.deserialize(job.data.ctx), job.data.importId);
            },
        });
    }

    private encode(id: ID): string {
        return String(this.config.entityOptions.entityIdStrategy!.encodeId(id as never));
    }

    /** Category names by the ID the form uses, and back (English first, then Bangla; lower case). */
    private async categoryMaps(ctx: RequestContext) {
        const categories = await this.catalog.categories(ctx);
        const nameOf = new Map<string, string>();
        const idOf = new Map<string, string | null>();
        for (const category of categories) {
            const id = this.encode(category.id);
            nameOf.set(id, category.name.en || category.name.bn);
            for (const name of [category.name.en, category.name.bn]) {
                const key = name.trim().toLowerCase();
                if (!key) continue;
                // Two categories with one name: the file can't say which, so neither matches.
                idOf.set(key, idOf.has(key) && idOf.get(key) !== id ? null : id);
            }
        }
        return { nameOf, idOf };
    }

    // ---------------------------------------------------------------- export

    /** Every product not in the trash, one line per variation, oldest product first. */
    async exportCsv(ctx: RequestContext): Promise<{ csv: string; rows: number }> {
        const repository = this.connection.getRepository(ctx, Product);
        const products = (await repository.query(
            `SELECT p.id FROM product p
             JOIN product_channels_channel c ON c."productId" = p.id AND c."channelId" = $1
             WHERE p."deletedAt" IS NULL AND p."customFieldsTrashedat" IS NULL ORDER BY p.id`,
            [ctx.channelId],
        )) as Array<{ id: ID }>;
        const { nameOf } = await this.categoryMaps(ctx);
        const rows: ProductCsvRow[] = [];
        for (let start = 0; start < products.length && rows.length < EXPORT_LIMIT; start += 100) {
            const ids = products.slice(start, start + 100).map(product => product.id);
            const slugs = (await repository.query(
                `SELECT DISTINCT ON ("baseId") "baseId", slug FROM product_translation
                 WHERE "baseId" = ANY($1) ORDER BY "baseId", "languageCode" DESC`,
                [ids],
            )) as Array<{ baseId: ID; slug: string }>;
            for (const id of ids) {
                const form = await this.productForm.load(ctx, id);
                if (!form) continue;
                const slug = slugs.find(item => String(item.baseId) === String(id))?.slug ?? '';
                for (const variant of form.variants) rows.push(toRow(form, variant, slug, nameOf));
            }
        }
        const limited = rows.slice(0, EXPORT_LIMIT);
        return { csv: writeProductCsv(limited), rows: limited.length };
    }

    /**
     * Customers as CSV: name, mobile, email, tags and when they joined. A phone-only customer's
     * placeholder address is never written: the email cell is empty.
     */
    async customersCsv(ctx: RequestContext): Promise<{ csv: string; rows: number }> {
        const repository = this.connection.getRepository(ctx, Customer);
        const rows: string[][] = [];
        for (let skip = 0; skip < EXPORT_LIMIT; skip += 1000) {
            const customers = await repository.find({
                where: { deletedAt: IsNull() },
                order: { id: 'ASC' },
                skip,
                take: 1000,
            });
            for (const customer of customers) {
                const fields = customer.customFields as { phone?: string | null; tags?: string[] | null };
                rows.push([
                    `${customer.firstName} ${customer.lastName}`.trim(),
                    fields.phone ?? customer.phoneNumber ?? '',
                    // Never a phone-only customer's placeholder address.
                    isPlaceholderEmail(customer.emailAddress) ? '' : (customer.emailAddress ?? ''),
                    (fields.tags ?? []).join(' | '),
                    customer.createdAt.toISOString().slice(0, 10),
                ]);
            }
            if (customers.length < 1000) break;
        }
        const titles =
            ctx.languageCode === 'bn'
                ? ['নাম', 'মোবাইল', 'ইমেইল', 'ট্যাগ', 'যোগ দিয়েছেন']
                : ['Name', 'Mobile', 'Email', 'Tags', 'Joined'];
        return { csv: csvDocument(titles, rows), rows: rows.length };
    }

    // ---------------------------------------------------------------- import

    /**
     * The dry run: reads the file strictly, works out what each line would do, and keeps the file
     * and that preview. Nothing in the catalog is written.
     */
    async preview(
        ctx: RequestContext,
        file: { fileName: string; mimeType: string | null; bytes: Uint8Array },
    ): Promise<{ import: BdProductImport | null; error: string | null; line: number | null }> {
        const read = readProductCsv(file.bytes, file);
        if (!read.ok) return { import: null, error: read.code, line: read.line ?? null };
        const plan = await this.plan(ctx, read.rows);
        const repository = this.connection.getRepository(ctx, BdProductImport);
        // Previews nobody started are not kept.
        await repository.delete({
            status: 'preview',
            createdAt: LessThan(new Date(Date.now() - 86_400_000)),
        });
        const saved = await repository.save(
            new BdProductImport({
                fileName: file.fileName.trim().slice(0, 200),
                staffName: await this.staffName(ctx),
                status: 'preview',
                content: new TextDecoder('utf-8').decode(file.bytes),
                total: read.rows.length,
                processed: 0,
                ...counts(plan.lines),
                lines: reportLines(plan.lines),
                ignoredColumns: read.ignored.map(title => title.slice(0, 60)).slice(0, 20),
                finishedAt: null,
            }),
        );
        return { import: saved, error: null, line: null };
    }

    /** Hands a previewed file to the background job. One import runs at a time. */
    async start(ctx: RequestContext, id: ID): Promise<BdProductImport> {
        const repository = this.connection.getRepository(ctx, BdProductImport);
        const found = await repository.findOne({ where: { id } });
        if (!found || found.status !== 'preview') throw new UserInputError('message.bd-bulk.import-missing');
        if (found.created + found.updated === 0) throw new UserInputError('message.bd-bulk.import-nothing');
        if (await repository.count({ where: { status: In(['queued', 'running']) } })) {
            throw new UserInputError('message.bd-bulk.import-busy');
        }
        await repository.update(found.id, { status: 'queued' });
        try {
            await this.queue!.add({ importId: found.id, ctx: ctx.serialize() }, { retries: 0 });
        } catch {
            await repository.update(found.id, { status: 'failed', finishedAt: new Date() });
            throw new UserInputError('message.bd-bulk.import-queue');
        }
        return repository.findOneOrFail({ where: { id: found.id } });
    }

    get(ctx: RequestContext, id: ID): Promise<BdProductImport | null> {
        return this.connection.getRepository(ctx, BdProductImport).findOne({ where: { id } });
    }

    /** The preview or result, line by line, as a CSV to download. */
    async reportCsv(ctx: RequestContext, id: ID): Promise<string> {
        const found = await this.get(ctx, id);
        if (!found) throw new UserInputError('message.bd-bulk.import-missing');
        return csvDocument(
            ['line', 'sku', 'name', 'result', 'problems'],
            found.lines.map(line => [
                String(line.line),
                line.sku,
                line.name,
                line.action,
                line.errors.join(' '),
            ]),
        );
    }

    /**
     * The job: plans again from the kept file (the catalog may have changed since the preview) and
     * saves product by product, each in its own transaction, so one bad product doesn't lose the
     * rest. The storefront's cache is purged once, at the end.
     */
    async run(ctx: RequestContext, id: ID): Promise<void> {
        const repository = this.connection.getRepository(ctx, BdProductImport);
        const found = await repository
            .createQueryBuilder('import')
            .addSelect('import.content')
            .where({ id })
            .getOne();
        if (!found || found.status !== 'queued') return;
        await repository.update(found.id, { status: 'running', processed: 0 });
        // Quiet like the WooCommerce import: no purge per product, one at the end.
        markWooImportContext(ctx);
        let lines: ProductImportLine[] = [];
        let status: BdProductImport['status'] = 'done';
        try {
            const read = readProductCsv(new TextEncoder().encode(found.content ?? ''), {
                fileName: 'import.csv',
            });
            if (!read.ok) throw new Error(read.code);
            const plan = await this.plan(ctx, read.rows);
            lines = plan.lines;
            let processed = 0;
            for (const [index, product] of plan.products.entries()) {
                if (product.form && (product.action === 'create' || product.action === 'update')) {
                    let problems: string[] = [];
                    try {
                        const saved = await this.productForm.save(ctx, product.form);
                        problems = saved.errors.map(error => `${error.path}:${error.code}`);
                    } catch (error) {
                        Logger.warn(
                            `A product of import ${String(found.id)} could not be saved: ${
                                error instanceof Error ? error.message.slice(0, 200) : 'failed'
                            }`,
                            loggerCtx,
                        );
                        problems = ['product:failed'];
                    }
                    if (problems.length) {
                        for (const line of lines.filter(item => product.lines.includes(item.line))) {
                            line.action = 'error';
                            line.errors = [...line.errors, ...problems].slice(0, 10);
                        }
                    }
                }
                processed += product.lines.length;
                if (index % 10 === 9)
                    await repository.update(found.id, { processed, ...counts(lines, processed) });
            }
        } catch (error) {
            status = 'failed';
            Logger.error(
                `Product import ${String(found.id)} stopped: ${error instanceof Error ? error.message.slice(0, 200) : 'failed'}`,
                loggerCtx,
            );
        }
        const totals = counts(lines);
        await repository.update(found.id, {
            status,
            processed: lines.length,
            ...totals,
            lines: reportLines(lines),
            content: null,
            finishedAt: new Date(),
        });
        await this.events.publish(new BulkImportFinishedEvent(ctx));
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'import.products',
                entityType: 'Import',
                entityId: found.id,
                after: { file: found.fileName, status, lines: lines.length, ...totals },
            }),
        );
    }

    /**
     * What each line would do. Lines are matched to a product by SKU, then by slug; lines that
     * match nothing and share a slug or a name make one new product. A product with any bad line
     * is not written at all.
     */
    private async plan(ctx: RequestContext, rows: ReadRow[]): Promise<Plan> {
        const repository = this.connection.getRepository(ctx, Product);
        const scope = `JOIN product p ON p.id = {on} WHERE p."deletedAt" IS NULL AND p."customFieldsTrashedat" IS NULL`;
        const skus = [...new Set(rows.map(item => item.row.sku).filter((sku): sku is string => !!sku))];
        const slugs = [...new Set(rows.map(item => item.row.slug).filter((slug): slug is string => !!slug))];
        const bySku = new Map<string, string>();
        const bySlug = new Map<string, string>();
        if (skus.length) {
            const found = (await repository.query(
                `SELECT v.sku, v."productId" FROM product_variant v ${scope.replace('{on}', 'v."productId"')}
                 AND v."deletedAt" IS NULL AND v.sku = ANY($1) ORDER BY v.id DESC`,
                [skus],
            )) as Array<{ sku: string; productId: ID }>;
            for (const item of found) bySku.set(item.sku, String(item.productId));
        }
        if (slugs.length) {
            const found = (await repository.query(
                `SELECT t.slug, t."baseId" FROM product_translation t ${scope.replace('{on}', 't."baseId"')}
                 AND t.slug = ANY($1) ORDER BY t."baseId" DESC`,
                [slugs],
            )) as Array<{ slug: string; baseId: ID }>;
            for (const item of found) bySlug.set(item.slug, String(item.baseId));
        }
        const { idOf } = await this.categoryMaps(ctx);

        const lines = new Map<number, ProductImportLine>();
        const groups = new Map<string, { productId: string | null; rows: ReadRow[] }>();
        const seenSkus = new Set<string>();
        for (const item of rows) {
            const { row } = item;
            const line: ProductImportLine = {
                line: item.line,
                sku: row.sku ?? '',
                name: row.name_bn || row.name_en || row.slug || '',
                action: 'skip',
                errors: item.errors.map(error => `${error.column}:${error.code}`),
            };
            lines.set(item.line, line);
            if (row.sku) {
                if (seenSkus.has(row.sku)) line.errors.push('sku:duplicate');
                seenSkus.add(row.sku);
            }
            const productId = (row.sku && bySku.get(row.sku)) || (row.slug && bySlug.get(row.slug)) || null;
            const name = row.slug || row.name_en || row.name_bn || '';
            if (!productId && !name) line.errors.push('name_en:required');
            const key = productId ? `p:${productId}` : `n:${name || `line-${item.line}`}`;
            const group = groups.get(key) ?? { productId, rows: [] };
            group.rows.push(item);
            groups.set(key, group);
        }

        const products: PlannedProduct[] = [];
        for (const group of groups.values()) {
            const groupLines = group.rows.map(item => lines.get(item.line)!);
            const fail = (lineNumber: number, error: string) => lines.get(lineNumber)!.errors.push(error);
            const first = group.rows[0]!;
            let base: ProductForm | null = null;
            let form: ProductForm;
            if (group.productId) {
                base = await this.productForm.load(ctx, group.productId);
                if (!base) {
                    fail(first.line, 'product:notFound');
                    form = emptyProductForm();
                } else form = structuredClone(base);
            } else {
                form = { ...emptyProductForm(), variants: [] };
            }
            const head = first.row;
            if (head.name_bn !== undefined) form.name.bn = head.name_bn;
            if (head.name_en !== undefined) form.name.en = head.name_en;
            if (head.short_description_bn !== undefined) form.shortDescription.bn = head.short_description_bn;
            if (head.short_description_en !== undefined) form.shortDescription.en = head.short_description_en;
            if (head.description_bn !== undefined) form.description.bn = head.description_bn;
            if (head.description_en !== undefined) form.description.en = head.description_en;
            if (head.status) {
                form.status = head.status as ProductStatus;
                form.enabled = form.status === 'published';
            }
            if (head.category !== undefined) {
                const categoryId = head.category ? idOf.get(head.category.toLowerCase()) : null;
                if (categoryId === undefined || (head.category && categoryId === null)) {
                    fail(first.line, 'category:notFound');
                } else form.categoryId = categoryId;
            }
            if (!base) {
                form.kinds = await this.newKinds(ctx, head);
                form.variationType = form.kinds.length ? form.kinds[0]!.type : 'none';
            } else {
                // Changing the kinds of variation replaces variations: not something a file does.
                for (let index = 0; index < 3; index += 1) {
                    const value = cell(head, kindColumns(index).type);
                    const kind = form.kinds[index];
                    if (value !== undefined && value !== (kind ? kind.type : 'none'))
                        fail(first.line, `${kindColumns(index).type}:mismatch`);
                }
            }
            // A list of the product's own that is "custom" takes its name from the file.
            form.kinds.forEach((kind, index) => {
                if (kind.shared || kind.type !== 'custom') return;
                const columns = kindColumns(index);
                if (cell(head, columns.nameBn) !== undefined) kind.name.bn = cell(head, columns.nameBn)!;
                if (cell(head, columns.nameEn) !== undefined) kind.name.en = cell(head, columns.nameEn)!;
            });
            /** Which line each of the form's variations came from. */
            const lineOf = new Map<number, number>();
            for (const item of group.rows) {
                const { row } = item;
                let index = -1;
                if (base) {
                    index = form.variants.findIndex(variant => !!row.sku && variant.sku === row.sku);
                    if (index < 0 && form.kinds.length === 0) index = 0;
                    if (index < 0) {
                        const wanted = fileOptions(form, row);
                        index = wanted.every(Boolean)
                            ? form.variants.findIndex(variant =>
                                  variant.options.every(
                                      (option, k) => optionKey(option) === optionKey(wanted[k]!),
                                  ),
                              )
                            : -1;
                    }
                    if (lineOf.has(index)) {
                        fail(item.line, 'sku:duplicate');
                        continue;
                    }
                }
                if (index < 0) {
                    if (row.price === undefined) {
                        // A new variation needs a price (unless the cell was there and already refused).
                        if (!item.errors.some(error => error.column === 'price'))
                            fail(item.line, 'price:required');
                        continue;
                    }
                    form.variants.push({
                        ...emptyVariant(),
                        sku: row.sku ?? '',
                        options: form.kinds.map(() => ({ bn: '', en: '' })),
                    });
                    index = form.variants.length - 1;
                }
                lineOf.set(index, item.line);
                applyRow(form, form.variants[index]!, row);
            }

            let action: ProductImportAction;
            if (groupLines.some(line => line.errors.length)) action = 'error';
            else {
                const parsed = parseProductForm(form);
                if (!parsed.ok) {
                    for (const error of parsed.errors) {
                        const variant = /^variants\.(\d+)\.(\w+)(?:\.(\d+))?/.exec(error.path);
                        if (variant) {
                            const column =
                                variant[2] === 'options'
                                    ? kindColumns(Number(variant[3] ?? 0)).optionBn
                                    : (VARIANT_COLUMNS[variant[2]!] ?? variant[2]);
                            fail(lineOf.get(Number(variant[1])) ?? first.line, `${column}:${error.code}`);
                        } else {
                            const field = error.path.split('.')[0]!;
                            fail(first.line, `${PRODUCT_COLUMNS[field] ?? field}:${error.code}`);
                        }
                    }
                    action = 'error';
                } else if (!base) action = 'create';
                else {
                    // Both through the schema, so spacing the form would tidy anyway isn't a change.
                    const before = parseProductForm(base);
                    const same =
                        before.ok && JSON.stringify(parsed.product) === JSON.stringify(before.product);
                    action = same ? 'skip' : 'update';
                }
            }
            for (const line of groupLines) {
                line.action = action;
                // The whole product waits for its one bad line.
                if (action === 'error' && !line.errors.length) line.errors.push('product:otherLine');
            }
            products.push({
                action,
                form: action === 'error' ? null : form,
                lines: groupLines.map(line => line.line),
            });
        }
        return { lines: [...lines.values()].sort((a, b) => a.line - b.line), products };
    }

    /**
     * The kinds of a product the file makes (phase 29): the store's kind by that name (a size or
     * colour by its built-in name), as the product form would choose; else a list of its own.
     */
    private async newKinds(ctx: RequestContext, head: ProductCsvRow): Promise<ProductKind[]> {
        const store = await this.kinds.storeKinds(ctx);
        const kinds: ProductKind[] = [];
        for (let index = 0; index < 3; index += 1) {
            const columns = kindColumns(index);
            const type = (cell(head, columns.type) ?? 'none') as KindType | 'none';
            if (type === 'none') break;
            const name: Name =
                type === 'custom'
                    ? { bn: cell(head, columns.nameBn) ?? '', en: cell(head, columns.nameEn) ?? '' }
                    : { ...OWN_KIND_NAMES[type] };
            const found = store.find(kind => sameKindName(namesOf(kind.translations), name));
            kinds.push(
                found
                    ? {
                          kindId: this.encode(found.id),
                          shared: true,
                          type,
                          name: namesOf(found.translations),
                          options: [],
                      }
                    : { kindId: null, shared: false, type, name, options: [] },
            );
        }
        return kinds;
    }

    private async staffName(ctx: RequestContext): Promise<string> {
        if (!ctx.activeUserId) return '';
        const [row] = (await this.connection
            .getRepository(ctx, Product)
            .query('SELECT "firstName", "lastName" FROM "administrator" WHERE "userId" = $1', [
                ctx.activeUserId,
            ])) as Array<{ firstName: string; lastName: string }>;
        return row ? `${row.firstName} ${row.lastName}`.trim().slice(0, 120) : '';
    }
}

function toRow(
    form: ProductForm,
    variant: ProductFormVariant,
    slug: string,
    categoryNames: Map<string, string>,
): ProductCsvRow {
    const row: ProductCsvRow = {
        sku: variant.sku,
        slug,
        name_bn: form.name.bn,
        name_en: form.name.en,
        category: form.categoryId ? (categoryNames.get(form.categoryId) ?? '') : '',
        status: form.status,
        variation: 'none',
        variation_name_bn: '',
        variation_name_en: '',
        option_bn: '',
        option_en: '',
        price: variant.price,
        old_price: variant.oldPrice,
        stock: variant.stock,
        weight_grams: variant.weightGrams,
        continue_selling: variant.allowBackorder,
        stock_alert: variant.stockAlert,
        short_description_bn: form.shortDescription.bn,
        short_description_en: form.shortDescription.en,
        description_bn: form.description.bn,
        description_en: form.description.en,
    };
    const cells = row as Record<string, unknown>;
    form.kinds.forEach((kind, index) => {
        const columns = kindColumns(index);
        const custom = kind.type === 'custom';
        cells[columns.type] = kind.type;
        cells[columns.nameBn] = custom ? kind.name.bn : '';
        cells[columns.nameEn] = custom ? kind.name.en : '';
        cells[columns.optionBn] = variant.options[index]?.bn ?? '';
        cells[columns.optionEn] = variant.options[index]?.en ?? '';
    });
    return row;
}

/** The options a line names, one per kind; undefined where the file doesn't say. */
function fileOptions(form: ProductForm, row: ProductCsvRow): Array<Name | undefined> {
    return form.kinds.map((_, index) => {
        const columns = kindColumns(index);
        const bn = cell(row, columns.optionBn);
        const en = cell(row, columns.optionEn);
        if (bn === undefined && en === undefined) return undefined;
        return { bn: bn ?? '', en: en ?? '' };
    });
}

/**
 * A line's own columns onto a variation; a column the file doesn't have changes nothing. An option
 * the kind doesn't list yet is added to it (to the store kind when the product uses one); a
 * product's own option takes the file's spelling.
 */
function applyRow(form: ProductForm, variant: ProductFormVariant, row: ProductCsvRow) {
    form.kinds.forEach((kind, index) => {
        const columns = kindColumns(index);
        const bn = cell(row, columns.optionBn);
        const en = cell(row, columns.optionEn);
        if (bn === undefined && en === undefined) return;
        const before = variant.options[index] ?? { bn: '', en: '' };
        const wanted = { bn: bn ?? before.bn, en: en ?? before.en };
        if (!optionKey(wanted)) {
            variant.options[index] = wanted;
            return;
        }
        const listed = kind.options.find(option => optionKey(option.name) === optionKey(wanted));
        if (!listed) kind.options.push({ optionId: null, name: { ...wanted } });
        else if (!kind.shared) listed.name = { ...wanted };
        variant.options[index] = kind.shared && listed ? { ...listed.name } : { ...wanted };
    });
    if (row.price !== undefined) variant.price = row.price;
    if (row.old_price !== undefined) variant.oldPrice = row.old_price;
    if (row.stock !== undefined) variant.stock = row.stock;
    if (row.weight_grams !== undefined) variant.weightGrams = row.weight_grams;
    if (row.continue_selling !== undefined) variant.allowBackorder = row.continue_selling;
    if (row.stock_alert !== undefined) variant.stockAlert = row.stock_alert;
}

/** Lines per result. With `upTo`, only the first lines of the file (the job's progress). */
function counts(lines: ProductImportLine[], upTo = lines.length) {
    const done = lines.slice(0, upTo);
    const of = (action: ProductImportAction) => done.filter(line => line.action === action).length;
    return { created: of('create'), updated: of('update'), skipped: of('skip'), failed: of('error') };
}

/** What is kept and shown: the lines with problems first, then the rest, up to the limit. */
function reportLines(lines: ProductImportLine[]): ProductImportLine[] {
    return [
        ...lines.filter(line => line.action === 'error'),
        ...lines.filter(line => line.action !== 'error'),
    ]
        .slice(0, REPORT_LIMIT)
        .map(line => ({ ...line, name: line.name.slice(0, 80), errors: line.errors.slice(0, 10) }));
}
