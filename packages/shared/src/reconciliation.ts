import { z } from 'zod';
import { toSettingsFieldErrors, type SettingsFieldError } from './store-settings';
import { banglaToAsciiDigits } from './text';

/**
 * COD reconciliation (roadmap phase 25): reading a courier's payout statement (a CSV file from the
 * courier's panel), matching its rows to our bookings, and working out for each order whether the
 * courier paid everything it collected. Pure functions, shared by the server and its tests.
 * Money is integer poisha.
 */

export const STATEMENT_FORMATS = ['steadfast', 'pathao', 'redx', 'generic'] as const;
export type StatementFormat = (typeof STATEMENT_FORMATS)[number];

export function isStatementFormat(value: unknown): value is StatementFormat {
    return (STATEMENT_FORMATS as readonly unknown[]).includes(value);
}

export const STATEMENT_FIELDS = [
    'consignmentId',
    'invoice',
    'collected',
    'deliveryFee',
    'codFee',
    'returnFee',
    'paidOut',
    'payoutDate',
    'payoutRef',
] as const;
export type StatementField = (typeof STATEMENT_FIELDS)[number];

export type StatementColumns = Record<StatementField, string[]>;

/**
 * The column titles we look for, per courier. None of the three couriers publishes its payout file
 * layout, so these are the titles their panels are known to use, kept as a store setting: when a
 * courier renames a column the merchant adds the new title, no release needed. `generic` is our own
 * documented layout for any courier.
 */
export const DEFAULT_STATEMENT_COLUMNS: Record<StatementFormat, StatementColumns> = {
    steadfast: {
        consignmentId: ['Consignment ID', 'Consignment', 'CID'],
        invoice: ['Invoice', 'Invoice ID'],
        collected: ['COD Amount', 'Collected Amount', 'COD'],
        deliveryFee: ['Delivery Charge', 'Shipping Charge'],
        codFee: ['COD Charge'],
        returnFee: ['Return Charge'],
        paidOut: ['Payable', 'Paid Amount', 'Payment'],
        payoutDate: ['Date', 'Payment Date'],
        payoutRef: ['Payment ID'],
    },
    pathao: {
        consignmentId: ['Consignment ID', 'Consignment'],
        invoice: ['Merchant Order ID', 'Order ID'],
        collected: ['Collected Amount', 'Collected'],
        deliveryFee: ['Delivery Fee', 'Delivery Charge'],
        codFee: ['COD Fee', 'COD Charge'],
        returnFee: ['Return Fee', 'Return Charge'],
        paidOut: ['Paid Out', 'Payout', 'Payable Amount'],
        payoutDate: ['Invoice Date', 'Payment Date', 'Date'],
        payoutRef: ['Invoice ID', 'Payment Invoice'],
    },
    redx: {
        consignmentId: ['Tracking ID', 'Tracking Number', 'Parcel ID'],
        invoice: ['Invoice Number', 'Merchant Invoice ID', 'Invoice'],
        collected: ['Cash Collection', 'Collected Amount', 'Collected'],
        deliveryFee: ['Delivery Charge'],
        codFee: ['COD Charge'],
        returnFee: ['Return Charge'],
        paidOut: ['Payable Amount', 'Paid Amount'],
        payoutDate: ['Payment Date', 'Date'],
        payoutRef: ['Payment ID', 'Payment Invoice ID'],
    },
    generic: {
        consignmentId: ['consignment_id'],
        invoice: ['invoice'],
        collected: ['cod_collected'],
        deliveryFee: ['delivery_charge'],
        codFee: ['cod_charge'],
        returnFee: ['return_charge'],
        paidOut: ['paid_out'],
        payoutDate: ['payout_date'],
        payoutRef: ['payout_ref'],
    },
};

export const STATEMENT_LIMITS = {
    maxBytes: 2 * 1024 * 1024,
    maxRows: 5000,
    maxCell: 200,
    maxColumns: 60,
} as const;

/** One taka: couriers round their charges, so a difference this small is not a discrepancy. */
export const RECONCILE_TOLERANCE = 100;

export const STATEMENT_ERROR_CODES = [
    'NOT_CSV',
    'TOO_LARGE',
    'EMPTY',
    'BAD_ENCODING',
    'TOO_MANY_ROWS',
    'MISSING_COLUMNS',
    'FORMULA',
    'BAD_NUMBER',
    'BAD_ROW',
] as const;
export type StatementErrorCode = (typeof STATEMENT_ERROR_CODES)[number];

