import { z } from 'zod';
import { isWholeTaka, takaToMinor } from './money';
import { type SettingsFieldError, toSettingsFieldErrors } from './store-settings';
import { PRODUCT_STATUSES } from './product-settings';
import { cleanText } from './text';

/**
 * The one-page product form (roadmap phase 05; fields from docs/research/reference-bd-admin.md):
 * one schema for the server, which saves it in one go, and the merchant admin, which checks it
 * before sending. Amounts are poisha, always whole taka.
 */

export const VARIATION_TYPES = ['none', 'size', 'colour', 'pack', 'custom'] as const;
export type VariationType = (typeof VARIATION_TYPES)[number];

/** What a kind of variation is (phase 29): the phase 05 types, without "none". */
export const KIND_TYPES = ['size', 'colour', 'pack', 'custom'] as const;
export type KindType = (typeof KIND_TYPES)[number];

/** Names of the phase 05 kinds a product keeps for itself. */
export const OWN_KIND_NAMES: Record<Exclude<KindType, 'custom'>, { bn: string; en: string }> = {
    size: { bn: 'সাইজ', en: 'Size' },
    colour: { bn: 'রং', en: 'Colour' },
    pack: { bn: 'প্যাক', en: 'Pack' },
};

export const STOCK_REASONS = [
    'recount',
    'received',
    'damaged',
    'gift',
    'returned',
    'other',
    'purchase',
    'purchaseReturn',
] as const;
export type StockReason = (typeof STOCK_REASONS)[number];

export const CATALOG_LIMITS = {
    name: 150,
    shortDescription: 300,
    description: 10_000,
    gallery: 10,
    feedback: 20,
    variants: 50,
    sku: 64,
    option: 60,
    seoTitle: 70,
    seoDescription: 160,
    maxPrice: takaToMinor(1_00_00_000),
    maxStock: 1_000_000,
    maxGrams: 1_000_000,
    maxCm: 10_000,
    code: 40,
    /** Kinds of variation on one product (phase 29), e.g. size × colour. */
    kinds: 3,
    /** Options in one kind. */
    kindOptions: 50,
} as const;

const text = (max: number, options: { multiline?: boolean } = {}) =>
    z
        .string()
        .transform(value => cleanText(value, options))
        .pipe(z.string().max(max, 'tooLong'));

const bilingual = (max: number, options: { multiline?: boolean } = {}) =>
    z.object({ bn: text(max, options), en: text(max, options) });

const money = z
    .number()
    .int('invalid')
    .min(0, 'invalid')
    .max(CATALOG_LIMITS.maxPrice, 'invalid')
    .refine(value => isWholeTaka(value), 'invalid');

const id = z.string().trim().min(1).max(40);

/** YouTube links only (watch, youtu.be, shorts); normalized to https. Empty is fine. */
export function parseYoutubeUrl(input: string): string | null {
    const value = input.trim();
    if (!value) return '';
    const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    if (!URL.canParse(withScheme)) return null;
    const url = new URL(withScheme);
    const host = url.hostname.replace(/^(www\.|m\.)/, '');
    if (!['youtube.com', 'youtu.be'].includes(host)) return null;
    url.protocol = 'https:';
    return url.href;
}

const youtube = z.string().transform((value, context) => {
    const parsed = parseYoutubeUrl(value);
    if (parsed === null) {
        context.addIssue({ code: 'custom', message: 'invalidUrl' });
        return z.NEVER;
    }
    return parsed;
});

const centimetres = z
    .number()
    .int('invalid')
    .min(1, 'invalid')
    .max(CATALOG_LIMITS.maxCm, 'invalid')
    .nullable()
    .default(null);

/** A unit or shipping class code (phase 55). Empty is none. */
const code = z
    .string()
    .trim()
    .max(CATALOG_LIMITS.code)
    .nullable()
    .default(null)
    .transform(value => value || null);

