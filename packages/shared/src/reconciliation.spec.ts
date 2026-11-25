import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { takaToMinor } from './money';
import {
    DEFAULT_STATEMENT_COLUMNS,
    defaultReconciliationSettings,
    discrepancyOf,
    isDiscrepancyKind,
    isStatementFormat,
    matchStatementRows,
    parseReconciliationSettings,
    parseStatementAmount,
    parseStatementCsv,
    parseStatementDate,
    reconcileOrder,
    splitCsv,
    STATEMENT_LIMITS,
    type StatementFormat,
    type StatementRow,
} from './reconciliation';

const tk = takaToMinor;

/**
 * The sample files in `fixtures/payouts` are MADE UP: no courier publishes its payout file layout,
 * so they follow the column titles in `DEFAULT_STATEMENT_COLUMNS`. They are not real statements.
 */
const sample = (name: string) => readFileSync(path.join(__dirname, '../fixtures/payouts', name));

function read(name: string, format: StatementFormat): StatementRow[] {
    const result = parseStatementCsv(sample(name), {
        fileName: name,
        mimeType: 'text/csv',
        columns: DEFAULT_STATEMENT_COLUMNS[format],
    });
    if (!result.ok) throw new Error(`${name}: ${result.code} at line ${result.line}`);
    return result.rows;
}

const csv = (text: string) => new TextEncoder().encode(text);
const generic = (text: string, fileName = 'payout.csv', mimeType: string | null = 'text/csv') =>
    parseStatementCsv(csv(text), { fileName, mimeType, columns: DEFAULT_STATEMENT_COLUMNS.generic });

interface Booking {
    order: string;
    expected: number;
}

function bookings(list: Array<[consignment: string, invoice: string, expected: number]>) {
    const byConsignment = new Map<string, Booking>();
    const byInvoice = new Map<string, Booking>();
    for (const [consignment, invoice, expected] of list) {
        const booking = { order: invoice, expected: tk(expected) };
        byConsignment.set(consignment.toLowerCase(), booking);
        byInvoice.set(invoice.toLowerCase(), booking);
    }
    return { byConsignment, byInvoice };
}

/** Adds up each order's counted rows, as the server does. */
function totals(matched: ReturnType<typeof matchStatementRows<Booking>>) {
    const byOrder = new Map<string, { booking: Booking; rows: StatementRow[] }>();
    for (const item of matched) {
        if (item.match !== 'matched' || !item.booking) continue;
        const entry = byOrder.get(item.booking.order) ?? { booking: item.booking, rows: [] };
        entry.rows.push(item.row);
        byOrder.set(item.booking.order, entry);
    }
    return new Map(
        [...byOrder].map(([order, entry]) => [order, reconcileOrder(entry.booking.expected, entry.rows)]),
    );
}

