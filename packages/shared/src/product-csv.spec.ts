import { describe, expect, it } from 'vitest';
import {
    KIND_CSV_COLUMNS,
    PRODUCT_CSV_COLUMNS,
    PRODUCT_IMPORT_LIMITS,
    readProductCsv,
    writeProductCsv,
} from './product-csv';
import { splitCsv } from './reconciliation';

const bytes = (text: string) => new TextEncoder().encode(text);
const file = { fileName: 'products.csv', mimeType: 'text/csv' };
const read = (text: string, as = file) => readProductCsv(bytes(text), as);

/** Without a second or third kind, the file has the columns it had before phase 29. */
const ONE_KIND = PRODUCT_CSV_COLUMNS.filter(
    name => !([...KIND_CSV_COLUMNS[2], ...KIND_CSV_COLUMNS[3]] as string[]).includes(name),
);

const row = {
    sku: '-P1',
    slug: 'cotton-panjabi',
    name_bn: 'সুতি পাঞ্জাবি, "নীল"',
    name_en: 'Cotton Panjabi',
    category: 'Panjabi',
    status: 'published',
    variation: 'size',
    variation_name_bn: '',
    variation_name_en: '',
    option_bn: 'এল',
    option_en: 'L',
    price: 125000,
    old_price: 150000,
    stock: 12,
    weight_grams: null,
    continue_selling: true,
    stock_alert: 3,
    short_description_bn: 'নরম সুতি',
    short_description_en: '=SUM(A1)',
    description_bn: 'প্রথম লাইন\nদ্বিতীয় লাইন, কমা সহ',
    description_en: '@home',
};

describe('product CSV: writing', () => {
    const csv = writeProductCsv([row, { sku: 'P2', price: 50000, continue_selling: false }]);

    it('starts with a byte-order mark and the column titles', () => {
        expect(csv.startsWith('\uFEFF')).toBe(true);
        expect(csv.slice(1).split('\n')[0]).toBe(ONE_KIND.join(','));
    });

    it('quotes Bangla text with commas, quotes and line breaks', () => {
        expect(csv).toContain('"সুতি পাঞ্জাবি, ""নীল"""');
        expect(csv).toContain('"প্রথম লাইন\nদ্বিতীয় লাইন, কমা সহ"');
        const cells = splitCsv(csv.slice(1))!;
        expect(cells).toHaveLength(3);
        expect(cells[1]).toHaveLength(ONE_KIND.length);
    });

    it('prefixes cells a spreadsheet would run as a formula', () => {
        expect(csv).toContain(`"'-P1"`);
        expect(csv).toContain(`"'=SUM(A1)"`);
        expect(csv).toContain(`"'@home"`);
    });

    it('writes whole taka, yes or no, and empty for nothing', () => {
        const cells = splitCsv(csv.slice(1))!;
        const at = (name: string) => ONE_KIND.indexOf(name as never);
        expect(cells[1]![at('price')]).toBe('1250');
        expect(cells[1]![at('old_price')]).toBe('1500');
        expect(cells[1]![at('weight_grams')]).toBe('');
        expect(cells[1]![at('continue_selling')]).toBe('yes');
        expect(cells[2]![at('continue_selling')]).toBe('no');
        expect(cells[2]![at('name_bn')]).toBe('');
    });

    it('reads its own file back unchanged', () => {
        const result = read(csv);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.columns).toEqual(ONE_KIND);
        expect(result.ignored).toEqual([]);
        expect(result.rows[0]).toEqual({ line: 2, row, errors: [] });
        expect(result.rows[1]!.row.sku).toBe('P2');
    });

    it("adds the second kind's columns only when a product has one, and reads them back", () => {
        const two = {
            ...row,
            variation_2: 'colour',
            variation_2_name_bn: 'রং',
            variation_2_name_en: 'Colour',
            option_2_bn: 'গাঢ় সবুজ (জলপাই)',
            option_2_en: 'Olive',
        };
        const text = writeProductCsv([two]);
        const header = text.slice(1).split('\n')[0]!.split(',');
        expect(header).toEqual(expect.arrayContaining([...KIND_CSV_COLUMNS[2]]));
        expect(header).not.toContain('variation_3');
        const result = read(text);
        expect(result.ok && result.rows[0]!.row).toEqual(two);
        const three = { ...two, variation_3: 'custom', variation_3_name_en: 'Fabric', option_3_en: 'Cotton' };
        expect(writeProductCsv([three]).slice(1).split('\n')[0]).toContain('variation_3');
    });
});