/**
 * Phase 05's single-kind fields stay for older callers. They are checked against the option limit
 * only when they are what the form is read from (see `usesKinds`); otherwise they are a summary
 * the server writes, e.g. "M / লাল" for a two-kind product.
 */
const LEGACY_TEXT = CATALOG_LIMITS.option * CATALOG_LIMITS.kinds + 6;

const kindOptionSchema = z.object({
    /** The option's ID once saved; null for a new one. */
    optionId: id.nullable().default(null),
    name: bilingual(CATALOG_LIMITS.option),
});

/**
 * One kind of variation on a product (phase 29): a store kind shared by products (a Vendure option
 * group kept at store level), or a list only this product uses (phase 05's kind, or "custom").
 */
const kindSchema = z.object({
    /** The option group's ID once saved (a store kind's, or this product's own); null for a new own list. */
    kindId: id.nullable().default(null),
    /** A store kind, shared by products. Its names and order are kept on the kinds screen. */
    shared: z.boolean().default(false),
    type: z.enum(KIND_TYPES).default('custom'),
    name: bilingual(CATALOG_LIMITS.option),
    /** The options this product uses, in order. */
    options: z.array(kindOptionSchema).max(CATALOG_LIMITS.kindOptions, 'tooMany'),
});

export type ProductKindInput = z.input<typeof kindSchema>;

const variantSchema = z.object({
    id: id.nullable(),
    /** The option's name, e.g. "XL", "লাল", "২ পিস". Empty without variations. Phase 05's field. */
    option: bilingual(LEGACY_TEXT),
    /**
     * The variation's option of each kind, in the order of `kinds` (phase 29), e.g. M and লাল.
     * Omitted input (an older caller) is read from `option`.
     */
    options: z.array(bilingual(CATALOG_LIMITS.option)).max(CATALOG_LIMITS.kinds).default([]),
    sku: text(CATALOG_LIMITS.sku),
    price: money.refine(value => value > 0, 'required'),
    /** The struck-through "was" price; must be more than the price. */
    oldPrice: money.nullable(),
    stock: z.number().int('invalid').min(0, 'invalid').max(CATALOG_LIMITS.maxStock, 'invalid'),
    assetId: id.nullable(),
    isDefault: z.boolean(),
    enabled: z.boolean(),
    /** "Continue selling when out of stock" (pre-orders): Vendure's backorders. */
    allowBackorder: z.boolean(),
    /**
     * Stock alert quantity (phase 26): low at this many or fewer. Null uses the store's.
     * Omitted input stays null.
     */
    stockAlert: z.number().int('invalid').min(0, 'invalid').max(10_000, 'invalid').nullable().default(null),
    /** What one costs the merchant. Null means they haven't said. Omitted input stays null. */
    unitCost: money.nullable().default(null),
    weightGrams: z
        .number()
        .int('invalid')
        .min(0, 'invalid')
        .max(CATALOG_LIMITS.maxGrams, 'invalid')
        .nullable(),
    /** Parcel size in whole centimetres (phase 55), next to the weight. Omitted input stays null. */
    lengthCm: centimetres,
    widthCm: centimetres,
    heightCm: centimetres,
});

