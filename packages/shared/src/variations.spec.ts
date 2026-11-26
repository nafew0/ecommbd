import { describe, expect, it } from 'vitest';
import {
    combinationKey,
    emptyProductForm,
    emptyVariant,
    optionsLabel,
    parseProductForm,
    type ProductForm,
    usesKinds,
    withLegacyFields,
} from './catalog';
import {
    addKind,
    addOption,
    bulkSet,
    combinations,
    compareKinds,
    isStoreKindCode,
    kindTypeOfCode,
    moveOption,
    nameCode,
    parseVariationKind,
    type ProductKind,
    removeKind,
    removeOption,
    renameOption,
    sameKindName,
    sameName,
    setCombination,
    uniqueCode,
    variantIndex,
} from './variations';

const M = { bn: 'এম', en: 'M' };
const L = { bn: 'এল', en: 'L' };
const RED = { bn: 'লাল', en: 'Red' };
const OLIVE = { bn: 'গাঢ় সবুজ (জলপাই)', en: 'Olive' };

const size: ProductKind = {
    kindId: '1',
    shared: true,
    type: 'size',
    name: { bn: 'সাইজ', en: 'Size' },
    options: [M, L].map((name, index) => ({ optionId: String(10 + index), name })),
};
const colour: ProductKind = {
    kindId: '2',
    shared: true,
    type: 'colour',
    name: { bn: 'রং', en: 'Colour' },
    options: [RED, OLIVE].map((name, index) => ({ optionId: String(20 + index), name })),
};

/** A size × colour product with every combination on, saved (IDs 1–4), each ৳1,000 and 5 in stock. */
function matrix(): ProductForm {
    return {
        ...emptyProductForm(),
        name: { bn: 'টি-শার্ট', en: 'T-shirt' },
        kinds: [size, colour],
        variants: combinations([size, colour]).map((options, index) => ({
            ...emptyVariant(),
            id: String(index + 1),
            options,
            price: 100_000,
            stock: 5,
            isDefault: index === 0,
        })),
    };
}
const labels = (form: ProductForm) => form.variants.map(variant => optionsLabel(variant.options, 'en'));

describe('codes and names', () => {
    it('makes phase 05’s codes: English slug, Bangla slug, else the Bangla bytes in hex', () => {
        expect(nameCode({ bn: 'লাল', en: 'Dark Red' })).toBe('dark-red');
        expect(nameCode({ bn: 'XL', en: '' })).toBe('xl');
        expect(nameCode({ bn: 'লাল', en: '' })).toBe('e0a6b2e0a6bee0a6b2');
        expect(uniqueCode('m', ['m', 'm-2'])).toBe('m-3');
        expect(uniqueCode('l', ['m'])).toBe('l');
    });

    it('reads what a group is from its code, as search does', () => {
        expect(['12:size', 'kind:size', 'woo-1-11:size'].map(kindTypeOfCode)).toEqual([
            'size',
            'size',
            'size',
        ]);
        expect(
            ['12:colour', 'kind:color', '12:pack', '12:custom', 'kind:fabric'].map(kindTypeOfCode),
        ).toEqual(['colour', 'colour', 'pack', 'custom', 'custom']);
        expect(isStoreKindCode('kind:size')).toBe(true);
        expect(isStoreKindCode('12:size')).toBe(false);
    });

    it('puts a product’s own lists first, then the store’s kinds, each by age', () => {
        const groups = [
            { id: '2', code: 'kind:colour' },
            { id: '9', code: '7:size' },
            { id: '1', code: 'kind:size' },
        ];
        expect([...groups].sort(compareKinds).map(group => group.id)).toEqual(['9', '1', '2']);
    });

    it('matches names in either language, color and colour alike', () => {
        expect(sameName({ bn: 'লাল', en: 'লাল' }, RED)).toBe(true);
        expect(sameName(RED, OLIVE)).toBe(false);
        expect(sameKindName({ bn: 'Color', en: 'Color' }, { bn: 'রং', en: 'Colour' })).toBe(true);
    });
});