describe('a Steadfast statement', () => {
    const known = bookings([
        ['SF1001', '1001', 1250],
        ['SF1002', '1002', 800],
        ['SF1003', '1003', 990],
        ['SF1004', '1004', 1500],
        ['SF1005', '1005', 0],
    ]);

    it('reads every payout line and skips the totals line', () => {
        const rows = read('steadfast.csv', 'steadfast');
        expect(rows).toHaveLength(7);
        expect(rows[0]).toMatchObject({
            line: 2,
            consignmentId: 'SF1001',
            invoice: '1001',
            collected: tk(1250),
            deliveryFee: tk(60),
            codFee: tk(12),
            returnFee: 0,
            paidOut: tk(1178),
            payoutDate: '2026-11-03',
            payoutRef: 'PAY-501',
        });
        // A returned parcel: nothing collected, the charges taken off the payout.
        expect(rows[6]).toMatchObject({
            consignmentId: 'SF1005',
            collected: 0,
            returnFee: tk(30),
            paidOut: tk(-90),
        });
    });

    it('matches, and finds the partial payout, the short payment, the unknown parcel and the duplicate', () => {
        const matched = matchStatementRows(read('steadfast.csv', 'steadfast'), known, new Set());
        expect(matched.map(item => item.match)).toEqual([
            'matched',
            'matched',
            'matched',
            'matched',
            'unknown',
            'duplicate',
            'matched',
        ]);
        const orders = totals(matched);
        expect(orders.get('1001')).toMatchObject({ status: 'matched', difference: 0, netRevenue: tk(1178) });
        // Half of it so far: short until the second payout arrives.
        expect(orders.get('1002')).toMatchObject({ status: 'short', difference: tk(-332) });
        // 920 + 69.90 against 990: ten poisha of rounding is not a discrepancy.
        expect(orders.get('1003')).toMatchObject({ status: 'matched', difference: -10 });
        expect(orders.get('1004')).toMatchObject({ status: 'short', difference: tk(-200) });
        expect(orders.get('1005')).toMatchObject({ status: 'matched', difference: 0, netRevenue: tk(-90) });
    });

    it('adds a second payout for the same order', () => {
        const first = matchStatementRows(read('steadfast.csv', 'steadfast'), known, new Set());
        const imported = new Set(first.filter(item => item.match !== 'duplicate').map(item => item.row.key));
        const second = matchStatementRows(read('steadfast-second.csv', 'steadfast'), known, imported);
        expect(second.map(item => item.match)).toEqual(['matched']);
        const rows = [...first, ...second].filter(
            item => item.match === 'matched' && item.booking?.order === '1002',
        );
        expect(
            reconcileOrder(
                tk(800),
                rows.map(item => item.row),
            ),
        ).toMatchObject({
            status: 'matched',
            paidOut: tk(732),
            charges: tk(68),
            difference: 0,
        });
    });

    it('counts nothing when the same file is read again', () => {
        const rows = read('steadfast.csv', 'steadfast');
        const first = matchStatementRows(rows, known, new Set());
        const imported = new Set(first.map(item => item.row.key));
        const again = matchStatementRows(rows, known, imported);
        expect(again.every(item => item.match === 'duplicate')).toBe(true);
    });
});

describe('a Pathao statement', () => {
    it('reads a file with a BOM, Windows line ends, quoted thousands and day-first dates', () => {
        const rows = read('pathao.csv', 'pathao');
        expect(rows).toHaveLength(3);
        expect(rows[0]).toMatchObject({
            consignmentId: 'DA031126AAA1',
            invoice: '2001',
            collected: tk(1250),
            codFee: 1250,
            paidOut: 116750,
            payoutDate: '2026-11-03',
            payoutRef: 'INV-7001',
        });
    });

    it('finds an overpayment and a returned parcel', () => {
        const known = bookings([
            ['DA031126AAA1', '2001', 1250],
            ['DA031126AAA2', '2002', 600],
            ['DA031126AAA3', '2003', 0],
        ]);
        const orders = totals(matchStatementRows(read('pathao.csv', 'pathao'), known, new Set()));
        expect(orders.get('2001')).toMatchObject({ status: 'matched', difference: 0 });
        expect(orders.get('2002')).toMatchObject({ status: 'over', difference: tk(200) });
        expect(orders.get('2003')).toMatchObject({ status: 'matched', returnFee: tk(35) });
    });
});

describe('a RedX statement', () => {
    it('matches by tracking ID, then by our invoice number', () => {
        const rows = read('redx.csv', 'redx');
        const known = bookings([
            ['24A311TU4BBB1', '3001', 2000],
            // Booked under another tracking ID here: found by the invoice number.
            ['OTHER', '3002', 450],
        ]);
        const matched = matchStatementRows(rows, known, new Set());
        expect(matched.map(item => item.match)).toEqual(['matched', 'matched', 'unknown']);
        const orders = totals(matched);
        expect(orders.get('3001')).toMatchObject({ status: 'matched', netRevenue: tk(1900) });
        expect(orders.get('3002')).toMatchObject({ status: 'matched', difference: 0 });
    });
});

describe('the generic layout', () => {
    it('works out the payout when the file has no paid-out column', () => {
        const rows = read('generic.csv', 'generic');
        expect(rows.map(row => row.paidOut)).toEqual([tk(850), tk(1050)]);
        expect(reconcileOrder(tk(900), [rows[0]!]).status).toBe('matched');
    });

    it('reads a row that stops before the last column', () => {
        const result = generic('consignment_id,cod_collected,invoice\nA1,500\n');
        expect(result.ok && result.rows[0]).toMatchObject({ invoice: '', collected: tk(500) });
    });

    it('works out what was collected when the file has only the payout', () => {
        const result = generic('consignment_id,delivery_charge,paid_out\nA1,60,940\n');
        expect(result.ok && result.rows[0]).toMatchObject({ collected: tk(1000), paidOut: tk(940) });
    });
});