export const productFormSchema = z
    .object({
        id: id.nullable(),
        name: bilingual(CATALOG_LIMITS.name),
        shortDescription: bilingual(CATALOG_LIMITS.shortDescription, { multiline: true }),
        description: bilingual(CATALOG_LIMITS.description, { multiline: true }),
        /** Kept for older callers. The server sets it from `status`: published is enabled. */
        enabled: z.boolean(),
        /**
         * Phase 55: published, draft or archived. Omitted (older callers): published when
         * `enabled`, draft when not.
         */
        status: z.enum(PRODUCT_STATUSES).optional(),
        /** A brand (a value of the `brand` facet), or null. */
        brandId: id.nullable().default(null),
        /** A unit code (built-in or the shop's own), shown next to the price. Null: none. */
        unit: code,
        /** A shipping class code from the product settings. Null: none. */
        shippingClass: code,
        featuredAssetId: id.nullable(),
        galleryAssetIds: z.array(id).max(CATALOG_LIMITS.gallery, 'tooMany'),
        feedbackAssetIds: z.array(id).max(CATALOG_LIMITS.feedback, 'tooMany'),
        youtubeUrl: youtube,
        featured: z.boolean(),
        isNew: z.boolean(),
        categoryId: id.nullable(),
        delivery: z.object({
            free: z.boolean(),
            insideDhaka: money.nullable(),
            outsideDhaka: money.nullable(),
            /** Extra per item (heavy or fragile). */
            surcharge: money,
        }),
        seo: z.object({
            title: bilingual(CATALOG_LIMITS.seoTitle),
            description: bilingual(CATALOG_LIMITS.seoDescription, { multiline: true }),
        }),
        /** Phase 05's single kind; see `kinds`. */
        variationType: z.enum(VARIATION_TYPES),
        /** With `custom`: what the options are, e.g. "Flavour". Phase 05's field; see `kinds`. */
        variationName: bilingual(LEGACY_TEXT),
        /**
         * The kinds of variation (phase 29), up to three, e.g. size × colour. Empty: read from
         * `variationType` (phase 05), which is also how a product without variations says so.
         */
        kinds: z.array(kindSchema).max(CATALOG_LIMITS.kinds, 'tooMany').default([]),
        variants: z.array(variantSchema).min(1, 'required').max(CATALOG_LIMITS.variants, 'tooMany'),
    })
    .superRefine((value, context) => {
        if (!value.name.bn && !value.name.en) {
            context.addIssue({ code: 'custom', path: ['name', 'bn'], message: 'required' });
        }
        if (usesKinds(value)) checkKinds(value, context);
        else checkLegacyKind(value, context);
        value.variants.forEach((variant, index) => {
            if (variant.oldPrice !== null && variant.oldPrice <= variant.price) {
                context.addIssue({
                    code: 'custom',
                    path: ['variants', index, 'oldPrice'],
                    message: 'invalid',
                });
            }
        });
    })
    .transform(value => {
        // Exactly one default variant: the first marked one, or the first.
        const first = Math.max(
            0,
            value.variants.findIndex(variant => variant.isDefault),
        );
        const status = value.status ?? (value.enabled ? 'published' : 'draft');
        const shaped = usesKinds(value) ? withLegacyFields(value) : withKinds(value);
        return {
            ...shaped,
            status,
            enabled: status === 'published',
            variants: shaped.variants.map((variant, index) => ({ ...variant, isDefault: index === first })),
        };
    });

type CheckedForm = {
    variationType: VariationType;
    variationName: { bn: string; en: string };
    kinds: Array<z.output<typeof kindSchema>>;
    variants: Array<{ option: { bn: string; en: string }; options: Array<{ bn: string; en: string }> }>;
};

/** How an option is told apart within its kind: the English name, else the Bangla one, in lower case. */
export function optionKey(name: { bn: string; en: string }): string {
    return (name.en || name.bn).trim().toLowerCase();
}

/**
 * Whether the form is read from `kinds` and each variation's `options` (phase 29), or from phase
 * 05's `variationType`, `variationName` and `option`: an older caller sends variations without
 * `options`, and a product without variations has no kinds.
 */
export function usesKinds(form: Pick<CheckedForm, 'kinds' | 'variants'>): boolean {
    return form.kinds.length > 0 && form.variants.some(variant => variant.options.length > 0);
}

