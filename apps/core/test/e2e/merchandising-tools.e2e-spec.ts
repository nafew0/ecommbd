import { emptyProductForm, emptyVariant, type ProductForm, splitCsv, takaToMinor } from '@ecommbd/shared';
import { Customer, EventBus, RequestContextService, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LowStockDigestService } from '../../src/plugins/bd-stock-alerts';
import { BulkImportFinishedEvent } from '../../src/plugins/cache-purge';
import { BdSmsMessage } from '../../src/plugins/notifications/sms-message.entity';
import { TestEmailService } from '../../src/plugins/notifications';
import { createStaff, type DefaultRole, forbidden, roleIds, staffApi, waitFor } from '../support/staff';
import { addMigrationOnlyObjects, createTestConfig, testInitialData } from '../support/test-config';

registerInitializer('postgres', new PostgresInitializer());

/**
 * Merchandising tools (roadmap phase 26, part C): bulk edit with undo, product and customer CSV
 * export, the product CSV import (dry run, job, round trip), low-stock alerts and their digest,
 * and custom head/footer scripts. Staff users are real ones, one per role.
 */

const PORT = 3147;
const config = createTestConfig(PORT);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const api = staffApi(PORT);
const tk = takaToMinor;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ecommbd-merch-'));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in tests.
type Json = any;

const tokens = {} as Record<DefaultRole, string>;
const as = (role: DefaultRole, query: string, variables: Record<string, unknown> = {}) =>
    api.call(query, variables, tokens[role], 'en');

const SAVE = gql`
    mutation ($input: JSON!) {
        saveBdProduct(input: $input) {
            product
            errors {
                path
                code
            }
        }
    }
`;
const FORM = gql`
    query ($id: ID!) {
        bdProductForm(id: $id)
    }
`;
const ROWS = `query ($search: String, $categoryId: ID, $skip: Int, $take: Int) {
    bdBulkRows(search: $search, categoryId: $categoryId, skip: $skip, take: $take) {
        totalItems
        items { variantId productId productName option sku price oldPrice stock status }
    }
}`;
const APPLY = `mutation ($changes: [BdBulkChangeInput!]!) {
    applyBdBulkEdit(changes: $changes) {
        batch { id staffName cellCount undoneAt }
        errors { variantId field code }
    }
}`;
const UNDO = `mutation ($id: ID!) { undoBdBulkEdit(id: $id) { restored skipped { variantId sku field } } }`;
const LAST = `{ bdLastBulkEdit { id cellCount undoneAt staffName } }`;
const LOG = `query ($filter: BdActivityFilter) {
    bdActivityLog(filter: $filter, take: 50) { items { action entityType entityId actorName after } }
}`;
const IMPORT_FIELDS = `id fileName status total processed created updated skipped failed ignoredColumns
    lines { line sku name action errors }`;
const PREVIEW = gql`
    mutation PreviewImport($input: [BdCsvFileInput!]!) {
        previewBdProductImport(input: $input) {
            error
            line
            import {
                id
                fileName
                status
                total
                processed
                created
                updated
                skipped
                failed
                ignoredColumns
                lines {
                    line
                    sku
                    name
                    action
                    errors
                }
            }
        }
    }
`;
const START = `mutation ($id: ID!) { startBdProductImport(id: $id) { id status } }`;
const IMPORT = `query ($id: ID!) { bdProductImport(id: $id) { ${IMPORT_FIELDS} } }`;
const SCRIPTS = `{ bdCustomScriptsSettings }`;
const SAVE_SCRIPTS = `mutation ($input: JSON!) {
    saveBdCustomScripts(input: $input) { settings errors { path code detail } }
}`;
const SHOP_SCRIPTS = gql`
    {
        bdCustomScripts {
            active
            checkout
            domains
            entries
        }
    }
`;

type Form = ProductForm & { id: string };
type BulkRow = {
    variantId: string;
    productId: string;
    productName: string;
    option: string;
    sku: string;
    price: number;
    oldPrice: number | null;
    stock: number;
    status: string;
};

async function saveProduct(form: ProductForm): Promise<Form> {
    const { saveBdProduct } = await adminClient.query(SAVE, { input: form });
    expect(saveBdProduct.errors).toEqual([]);
    return saveBdProduct.product;
}
const loadForm = async (id: string): Promise<Form> => (await adminClient.query(FORM, { id })).bdProductForm;

async function rows(search?: string): Promise<BulkRow[]> {
    return (await as('manager', ROWS, { search: search ?? null, take: 200 })).data.bdBulkRows.items;
}
const rowOf = async (sku: string) => (await rows(sku)).find(row => row.sku === sku)!;

/** Entries are written a moment after the action (once it has committed). */
async function recorded(action: string, match: (entry: Json) => boolean = () => true): Promise<Json> {
    const found = await waitFor(
        async () => (await as('owner', LOG, { filter: { action } })).data.bdActivityLog.items.filter(match),
        (items: Json[]) => items.length > 0,
    );
    expect(found.length, `an activity entry for ${action}`).toBeGreaterThan(0);
    return found[0];
}

function csvFile(name: string, text: string): string {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, text);
    return file;
}

async function preview(file: string): Promise<Json> {
    const { previewBdProductImport } = await adminClient.fileUploadMutation({
        mutation: PREVIEW,
        filePaths: [file],
        mapVariables: () => ({ input: [{ file: null }] }),
    });
    return previewBdProductImport;
}

async function finished(id: string): Promise<Json> {
    return waitFor(
        async () => (await as('owner', IMPORT, { id })).data.bdProductImport,
        (found: Json) => found.status === 'done' || found.status === 'failed',
        300,
    );
}