describe('strict checks', () => {
    const good = 'consignment_id,cod_collected,paid_out\nA1,500,440\n';

    it('accepts a plain file', () => {
        expect(generic(good).ok).toBe(true);
        expect(generic(good, 'PAYOUT.CSV', null).ok).toBe(true);
    });

    it.each([
        ['a spreadsheet by name', () => generic(good, 'payout.xlsx'), 'NOT_CSV'],
        ['a wrong type', () => generic(good, 'payout.csv', 'application/pdf'), 'NOT_CSV'],
        ['an empty file', () => generic(''), 'EMPTY'],
        ['titles only', () => generic('consignment_id,cod_collected\n'), 'EMPTY'],
        ['only a totals line', () => generic('consignment_id,cod_collected\nTotal,500\n'), 'EMPTY'],
        ['a missing consignment column', () => generic('invoice,cod_collected\n1,500\n'), 'MISSING_COLUMNS'],
        ['no amount column', () => generic('consignment_id,invoice\nA1,1\n'), 'MISSING_COLUMNS'],
        ['a formula', () => generic('consignment_id,cod_collected,invoice\nA1,500,=1+1\n'), 'FORMULA'],
        [
            'a formula with @',
            () => generic('consignment_id,cod_collected,invoice\nA1,500,@SUM(A1)\n'),
            'FORMULA',
        ],
        [
            'a formula with a minus',
            () => generic('consignment_id,cod_collected,invoice\nA1,500,-2+3\n'),
            'FORMULA',
        ],
        ['letters in an amount', () => generic('consignment_id,cod_collected\nA1,five\n'), 'BAD_NUMBER'],
        [
            'three decimals',
            () => generic('consignment_id,cod_collected,cod_charge\nA1,500,1.234\n'),
            'BAD_NUMBER',
        ],
        [
            'a collected amount with poisha',
            () => generic('consignment_id,cod_collected\nA1,500.50\n'),
            'BAD_NUMBER',
        ],
        [
            'a negative collected amount',
            () => generic('consignment_id,cod_collected\nA1,-500\n'),
            'BAD_NUMBER',
        ],
        [
            'a negative charge',
            () => generic('consignment_id,cod_collected,cod_charge\nA1,500,-5\n'),
            'BAD_NUMBER',
        ],
        [
            'a bad paid-out amount',
            () => generic('consignment_id,cod_collected,paid_out\nA1,500,x\n'),
            'BAD_NUMBER',
        ],
        ['a row without a consignment', () => generic('consignment_id,cod_collected\n,500\n'), 'BAD_ROW'],
        [
            'a strange consignment',
            () => generic('consignment_id,cod_collected\nA 1<script>,500\n'),
            'BAD_ROW',
        ],
        ['an open quote', () => generic('consignment_id,cod_collected\n"A1,500\n'), 'BAD_ROW'],
        [
            'a very long cell',
            () => generic(`consignment_id,cod_collected,invoice\nA1,500,${'x'.repeat(201)}\n`),
            'BAD_ROW',
        ],
        [
            'too many columns',
            () => generic(`consignment_id,cod_collected\nA1,500${',1'.repeat(60)}\n`),
            'BAD_ROW',
        ],
    ])('refuses %s', (_name, run, code) => {
        expect(run()).toMatchObject({ ok: false, code });
    });

    it('says which line is wrong', () => {
        expect(generic('consignment_id,cod_collected\nA1,500\nA2,abc\n')).toEqual({
            ok: false,
            code: 'BAD_NUMBER',
            line: 3,
        });
    });

    it('refuses a file that is too big, has too many rows, is binary or is not UTF-8', () => {
        const options = { fileName: 'a.csv', columns: DEFAULT_STATEMENT_COLUMNS.generic };
        expect(
            parseStatementCsv(new Uint8Array(STATEMENT_LIMITS.maxBytes + 1).fill(65), options),
        ).toMatchObject({
            code: 'TOO_LARGE',
        });
        const many = `consignment_id,cod_collected\n${'A1,500\n'.repeat(STATEMENT_LIMITS.maxRows + 1)}`;
        expect(generic(many)).toMatchObject({ code: 'TOO_MANY_ROWS' });
        expect(parseStatementCsv(new Uint8Array([0x50, 0x4b, 3, 4, 65]), options)).toMatchObject({
            code: 'NOT_CSV',
        });
        expect(parseStatementCsv(new Uint8Array([65, 0, 66]), options)).toMatchObject({ code: 'NOT_CSV' });
        // UTF-16 with a BOM, and a lone Latin-1 byte.
        expect(parseStatementCsv(new Uint8Array([0xff, 0xfe, 65, 66]), options)).toMatchObject({
            code: 'BAD_ENCODING',
        });
        expect(parseStatementCsv(new Uint8Array([65, 0xe9, 66]), options)).toMatchObject({
            code: 'BAD_ENCODING',
        });
    });
});