export interface StatementRow {
    /** The line in the file, counting the title row as 1. */
    line: number;
    consignmentId: string;
    invoice: string;
    collected: number;
    deliveryFee: number;
    codFee: number;
    returnFee: number;
    paidOut: number;
    /** Dhaka day `YYYY-MM-DD` when the file's date could be read, else the text as written. */
    payoutDate: string;
    payoutRef: string;
    /** The same payout line gives the same key, in any file. */
    key: string;
}

export type ParseStatementResult =
    | { ok: true; rows: StatementRow[] }
    | { ok: false; code: StatementErrorCode; line?: number; detail?: string };

const CSV_TYPES = [
    '',
    'text/csv',
    'application/csv',
    'application/vnd.ms-excel',
    'text/plain',
    'application/octet-stream',
];

const fail = (code: StatementErrorCode, line?: number, detail?: string): ParseStatementResult => ({
    ok: false,
    code,
    ...(line == null ? {} : { line }),
    ...(detail == null ? {} : { detail }),
});

const headerKey = (title: string) => title.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A plain number may start with + or -; anything else that starts like a spreadsheet formula is refused. */
function looksLikeFormula(cell: string): boolean {
    if (cell === '-' || !/^[=+\-@\t\r]/.test(cell)) return false;
    return !/^[+-]?[\d.,\s]+$/.test(cell);
}

/** Splits CSV text into rows of cells (RFC 4180: quotes, doubled quotes, line breaks inside quotes). */
export function splitCsv(text: string): string[][] | null {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    for (let index = 0; index < text.length; index++) {
        const char = text[index]!;
        if (quoted) {
            if (char === '"') {
                if (text[index + 1] === '"') {
                    cell += '"';
                    index++;
                } else quoted = false;
            } else cell += char;
            continue;
        }
        if (char === '"' && cell === '') quoted = true;
        else if (char === ',') {
            row.push(cell);
            cell = '';
        } else if (char === '\n' || char === '\r') {
            if (char === '\r' && text[index + 1] === '\n') index++;
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
        } else cell += char;
    }
    if (quoted) return null;
    if (cell !== '' || row.length) {
        row.push(cell);
        rows.push(row);
    }
    return rows;
}

/**
 * "1,250", "1250.00", "৳ 1,250", "১২৫০" → poisha. Null when it isn't an amount with at most two
 * decimals. An empty cell is 0.
 */
export function parseStatementAmount(cell: string): number | null {
    const text = banglaToAsciiDigits(cell)
        .replace(/৳|tk\.?|bdt/gi, '')
        .replace(/[\s,]/g, '');
    if (text === '' || text === '-') return 0;
    if (!/^[+-]?\d{1,9}(\.\d{1,2})?$/.test(text)) return null;
    return Math.round(Number(text) * 100);
}

/** `2026-11-03`, `03/11/2026`, `03-11-2026` or an ISO time → `2026-11-03`; anything else as written. */
export function parseStatementDate(cell: string): string {
    const text = banglaToAsciiDigits(cell).trim();
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(text);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const local = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
    if (local) return `${local[3]}-${local[2]!.padStart(2, '0')}-${local[1]!.padStart(2, '0')}`;
    return text.slice(0, 40);
}

/**
 * Reads a payout statement, strictly. The whole file is refused (with the line) when anything is
 * off: not a CSV, too big, not UTF-8, a missing column, a spreadsheet formula, a bad amount.
 * Nothing is guessed.
 */