/** A CSV as a table of cells by column title, and back to text. */
function table(csv: string) {
    const cells = splitCsv(csv.replace(/^\uFEFF/, ''))!;
    const header = cells[0]!;
    const at = (name: string) => header.indexOf(name);
    const quote = (cell: string) => (/[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
    const text = (lines: string[][]) => `${lines.map(line => line.map(quote).join(',')).join('\n')}\n`;
    return { header, body: cells.slice(1), at, text };
}

let panjabi: Form;
let saree: Form;
let categoryId: string;

beforeAll(async () => {
    await server.init({ initialData: testInitialData, customerCount: 0 });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const roles = await roleIds(adminClient);
    for (const role of ['owner', 'manager', 'order-staff', 'packer', 'marketing'] as const) {
        await createStaff(adminClient, {
            name: role,
            email: `${role}@merch.example.com`,
            roleId: roles[role]!,
        });
        tokens[role] = (await api.signIn(`${role}@merch.example.com`))!;
    }
    const { saveBdCategory } = await adminClient.query(
        gql`
            mutation ($input: BdSaveCategoryInput!) {
                saveBdCategory(input: $input) {
                    id
                }
            }
        `,
        { input: { name: { bn: 'পাঞ্জাবি', en: 'Panjabi' } } },
    );
    categoryId = saveBdCategory.id;
    panjabi = await saveProduct({
        ...emptyProductForm(),
        name: { bn: 'সুতি পাঞ্জাবি, "নীল"', en: 'Cotton Panjabi' },
        description: { bn: 'প্রথম লাইন\nদ্বিতীয় লাইন, কমা সহ', en: 'Soft cotton' },
        categoryId,
        variationType: 'size',
        variants: [
            {
                ...emptyVariant(),
                option: { bn: 'এম', en: 'M' },
                sku: 'PJ-M',
                price: tk(1250),
                oldPrice: tk(1500),
                stock: 20,
                weightGrams: 300,
                isDefault: true,
            },
            { ...emptyVariant(), option: { bn: 'এল', en: 'L' }, sku: 'PJ-L', price: tk(1300), stock: 2 },
        ],
    });
    saree = await saveProduct({
        ...emptyProductForm(),
        name: { bn: 'জামদানি শাড়ি', en: 'Jamdani Saree' },
        variants: [{ ...emptyVariant(), sku: '=SAREE', price: tk(4000), stock: 9, isDefault: true }],
    });
}, 120_000);

afterAll(async () => {
    await server.destroy();
});

describe('bulk edit', () => {
    it('lists variations, by search and by category', async () => {
        const all = await rows();
        expect(all.map(row => row.sku).sort()).toEqual(['=SAREE', 'PJ-L', 'PJ-M']);
        expect(await rowOf('PJ-M')).toMatchObject({
            productName: 'Cotton Panjabi',
            option: 'M',
            price: tk(1250),
            oldPrice: tk(1500),
            stock: 20,
            status: 'published',
        });
        expect((await rows('jamdani')).map(row => row.sku)).toEqual(['=SAREE']);
        const inCategory = (await as('owner', ROWS, { categoryId })).data.bdBulkRows;
        expect(inCategory.totalItems).toBe(2);
        const page = (await as('owner', ROWS, { skip: 1, take: 1 })).data.bdBulkRows;
        expect(page.totalItems).toBe(3);
        expect(page.items).toHaveLength(1);
    });

    it('refuses the whole save when one cell is wrong, and writes nothing', async () => {
        const m = await rowOf('PJ-M');
        const l = await rowOf('PJ-L');
        const answer = await as('manager', APPLY, {
            changes: [
                { variantId: m.variantId, price: tk(1100) },
                { variantId: l.variantId, price: 130050, stock: -4 },
                { variantId: 'T_999999', stock: 1 },
            ],
        });
        expect(answer.data.applyBdBulkEdit.batch).toBeNull();
        expect(answer.data.applyBdBulkEdit.errors).toEqual([
            { variantId: l.variantId, field: 'price', code: 'invalid' },
            { variantId: l.variantId, field: 'stock', code: 'invalid' },
            { variantId: 'T_999999', field: 'row', code: 'notFound' },
        ]);
        expect((await rowOf('PJ-M')).price).toBe(tk(1250));
        // An old price at or under the new price is caught too.
        const low = await as('manager', APPLY, { changes: [{ variantId: m.variantId, price: tk(1500) }] });
        expect(low.data.applyBdBulkEdit.errors).toEqual([
            { variantId: m.variantId, field: 'oldPrice', code: 'oldPriceLow' },
        ]);
        // Two rows of one product can't ask for different statuses.
        const conflict = await as('manager', APPLY, {
            changes: [
                { variantId: m.variantId, status: 'draft' },
                { variantId: l.variantId, status: 'archived' },
            ],
        });
        expect(conflict.data.applyBdBulkEdit.errors).toEqual([
            { variantId: l.variantId, field: 'status', code: 'conflict' },
        ]);
        expect((await as('manager', APPLY, { changes: [] })).errors?.[0]?.message).toContain(
            'nothing to save',
        );
        expect((await as('owner', LAST)).data.bdLastBulkEdit).toBeNull();
    });

    it('saves price, old price, stock and status in one batch, through the stock adjustment', async () => {
        const m = await rowOf('PJ-M');
        const l = await rowOf('PJ-L');
        const s = await rowOf('=SAREE');
        const answer = await as('manager', APPLY, {
            changes: [
                { variantId: m.variantId, price: tk(1100), clearOldPrice: true, stock: 25 },
                { variantId: l.variantId, oldPrice: tk(1600), stock: 2 },
                { variantId: s.variantId, status: 'draft' },
            ],
        });
        expect(answer.data.applyBdBulkEdit.errors).toEqual([]);
        // PJ-L's stock was already 2: not a change, so no cell.
        expect(answer.data.applyBdBulkEdit.batch).toMatchObject({
            staffName: 'manager Test',
            cellCount: 5,
            undoneAt: null,
        });
        expect(await rowOf('PJ-M')).toMatchObject({ price: tk(1100), oldPrice: null, stock: 25 });
        expect(await rowOf('PJ-L')).toMatchObject({ price: tk(1300), oldPrice: tk(1600), stock: 2 });
        expect((await rowOf('=SAREE')).status).toBe('draft');
        // The rest of the product is untouched (weight is another custom field of the variation).
        const form = await loadForm(panjabi.id);
        expect(form.variants[0]).toMatchObject({ sku: 'PJ-M', weightGrams: 300, isDefault: true });
        expect((await loadForm(saree.id)).enabled).toBe(false);
        // Stock went through the catalog's own adjustment: a "recount" in the history.
        const { bdStockHistory } = await adminClient.query(
            gql`
                query ($variantId: ID!) {
                    bdStockHistory(variantId: $variantId) {
                        change
                        stockAfter
                        reason
                        note
                        staffName
                    }
                }
            `,
            { variantId: m.variantId },
        );
        expect(bdStockHistory[0]).toEqual({
            change: 5,
            stockAfter: 25,
            reason: 'recount',
            note: 'Bulk edit',
            staffName: 'manager Test',
        });
        const entry = await recorded('product.bulkEdit');
        expect(entry).toMatchObject({ actorName: 'manager Test', entityType: 'BulkEdit' });
        expect(entry.after).toMatchObject({ cells: 5, price: 1, oldPrice: 2, stock: 1, status: 1 });
        // Saving the same values again changes nothing: no new batch.
        const again = await as('manager', APPLY, { changes: [{ variantId: m.variantId, price: tk(1100) }] });
        expect(again.data.applyBdBulkEdit).toEqual({ batch: null, errors: [] });
    });

    it('undoes the last batch once, leaving alone the cells changed since', async () => {
        const m = await rowOf('PJ-M');
        const last = (await as('owner', LAST)).data.bdLastBulkEdit;
        expect(last.cellCount).toBe(5);
        // Someone sells or recounts PJ-M in between: its stock is no longer what the batch set.
        await adminClient.query(
            gql`
                mutation ($input: BdAdjustStockInput!) {
                    adjustBdStock(input: $input) {
                        id
                    }
                }
            `,
            { input: { variantId: m.variantId, change: -3, reason: 'damaged' } },
        );
        const undone = (await as('owner', UNDO, { id: last.id })).data.undoBdBulkEdit;
        expect(undone.restored).toBe(4);
        expect(undone.skipped).toEqual([{ variantId: m.variantId, sku: 'PJ-M', field: 'stock' }]);
        expect(await rowOf('PJ-M')).toMatchObject({ price: tk(1250), oldPrice: tk(1500), stock: 22 });
        expect((await rowOf('PJ-L')).oldPrice).toBeNull();
        expect((await rowOf('=SAREE')).status).toBe('published');
        expect((await as('owner', LAST)).data.bdLastBulkEdit.undoneAt).not.toBeNull();
        const second = await as('owner', UNDO, { id: last.id });
        expect(second.errors?.[0]?.message).toContain('Only the last bulk change');
        const entry = await recorded('product.bulkUndo');
        expect(entry.after).toMatchObject({ restored: 4, skipped: 1 });
    });

    it('is refused for roles that can’t edit products', async () => {
        for (const role of ['order-staff', 'packer', 'marketing'] as const) {
            expect(forbidden(await as(role, ROWS)), `${role} rows`).toBe(true);
            expect(forbidden(await as(role, APPLY, { changes: [] })), `${role} apply`).toBe(true);
            expect(forbidden(await as(role, UNDO, { id: 'T_1' })), `${role} undo`).toBe(true);
        }
    });
});

describe('CSV export', () => {
    it('gives the owner every product, with a byte-order mark, safe for a spreadsheet', async () => {
        const answer = await as('owner', '{ bdProductsCsv }');
        const csv: string = answer.data.bdProductsCsv;
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        const { header, body, at } = table(csv);
        expect(header.slice(0, 4)).toEqual(['sku', 'slug', 'name_bn', 'name_en']);
        expect(body).toHaveLength(3);
        const m = body.find(line => line[at('sku')] === 'PJ-M')!;
        // Bangla with a comma and quotes, and a line break, survive the quoting.
        expect(m[at('name_bn')]).toBe('সুতি পাঞ্জাবি, "নীল"');
        expect(m[at('description_bn')]).toBe('প্রথম লাইন\nদ্বিতীয় লাইন, কমা সহ');
        expect(m[at('slug')]).toBe('cotton-panjabi');
        expect(m[at('category')]).toBe('Panjabi');
        expect(m[at('variation')]).toBe('size');
        expect(m[at('option_bn')]).toBe('এম');
        expect(m[at('price')]).toBe('1250');
        expect(m[at('old_price')]).toBe('1500');
        expect(m[at('stock')]).toBe('22');
        expect(m[at('weight_grams')]).toBe('300');
        expect(m[at('continue_selling')]).toBe('no');
        // A SKU that a spreadsheet would run as a formula is prefixed.
        expect(csv).toContain(`"'=SAREE"`);
        expect(header).not.toContain('cost');
        const entry = await recorded('export.products');
        expect(entry).toMatchObject({ actorName: 'owner Test', entityType: 'Export' });
        expect(entry.after).toMatchObject({ rows: 3 });
    });

    it('is the owner’s alone: ExportData on top of the screen’s permission', async () => {
        for (const role of ['manager', 'order-staff', 'packer', 'marketing'] as const) {
            expect(forbidden(await as(role, '{ bdProductsCsv }')), `${role} products`).toBe(true);
            expect(forbidden(await as(role, '{ bdCustomersCsv }')), `${role} customers`).toBe(true);
        }
    });

    it('never exports a phone-only customer’s placeholder email', async () => {
        const repository = server.app.get(TransactionalConnection).rawConnection.getRepository(Customer);
        await repository.save([
            new Customer({
                firstName: 'রহিম',
                lastName: 'উদ্দিন',
                emailAddress: '8801711000001@phone.invalid',
                customFields: { phone: '+8801711000001', tags: ['vip'] } as never,
            }),
            new Customer({
                firstName: '=cmd',
                lastName: 'Karim',
                emailAddress: 'karim@example.com',
                customFields: { phone: '+8801711000002' } as never,
            }),
        ]);
        const csv: string = (await as('owner', '{ bdCustomersCsv }')).data.bdCustomersCsv;
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        expect(csv).not.toContain('phone.invalid');
        const { body, header } = table(csv);
        expect(header).toEqual(['Name', 'Mobile', 'Email', 'Tags', 'Joined']);
        // A mobile starts with "+", which a spreadsheet reads as a formula: it gets the apostrophe too.
        const rahim = body.find(line => line[1] === "'+8801711000001")!;
        expect(rahim[0]).toBe('রহিম উদ্দিন');
        expect(rahim[2]).toBe('');
        expect(rahim[3]).toBe('vip');
        const karim = body.find(line => line[1] === "'+8801711000002")!;
        expect(karim[2]).toBe('karim@example.com');
        // A name that starts like a formula is prefixed.
        expect(karim[0]).toBe("'=cmd Karim");
        const entry = await recorded('export.customers');
        expect(entry.after).toMatchObject({ rows: body.length });
    });
});

describe('CSV import', () => {
    let exported: string;
    let finishedEvents = 0;

    beforeAll(async () => {
        exported = (await as('owner', '{ bdProductsCsv }')).data.bdProductsCsv;
        server.app
            .get(EventBus)
            .ofType(BulkImportFinishedEvent)
            .subscribe(() => finishedEvents++);
    });

    it('round trip: our own export imports back as "nothing to change"', async () => {
        const result = await preview(csvFile('round-trip.csv', exported));
        expect(result.error).toBeNull();
        expect(result.import).toMatchObject({
            status: 'preview',
            total: 3,
            created: 0,
            updated: 0,
            skipped: 3,
            failed: 0,
            ignoredColumns: [],
        });
        expect(result.import.lines.map((line: Json) => [line.sku, line.action, line.errors])).toEqual([
            ['PJ-M', 'skip', []],
            ['PJ-L', 'skip', []],
            ['=SAREE', 'skip', []],
        ]);
        const start = await as('owner', START, { id: result.import.id });
        expect(start.errors?.[0]?.message).toContain('changes nothing');
    });

    it('refuses a file that is not a CSV, is empty, or has no column to match by', async () => {
        expect((await preview(csvFile('products.txt', exported))).error).toBe('NOT_CSV');
        expect((await preview(csvFile('zip.csv', 'PK\u0003\u0004 not really'))).error).toBe('NOT_CSV');
        expect((await preview(csvFile('titles.csv', 'sku,price\n'))).error).toBe('EMPTY');
        expect((await preview(csvFile('nokey.csv', 'name_en,price\nShirt,500\n'))).error).toBe(
            'MISSING_COLUMNS',
        );
        const broken = await preview(csvFile('broken.csv', 'sku,price\n"PJ-M,500\n'));
        expect(broken).toMatchObject({ error: 'BAD_ROW', import: null });
        fs.writeFileSync(
            path.join(tmp, 'latin.csv'),
            Buffer.from([0x73, 0x6b, 0x75, 0x0a, 0xe9, 0xff, 0x0a]),
        );
        expect((await preview(path.join(tmp, 'latin.csv'))).error).toBe('BAD_ENCODING');
    });

    it('dry run: says what each line would do and writes nothing', async () => {
        const { header, body, at, text } = table(exported);
        const lines = body.map(line => [...line]);
        // A price and stock change on PJ-L; a name change on the saree.
        const l = lines.find(line => line[at('sku')] === 'PJ-L')!;
        l[at('price')] = '১,৩৫০';
        l[at('stock')] = '7';
        // As exported: with the apostrophe that guards a spreadsheet from the leading "=".
        const s = lines.find(line => line[at('sku')] === "'=SAREE")!;
        s[at('name_en')] = 'Jamdani Saree (Red)';
        const blank = () => header.map(() => '');
        const make = (values: Record<string, string>) => {
            const line = blank();
            for (const [name, value] of Object.entries(values)) line[at(name)] = value;
            return line;
        };
        lines.push(
            // A new product with two colours.
            make({
                sku: 'LG-R',
                name_bn: 'লুঙ্গি',
                name_en: 'Lungi',
                variation: 'colour',
                option_bn: 'লাল',
                option_en: 'Red',
                price: '450',
                stock: '10',
                category: 'পাঞ্জাবি',
                continue_selling: 'yes',
                stock_alert: '3',
            }),
            make({
                sku: 'LG-B',
                name_bn: 'লুঙ্গি',
                name_en: 'Lungi',
                variation: 'colour',
                option_bn: 'নীল',
                option_en: 'Blue',
                price: '460',
                old_price: '500',
                stock: '0',
            }),
            // Bad lines: no price; an unknown category; an old price under the price.
            make({ sku: 'BAD-1', name_en: 'No price', stock: '1' }),
            make({ sku: 'BAD-2', name_en: 'Lost category', price: '100', category: 'Nowhere' }),
            make({
                sku: 'BAD-3',
                name_en: 'Odd prices',
                variation: 'size',
                option_en: 'S',
                price: '100',
                old_price: '90',
            }),
            // A second line of a product with a bad line waits with it.
            make({ sku: 'BAD-4', name_en: 'Odd prices', variation: 'size', option_en: 'M', price: '100' }),
        );
        const file = csvFile(
            'changes.csv',
            `\uFEFF${text([[...header, 'Supplier note'], ...lines.map(line => [...line, 'x'])])}`,
        );
        const before = (await rows()).length;
        const result = await preview(file);
        expect(result.error).toBeNull();
        expect(result.import).toMatchObject({
            total: 9,
            created: 2,
            // Lines count with their product: both panjabi lines are "update" for one changed line.
            updated: 3,
            skipped: 0,
            failed: 4,
            ignoredColumns: ['Supplier note'],
        });
        const byLine = Object.fromEntries(
            result.import.lines.map((line: Json) => [line.sku, [line.action, line.errors]]),
        );
        expect(byLine).toEqual({
            'PJ-M': ['update', []],
            'PJ-L': ['update', []],
            '=SAREE': ['update', []],
            'LG-R': ['create', []],
            'LG-B': ['create', []],
            'BAD-1': ['error', ['price:required']],
            'BAD-2': ['error', ['category:notFound']],
            'BAD-3': ['error', ['old_price:invalid']],
            'BAD-4': ['error', ['product:otherLine']],
        });
        // The lines with problems come first.
        expect(result.import.lines[0].action).toBe('error');
        // Nothing was written.
        expect((await rows()).length).toBe(before);
        expect((await rowOf('PJ-L')).price).toBe(tk(1300));
        (globalThis as Json).merchImportId = result.import.id;
    });

    it('needs ImportProducts: order staff, packers and marketing are refused', async () => {
        const id = (globalThis as Json).merchImportId;
        for (const role of ['order-staff', 'packer', 'marketing'] as const) {
            expect(forbidden(await as(role, START, { id })), `${role} start`).toBe(true);
            expect(forbidden(await as(role, IMPORT, { id })), `${role} read`).toBe(true);
            expect(
                forbidden(await as(role, 'query ($id: ID!) { bdProductImportReportCsv(id: $id) }', { id })),
            ).toBe(true);
        }
        // The upload itself, as a packer.
        await adminClient.asUserWithCredentials('packer@merch.example.com', 'staff-password-123');
        await expect(preview(csvFile('packer.csv', 'sku,price\nPJ-M,5\n'))).rejects.toThrow(
            /not currently authorized|FORBIDDEN/i,
        );
        await adminClient.asSuperAdmin();
    });

    it('runs as a background job, with a result per line and one purge at the end', async () => {
        const id = (globalThis as Json).merchImportId;
        const started = await as('manager', START, { id });
        expect(started.data.startBdProductImport.status).toBe('queued');
        // A second start, or another import meanwhile, is refused.
        expect((await as('manager', START, { id })).errors?.[0]?.message).toBeTruthy();
        const done = await finished(id);
        expect(done).toMatchObject({
            status: 'done',
            total: 9,
            processed: 9,
            created: 2,
            updated: 3,
            skipped: 0,
            failed: 4,
        });
        expect(await rowOf('PJ-L')).toMatchObject({ price: tk(1350), stock: 7 });
        // Untouched columns of an updated product stay as they were.
        expect(await rowOf('PJ-M')).toMatchObject({ price: tk(1250), oldPrice: tk(1500), stock: 22 });
        expect((await loadForm(saree.id)).name.en).toBe('Jamdani Saree (Red)');
        const red = await rowOf('LG-R');
        expect(red).toMatchObject({
            productName: 'Lungi',
            option: 'Red',
            price: tk(450),
            stock: 10,
            status: 'published',
        });
        const lungi = await loadForm(red.productId);
        expect(lungi.variationType).toBe('colour');
        expect(lungi.categoryId).toBe(categoryId);
        expect(
            lungi.variants.map(variant => [
                variant.sku,
                variant.option.bn,
                variant.allowBackorder,
                variant.stockAlert,
                variant.oldPrice,
            ]),
        ).toEqual([
            ['LG-R', 'লাল', true, 3, null],
            ['LG-B', 'নীল', false, null, tk(500)],
        ]);
        expect((await rows('BAD')).length).toBe(0);
        // The stock change is in the stock history, by the person who started the import.
        const l = await rowOf('PJ-L');
        const { bdStockHistory } = await adminClient.query(
            gql`
                query ($variantId: ID!) {
                    bdStockHistory(variantId: $variantId) {
                        change
                        reason
                        staffName
                    }
                }
            `,
            { variantId: l.variantId },
        );
        expect(bdStockHistory[0]).toEqual({ change: 5, reason: 'recount', staffName: 'manager Test' });
        // The report can be downloaded.
        const report: string = (
            await as('manager', 'query ($id: ID!) { bdProductImportReportCsv(id: $id) }', { id })
        ).data.bdProductImportReportCsv;
        expect(report.charCodeAt(0)).toBe(0xfeff);
        expect(report).toContain('BAD-1,No price,error,price:required');
        expect(report).toContain('LG-R,লুঙ্গি,create,');
        expect(finishedEvents).toBe(1);
        const entry = await recorded('import.products');
        expect(entry).toMatchObject({ actorName: 'manager Test', entityType: 'Import' });
        expect(entry.after).toMatchObject({
            file: 'changes.csv',
            status: 'done',
            created: 2,
            updated: 3,
            failed: 4,
        });
        // A finished import can't be started again.
        expect((await as('manager', START, { id })).errors?.[0]?.message).toContain('no longer waiting');
    });

    it('the catalog after an import exports and imports back unchanged', async () => {
        const csv = (await as('owner', '{ bdProductsCsv }')).data.bdProductsCsv;
        const result = await preview(csvFile('round-trip-2.csv', csv));
        expect(result.import).toMatchObject({ total: 5, created: 0, updated: 0, skipped: 5, failed: 0 });
    });

    it('updates by SKU from a small file, leaving every other column alone', async () => {
        const result = await preview(csvFile('prices.csv', 'SKU,Price,Stock\nPJ-M,1200,30\nNOPE,100,1\n'));
        expect(result.import).toMatchObject({ total: 2, updated: 1, failed: 1 });
        expect(result.import.lines.find((line: Json) => line.sku === 'NOPE').errors).toEqual([
            'name_en:required',
        ]);
        await as('owner', START, { id: result.import.id });
        expect(await finished(result.import.id)).toMatchObject({ status: 'done', updated: 1, failed: 1 });
        expect(await rowOf('PJ-M')).toMatchObject({ price: tk(1200), oldPrice: tk(1500), stock: 30 });
        const form = await loadForm(panjabi.id);
        expect(form.name.bn).toBe('সুতি পাঞ্জাবি, "নীল"');
        expect(form.variants[0]!.weightGrams).toBe(300);
    });
});

describe('low-stock alerts', () => {
    const STOCK = `query ($search: String) { bdStock(search: $search) { sku available low backorder alertQuantity } }`;
    const LOW = `{ bdLowStock(take: 10) { total threshold items { sku name available alertQuantity } } }`;
    const SETTINGS = `mutation ($input: JSON!) { updateBdLowStockSettings(input: $input) { settings errors { path code } } }`;
    const messages = () =>
        server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(BdSmsMessage)
            .find({ where: { event: 'stockAlert' }, order: { id: 'ASC' } });
    const run = async (now?: Date) =>
        server.app
            .get(LowStockDigestService)
            .run(await server.app.get(RequestContextService).create({ apiType: 'admin' }), now);
    const setStock = async (sku: string, stock: number) => {
        const row = await rowOf(sku);
        await as('owner', APPLY, { changes: [{ variantId: row.variantId, stock }] });
    };

    it('uses the store’s alert quantity, or the variation’s own', async () => {
        expect((await as('owner', '{ bdLowStockSettings }')).data.bdLowStockSettings).toEqual({
            threshold: 5,
            digest: 'off',
        });
        // PJ-M 30, PJ-L 7, saree 9, LG-R 10 (own alert 3, continues selling), LG-B 0.
        let low = (await as('owner', LOW)).data.bdLowStock;
        expect(low).toMatchObject({ total: 1, threshold: 5 });
        expect(low.items).toEqual([{ sku: 'LG-B', name: 'Lungi - Blue', available: 0, alertQuantity: 5 }]);
        const bad = (await as('owner', SETTINGS, { input: { threshold: -1, digest: 'pigeon' } })).data
            .updateBdLowStockSettings;
        expect(bad.settings).toBeNull();
        expect(bad.errors).toEqual([
            { path: 'threshold', code: 'invalid' },
            { path: 'digest', code: 'invalid' },
        ]);
        const saved = (await as('manager', SETTINGS, { input: { threshold: 8, digest: 'off' } })).data
            .updateBdLowStockSettings;
        expect(saved.settings).toEqual({ threshold: 8, digest: 'off' });
        low = (await as('owner', LOW)).data.bdLowStock;
        expect(low.items.map((item: Json) => item.sku)).toEqual(['LG-B', 'PJ-L']);
        // A variation's own alert quantity wins over the store's.
        const form = await loadForm(saree.id);
        form.variants[0]!.stockAlert = 20;
        await saveProduct(form);
        low = (await as('owner', LOW)).data.bdLowStock;
        expect(low.total).toBe(3);
        expect(low.items.find((item: Json) => item.sku === '=SAREE')).toMatchObject({
            available: 9,
            alertQuantity: 20,
        });
        // The stock list marks the same ones, and never a variation that keeps selling.
        const stock: Json[] = (await as('owner', STOCK)).data.bdStock;
        expect(
            stock
                .filter(row => row.low)
                .map(row => row.sku)
                .sort(),
        ).toEqual(['=SAREE', 'LG-B', 'PJ-L']);
        expect(stock.find(row => row.sku === 'LG-R')).toMatchObject({
            backorder: true,
            low: false,
            alertQuantity: 3,
        });
        for (const role of ['packer', 'marketing'] as const) {
            expect(
                forbidden(await as(role, SETTINGS, { input: { threshold: 1, digest: 'off' } })),
                role,
            ).toBe(true);
        }
    });

    it('sends nothing while the digest is off, or when there is nowhere to send it', async () => {
        expect(await run()).toEqual({ fresh: 0, total: 0, sms: false, email: false });
        await as('owner', SETTINGS, { input: { threshold: 8, digest: 'both' } });
        // No owner mobile and no store email yet.
        expect(await run()).toEqual({ fresh: 3, total: 3, sms: false, email: false });
        expect(await messages()).toHaveLength(0);
    });

    it('queues one SMS to the owner with the items and the count, and never emails a placeholder address', async () => {
        const current = (
            await adminClient.query(gql`
                {
                    bdStoreSettings {
                        settings
                    }
                }
            `)
        ).bdStoreSettings.settings;
        current.profile.storeName = { bn: 'আমার দোকান', en: 'My Shop' };
        current.profile.ownerPhone = '01711000099';
        current.profile.email = '8801711000099@phone.invalid';
        const { updateBdStoreSettings } = await adminClient.query(
            gql`
                mutation ($input: JSON!) {
                    updateBdStoreSettings(input: $input) {
                        errors {
                            path
                            code
                        }
                    }
                }
            `,
            { input: current },
        );
        expect(updateBdStoreSettings.errors).toEqual([]);
        const day = new Date('2026-11-25T03:05:00Z');
        const first = await run(day);
        // The email half had only a placeholder address: refused, not sent.
        expect(first).toEqual({ fresh: 3, total: 3, sms: true, email: false });
        expect(
            await server.app.get(TestEmailService).sendPlain('8801711000099@phone.invalid', 's', 'b'),
        ).toBe('placeholder');
        const queued = await messages();
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({ to: '+8801711000099', event: 'stockAlert', language: 'bn' });
        // Lowest first, in the store's language, with the total.
        expect(queued[0]!.body).toBe(
            'স্টক কম: লুঙ্গি - নীল (০টি), সুতি পাঞ্জাবি, "নীল" - এল (৭টি), জামদানি শাড়ি (৯টি). মোট ৩টি পণ্যের স্টক কম।',
        );
        // The same morning again, and the next day with nothing new: no second SMS.
        expect(await run(day)).toMatchObject({ fresh: 0, total: 3, sms: false });
        expect(await run(new Date('2026-11-26T03:05:00Z'))).toMatchObject({ fresh: 0, total: 3, sms: false });
        expect(await messages()).toHaveLength(1);
    });

    it('names an item again only after it was restocked and ran low again', async () => {
        await setStock('PJ-L', 50);
        // Restocked: forgotten, nothing sent.
        expect(await run(new Date('2026-11-27T03:05:00Z'))).toMatchObject({ fresh: 0, total: 2 });
        await setStock('PJ-L', 1);
        const again = await run(new Date('2026-11-28T03:05:00Z'));
        expect(again).toMatchObject({ fresh: 1, total: 3, sms: true });
        const queued = await messages();
        expect(queued).toHaveLength(2);
        expect(queued[1]!.body).toBe('স্টক কম: সুতি পাঞ্জাবি, "নীল" - এল (১টি). মোট ৩টি পণ্যের স্টক কম।');
    });
});

describe('custom scripts', () => {
    const GTM = `<!-- Tag manager -->
<script>window.dataLayer = window.dataLayer || []; window.bdMark = 'custom-script-ran';</script>
<script async src="https://www.googletagmanager.com/gtm.js?id=GTM-TEST"></script>
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-TEST" height="0" width="0" style="display:none"></iframe></noscript>`;
    const save = (role: DefaultRole, input: Record<string, unknown>) =>
        as(role, SAVE_SCRIPTS, {
            input: { safeMode: false, allowCheckout: false, domains: [], keep: [], add: [], ...input },
        });
    const stored = async () => (await as('owner', SCRIPTS)).data.bdCustomScriptsSettings;
    const shop = async () => (await shopClient.query(SHOP_SCRIPTS)).bdCustomScripts;

    it('starts with nothing: the storefront gets no entries and no domains', async () => {
        expect(await stored()).toEqual({ safeMode: false, allowCheckout: false, domains: [], entries: [] });
        expect(await shop()).toEqual({ active: false, checkout: false, domains: [], entries: [] });
    });

    it('refuses anything but script, noscript and meta, and unsafe domains, saving nothing', async () => {
        const refused: Array<[string, string, string | null]> = [
            ['<div onclick="x()">hi</div>', 'tag', 'div'],
            ['<base href="https://evil.example.com/">', 'tag', 'base'],
            ['<script onload="steal()">1</script>', 'handler', 'onload'],
            ['<script src="javascript:alert(1)"></script>', 'url', 'src'],
            ['<script src="http://plain.example.com/a.js"></script>', 'url', 'src'],
            ['<meta http-equiv="refresh" content="0;url=https://evil.example.com">', 'meta', 'http-equiv'],
            ['<meta http-equiv="Content-Security-Policy" content="script-src *">', 'meta', 'http-equiv'],
            ['<script>alert(1)', 'unclosed', 'script'],
            ['just some text', 'text', null],
        ];
        for (const [html, code, detail] of refused) {
            const answer = (await save('marketing', { add: [{ position: 'head', html }] })).data
                .saveBdCustomScripts;
            expect(answer.settings, html).toBeNull();
            expect(answer.errors, html).toEqual([{ path: 'add.0', code, detail }]);
        }
        const domains = (
            await save('marketing', {
                domains: [
                    'www.googletagmanager.com',
                    'https://cdn.example.com',
                    '*',
                    "'unsafe-inline'",
                    'data:',
                    '*.com',
                ],
            })
        ).data.saveBdCustomScripts;
        expect(domains.settings).toBeNull();
        expect(domains.errors.map((error: Json) => error.path)).toEqual([
            'domains.1',
            'domains.2',
            'domains.3',
            'domains.4',
            'domains.5',
        ]);
        const place = (
            await save('marketing', { add: [{ position: 'sidebar', html: '<script>1</script>' }] })
        ).data.saveBdCustomScripts;
        expect(place.errors).toEqual([{ path: 'add.0', code: 'invalid', detail: null }]);
        expect((await stored()).entries).toEqual([]);
        expect((await shop()).active).toBe(false);
    });

    it('saves a pasted snippet as structured entries, and the storefront gets them with the domains', async () => {
        const answer = (
            await save('marketing', {
                domains: ['WWW.GoogleTagManager.com', '*.google-analytics.com', 'www.googletagmanager.com'],
                add: [
                    { position: 'head', html: GTM },
                    { position: 'head', html: '<meta name="google-site-verification" content="abc123">' },
                ],
            })
        ).data.saveBdCustomScripts;
        expect(answer.errors).toEqual([]);
        const settings = answer.settings;
        expect(settings.domains).toEqual(['www.googletagmanager.com', '*.google-analytics.com']);
        expect(settings.entries.map((entry: Json) => [entry.kind, entry.position])).toEqual([
            ['script', 'head'],
            ['script', 'head'],
            ['noscript', 'head'],
            ['meta', 'head'],
        ]);
        // Structured, never raw HTML: no entry holds a tag.
        expect(JSON.stringify(settings.entries)).not.toMatch(/<script|<noscript|<meta|<iframe|style=/);
        expect(settings.entries[1]).toMatchObject({
            attrs: { async: '', src: 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST' },
            body: '',
        });
        expect(settings.entries[2].items).toEqual([
            {
                tag: 'iframe',
                attrs: {
                    src: 'https://www.googletagmanager.com/ns.html?id=GTM-TEST',
                    height: '0',
                    width: '0',
                },
            },
        ]);
        for (const entry of settings.entries) expect(entry.uid).toMatch(/^[0-9a-f]{12}$/);
        // What the storefront reads to build the page and its Content Security Policy.
        const shopSide = await shop();
        expect(shopSide).toMatchObject({
            active: true,
            checkout: false,
            domains: ['www.googletagmanager.com', '*.google-analytics.com'],
        });
        expect(shopSide.entries).toEqual(settings.entries);
        const entry = await recorded('settings.changed', item => item.entityId === 'bdScripts.settings');
        expect(entry.actorName).toBe('marketing Test');
        expect(entry.after.fields).toEqual(expect.arrayContaining(['domains', 'entries']));
        // The log has the names of what changed, never the script itself.
        expect(JSON.stringify(entry)).not.toContain('dataLayer');
    });

    it('keeps the entries named in `keep` and drops the rest', async () => {
        const before = await stored();
        const keep = before.entries
            .filter((entry: Json) => entry.kind !== 'meta')
            .map((entry: Json) => entry.uid);
        const answer = (await save('owner', { domains: before.domains, keep })).data.saveBdCustomScripts;
        expect(answer.settings.entries.map((entry: Json) => entry.kind)).toEqual([
            'script',
            'script',
            'noscript',
        ]);
        expect(answer.settings.entries.map((entry: Json) => entry.uid)).toEqual(keep);
    });

    it('estimates the cost: scripts, inline size, hosts, and "unknown" for a size it can’t fetch', async () => {
        const cost = (
            await as(
                'marketing',
                '{ bdCustomScriptsCost { scripts inlineBytes hosts uncovered external { url bytes gzipBytes } } }',
            )
        ).data.bdCustomScriptsCost;
        expect(cost.scripts).toBe(2);
        expect(cost.inlineBytes).toBeGreaterThan(50);
        expect(cost.hosts).toEqual(['www.googletagmanager.com']);
        expect(cost.uncovered).toEqual([]);
        expect(cost.external).toHaveLength(1);
        expect(cost.external[0].url).toBe('https://www.googletagmanager.com/gtm.js?id=GTM-TEST');
        // Fetched for real when the network allows, else unknown: never a made-up number.
        const { bytes, gzipBytes } = cost.external[0];
        expect(bytes === null ? gzipBytes === null : bytes > 0 && gzipBytes > 0).toBe(true);
    }, 30_000);

    it('safe mode turns everything off at once, and back on', async () => {
        const before = await stored();
        const keep = before.entries.map((entry: Json) => entry.uid);
        const on = (await save('marketing', { safeMode: true, domains: before.domains, keep })).data
            .saveBdCustomScripts;
        expect(on.settings.safeMode).toBe(true);
        expect(on.settings.entries).toHaveLength(3);
        expect(await shop()).toEqual({ active: false, checkout: false, domains: [], entries: [] });
        await save('marketing', { safeMode: false, domains: before.domains, keep });
        expect((await shop()).active).toBe(true);
    });

    it('only the owner can allow them on the checkout pages', async () => {
        const before = await stored();
        const keep = before.entries.map((entry: Json) => entry.uid);
        for (const role of ['marketing', 'manager'] as const) {
            expect(
                forbidden(await save(role, { allowCheckout: true, domains: before.domains, keep })),
                role,
            ).toBe(true);
        }
        expect((await shop()).checkout).toBe(false);
        const allowed = (await save('owner', { allowCheckout: true, domains: before.domains, keep })).data
            .saveBdCustomScripts;
        expect(allowed.settings.allowCheckout).toBe(true);
        expect((await shop()).checkout).toBe(true);
        // Once the owner has allowed it, marketing can keep editing scripts without losing it.
        const kept = (await save('marketing', { allowCheckout: true, domains: before.domains, keep })).data
            .saveBdCustomScripts;
        expect(kept.errors).toEqual([]);
        // Safe mode still wins.
        await save('owner', { safeMode: true, allowCheckout: true, domains: before.domains, keep });
        expect(await shop()).toMatchObject({ active: false, checkout: false });
        await save('owner', { safeMode: false, allowCheckout: false, domains: before.domains, keep });
    });

    it('is closed to order staff and packers, and the settings key can’t be read around the service', async () => {
        for (const role of ['order-staff', 'packer'] as const) {
            expect(forbidden(await as(role, SCRIPTS)), `${role} read`).toBe(true);
            expect(forbidden(await save(role, {})), `${role} save`).toBe(true);
        }
        const direct = await as('marketing', `{ getSettingsStoreValue(key: "bdScripts.settings") }`);
        expect(direct.data?.getSettingsStoreValue ?? null).toBeNull();
    });

    it('never reaches the merchant admin: its page and its CSP are as before', async () => {
        const response = await fetch(`http://localhost:${PORT}/admin/`);
        const html = await response.text();
        expect(html).not.toContain('custom-script-ran');
        expect(html).not.toContain('googletagmanager');
        expect(html).not.toContain('data-custom-scripts');
        const csp = response.headers.get('content-security-policy') ?? '';
        expect(csp).toContain("script-src 'self';");
        expect(csp).toContain("connect-src 'self';");
        expect(csp).not.toContain('googletagmanager');
        expect(csp).not.toContain('sha256-');
    });
});
