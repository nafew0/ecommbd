import { CATALOG_LIMITS } from './catalog';
import { isWholeTaka } from './money';
import { PRODUCT_STATUSES, type ProductStatus } from './product-settings';

/**
 * Bulk edit (roadmap phase 26): the grid changes price, old price, stock and status of many
 * variations at once. One check for the admin (before sending) and the server (before saving).
 * Amounts are poisha, always whole taka. Cost is not edited here.
 */

export const BULK_EDIT_FIELDS = ['price', 'oldPrice', 'stock', 'status'] as const;
export type BulkEditField = (typeof BULK_EDIT_FIELDS)[number];

export const BULK_EDIT_LIMITS = { changes: 500, pageSize: 50 } as const;

export interface BulkEditValues {
    price: number;
    /** Null: no old price. */
    oldPrice: number | null;
    stock: number;
    status: ProductStatus;
}

export type BulkEditChange = Partial<BulkEditValues>;

export type BulkEditErrorCode = 'invalid' | 'required' | 'oldPriceLow';

export interface BulkEditCellError {
    field: BulkEditField;
    code: BulkEditErrorCode;
}

const isMoney = (value: unknown): value is number =>
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= CATALOG_LIMITS.maxPrice &&
    isWholeTaka(value);

/**
 * A row after its change, and what is wrong with it. The old price is checked against the price
 * the row will have, so raising a price above the old price is caught too.
 */
export function checkBulkEditChange(
    current: BulkEditValues,
    change: BulkEditChange,
): { next: BulkEditValues; errors: BulkEditCellError[] } {
    const errors: BulkEditCellError[] = [];
    const next = { ...current };
    if (change.price !== undefined) {
        if (!isMoney(change.price)) errors.push({ field: 'price', code: 'invalid' });
        else if (change.price === 0) errors.push({ field: 'price', code: 'required' });
        else next.price = change.price;
    }
    if (change.oldPrice !== undefined) {
        if (change.oldPrice !== null && (!isMoney(change.oldPrice) || change.oldPrice === 0)) {
            errors.push({ field: 'oldPrice', code: 'invalid' });
        } else next.oldPrice = change.oldPrice;
    }
    if (change.stock !== undefined) {
        const ok =
            typeof change.stock === 'number' &&
            Number.isSafeInteger(change.stock) &&
            change.stock >= 0 &&
            change.stock <= CATALOG_LIMITS.maxStock;
        if (ok) next.stock = change.stock;
        else errors.push({ field: 'stock', code: 'invalid' });
    }
    if (change.status !== undefined) {
        if ((PRODUCT_STATUSES as readonly string[]).includes(change.status)) next.status = change.status;
        else errors.push({ field: 'status', code: 'invalid' });
    }
    const touchesPrice = change.price !== undefined || change.oldPrice !== undefined;
    if (!errors.length && touchesPrice && next.oldPrice !== null && next.oldPrice <= next.price) {
        errors.push({ field: 'oldPrice', code: 'oldPriceLow' });
    }
    return { next, errors };
}

/** The fields of a change that differ from the row as it is now. */
export function changedBulkEditFields(current: BulkEditValues, change: BulkEditChange): BulkEditField[] {
    return BULK_EDIT_FIELDS.filter(field => change[field] !== undefined && change[field] !== current[field]);
}
