import { csvDocument } from './accounts';
import { CATALOG_LIMITS, VARIATION_TYPES } from './catalog';
import { PRODUCT_STATUSES } from './product-settings';
import { splitCsv } from './reconciliation';
import { banglaToAsciiDigits, cleanText } from './text';

/**
 * Products as a CSV file (roadmap phase 26): one line per variation, the product's own columns
 * repeated on each of its lines. The same columns are written by the export and read by the
 * import, so an exported file imports back unchanged. Prices are whole taka in the file and
 * poisha here. Images and cost are not in the file.
 */

export const PRODUCT_IMPORT_LIMITS = {
    maxBytes: 2 * 1024 * 1024,
    maxRows: 5_000,
    maxColumns: 60,
    maxCell: 12_000,
} as const;

type Kind =
    'text' | 'long' | 'money' | 'moneyOrNone' | 'count' | 'countOrNone' | 'yesNo' | 'status' | 'variation';

interface ColumnTypes {
    text: string;
    long: string;
    money: number;
    moneyOrNone: number | null;
    count: number;
    countOrNone: number | null;
    yesNo: boolean;
    status: string;
    variation: string;
}

const column = <K extends Kind>(kind: K, max: number) => ({ kind, max });

/** Every column of the file, in the order the export writes them. */
export const PRODUCT_CSV_SPEC = {
    sku: column('text', CATALOG_LIMITS.sku),
    slug: column('text', 80),
    name_bn: column('text', CATALOG_LIMITS.name),
    name_en: column('text', CATALOG_LIMITS.name),
    category: column('text', 100),
    status: column('status', 0),
    variation: column('variation', 0),
    variation_name_bn: column('text', CATALOG_LIMITS.option),
    variation_name_en: column('text', CATALOG_LIMITS.option),
    option_bn: column('text', CATALOG_LIMITS.option),
    option_en: column('text', CATALOG_LIMITS.option),
    // Phase 29: a second and third kind (size × colour), written only when a product has one.
    variation_2: column('variation', 0),
    variation_2_name_bn: column('text', CATALOG_LIMITS.option),
    variation_2_name_en: column('text', CATALOG_LIMITS.option),
    option_2_bn: column('text', CATALOG_LIMITS.option),
    option_2_en: column('text', CATALOG_LIMITS.option),
    variation_3: column('variation', 0),
    variation_3_name_bn: column('text', CATALOG_LIMITS.option),
    variation_3_name_en: column('text', CATALOG_LIMITS.option),
    option_3_bn: column('text', CATALOG_LIMITS.option),
    option_3_en: column('text', CATALOG_LIMITS.option),
    price: column('money', CATALOG_LIMITS.maxPrice),
    old_price: column('moneyOrNone', CATALOG_LIMITS.maxPrice),
    stock: column('count', CATALOG_LIMITS.maxStock),
    weight_grams: column('countOrNone', CATALOG_LIMITS.maxGrams),
    continue_selling: column('yesNo', 0),
    stock_alert: column('countOrNone', 10_000),
    short_description_bn: column('long', CATALOG_LIMITS.shortDescription),
    short_description_en: column('long', CATALOG_LIMITS.shortDescription),
    description_bn: column('long', CATALOG_LIMITS.description),
    description_en: column('long', CATALOG_LIMITS.description),
} as const;

export type ProductCsvColumn = keyof typeof PRODUCT_CSV_SPEC;
export const PRODUCT_CSV_COLUMNS = Object.keys(PRODUCT_CSV_SPEC) as ProductCsvColumn[];

/** One line of the file. A column the file doesn't have is absent, and that field is left alone. */
export type ProductCsvRow = {
    [K in ProductCsvColumn]?: ColumnTypes[(typeof PRODUCT_CSV_SPEC)[K]['kind']];
};

export type ProductCsvErrorCode = 'required' | 'invalid' | 'tooLong';

export interface ProductCsvCellError {
    column: ProductCsvColumn;
    code: ProductCsvErrorCode;
}

