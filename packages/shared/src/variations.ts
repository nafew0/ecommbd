import { z } from 'zod';
import {
    CATALOG_LIMITS,
    combinationKey,
    emptyVariant,
    type KindType,
    optionKey,
    type ProductForm,
    type ProductFormVariant,
    slugify,
} from './catalog';
import { type SettingsFieldError, toSettingsFieldErrors } from './store-settings';
import { cleanText } from './text';

/**
 * Kinds of variation (roadmap phase 29): store kinds shared by products, and the matrix editor's
 * pure steps, so the merchant admin and its tests share them.
 */

type Name = { bn: string; en: string };
export type ProductKind = ProductForm['kinds'][number];

/** A store kind's option group has the code `kind:<code>`; a product's own list `<productId>:<type>`. */
export const STORE_KIND_PREFIX = 'kind:';

export function isStoreKindCode(code: string): boolean {
    return code.startsWith(STORE_KIND_PREFIX);
}

/**
 * The order of a product's kinds (rows, then columns; the storefront's controls; the variation's
 * name): its own lists first (phase 05's kind stays first when a store kind is added), then the
 * store's kinds, each in the order they were made.
 */
export function compareKinds(
    a: { id: string | number; code: string },
    b: { id: string | number; code: string },
) {
    const shared = Number(isStoreKindCode(a.code)) - Number(isStoreKindCode(b.code));
    return shared || Number(String(a.id).replace(/\D/g, '')) - Number(String(b.id).replace(/\D/g, ''));
}

/** The built-in store kinds a store starts with. */
export const BUILT_IN_KINDS: Array<{ code: string; name: Name }> = [
    { code: `${STORE_KIND_PREFIX}size`, name: { bn: 'সাইজ', en: 'Size' } },
    { code: `${STORE_KIND_PREFIX}colour`, name: { bn: 'রং', en: 'Colour' } },
];

/**
 * A code from a name, as phase 05 made option codes: the English slug, else the Bangla one, else
 * the Bangla text's UTF-8 bytes in hex (a slug keeps only Latin letters and digits).
 */
export function nameCode(name: Name): string {
    if (slugify(name.en)) return slugify(name.en);
    if (slugify(name.bn)) return slugify(name.bn);
    return [...new TextEncoder().encode(name.bn)]
        .map(byte => byte.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 40);
}

/** A code no other in `taken` has: `m`, then `m-2`, `m-3`… */
export function uniqueCode(code: string, taken: Iterable<string>): string {
    const used = new Set(taken);
    if (!used.has(code)) return code;
    for (let n = 2; ; n += 1) if (!used.has(`${code}-${n}`)) return `${code}-${n}`;
}

/**
 * What a group's code says it is: `<productId>:size` (phase 05), `kind:size` (phase 29) or an
 * imported `woo-1-11:size` are sizes; colour and color are colours, the same rule search uses.
 */
export function kindTypeOfCode(code: string): KindType {
    const value = code.toLowerCase();
    if (/(^|[:_-])size$/.test(value)) return 'size';
    if (/(^|[:_-])colou?r$/.test(value)) return 'colour';
    if (/(^|[:_-])pack$/.test(value)) return 'pack';
    return 'custom';
}

/** Two names are the same when either language matches the other's, ignoring case. */
export function sameName(a: Name, b: Name): boolean {
    const keys = (name: Name) => [name.bn, name.en].map(text => text.trim().toLowerCase()).filter(Boolean);
    const other = keys(b);
    return keys(a).some(key => other.includes(key));
}

/** Two kinds are the same when their names are (color and colour are one). */
export function sameKindName(a: Name, b: Name): boolean {
    const spelled = (name: Name) => ({
        bn: name.bn.trim().replace(/^color$/i, 'colour'),
        en: name.en.trim().replace(/^color$/i, 'colour'),
    });
    return sameName(spelled(a), spelled(b));
}

// ---------------------------------------------------------------- the kinds screen

const name = (max: number) =>
    z.object({
        bn: z
            .string()
            .transform(value => cleanText(value))
            .pipe(z.string().max(max, 'tooLong')),
        en: z
            .string()
            .transform(value => cleanText(value))
            .pipe(z.string().max(max, 'tooLong')),
    });

