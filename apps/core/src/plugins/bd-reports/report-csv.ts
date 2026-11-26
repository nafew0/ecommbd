import { csvDocument } from '@ecommbd/shared';
import type { ReportKind } from './constants';
import {
    CANCEL_REASON_WORDS,
    CSV_HEADERS,
    CSV_WORDS,
    RATING_WORDS,
    type ReportLanguage,
    RETURN_REASON_WORDS,
    ROUTE_WORDS,
    SMS_EVENT_WORDS,
    STATUS_WORDS,
    word,
} from './labels';
import type { ReportService } from './report.service';

type ReportMethod =
    'sales' | 'products' | 'orders' | 'delivery' | 'campaigns' | 'customers' | 'usage' | 'speed' | 'finance';
type Report<K extends ReportMethod> = Awaited<ReturnType<ReportService[K]>>;

/** Poisha as taka, like the other exports (`1250.5`). */
const taka = (poisha: number) => String(poisha / 100);
const count = (value: number) => String(value);
/** A fraction as a percentage with one decimal; empty when there is nothing to divide by. */
const percent = (fraction: number | null) =>
    fraction == null ? '' : String(Math.round(fraction * 1000) / 10);

/**
 * The rows of one report's CSV file: its main table, with words in the request's language. The
 * file itself is `csvDocument` (UTF-8 with a BOM; cells a spreadsheet would run as a formula are
 * escaped), so text from links and product names is safe to open.
 */
export function reportCsv(
    kind: ReportKind,
    data: unknown,
    language: ReportLanguage,
): { csv: string; rows: number } {
    const say = (key: string) => word(CSV_WORDS, language, key);
    let rows: string[][];
    switch (kind) {
        case 'SALES': {
            const report = data as Report<'sales'>;
            rows = report.series.map(point => [
                point.from,
                point.to,
                count(point.orders),
                count(point.items),
                taka(point.value),
            ]);
            rows.push([say('total'), '', count(report.orders), count(report.items), taka(report.value)]);
            break;
        }
        case 'PRODUCTS': {
            const report = data as Report<'products'>;
            rows = report.rows.map(row => [
                row.name,
                row.variantName ?? '',
                row.sku ?? '',
                count(row.quantity),
                count(row.orders),
                taka(row.value),
            ]);
            break;
        }
        case 'ORDERS': {
            const report = data as Report<'orders'>;
            rows = [
                ...report.statuses.map(row => [
                    say('status'),
                    word(STATUS_WORDS, language, row.key),
                    count(row.count),
                ]),
                ...report.cancelReasons.map(row => [
                    say('cancelReason'),
                    word(CANCEL_REASON_WORDS, language, row.key),
                    count(row.count),
                ]),
            ];
            break;
        }
        case 'DELIVERY': {
            const report = data as Report<'delivery'>;
            const line = (
                group: string,
                name: string,
                row: {
                    finished: number;
                    delivered: number;
                    partial: number;
                    returned: number;
                    successRate: number | null;
                },
            ) => [
                group,
                name,
                count(row.finished),
                count(row.delivered),
                count(row.partial),
                count(row.returned),
                percent(row.successRate),
            ];
            rows = [
                line(say('overall'), say('all'), report),
                ...report.districts.map(row => line(say('district'), row.name, row)),
                ...report.couriers.map(row => line(say('courier'), row.name, row)),
                ...report.returnReasons.map(row => [
                    say('returnReason'),
                    word(RETURN_REASON_WORDS, language, row.key),
                    '',
                    '',
                    '',
                    count(row.count),
                    '',
                ]),
            ];
            break;
        }
        case 'CAMPAIGNS': {
            const report = data as Report<'campaigns'>;
            rows = report.rows.map(row => [
                row.source ?? (report.by === 'CAMPAIGN' ? row.label : ''),
                row.medium ?? '',
                row.campaign ?? '',
                row.salesPageTitle ?? (report.by === 'SALES_PAGE' ? row.label : ''),
                row.landingPage ?? (report.by === 'LANDING_PAGE' ? row.label : ''),
                count(row.orders),
                count(row.cancelled),
                count(row.finished),
                count(row.delivered),
                percent(row.deliveryRate),
                taka(row.value),
                taka(row.deliveredRevenue),
            ]);
            break;
        }
        case 'CUSTOMERS': {
            const report = data as Report<'customers'>;
            rows = [
                [say('customers'), count(report.customers)],
                [say('returning'), count(report.returning)],
                [say('new'), count(report.new)],
                [say('repeatRate'), percent(report.repeatRate)],
                [say('incompleteStarted'), count(report.incompleteStarted)],
                [say('incompleteRecovered'), count(report.incompleteRecovered)],
                [say('incompleteConverted'), count(report.incompleteConverted)],
                [say('incompleteOpen'), count(report.incompleteOpen)],
                [say('recoveryRate'), percent(report.recoveryRate)],
            ];
            break;
        }
        case 'USAGE': {
            const report = data as Report<'usage'>;
            rows = [
                ...report.series.map(point => [
                    point.from,
                    point.to,
                    say('all'),
                    count(point.messages),
                    count(point.segments),
                ]),
                ...report.types.map(type => [
                    '',
                    '',
                    word(SMS_EVENT_WORDS, language, type.event),
                    count(type.messages),
                    count(type.segments),
                ]),
            ];
            break;
        }
        case 'SPEED': {
            const report = data as Report<'speed'>;
            rows = report.pages.map(row => [
                word(ROUTE_WORDS, language, row.route),
                row.name,
                count(row.samples),
                String(row.p75),
                word(RATING_WORDS, language, row.rating),
            ]);
            break;
        }
        case 'FINANCE': {
            const report = data as Report<'finance'>;
            rows = [...report.couriers, report.totals].map(row => [
                row.name,
                count(row.orders),
                count(row.reconciled),
                count(row.notReconciled),
                taka(row.codCollected),
                taka(row.deliveryCharges),
                taka(row.codCharges),
                taka(row.returnCharges),
                taka(row.netCod),
            ]);
            break;
        }
    }
    return { csv: csvDocument([...CSV_HEADERS[language][kind]!], rows), rows: rows.length };
}