describe('the product form: phase 05’s single kind and phase 29’s kinds', () => {
    it('reads an older caller’s form (no options per variation) as one list of its own', () => {
        const parsed = parseProductForm({
            ...emptyProductForm(),
            name: { bn: 'পাঞ্জাবি', en: '' },
            variationType: 'size',
            variants: [
                { ...emptyVariant(), option: M, price: 100_000, stock: 1 },
                { ...emptyVariant(), option: L, price: 100_000, stock: 1 },
            ],
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.product.kinds).toEqual([
            {
                kindId: null,
                shared: false,
                type: 'size',
                name: { bn: 'সাইজ', en: 'Size' },
                options: [
                    { optionId: null, name: M },
                    { optionId: null, name: L },
                ],
            },
        ]);
        expect(parsed.product.variants.map(variant => variant.options)).toEqual([[M], [L]]);
    });

    it('reads kinds and fills phase 05’s fields as a summary', () => {
        const parsed = parseProductForm(matrix());
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(usesKinds(parsed.product)).toBe(true);
        expect(parsed.product.variationType).toBe('custom');
        expect(parsed.product.variationName).toEqual({ bn: 'সাইজ × রং', en: 'Size × Colour' });
        expect(parsed.product.variants[1]!.option).toEqual({ bn: 'এম / গাঢ় সবুজ (জলপাই)', en: 'M / Olive' });
    });

    it('refuses an option not in its kind, a missing one and a combination twice', () => {
        const form = matrix();
        const bad = {
            ...form,
            variants: [
                { ...form.variants[0]!, options: [M, { bn: 'নীল', en: 'Blue' }] },
                { ...form.variants[1]!, options: [M] },
                { ...form.variants[2]!, options: [L, RED] },
                { ...form.variants[3]!, options: [L, RED] },
            ],
        };
        const parsed = parseProductForm(bad);
        expect(parsed.ok).toBe(false);
        if (parsed.ok) return;
        expect(parsed.errors).toEqual([
            { path: 'variants.0.options.1', code: 'invalid' },
            { path: 'variants.1.options', code: 'invalid' },
            { path: 'variants.3.options', code: 'invalid' },
        ]);
    });

    it('needs a name for a custom list, options in each kind, and different option names', () => {
        const parsed = parseProductForm({
            ...matrix(),
            kinds: [
                { kindId: null, shared: false, type: 'custom', name: { bn: '', en: '' }, options: [] },
                { ...colour, options: [colour.options[0]!, { optionId: null, name: { bn: '', en: 'red' } }] },
            ],
            variants: [{ ...emptyVariant(), price: 100_000, options: [M, RED] }],
        });
        expect(parsed.ok).toBe(false);
        if (parsed.ok) return;
        expect(parsed.errors.map(error => error.path)).toEqual(
            expect.arrayContaining(['kinds.0.name.bn', 'kinds.0.options', 'kinds.1.options.1.name.bn']),
        );
    });
});

describe('the product form’s edge cases', () => {
    const long = 'ক'.repeat(61);
    const errorsOf = (input: unknown) => {
        const parsed = parseProductForm(input);
        return parsed.ok ? [] : parsed.errors;
    };

    it('keeps phase 05’s limits for an older caller', () => {
        expect(
            errorsOf({
                ...emptyProductForm(),
                name: { bn: 'পণ্য', en: '' },
                variationType: 'custom',
                variationName: { bn: long, en: '' },
                variants: [{ ...emptyVariant(), price: 100_000, option: { bn: long, en: '' } }],
            }),
        ).toEqual([
            { path: 'variationName.bn', code: 'tooLong' },
            { path: 'variants.0.option.bn', code: 'tooLong' },
        ]);
    });

    it('reads an older caller’s custom kind with its own name', () => {
        const parsed = parseProductForm({
            ...emptyProductForm(),
            name: { bn: 'আচার', en: '' },
            variationType: 'custom',
            variationName: { bn: 'স্বাদ', en: 'Flavour' },
            variants: [{ ...emptyVariant(), price: 10_000, option: { bn: 'টক', en: '' } }],
        });
        expect(parsed.ok && parsed.product.kinds[0]).toMatchObject({
            type: 'custom',
            name: { bn: 'স্বাদ', en: 'Flavour' },
        });
    });

    it('refuses a store kind twice, a store kind without its ID, and options without names', () => {
        const form = matrix();
        expect(
            errorsOf({
                ...form,
                kinds: [size, { ...size, options: [{ optionId: null, name: { bn: '', en: '' } }] }],
                variants: [{ ...form.variants[0]!, options: [M, { bn: '', en: '' }] }],
            }),
        ).toEqual([
            { path: 'kinds.1.kindId', code: 'invalid' },
            { path: 'kinds.1.options.0.name.bn', code: 'required' },
        ]);
        expect(
            errorsOf({ ...form, variants: [{ ...form.variants[0]!, options: [M, { bn: '', en: '' }] }] }),
        ).toEqual([{ path: 'variants.0.options.1', code: 'required' }]);
        expect(errorsOf({ ...form, kinds: [{ ...size, kindId: null }, colour] })).toContainEqual({
            path: 'kinds.0.kindId',
            code: 'required',
        });
    });

    it('labels and summarises in either language, using the other where one is missing', () => {
        expect(
            optionsLabel(
                [
                    { bn: '', en: 'M' },
                    { bn: 'লাল', en: '' },
                ],
                'bn',
            ),
        ).toBe('M / লাল');
        expect(optionsLabel([{ bn: 'এম', en: '' }], 'en')).toBe('এম');
        const summary = withLegacyFields({
            ...matrix(),
            kinds: [
                { ...size, name: { bn: '', en: 'Size' } },
                { ...colour, name: { bn: 'রং', en: '' } },
            ],
        });
        expect(summary.variationName).toEqual({ bn: 'Size × রং', en: 'Size × রং' });
        const none = withLegacyFields({ ...emptyProductForm(), kinds: [] });
        expect([none.variationType, none.variationName, none.variants[0]!.option]).toEqual([
            'none',
            { bn: '', en: '' },
            { bn: '', en: '' },
        ]);
        const one = withLegacyFields({
            ...matrix(),
            kinds: [size],
            variants: [{ ...emptyVariant(), options: [M] }],
        });
        expect([one.variationType, one.variationName, one.variants[0]!.option]).toEqual([
            'size',
            size.name,
            M,
        ]);
    });
});

describe('the matrix editor', () => {
    it('lists every combination, rows first', () => {
        expect(combinations([size, colour]).map(combo => combinationKey(combo))).toEqual([
            'm|red',
            'm|olive',
            'l|red',
            'l|olive',
        ]);
        expect(variantIndex(matrix().variants).get('l|red')).toBe(2);
    });

    it('switches a saved combination off by disabling it, and a new one off by leaving it out', () => {
        const off = setCombination(matrix(), [L, OLIVE], false);
        expect(off.variants).toHaveLength(4);
        expect(off.variants[3]).toMatchObject({ id: '4', enabled: false, stock: 5 });
        const back = setCombination(off, [L, OLIVE], true);
        expect(back.variants[3]).toMatchObject({ id: '4', enabled: true });
        const fresh = setCombination(removeOption(matrix(), 1, 'olive'), [L, OLIVE], true, {
            price: 120_000,
        });
        expect(fresh.variants.at(-1)).toMatchObject({
            id: null,
            price: 120_000,
            stock: 0,
            options: [L, OLIVE],
        });
        const gone = setCombination(fresh, [L, OLIVE], false);
        expect(labels(gone)).toEqual(['M / Red', 'L / Red']);
        // Switching off what isn't there changes nothing; switching on with no template starts at ৳0.
        expect(setCombination(gone, [L, OLIVE], false)).toBe(gone);
        expect(setCombination(gone, [L, OLIVE], true).variants.at(-1)!.price).toBe(0);
    });

    it('sets price or stock for a row, a column or all, never on a combination that is off', () => {
        let form = setCombination(matrix(), [L, OLIVE], false);
        form = bulkSet(form, { kind: 0, option: 'm' }, { price: 110_000 });
        form = bulkSet(form, { kind: 1, option: 'olive' }, { stock: 9 });
        form = bulkSet(form, null, { oldPrice: 150_000 });
        expect(form.variants.map(v => [v.price, v.stock, v.oldPrice])).toEqual([
            [110_000, 5, 150_000],
            [110_000, 9, 150_000],
            [100_000, 5, 150_000],
            [100_000, 5, null],
        ]);
    });

    it('adds a kind: variations keep their IDs and take the chosen option', () => {
        const one: ProductForm = {
            ...matrix(),
            kinds: [size],
            variants: matrix()
                .variants.filter((_, index) => index % 2 === 0)
                .map(variant => ({ ...variant, options: variant.options.slice(0, 1) })),
        };
        const two = addKind(one, colour, OLIVE);
        expect(two.variants.map(v => [v.id, optionsLabel(v.options, 'en')])).toEqual([
            ['1', 'M / Olive'],
            ['3', 'L / Olive'],
        ]);
        expect(parseProductForm(two).ok).toBe(true);
        // A kind with no options yet changes no variation.
        const empty = addKind(one, { ...colour, options: [] });
        expect(empty.kinds).toHaveLength(2);
        expect(empty.variants.map(v => v.options.length)).toEqual([1, 1]);
        expect(addKind(one, colour).variants[0]!.options[1]).toEqual(RED);
    });

    it('removes a kind: one variation per combination left, the first one', () => {
        const { form, removed } = removeKind(matrix(), 1);
        expect(removed).toBe(2);
        expect(form.variants.map(v => [v.id, optionsLabel(v.options, 'en')])).toEqual([
            ['1', 'M'],
            ['3', 'L'],
        ]);
        const none = removeKind(form, 0).form;
        expect(none.kinds).toEqual([]);
        expect(none.variationType).toBe('none');
        expect(none.variants).toHaveLength(1);
        expect(parseProductForm(none).ok).toBe(true);
    });

    it('adds, renames and moves an option of the product’s own list', () => {
        const own: ProductKind = { ...size, kindId: null, shared: false };
        let form: ProductForm = { ...matrix(), kinds: [own, colour] };
        form = addOption(form, 0, { optionId: null, name: { bn: 'অতিরিক্ত বড় (XXL)', en: 'XXL' } });
        form = renameOption(form, 0, 'm', { bn: 'মাঝারি', en: 'Medium' });
        form = moveOption(form, 0, 2, -1);
        expect(form.kinds[0]!.options.map(option => option.name.en)).toEqual(['Medium', 'XXL', 'L']);
        expect(labels(form).slice(0, 2)).toEqual(['Medium / Red', 'Medium / Olive']);
        expect(moveOption(form, 0, 0, -1)).toBe(form);
        // Taking away the option of the variation shown first: the first one left is shown first.
        const without = removeOption(form, 0, 'medium');
        expect(without.variants.map(v => [optionsLabel(v.options, 'en'), v.isDefault])).toEqual([
            ['L / Red', true],
            ['L / Olive', false],
        ]);
        // A variation missing an option (data made outside the form) is left alone.
        const odd = { ...form, variants: [...form.variants, { ...emptyVariant(), options: [] }] };
        expect(removeOption(odd, 0, 'l').variants).toHaveLength(3);
        expect(renameOption(odd, 0, 'l', L).variants.at(-1)!.options).toEqual([]);
    });
});

describe('a store kind on the kinds screen', () => {
    it('needs a name and different option names', () => {
        expect(parseVariationKind({ name: { bn: '', en: '' }, options: [] })).toEqual({
            ok: false,
            errors: [{ path: 'name.bn', code: 'required' }],
        });
        expect(
            parseVariationKind({
                name: { bn: 'সাইজ', en: 'Size' },
                options: [{ name: M }, { name: { bn: '', en: 'm' } }],
            }),
        ).toEqual({ ok: false, errors: [{ path: 'options.1.name.bn', code: 'invalid' }] });
        expect(
            parseVariationKind({ name: { bn: 'সাইজ', en: '' }, options: [{ name: { bn: '', en: '' } }] }),
        ).toEqual({
            ok: false,
            errors: [{ path: 'options.0.name.bn', code: 'required' }],
        });
        expect(
            parseVariationKind({
                id: '3',
                name: { bn: ' সাইজ ', en: 'Size' },
                options: [{ id: '4', name: M }],
            }),
        ).toEqual({
            ok: true,
            kind: { id: '3', name: { bn: 'সাইজ', en: 'Size' }, options: [{ id: '4', name: M }] },
        });
    });
});