export const variationKindSchema = z
    .object({
        id: z.string().trim().min(1).max(40).nullable().default(null),
        name: name(CATALOG_LIMITS.option),
        /** In the order the storefront and the matrix show them. */
        options: z
            .array(
                z.object({
                    id: z.string().trim().min(1).max(40).nullable().default(null),
                    name: name(CATALOG_LIMITS.option),
                }),
            )
            .max(CATALOG_LIMITS.kindOptions, 'tooMany'),
    })
    .superRefine((value, context) => {
        if (!value.name.bn && !value.name.en) {
            context.addIssue({ code: 'custom', path: ['name', 'bn'], message: 'required' });
        }
        const seen = new Set<string>();
        value.options.forEach((option, index) => {
            const key = optionKey(option.name);
            const path = ['options', index, 'name', 'bn'];
            if (!key) context.addIssue({ code: 'custom', path, message: 'required' });
            else if (seen.has(key)) context.addIssue({ code: 'custom', path, message: 'invalid' });
            seen.add(key);
        });
    });

export type VariationKindInput = z.output<typeof variationKindSchema>;

export function parseVariationKind(
    input: unknown,
): { ok: true; kind: VariationKindInput } | { ok: false; errors: SettingsFieldError[] } {
    const result = variationKindSchema.safeParse(input);
    return result.success
        ? { ok: true, kind: result.data }
        : { ok: false, errors: toSettingsFieldErrors(result.error.issues) };
}

// ---------------------------------------------------------------- the matrix editor

/** Every combination of the kinds' options, the first kind changing slowest (rows, then columns). */
export function combinations(kinds: Array<{ options: Array<{ name: Name }> }>): Name[][] {
    return kinds.reduce<Name[][]>(
        (list, kind) => list.flatMap(prefix => kind.options.map(option => [...prefix, option.name])),
        [[]],
    );
}

/** Which variation (by index) holds each combination. */
export function variantIndex(variants: Array<{ options: Name[] }>): Map<string, number> {
    return new Map(variants.map((variant, index) => [combinationKey(variant.options), index]));
}

/**
 * Switches one combination on or off. Off: a variation never saved is simply left out; a saved one
 * is kept with its stock, price and history, but disabled. On: a disabled one comes back, or a new
 * one starts with `template`'s price.
 */
export function setCombination(
    form: ProductForm,
    options: Name[],
    on: boolean,
    template?: Partial<ProductFormVariant>,
): ProductForm {
    const index = variantIndex(form.variants).get(combinationKey(options));
    const existing = index === undefined ? undefined : form.variants[index];
    if (on) {
        if (existing) {
            return {
                ...form,
                variants: form.variants.map((v, i) => (i === index ? { ...v, enabled: true } : v)),
            };
        }
        const fresh: ProductFormVariant = {
            ...emptyVariant(),
            price: template?.price ?? 0,
            oldPrice: template?.oldPrice ?? null,
            unitCost: template?.unitCost ?? null,
            weightGrams: template?.weightGrams ?? null,
            options: options.map(option => ({ ...option })),
        };
        return { ...form, variants: [...form.variants, fresh] };
    }
    if (!existing) return form;
    if (existing.id) {
        return {
            ...form,
            variants: form.variants.map((v, i) => (i === index ? { ...v, enabled: false } : v)),
        };
    }
    return keepOneDefault({ ...form, variants: form.variants.filter((_, i) => i !== index) });
}

/** Where a bulk change applies: everything, or one option of one kind (a row or a column). */
export type BulkScope = { kind: number; option: string } | null;

export interface BulkChange {
    price?: number;
    oldPrice?: number | null;
    stock?: number;
}

/** Whether a variation is in a bulk change's scope (switched-off ones never are). */
export function inScope(variant: ProductFormVariant, scope: BulkScope): boolean {
    if (!variant.enabled) return false;
    if (!scope) return true;
    const option = variant.options[scope.kind];
    return !!option && optionKey(option) === scope.option;
}

/** Sets price, old price and/or stock on every variation in scope that is on. */
export function bulkSet(form: ProductForm, scope: BulkScope, change: BulkChange): ProductForm {
    return {
        ...form,
        variants: form.variants.map(variant =>
            inScope(variant, scope)
                ? {
                      ...variant,
                      ...(change.price !== undefined ? { price: change.price } : {}),
                      ...(change.oldPrice !== undefined ? { oldPrice: change.oldPrice } : {}),
                      ...(change.stock !== undefined ? { stock: change.stock } : {}),
                  }
                : variant,
        ),
    };
}

/**
 * Adds a kind. The variations there are keep their IDs, stock, price and history and get `pick`
 * (the new kind's first option unless the merchant chose another); a product without variations
 * becomes one variation with that option.
 */
