import { useSearchParams } from 'react-router';
import { groupingsFor } from './report-format';
import { defaultReportGrouping, type ReportGrouping, type ReportRange } from './report-range';

/**
 * The reports screen's choices, kept in the URL beside the range (`date-range-bar.tsx`), so a link
 * or the back button shows the same report and the header's Export CSV exports what is on screen:
 * `?tab=`, `?group=` (day, week or month), `?products=` and `?campaigns=` (what the list is by).
 * Each is left out while it has its default.
 */

export const REPORT_TABS = [
    'sales',
    'products',
    'orders',
    'delivery',
    'campaigns',
    'customers',
    'usage',
    'speed',
    'finance',
] as const;
export type ReportTab = (typeof REPORT_TABS)[number];

export const PRODUCTS_BY = ['PRODUCT', 'VARIANT', 'COLLECTION'] as const;
export type ProductsBy = (typeof PRODUCTS_BY)[number];

export const CAMPAIGNS_BY = ['CAMPAIGN', 'SALES_PAGE', 'LANDING_PAGE'] as const;
export type CampaignsBy = (typeof CAMPAIGNS_BY)[number];

/** One choice in the URL: `fallback` when it is missing or not one of `options`. */
export function useReportChoice<T extends string>(
    name: string,
    options: readonly T[],
    fallback: T,
): [T, (value: T) => void] {
    const [params, setParams] = useSearchParams();
    const wanted = params.get(name);
    const value = options.find(option => option === wanted) ?? fallback;
    const set = (next: T) =>
        setParams(
            current => {
                const updated = new URLSearchParams(current);
                if (next === fallback) updated.delete(name);
                else updated.set(name, next);
                return updated;
            },
            { replace: true },
        );
    return [value, set];
}

/** The open tab. A tab the role can't see (Finance without ReadFinance) opens the first. */
export function useReportTab(tabs: readonly ReportTab[]) {
    return useReportChoice('tab', tabs, tabs[0] ?? 'sales');
}

/** How the charts group days, and the choices that fit the range. */
export function useReportGrouping(range: Pick<ReportRange, 'days'>) {
    const options = groupingsFor(range.days);
    const fallback = defaultReportGrouping(range.days);
    const [grouping, setGrouping] = useReportChoice<ReportGrouping>('group', options, fallback);
    return { grouping, setGrouping, options };
}

export function useProductsBy() {
    return useReportChoice<ProductsBy>('products', PRODUCTS_BY, 'PRODUCT');
}

export function useCampaignsBy() {
    return useReportChoice<CampaignsBy>('campaigns', CAMPAIGNS_BY, 'CAMPAIGN');
}