const YES = ['yes', 'y', 'true', '1', 'হ্যাঁ'];
const NO = ['', 'no', 'n', 'false', '0', 'না'];

/** "1250", "1,250", "১২৫০" or "1250.00" → 1250. Null when it isn't a whole number. */
function wholeNumber(cell: string): number | null {
    const text = banglaToAsciiDigits(cell).replace(/[\s,৳]/g, '');
    return /^\d{1,9}(\.0{1,2})?$/.test(text) ? Number(text) : null;
}

function readCell(kind: Kind, max: number, cell: string): { value: unknown } | ProductCsvErrorCode {
    switch (kind) {
        case 'text':
        case 'long': {
            const value = cleanText(cell, { multiline: kind === 'long' });
            return value.length > max ? 'tooLong' : { value };
        }
        case 'money':
        case 'moneyOrNone': {
            if (cell === '') return kind === 'money' ? 'required' : { value: null };
            const taka = wholeNumber(cell);
            if (taka === null || taka * 100 > max) return 'invalid';
            if (taka === 0) return kind === 'money' ? 'required' : { value: null };
            return { value: taka * 100 };
        }
        case 'count':
        case 'countOrNone': {
            if (cell === '') return { value: kind === 'count' ? 0 : null };
            const value = wholeNumber(cell);
            return value === null || value > max ? 'invalid' : { value };
        }
        case 'yesNo': {
            const word = cell.toLowerCase();
            if (YES.includes(word)) return { value: true };
            return NO.includes(word) ? { value: false } : 'invalid';
        }
        case 'status': {
            const word = cell.toLowerCase();
            return word === '' || (PRODUCT_STATUSES as readonly string[]).includes(word)
                ? { value: word }
                : 'invalid';
        }
        case 'variation': {
            const word = cell.toLowerCase() || 'none';
            return (VARIATION_TYPES as readonly string[]).includes(word) ? { value: word } : 'invalid';
        }
    }
}

/** `Name (BN)` and `name_bn` are the same column. */
const headerKey = (title: string) =>
    title
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');

export type CsvUploadErrorCode =
    'NOT_CSV' | 'EMPTY' | 'TOO_LARGE' | 'BAD_ENCODING' | 'BAD_ROW' | 'TOO_MANY_ROWS' | 'MISSING_COLUMNS';

export type ReadProductCsvResult =
    | {
          ok: true;
          /** The file's columns that we know, in file order. */
          columns: ProductCsvColumn[];
          /** Column titles we don't know: ignored, and said so. */
          ignored: string[];
          rows: Array<{ line: number; row: ProductCsvRow; errors: ProductCsvCellError[] }>;
      }
    | { ok: false; code: CsvUploadErrorCode; line?: number };

const CSV_TYPES = [
    '',
    'text/csv',
    'application/csv',
    'application/vnd.ms-excel',
    'text/plain',
    'application/octet-stream',
];

/**
 * Reads an uploaded product file, strictly: a `.csv` by name and type, UTF-8 (with or without a
 * byte-order mark), within the size and line limits, with a `sku` or `slug` column to match by.
 * Each cell is checked on its own; a bad cell is that line's error, not the file's. The apostrophe
 * our export puts before a cell that would be a spreadsheet formula is taken off again.
 */