export function addKind(form: ProductForm, kind: ProductKind, pick?: Name): ProductForm {
    const first = pick ?? kind.options[0]?.name;
    if (!first) return { ...form, kinds: [...form.kinds, kind] };
    const kinds = [...form.kinds, kind];
    return withSummary({
        ...form,
        kinds,
        variants: form.variants.map(variant => ({ ...variant, options: [...variant.options, { ...first }] })),
    });
}

/**
 * Removes a kind. Variations that become the same combination are merged into the first one (by
 * order); the others are left out of the form, so the save removes them. Returns how many go.
 */
export function removeKind(form: ProductForm, index: number): { form: ProductForm; removed: number } {
    const kinds = form.kinds.filter((_, i) => i !== index);
    const seen = new Set<string>();
    const variants: ProductFormVariant[] = [];
    for (const variant of form.variants) {
        const options = variant.options.filter((_, i) => i !== index);
        const key = combinationKey(options);
        if (seen.has(key)) continue;
        seen.add(key);
        variants.push({ ...variant, options });
    }
    const next = keepOneDefault(withSummary({ ...form, kinds, variants }));
    return { form: next, removed: form.variants.length - variants.length };
}

/** Adds an option to a kind (its combinations start off). */
export function addOption(
    form: ProductForm,
    kindIndex: number,
    option: { optionId: string | null; name: Name },
) {
    return {
        ...form,
        kinds: form.kinds.map((kind, i) =>
            i === kindIndex ? { ...kind, options: [...kind.options, option] } : kind,
        ),
    };
}

/** Takes an option off this product: its variations go (a saved one is removed by the save). */
export function removeOption(form: ProductForm, kindIndex: number, key: string): ProductForm {
    return keepOneDefault({
        ...form,
        kinds: form.kinds.map((kind, i) =>
            i === kindIndex
                ? { ...kind, options: kind.options.filter(option => optionKey(option.name) !== key) }
                : kind,
        ),
        variants: form.variants.filter(variant => keyAt(variant, kindIndex) !== key),
    });
}

/** Renames one of this product's own options, in the kind and on its variations. */
export function renameOption(form: ProductForm, kindIndex: number, key: string, next: Name): ProductForm {
    return {
        ...form,
        kinds: form.kinds.map((kind, i) =>
            i === kindIndex
                ? {
                      ...kind,
                      options: kind.options.map(option =>
                          optionKey(option.name) === key ? { ...option, name: next } : option,
                      ),
                  }
                : kind,
        ),
        variants: form.variants.map(variant =>
            keyAt(variant, kindIndex) === key
                ? { ...variant, options: variant.options.map((o, k) => (k === kindIndex ? { ...next } : o)) }
                : variant,
        ),
    };
}

/** Moves an option up (-1) or down (+1) in its kind. */
export function moveOption(form: ProductForm, kindIndex: number, from: number, by: -1 | 1): ProductForm {
    const kind = form.kinds[kindIndex];
    const to = from + by;
    if (!kind || to < 0 || to >= kind.options.length) return form;
    const options = [...kind.options];
    [options[from], options[to]] = [options[to]!, options[from]!];
    return { ...form, kinds: form.kinds.map((k, i) => (i === kindIndex ? { ...k, options } : k)) };
}

/** A variation's option of one kind, as a key; empty when it has none. */
function keyAt(variant: { options: Name[] }, kindIndex: number): string {
    const option = variant.options[kindIndex];
    return option ? optionKey(option) : '';
}

/** A form with no kinds left is one variation without options (phase 05's "none"). */
function withSummary(form: ProductForm): ProductForm {
    if (form.kinds.length > 0)
        return { ...form, variationType: form.kinds.length === 1 ? form.kinds[0]!.type : 'custom' };
    return {
        ...form,
        variationType: 'none',
        variationName: { bn: '', en: '' },
        variants: form.variants
            .slice(0, 1)
            .map(variant => ({ ...variant, options: [], option: { bn: '', en: '' } })),
    };
}

/** Exactly one variation is "shown first": the marked one if it is still there, else the first. */
function keepOneDefault(form: ProductForm): ProductForm {
    const marked = form.variants.findIndex(variant => variant.isDefault);
    const first = marked >= 0 ? marked : 0;
    return {
        ...form,
        variants: form.variants.map((variant, index) => ({ ...variant, isDefault: index === first })),
    };
}