describe('small helpers', () => {
    it('reads amounts', () => {
        expect(parseStatementAmount('1,250')).toBe(tk(1250));
        expect(parseStatementAmount('৳ ১২৫০.৫০')).toBe(125050);
        expect(parseStatementAmount('Tk 60')).toBe(tk(60));
        expect(parseStatementAmount('-90')).toBe(tk(-90));
        expect(parseStatementAmount('')).toBe(0);
        expect(parseStatementAmount('-')).toBe(0);
        expect(parseStatementAmount('1.2.3')).toBeNull();
    });

    it('reads dates', () => {
        expect(parseStatementDate('2026-11-03 14:20:00')).toBe('2026-11-03');
        expect(parseStatementDate('3/11/2026')).toBe('2026-11-03');
        expect(parseStatementDate('03-11-2026')).toBe('2026-11-03');
        expect(parseStatementDate('Nov 3')).toBe('Nov 3');
    });

    it('splits quoted cells', () => {
        expect(splitCsv('a,"b ""c"", d"\r\n"line\nbreak",e')).toEqual([
            ['a', 'b "c", d'],
            ['line\nbreak', 'e'],
        ]);
        expect(splitCsv('a,-\n')).toEqual([['a', '-']]);
    });

    it('says what a statement with no rows means, and one taka either way', () => {
        expect(reconcileOrder(tk(500), []).status).toBe('unpaid');
        const row = { collected: tk(500), deliveryFee: tk(60), codFee: 0, returnFee: 0, paidOut: tk(441) };
        expect(reconcileOrder(tk(500), [row]).status).toBe('matched');
        expect(reconcileOrder(tk(500), [{ ...row, paidOut: tk(438) }]).status).toBe('short');
        expect(reconcileOrder(tk(500), [{ ...row, paidOut: tk(442) }]).status).toBe('over');
    });

    it('puts an order in the queue until staff close it', () => {
        expect(discrepancyOf('short', '')).toBe('short');
        expect(discrepancyOf('over', '')).toBe('over');
        expect(discrepancyOf('matched', '')).toBeNull();
        expect(discrepancyOf('unpaid', '')).toBeNull();
        expect(discrepancyOf('matched', 'disputed')).toBe('disputed');
        expect(discrepancyOf('short', 'resolved')).toBeNull();
        expect(discrepancyOf('short', 'writtenOff')).toBeNull();
        expect(isDiscrepancyKind('missing')).toBe(true);
        expect(isDiscrepancyKind('lost')).toBe(false);
        expect(isStatementFormat('redx')).toBe(true);
        expect(isStatementFormat('paperfly')).toBe(false);
    });

    it('keeps the column titles as a setting', () => {
        const settings = defaultReconciliationSettings();
        expect(settings.missingAfterDays).toBe(7);
        settings.columns.steadfast.paidOut = [' Net Payable ', 'Net Payable'];
        const parsed = parseReconciliationSettings(settings);
        expect(parsed.ok && parsed.settings.columns.steadfast.paidOut).toEqual(['Net Payable']);
        expect(parseReconciliationSettings({ ...settings, missingAfterDays: 0 }).ok).toBe(false);
        // The merchant's own title is then what the file is read by.
        const result = parseStatementCsv(csv('Consignment ID,COD Amount,Net Payable\nSF1,500,440\n'), {
            fileName: 'a.csv',
            columns: parsed.ok ? parsed.settings.columns.steadfast : DEFAULT_STATEMENT_COLUMNS.steadfast,
        });
        expect(result.ok && result.rows[0]!.paidOut).toBe(tk(440));
    });
});