function checkLegacyKind(value: CheckedForm, context: z.RefinementCtx) {
    if (value.variationType === 'none' && value.variants.length !== 1) {
        context.addIssue({ code: 'custom', path: ['variants'], message: 'invalid' });
    }
    if (value.variationType === 'custom' && !value.variationName.bn && !value.variationName.en) {
        context.addIssue({ code: 'custom', path: ['variationName', 'bn'], message: 'required' });
    }
    for (const language of ['bn', 'en'] as const) {
        if (value.variationName[language].length > CATALOG_LIMITS.option) {
            context.addIssue({ code: 'custom', path: ['variationName', language], message: 'tooLong' });
        }
    }
    const seen = new Set<string>();
    value.variants.forEach((variant, index) => {
        if (value.variationType === 'none') return;
        const key = optionKey(variant.option);
        if (!key) {
            context.addIssue({
                code: 'custom',
                path: ['variants', index, 'option', 'bn'],
                message: 'required',
            });
        } else if (seen.has(key)) {
            context.addIssue({
                code: 'custom',
                path: ['variants', index, 'option', 'bn'],
                message: 'invalid',
            });
        } else if (Math.max(variant.option.bn.length, variant.option.en.length) > CATALOG_LIMITS.option) {
            context.addIssue({
                code: 'custom',
                path: ['variants', index, 'option', 'bn'],
                message: 'tooLong',
            });
        }
        seen.add(key);
    });
}

/**
 * Phase 29's rules: each kind has a name (a custom one) and options with different names; each
 * variation has one option of every kind, from that kind's list; no two variations are the same
 * combination; a store kind appears once.
 */
function checkKinds(value: CheckedForm, context: z.RefinementCtx) {
    const groups = new Set<string>();
    value.kinds.forEach((kind, index) => {
        if (kind.kindId) {
            if (groups.has(kind.kindId)) {
                context.addIssue({ code: 'custom', path: ['kinds', index, 'kindId'], message: 'invalid' });
            }
            groups.add(kind.kindId);
        }
        if (kind.shared && !kind.kindId) {
            context.addIssue({ code: 'custom', path: ['kinds', index, 'kindId'], message: 'required' });
        }
        if (!kind.shared && kind.type === 'custom' && !kind.name.bn && !kind.name.en) {
            context.addIssue({ code: 'custom', path: ['kinds', index, 'name', 'bn'], message: 'required' });
        }
        if (kind.options.length === 0) {
            context.addIssue({ code: 'custom', path: ['kinds', index, 'options'], message: 'required' });
        }
        const seen = new Set<string>();
        kind.options.forEach((option, optionIndex) => {
            const key = optionKey(option.name);
            const path = ['kinds', index, 'options', optionIndex, 'name', 'bn'];
            if (!key) context.addIssue({ code: 'custom', path, message: 'required' });
            else if (seen.has(key)) context.addIssue({ code: 'custom', path, message: 'invalid' });
            seen.add(key);
        });
    });
    const combinations = new Set<string>();
    value.variants.forEach((variant, index) => {
        if (variant.options.length !== value.kinds.length) {
            context.addIssue({ code: 'custom', path: ['variants', index, 'options'], message: 'invalid' });
            return;
        }
        variant.options.forEach((option, kindIndex) => {
            const key = optionKey(option);
            if (!value.kinds[kindIndex]!.options.some(candidate => optionKey(candidate.name) === key)) {
                context.addIssue({
                    code: 'custom',
                    path: ['variants', index, 'options', kindIndex],
                    message: key ? 'invalid' : 'required',
                });
            }
        });
        const combination = combinationKey(variant.options);
        if (combinations.has(combination)) {
            context.addIssue({ code: 'custom', path: ['variants', index, 'options'], message: 'invalid' });
        }
        combinations.add(combination);
    });
}

/** One key for a combination of options, e.g. `m|লাল`. */
export function combinationKey(options: Array<{ bn: string; en: string }>): string {
    return options.map(optionKey).join('|');
}

/** "M / লাল": a variation's options in one language, the other one where it has none. */
export function optionsLabel(options: Array<{ bn: string; en: string }>, language: 'bn' | 'en'): string {
    return options
        .map(option => option[language] || option.bn || option.en)
        .filter(Boolean)
        .join(' / ');
}