export function readProductCsv(
    bytes: Uint8Array,
    file: { fileName: string; mimeType?: string | null },
): ReadProductCsvResult {
    const fail = (code: CsvUploadErrorCode, line?: number): ReadProductCsvResult =>
        line === undefined ? { ok: false, code } : { ok: false, code, line };
    if (!/\.csv$/i.test(file.fileName.trim())) return fail('NOT_CSV');
    if (!CSV_TYPES.includes((file.mimeType ?? '').split(';')[0]!.trim().toLowerCase()))
        return fail('NOT_CSV');
    if (bytes.length === 0) return fail('EMPTY');
    if (bytes.length > PRODUCT_IMPORT_LIMITS.maxBytes) return fail('TOO_LARGE');
    // A spreadsheet (zip) renamed to .csv, or any binary file.
    if (bytes.includes(0) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) return fail('NOT_CSV');
    let text: string;
    try {
        // The decoder drops a leading byte-order mark itself.
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return fail('BAD_ENCODING');
    }
    const all = splitCsv(text);
    if (!all) return fail('BAD_ROW');
    const lines = all
        .map((cells, index) => ({
            cells: cells.map(cell => cell.trim().replace(/^'(?=[=+\-@\t\r])/, '')),
            line: index + 1,
        }))
        .filter(item => item.cells.some(cell => cell !== ''));
    if (lines.length < 2) return fail('EMPTY');
    if (lines.length - 1 > PRODUCT_IMPORT_LIMITS.maxRows) return fail('TOO_MANY_ROWS');
    const bad = lines.find(
        item =>
            item.cells.length > PRODUCT_IMPORT_LIMITS.maxColumns ||
            item.cells.some(cell => cell.length > PRODUCT_IMPORT_LIMITS.maxCell),
    );
    if (bad) return fail('BAD_ROW', bad.line);
    const titles = lines[0]!.cells;
    const keys = titles.map(headerKey);
    const known = (key: string): key is ProductCsvColumn => key in PRODUCT_CSV_SPEC;
    const columns = keys.filter(known);
    if (!(columns.includes('sku') || columns.includes('slug')) || new Set(columns).size !== columns.length)
        return fail('MISSING_COLUMNS');
    const rows = lines.slice(1).map(item => {
        const row: Record<string, unknown> = {};
        const errors: ProductCsvCellError[] = [];
        keys.forEach((key, index) => {
            if (!known(key)) return;
            const spec = PRODUCT_CSV_SPEC[key];
            const read = readCell(spec.kind, spec.max, item.cells[index] ?? '');
            if (typeof read === 'string') errors.push({ column: key, code: read });
            else row[key] = read.value;
        });
        return { line: item.line, row: row as ProductCsvRow, errors };
    });
    return { ok: true, columns, ignored: titles.filter((_, index) => !known(keys[index]!)), rows };
}

function writeCell(kind: Kind, value: unknown): string {
    if (value == null) return '';
    if (kind === 'money' || kind === 'moneyOrNone') return String((value as number) / 100);
    if (kind === 'yesNo') return value ? 'yes' : 'no';
    return String(value);
}

/** The columns of a second or third kind (phase 29), in file order. */
export const KIND_CSV_COLUMNS = {
    2: ['variation_2', 'variation_2_name_bn', 'variation_2_name_en', 'option_2_bn', 'option_2_en'],
    3: ['variation_3', 'variation_3_name_bn', 'variation_3_name_en', 'option_3_bn', 'option_3_en'],
} as const satisfies Record<number, ProductCsvColumn[]>;

/**
 * The export: every column, UTF-8 with a byte-order mark, cells a spreadsheet would run as a
 * formula prefixed with an apostrophe, and Bangla text with commas, quotes or line breaks quoted.
 * A second or third kind's columns are left out when no product has one, so a store with one kind
 * per product gets the same file as before.
 */
export function writeProductCsv(rows: ProductCsvRow[]): string {
    const used = (kind: 2 | 3) =>
        rows.some(row => row[KIND_CSV_COLUMNS[kind][0]] && row[KIND_CSV_COLUMNS[kind][0]] !== 'none');
    const skipped = new Set<string>([
        ...(used(2) ? [] : KIND_CSV_COLUMNS[2]),
        ...(used(3) ? [] : KIND_CSV_COLUMNS[3]),
    ]);
    const columns = PRODUCT_CSV_COLUMNS.filter(name => !skipped.has(name));
    return csvDocument(
        columns,
        rows.map(row => columns.map(name => writeCell(PRODUCT_CSV_SPEC[name].kind, row[name]))),
    );
}
