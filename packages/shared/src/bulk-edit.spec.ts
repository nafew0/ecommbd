import { describe, expect, it } from 'vitest';
import { changedBulkEditFields, checkBulkEditChange } from './bulk-edit';

const current = { price: 50000, oldPrice: 60000, stock: 10, status: 'published' as const };

describe('bulk edit', () => {
    it('applies a good change', () => {
        const { next, errors } = checkBulkEditChange(current, {
            price: 45000,
            oldPrice: null,
            stock: 0,
            status: 'draft',
        });
        expect(errors).toEqual([]);
        expect(next).toEqual({ price: 45000, oldPrice: null, stock: 0, status: 'draft' });
        expect(checkBulkEditChange(current, {})).toEqual({ next: current, errors: [] });
        expect(checkBulkEditChange(current, { oldPrice: 70000 }).next.oldPrice).toBe(70000);
    });

    it('refuses paisa, zero, negatives and unknown statuses', () => {
        const codes = (change: Parameters<typeof checkBulkEditChange>[1]) =>
            checkBulkEditChange(current, change).errors.map(error => `${error.field}:${error.code}`);
        expect(codes({ price: 45050 })).toEqual(['price:invalid']);
        expect(codes({ price: -100 })).toEqual(['price:invalid']);
        expect(codes({ price: 'x' as never })).toEqual(['price:invalid']);
        expect(codes({ price: 100_000_000_000 })).toEqual(['price:invalid']);
        expect(codes({ price: 0 })).toEqual(['price:required']);
        expect(codes({ oldPrice: 0 })).toEqual(['oldPrice:invalid']);
        expect(codes({ oldPrice: 12345 })).toEqual(['oldPrice:invalid']);
        expect(codes({ stock: -1 })).toEqual(['stock:invalid']);
        expect(codes({ stock: 1.5 })).toEqual(['stock:invalid']);
        expect(codes({ stock: '3' as never })).toEqual(['stock:invalid']);
        expect(codes({ stock: 2_000_000 })).toEqual(['stock:invalid']);
        expect(codes({ status: 'trash' as never })).toEqual(['status:invalid']);
    });

    it('keeps the old price above the price the row will have', () => {
        expect(checkBulkEditChange(current, { price: 60000 }).errors).toEqual([
            { field: 'oldPrice', code: 'oldPriceLow' },
        ]);
        expect(checkBulkEditChange(current, { oldPrice: 40000 }).errors).toEqual([
            { field: 'oldPrice', code: 'oldPriceLow' },
        ]);
        // A stock change on a row whose prices were already odd is not blamed for them.
        expect(checkBulkEditChange({ ...current, oldPrice: 100 }, { stock: 3 }).errors).toEqual([]);
        // Another error is reported alone.
        expect(checkBulkEditChange(current, { price: 60000, stock: -1 }).errors).toEqual([
            { field: 'stock', code: 'invalid' },
        ]);
    });

    it('lists only the cells that really differ', () => {
        expect(changedBulkEditFields(current, { price: 50000, stock: 9, oldPrice: null })).toEqual([
            'oldPrice',
            'stock',
        ]);
        expect(changedBulkEditFields(current, {})).toEqual([]);
    });
});