/** An older caller's form (phase 05's fields) as kinds: none, or one list of this product's own. */
function withKinds<T extends CheckedForm>(value: T): T {
    if (value.variationType === 'none') {
        return {
            ...value,
            kinds: [],
            variants: value.variants.map(variant => ({ ...variant, options: [] })),
        } as T;
    }
    const type = value.variationType;
    // The checks above made each variation's option different from the others'.
    const options = value.variants.map(variant => ({ optionId: null, name: { ...variant.option } }));
    return {
        ...value,
        kinds: [
            {
                kindId: null,
                shared: false,
                type,
                name: type === 'custom' ? { ...value.variationName } : { ...OWN_KIND_NAMES[type] },
                options,
            },
        ],
        variants: value.variants.map(variant => ({ ...variant, options: [{ ...variant.option }] })),
    } as T;
}

/**
 * Phase 05's fields from the kinds, for older readers: one kind as before; several as one summary
 * ("Size × Colour", "M / লাল").
 */
export function withLegacyFields<T extends CheckedForm>(value: T): T {
    const kinds = value.kinds;
    const join = (names: Array<{ bn: string; en: string }>, glue: string) => ({
        bn: names.map(name => name.bn || name.en).join(glue),
        en: names.map(name => name.en || name.bn).join(glue),
    });
    const single = kinds.length === 1 ? kinds[0]! : null;
    return {
        ...value,
        variationType: kinds.length === 0 ? 'none' : single ? single.type : 'custom',
        variationName:
            kinds.length === 0
                ? { bn: '', en: '' }
                : single
                  ? { ...single.name }
                  : join(
                        kinds.map(kind => kind.name),
                        ' × ',
                    ),
        variants: value.variants.map(variant => ({
            ...variant,
            option:
                variant.options.length === 1
                    ? { ...variant.options[0]! }
                    : variant.options.length === 0
                      ? { bn: '', en: '' }
                      : join(variant.options, ' / '),
        })),
    } as T;
}

export type ProductForm = z.output<typeof productFormSchema>;
export type ProductFormVariant = ProductForm['variants'][number];

export type ParseProductFormResult =
    { ok: true; product: ProductForm } | { ok: false; errors: SettingsFieldError[] };

export function parseProductForm(input: unknown): ParseProductFormResult {
    const result = productFormSchema.safeParse(input);
    return result.success
        ? { ok: true, product: result.data }
        : { ok: false, errors: toSettingsFieldErrors(result.error.issues) };
}

export function emptyVariant(): ProductFormVariant {
    return {
        id: null,
        option: { bn: '', en: '' },
        sku: '',
        price: 0,
        oldPrice: null,
        stock: 0,
        assetId: null,
        isDefault: false,
        enabled: true,
        allowBackorder: false,
        stockAlert: null,
        weightGrams: null,
        lengthCm: null,
        widthCm: null,
        heightCm: null,
        unitCost: null,
        options: [],
    };
}

export function emptyProductForm(): ProductForm {
    return {
        id: null,
        name: { bn: '', en: '' },
        shortDescription: { bn: '', en: '' },
        description: { bn: '', en: '' },
        enabled: true,
        status: 'published',
        brandId: null,
        unit: null,
        shippingClass: null,
        featuredAssetId: null,
        galleryAssetIds: [],
        feedbackAssetIds: [],
        youtubeUrl: '',
        featured: false,
        isNew: false,
        categoryId: null,
        delivery: { free: false, insideDhaka: null, outsideDhaka: null, surcharge: 0 },
        seo: { title: { bn: '', en: '' }, description: { bn: '', en: '' } },
        variationType: 'none',
        variationName: { bn: '', en: '' },
        kinds: [],
        variants: [{ ...emptyVariant(), isDefault: true }],
    };
}

/**
 * A URL slug from an English name: `Cotton Panjabi (Blue)` → `cotton-panjabi-blue`. Bangla-only
 * names give an empty slug; the server then makes one from the product's ID.
 */
export function slugify(input: string): string {
    return input
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80);
}
