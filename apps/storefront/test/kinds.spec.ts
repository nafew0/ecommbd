import { describe, expect, it } from 'vitest';
import { variantFromOptions } from '../src/lib/cart';

/** A product with two kinds of variation (roadmap phase 29): the choice works without JavaScript. */

const form = (fields: Array<[string, string]>) => {
    const data = new FormData();
    for (const [name, value] of fields) data.append(name, value);
    return data;
};
const combinations: Array<[string, string]> = [
    ['combination', '11.21=101'],
    ['combination', '11.22=102'],
    ['combination', '12.21=103'],
];

describe('the variation from one choice per kind', () => {
    it('finds the variation of the chosen combination', () => {
        expect(variantFromOptions(form([['option-0', '11'], ['option-1', '22'], ...combinations]))).toBe(
            '102',
        );
        expect(variantFromOptions(form([['option-0', '12'], ['option-1', '21'], ...combinations]))).toBe(
            '103',
        );
    });

    it('says when the combination is not sold (switched off, or a kind not chosen)', () => {
        expect(variantFromOptions(form([['option-0', '12'], ['option-1', '22'], ...combinations]))).toBe(
            'unavailable',
        );
        expect(variantFromOptions(form([['option-0', '12'], ...combinations]))).toBe('unavailable');
    });

    it('is not used by a product with one kind or none', () => {
        expect(variantFromOptions(form([['variantId', '5']]))).toBeNull();
    });

    it('never returns something that isn’t an ID', () => {
        expect(
            variantFromOptions(
                form([
                    ['option-0', '11'],
                    ['combination', '11=<script>'],
                ]),
            ),
        ).toBe('unavailable');
    });
});