describe('product CSV: reading', () => {
    it('reads with or without a byte-order mark, any title spelling, and ignores unknown columns', () => {
        const result = read('SKU,Price,Name (BN),Colour\r\nP1,"১,২৫০",জামা,red\r\n\r\nP2,99.00,,\r\n');
        expect(result).toEqual({
            ok: true,
            columns: ['sku', 'price', 'name_bn'],
            ignored: ['Colour'],
            rows: [
                { line: 2, row: { sku: 'P1', price: 125000, name_bn: 'জামা' }, errors: [] },
                { line: 4, row: { sku: 'P2', price: 9900, name_bn: '' }, errors: [] },
            ],
        });
        expect(read('\uFEFFslug,stock\na,5').ok).toBe(true);
        // A short line: the missing cells are empty.
        const short = read('sku,price,name_en\nP1,5');
        expect(short.ok && short.rows[0]!.row).toEqual({ sku: 'P1', price: 500, name_en: '' });
    });

    it('reports each bad cell with its column', () => {
        const header =
            'sku,name_en,price,old_price,stock,weight_grams,continue_selling,status,variation,stock_alert';
        const result = read(
            [
                header,
                `P1,${'x'.repeat(151)},,abc,-1,1.5,maybe,live,shape,99999`,
                'P2,Shirt,0,0,,,হ্যাঁ,,,',
                'P3,Shirt,12.50,2000000000,2000000,,NO,DRAFT,Size,',
            ].join('\n'),
        );
        if (!result.ok) throw new Error('expected rows');
        expect(result.rows[0]!.errors).toEqual([
            { column: 'name_en', code: 'tooLong' },
            { column: 'price', code: 'required' },
            { column: 'old_price', code: 'invalid' },
            { column: 'stock', code: 'invalid' },
            { column: 'weight_grams', code: 'invalid' },
            { column: 'continue_selling', code: 'invalid' },
            { column: 'status', code: 'invalid' },
            { column: 'variation', code: 'invalid' },
            { column: 'stock_alert', code: 'invalid' },
        ]);
        expect(result.rows[1]).toEqual({
            line: 3,
            row: {
                sku: 'P2',
                name_en: 'Shirt',
                old_price: null,
                stock: 0,
                weight_grams: null,
                continue_selling: true,
                status: '',
                variation: 'none',
                stock_alert: null,
            },
            errors: [{ column: 'price', code: 'required' }],
        });
        expect(result.rows[2]!.errors).toEqual([
            { column: 'price', code: 'invalid' },
            { column: 'old_price', code: 'invalid' },
            { column: 'stock', code: 'invalid' },
        ]);
        expect(result.rows[2]!.row).toMatchObject({
            continue_selling: false,
            status: 'draft',
            variation: 'size',
        });
    });

    it('refuses what is not a CSV file', () => {
        expect(read('sku\nP1', { fileName: 'products.xlsx', mimeType: 'text/csv' })).toEqual({
            ok: false,
            code: 'NOT_CSV',
        });
        expect(read('sku\nP1', { fileName: 'products.csv', mimeType: 'image/png' })).toEqual({
            ok: false,
            code: 'NOT_CSV',
        });
        expect(readProductCsv(new Uint8Array([0x50, 0x4b, 3, 4]), file)).toEqual({
            ok: false,
            code: 'NOT_CSV',
        });
        expect(readProductCsv(new Uint8Array([65, 0, 66]), file)).toEqual({ ok: false, code: 'NOT_CSV' });
        // No type at all is fine: some browsers send none.
        expect(read('sku,price\nP1,5', { fileName: 'a.CSV' } as never).ok).toBe(true);
    });

    it('refuses empty, oversized, wrongly encoded and broken files', () => {
        expect(readProductCsv(new Uint8Array(), file)).toEqual({ ok: false, code: 'EMPTY' });
        expect(read('sku,price\n\n')).toEqual({ ok: false, code: 'EMPTY' });
        expect(readProductCsv(new Uint8Array(PRODUCT_IMPORT_LIMITS.maxBytes + 1).fill(65), file)).toEqual({
            ok: false,
            code: 'TOO_LARGE',
        });
        // Bangla saved as something other than UTF-8.
        expect(readProductCsv(new Uint8Array([0x73, 0x6b, 0x75, 0x0a, 0xff, 0xfe]), file)).toEqual({
            ok: false,
            code: 'BAD_ENCODING',
        });
        expect(read('sku,price\n"P1,5')).toEqual({ ok: false, code: 'BAD_ROW' });
        expect(read(`sku\n${'P1\n'.repeat(PRODUCT_IMPORT_LIMITS.maxRows + 1)}`)).toEqual({
            ok: false,
            code: 'TOO_MANY_ROWS',
        });
        expect(read(`sku,name_en\nP1,${'x'.repeat(PRODUCT_IMPORT_LIMITS.maxCell + 1)}`)).toEqual({
            ok: false,
            code: 'BAD_ROW',
            line: 2,
        });
        expect(read(`sku\nP1${','.repeat(PRODUCT_IMPORT_LIMITS.maxColumns)}x`)).toEqual({
            ok: false,
            code: 'BAD_ROW',
            line: 2,
        });
    });

    it('needs a sku or slug column, each column once', () => {
        expect(read('name_en,price\nShirt,5')).toEqual({ ok: false, code: 'MISSING_COLUMNS' });
        expect(read('sku,price,Price\nP1,5,6')).toEqual({ ok: false, code: 'MISSING_COLUMNS' });
    });
});