export function parseStatementCsv(
    bytes: Uint8Array,
    options: { fileName: string; mimeType?: string | null; columns: StatementColumns },
): ParseStatementResult {
    if (!/\.csv$/i.test(options.fileName.trim())) return fail('NOT_CSV');
    if (!CSV_TYPES.includes((options.mimeType ?? '').split(';')[0]!.trim().toLowerCase()))
        return fail('NOT_CSV');
    if (bytes.length === 0) return fail('EMPTY');
    if (bytes.length > STATEMENT_LIMITS.maxBytes) return fail('TOO_LARGE');
    // A spreadsheet (zip) renamed to .csv, or any binary file.
    if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || bytes.includes(0)) return fail('NOT_CSV');
    // The decoder drops a leading byte-order mark itself.
    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return fail('BAD_ENCODING');
    }
    const all = splitCsv(text);
    if (!all) return fail('BAD_ROW');
    const numbered = all
        .map((cells, index) => ({ cells: cells.map(cell => cell.trim()), line: index + 1 }))
        .filter(row => row.cells.some(cell => cell !== ''));
    if (numbered.length < 2) return fail('EMPTY');
    if (numbered.length - 1 > STATEMENT_LIMITS.maxRows) return fail('TOO_MANY_ROWS');
    for (const row of numbered) {
        if (row.cells.length > STATEMENT_LIMITS.maxColumns) return fail('BAD_ROW', row.line);
        for (const cell of row.cells) {
            if (cell.length > STATEMENT_LIMITS.maxCell) return fail('BAD_ROW', row.line);
            if (looksLikeFormula(cell)) return fail('FORMULA', row.line);
        }
    }
    const header = numbered[0]!.cells.map(headerKey);
    const at = {} as Record<StatementField, number>;
    for (const field of STATEMENT_FIELDS) {
        const titles = options.columns[field].map(headerKey).filter(Boolean);
        at[field] = header.findIndex(title => title !== '' && titles.includes(title));
    }
    const missing: string[] = [];
    if (at.consignmentId < 0) missing.push('consignmentId');
    if (at.collected < 0 && at.paidOut < 0) missing.push('collected');
    if (missing.length) return fail('MISSING_COLUMNS', 1, missing.join(','));

    const rows: StatementRow[] = [];
    for (const { cells, line } of numbered.slice(1)) {
        const get = (field: StatementField) => (at[field] < 0 ? '' : (cells[at[field]] ?? ''));
        // The totals line some panels add at the bottom.
        if (cells.some(cell => /^(grand\s+)?total\b/i.test(cell))) continue;
        const consignmentId = get('consignmentId');
        if (!consignmentId) return fail('BAD_ROW', line);
        if (!/^[A-Za-z0-9._\-/#]{1,60}$/.test(consignmentId)) return fail('BAD_ROW', line);
        const amount = (field: StatementField) => parseStatementAmount(get(field));
        const fees = {
            deliveryFee: amount('deliveryFee'),
            codFee: amount('codFee'),
            returnFee: amount('returnFee'),
        };
        let collected = at.collected < 0 ? null : amount('collected');
        let paidOut = at.paidOut < 0 ? null : amount('paidOut');
        if (fees.deliveryFee == null || fees.codFee == null || fees.returnFee == null)
            return fail('BAD_NUMBER', line);
        if ((at.collected >= 0 && collected == null) || (at.paidOut >= 0 && paidOut == null)) {
            return fail('BAD_NUMBER', line);
        }
        if (fees.deliveryFee < 0 || fees.codFee < 0 || fees.returnFee < 0) return fail('BAD_NUMBER', line);
        const charges = fees.deliveryFee + fees.codFee + fees.returnFee;
        // With one of the two columns missing, the other follows from the charges.
        collected ??= paidOut! + charges;
        paidOut ??= collected - charges;
        // What the customer handed over is an order total: whole taka, never negative.
        if (collected < 0 || collected % 100 !== 0) return fail('BAD_NUMBER', line);
        const payoutDate = parseStatementDate(get('payoutDate'));
        const payoutRef = get('payoutRef').slice(0, 60);
        rows.push({
            line,
            consignmentId,
            invoice: get('invoice').slice(0, 40),
            collected,
            ...(fees as { deliveryFee: number; codFee: number; returnFee: number }),
            paidOut,
            payoutDate,
            payoutRef,
            key: [
                consignmentId.toLowerCase(),
                payoutRef.toLowerCase(),
                payoutDate,
                collected,
                charges,
                paidOut,
            ].join('|'),
        });
    }
    if (!rows.length) return fail('EMPTY');
    return { ok: true, rows };
}

export type RowMatch = 'matched' | 'unknown' | 'duplicate';

export interface MatchedRow<T> {
    row: StatementRow;
    match: RowMatch;
    booking: T | null;
}

/**
 * Finds each row's booking by consignment ID (then by our invoice number). A row whose key was
 * already imported, or that appears twice in this file, is a duplicate and is never counted again.
 */
export function matchStatementRows<T>(
    rows: StatementRow[],
    bookings: { byConsignment: ReadonlyMap<string, T>; byInvoice: ReadonlyMap<string, T> },
    importedKeys: ReadonlySet<string>,
): Array<MatchedRow<T>> {
    const seen = new Set<string>();
    return rows.map(row => {
        const booking =
            bookings.byConsignment.get(row.consignmentId.toLowerCase()) ??
            (row.invoice ? bookings.byInvoice.get(row.invoice.toLowerCase()) : undefined) ??
            null;
        if (importedKeys.has(row.key) || seen.has(row.key)) return { row, match: 'duplicate', booking };
        seen.add(row.key);
        return { row, match: booking ? 'matched' : 'unknown', booking };
    });
}

export type ReconcileStatus = 'unpaid' | 'matched' | 'short' | 'over';

export interface PayoutAmounts {
    collected: number;
    deliveryFee: number;
    codFee: number;
    returnFee: number;
    paidOut: number;
}

export interface ReconcileResult extends PayoutAmounts {
    expected: number;
    charges: number;
    /** Paid out plus charges, minus what we expected the courier to collect. Negative: money is missing. */
    difference: number;
    /** What the order really brought in: collected minus the courier's charges. */
    netRevenue: number;
    status: ReconcileStatus;
}

/**
 * One order against every payout line for it (partial payouts and several payouts add up).
 * The courier owes what it collected minus its charges, so "paid out + charges" is compared with
 * the COD we expected; a taka either way is rounding.
 */
export function reconcileOrder(expected: number, rows: PayoutAmounts[]): ReconcileResult {
    const sum = (field: keyof PayoutAmounts) => rows.reduce((total, row) => total + row[field], 0);
    const totals: PayoutAmounts = {
        collected: sum('collected'),
        deliveryFee: sum('deliveryFee'),
        codFee: sum('codFee'),
        returnFee: sum('returnFee'),
        paidOut: sum('paidOut'),
    };
    const charges = totals.deliveryFee + totals.codFee + totals.returnFee;
    const difference = totals.paidOut + charges - expected;
    const status: ReconcileStatus = !rows.length
        ? 'unpaid'
        : Math.abs(difference) <= RECONCILE_TOLERANCE
          ? 'matched'
          : difference < 0
            ? 'short'
            : 'over';
    return { ...totals, expected, charges, difference, netRevenue: totals.collected - charges, status };
}

/** What staff decided about an order's payout, on top of what the numbers say. */
export const RECONCILE_DECISIONS = ['', 'disputed', 'resolved', 'writtenOff'] as const;
export type ReconcileDecision = (typeof RECONCILE_DECISIONS)[number];

export const DISCREPANCY_KINDS = ['missing', 'short', 'over', 'unknown', 'duplicate', 'disputed'] as const;
export type DiscrepancyKind = (typeof DISCREPANCY_KINDS)[number];

export function isDiscrepancyKind(value: unknown): value is DiscrepancyKind {
    return (DISCREPANCY_KINDS as readonly unknown[]).includes(value);
}

/** Is this order in the discrepancies queue, and as what? Resolved and written-off ones have left it. */
export function discrepancyOf(status: ReconcileStatus, decision: ReconcileDecision): DiscrepancyKind | null {
    if (decision === 'resolved' || decision === 'writtenOff') return null;
    if (decision === 'disputed') return 'disputed';
    if (status === 'short' || status === 'over') return status;
    return null;
}

const titles = z
    .array(z.string().trim().min(1).max(60))
    .max(8)
    .transform(list => [...new Set(list)]);

const columnsSchema = z.object({
    consignmentId: titles,
    invoice: titles,
    collected: titles,
    deliveryFee: titles,
    codFee: titles,
    returnFee: titles,
    paidOut: titles,
    payoutDate: titles,
    payoutRef: titles,
});

export const reconciliationSettingsSchema = z.object({
    /** A delivered COD parcel with no payout after this many days is listed as missing. */
    missingAfterDays: z.number().int('invalid').min(1, 'invalid').max(90, 'invalid'),
    columns: z.object({
        steadfast: columnsSchema,
        pathao: columnsSchema,
        redx: columnsSchema,
        generic: columnsSchema,
    }),
});

export type ReconciliationSettings = z.output<typeof reconciliationSettingsSchema>;

export function defaultReconciliationSettings(): ReconciliationSettings {
    const copy = (format: StatementFormat) =>
        Object.fromEntries(
            STATEMENT_FIELDS.map(field => [field, [...DEFAULT_STATEMENT_COLUMNS[format][field]]]),
        ) as StatementColumns;
    return {
        missingAfterDays: 7,
        columns: {
            steadfast: copy('steadfast'),
            pathao: copy('pathao'),
            redx: copy('redx'),
            generic: copy('generic'),
        },
    };
}

export type ParseReconciliationSettingsResult =
    { ok: true; settings: ReconciliationSettings } | { ok: false; errors: SettingsFieldError[] };

export function parseReconciliationSettings(input: unknown): ParseReconciliationSettingsResult {
    const result = reconciliationSettingsSchema.safeParse(input);
    return result.success
        ? { ok: true, settings: result.data }
        : { ok: false, errors: toSettingsFieldErrors(result.error.issues) };
}
