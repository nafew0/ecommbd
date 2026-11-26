import {
    addKind,
    bulkSet,
    emptyProductForm,
    emptyVariant,
    optionKey,
    type ProductForm,
    type ProductKind,
    setCombination,
    splitCsv,
    takaToMinor,
} from '@ecommbd/shared';
import {
    DefaultSearchPlugin,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WooRestConnector } from '../../src/plugins/woo-import/rest-connector';
import { WooImportService } from '../../src/plugins/woo-import/woo-import.service';
import { WooRun } from '../../src/plugins/woo-import/entities';
import type { WooRecord } from '../../src/plugins/woo-import/helpers';
import { placePhoneOrder } from '../support/checkout';
import { waitFor } from '../support/staff';
import { addMigrationOnlyObjects, createTestConfig, testInitialData } from '../support/test-config';

registerInitializer('postgres', new PostgresInitializer());

/**
 * Kinds of variation and the matrix editor (roadmap phase 29, part A): store kinds shared by
 * products, a size × colour product with a combination switched off, bulk price and stock by row
 * and column, products made the old ways (phase 05's single kind, the WooCommerce import's two
 * groups) that open and save without losing anything, a second kind added after a sale, a
 * two-kind order through the Shop API, the CSV round trip, and WooCommerce global attributes
 * importing into the store's kinds.
 */

const PORT = 3153;
const KEY = `v1:${Buffer.alloc(32, 5).toString('base64')}`;
const config = createTestConfig(
    PORT,
    {},
    { wooImportKeys: KEY, wooPublicUrl: 'https://destination.fixture.test' },
);
config.plugins.push(DefaultSearchPlugin.init({ bufferUpdates: true }));
const { server, adminClient, shopClient } = createTestEnvironment(config);
const tk = takaToMinor;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ecommbd-kinds-'));
let phoneSuffix = 0;
const newPhone = () => `01729${String(++phoneSuffix).padStart(6, '0')}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in tests.
type Json = any;
type Name = { bn: string; en: string };

const SAVE = gql`
    mutation ($input: JSON!) {
        saveBdProduct(input: $input) {
            product
            errors {
                path
                code
            }
        }
    }
`;
const FORM = gql`
    query ($id: ID!) {
        bdProductForm(id: $id)
    }
`;
const KINDS = gql`
    {
        bdVariationKinds {
            id
            code
            name {
                bn
                en
            }
            productCount
            builtIn
            options {
                id
                code
                name {
                    bn
                    en
                }
                variantCount
            }
        }
    }
`;
const SAVE_KIND = gql`
    mutation ($input: BdVariationKindInput!) {
        saveBdVariationKind(input: $input) {
            kind {
                id
                code
                name {
                    bn
                    en
                }
                options {
                    id
                    name {
                        bn
                        en
                    }
                }
            }
            errors {
                path
                code
            }
        }
    }
`;
const DELETE_KIND = gql`
    mutation ($id: ID!) {
        deleteBdVariationKind(id: $id) {
            deleted
            productCount
        }
    }
`;
const SHOP_PRODUCT = gql`
    query ($id: ID!) {
        product(id: $id) {
            optionGroups {
                id
                name
            }
            variants {
                id
                name
                options {
                    id
                    name
                    groupId
                    customFields {
                        position
                    }
                }
            }
        }
    }
`;
const ORDER_LINES = gql`
    query ($id: ID!) {
        order(id: $id) {
            lines {
                productVariant {
                    id
                    name
                }
            }
        }
    }
`;
const PREVIEW = gql`
    mutation PreviewImport($input: [BdCsvFileInput!]!) {
        previewBdProductImport(input: $input) {
            error
            import {
                id
                created
                updated
                skipped
                failed
                lines {
                    line
                    sku
                    action
                    errors
                }
            }
        }
    }
`;

const SIZES: Name[] = [
    { bn: 'এম', en: 'M' },
    { bn: 'এল', en: 'L' },
    { bn: 'অতিরিক্ত বড় (XXL)', en: 'XXL' },
];
const COLOURS: Name[] = [
    { bn: 'লাল', en: 'Red' },
    { bn: 'গাঢ় সবুজ (জলপাই)', en: 'Olive' },
];

async function save(
    input: ProductForm,
): Promise<{ product: Json; errors: Array<{ path: string; code: string }> }> {
    return (await adminClient.query(SAVE, { input })).saveBdProduct;
}
async function saved(input: ProductForm): Promise<Json> {
    const result = await save(input);
    expect(result.errors).toEqual([]);
    return result.product;
}
const load = async (id: string): Promise<Json> => (await adminClient.query(FORM, { id })).bdProductForm;
const kinds = async (): Promise<Json[]> => (await adminClient.query(KINDS)).bdVariationKinds;
const kindNamed = async (en: string) => (await kinds()).find(kind => kind.name.en === en)!;

/** A store kind as the product form uses it, with the options named (in the kind's order). */
function storeKind(kind: Json, wanted: Name[]): ProductKind {
    return {
        kindId: kind.id,
        shared: true,
        type: kind.code === 'kind:size' ? 'size' : kind.code === 'kind:colour' ? 'colour' : 'custom',
        name: kind.name,
        options: kind.options
            .filter((option: Json) => wanted.some(name => optionKey(name) === optionKey(option.name)))
            .map((option: Json) => ({ optionId: option.id, name: option.name })),
    };
}

const labels = (form: Json) =>
    form.variants.map((variant: Json) => variant.options.map((option: Name) => option.en).join('/'));

/** A product with two option groups of its own, as the WooCommerce import made them before phase 29. */
async function importedShape(code: string, groups: Array<[string, string[]]>) {
    const { createProduct } = await adminClient.query(
        gql`
            mutation ($input: CreateProductInput!) {
                createProduct(input: $input) {
                    id
                }
            }
        `,
        {
            input: {
                translations: [
                    {
                        languageCode: 'en',
                        name: `Imported ${code}`,
                        slug: `imported-${code}`,
                        description: '',
                    },
                ],
            },
        },
    );
    const made: Array<{ id: string; options: Array<{ id: string; code: string }> }> = [];
    for (const [groupCode, options] of groups) {
        const { createProductOptionGroup } = await adminClient.query(
            gql`
                mutation ($input: CreateProductOptionGroupInput!) {
                    createProductOptionGroup(input: $input) {
                        id
                        options {
                            id
                            code
                        }
                    }
                }
            `,
            {
                input: {
                    code: groupCode,
                    translations: [{ languageCode: 'en', name: groupCode.split(':')[1] }],
                    options: options.map(name => ({
                        code: name.toLowerCase(),
                        translations: [{ languageCode: 'en', name }],
                    })),
                },
            },
        );
        await adminClient.query(
            gql`
                mutation ($productId: ID!, $optionGroupId: ID!) {
                    addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) {
                        id
                    }
                }
            `,
            { productId: createProduct.id, optionGroupId: createProductOptionGroup.id },
        );
        made.push(createProductOptionGroup);
    }
    const combos = made.reduce<Array<Array<{ id: string; code: string }>>>(
        (list, group) => list.flatMap(prefix => group.options.map(option => [...prefix, option])),
        [[]],
    );
    const { createProductVariants } = await adminClient.query(
        gql`
            mutation ($input: [CreateProductVariantInput!]!) {
                createProductVariants(input: $input) {
                    id
                }
            }
        `,
        {
            input: combos.map((options, index) => ({
                productId: createProduct.id,
                sku: `${code}-${options.map(option => option.code).join('-')}`,
                price: tk(800 + index * 10),
                stockOnHand: 10 + index,
                optionIds: options.map(option => option.id),
                translations: [
                    { languageCode: 'en', name: `Imported ${options.map(o => o.code).join(' / ')}` },
                ],
            })),
        },
    );
    return {
        productId: createProduct.id as string,
        variantIds: createProductVariants.map((v: Json) => v.id as string),
    };
}

const snapshot = (form: Json) =>
    form.variants.map((variant: Json) => [
        variant.id,
        labels({ variants: [variant] })[0],
        variant.price,
        variant.stock,
    ]);

beforeAll(async () => {
    await server.init({ initialData: testInitialData, customerCount: 0 });
    await adminClient.asSuperAdmin();
    await addMigrationOnlyObjects(server);
}, 120000);
afterAll(async () => {
    vi.restoreAllMocks();
    await server.destroy();
});

describe('store kinds of variation', () => {
    it('starts with Size and Colour, empty', async () => {
        expect((await kinds()).map(kind => [kind.code, kind.name, kind.builtIn, kind.options])).toEqual([
            ['kind:size', { bn: 'সাইজ', en: 'Size' }, true, []],
            ['kind:colour', { bn: 'রং', en: 'Colour' }, true, []],
        ]);
    });

    it('adds options in order, renames and reorders them, and refuses a name another kind has', async () => {
        const size = await kindNamed('Size');
        const first = (
            await adminClient.query(SAVE_KIND, {
                input: {
                    id: size.id,
                    name: size.name,
                    options: [...SIZES].reverse().map(name => ({ name })),
                },
            })
        ).saveBdVariationKind;
        expect(first.errors).toEqual([]);
        // Put back in the order a shop wants: M, L, XXL (by ID, so each keeps its variations).
        const byEnglish = new Map(first.kind.options.map((option: Json) => [option.name.en, option.id]));
        const reordered = (
            await adminClient.query(SAVE_KIND, {
                input: {
                    id: size.id,
                    name: size.name,
                    options: SIZES.map(name => ({ id: byEnglish.get(name.en), name })),
                },
            })
        ).saveBdVariationKind;
        expect(reordered.kind.options.map((option: Json) => option.name.bn)).toEqual(
            SIZES.map(name => name.bn),
        );
        expect(reordered.kind.options.map((option: Json) => option.id)).toEqual(
            SIZES.map(name => byEnglish.get(name.en)),
        );
        const colour = await kindNamed('Colour');
        expect(
            (
                await adminClient.query(SAVE_KIND, {
                    input: { id: colour.id, name: colour.name, options: COLOURS.map(name => ({ name })) },
                })
            ).saveBdVariationKind.errors,
        ).toEqual([]);
        const taken = await adminClient.query(SAVE_KIND, {
            input: { name: { bn: 'রঙ', en: 'color' }, options: [] },
        });
        expect(taken.saveBdVariationKind.errors).toEqual([{ path: 'name.bn', code: 'taken' }]);
        const duplicate = await adminClient.query(SAVE_KIND, {
            input: {
                name: { bn: 'কাপড়', en: 'Fabric' },
                options: [{ name: { bn: 'সুতি', en: 'Cotton' } }, { name: { bn: '', en: 'cotton' } }],
            },
        });
        expect(duplicate.saveBdVariationKind.errors).toEqual([
            { path: 'options.1.name.bn', code: 'invalid' },
        ]);
    });

    it('creates, renames and deletes a kind nobody uses, and records it in the activity log', async () => {
        const made = (
            await adminClient.query(SAVE_KIND, {
                input: {
                    name: { bn: 'কাপড়', en: 'Fabric' },
                    options: [{ name: { bn: 'সুতি', en: 'Cotton' } }],
                },
            })
        ).saveBdVariationKind.kind;
        expect(made.code).toBe('kind:fabric');
        const renamed = (
            await adminClient.query(SAVE_KIND, {
                input: {
                    id: made.id,
                    name: { bn: 'কাপড়ের ধরন', en: 'Material' },
                    options: [{ id: made.options[0].id, name: { bn: 'সুতি', en: 'Cotton' } }],
                },
            })
        ).saveBdVariationKind.kind;
        expect(renamed).toMatchObject({ code: 'kind:fabric', name: { bn: 'কাপড়ের ধরন', en: 'Material' } });
        expect((await adminClient.query(DELETE_KIND, { id: made.id })).deleteBdVariationKind).toEqual({
            deleted: true,
            productCount: 0,
        });
        expect((await kinds()).some(kind => kind.id === made.id)).toBe(false);
        const entries = await waitFor(
            async () =>
                (
                    await adminClient.query(
                        gql`
                            query ($filter: BdActivityFilter) {
                                bdActivityLog(filter: $filter, take: 50) {
                                    items {
                                        action
                                        entityType
                                        entityId
                                        after
                                    }
                                }
                            }
                        `,
                        { filter: { action: 'settings.changed' } },
                    )
                ).bdActivityLog.items.filter((item: Json) => item.entityType === 'VariationKind'),
            // The activity log is written after the change: wait for the delete's own entry.
            (items: Json[]) => items.length >= 3 && items.some((item: Json) => item.after?.deleted === true),
        );
        expect(entries.some((entry: Json) => entry.after?.deleted === true)).toBe(true);
    });
});

describe('a size × colour product', () => {
    let product: Json;

    it('is made with XXL in olive switched off (never created)', async () => {
        const size = storeKind(await kindNamed('Size'), SIZES);
        const colour = storeKind(await kindNamed('Colour'), COLOURS);
        const variants = SIZES.flatMap((s, si) =>
            COLOURS.filter((_, ci) => !(si === 2 && ci === 1)).map((c, ci) => ({
                ...emptyVariant(),
                options: [s, c],
                price: tk(1000 + si * 100),
                stock: 5 + si + ci,
                sku: `SC-${s.en}-${c.en}`,
                isDefault: si === 0 && ci === 0,
            })),
        );
        product = await saved({
            ...emptyProductForm(),
            name: { bn: 'সুতি টি-শার্ট', en: 'Cotton T-shirt' },
            kinds: [size, colour],
            variants,
        });
        expect(product.kinds.map((kind: Json) => [kind.shared, kind.type, kind.name.en])).toEqual([
            [true, 'size', 'Size'],
            [true, 'colour', 'Colour'],
        ]);
        expect(labels(product)).toEqual(['M/Red', 'M/Olive', 'L/Red', 'L/Olive', 'XXL/Red']);
        // Older readers still get one line per variation.
        expect(product.variationType).toBe('custom');
        expect(product.variants[4].option).toEqual({ bn: 'অতিরিক্ত বড় (XXL) / লাল', en: 'XXL / Red' });
        const { product: shop } = await shopClient.query(SHOP_PRODUCT, { id: product.id });
        expect(shop.optionGroups.map((group: Json) => group.name)).toEqual(['সাইজ', 'রং']);
        expect(shop.variants.find((v: Json) => v.id === product.variants[1].id).name).toBe(
            'সুতি টি-শার্ট - এম / গাঢ় সবুজ (জলপাই)',
        );
        expect((await kindNamed('Size')).productCount).toBe(1);
    });

    it('switches a saved combination off: kept with its stock and price, but not for sale', async () => {
        const form = setCombination(await load(product.id), [SIZES[1]!, COLOURS[1]!], false);
        const after = await saved(form);
        const lOlive = after.variants.find((v: Json) => labels({ variants: [v] })[0] === 'L/Olive');
        expect(lOlive).toMatchObject({ id: product.variants[3].id, enabled: false, stock: 7 });
        const { product: shop } = await shopClient.query(SHOP_PRODUCT, { id: product.id });
        expect(shop.variants.map((v: Json) => v.id)).not.toContain(lOlive.id);
        product = after;
    });

    it('sets price and stock for one row, then one column', async () => {
        let form: ProductForm = await load(product.id);
        form = bulkSet(form, { kind: 0, option: 'm' }, { price: tk(1150) });
        form = bulkSet(form, { kind: 1, option: 'red' }, { stock: 20 });
        const after = await saved(form);
        expect(snapshot(after).map((row: Json[]) => row.slice(1))).toEqual([
            ['M/Red', tk(1150), 20],
            ['M/Olive', tk(1150), 6],
            ['L/Red', tk(1100), 20],
            // Switched off: no bulk change touches it.
            ['L/Olive', tk(1100), 7],
            ['XXL/Red', tk(1200), 20],
        ]);
        product = after;
    });

    it('sells: a two-kind variation is ordered through the Shop API with both options in its name', async () => {
        const placed = await placePhoneOrder(shopClient, {
            phone: newPhone(),
            variantId: product.variants[1].id,
        });
        const { order } = await adminClient.query(ORDER_LINES, { id: placed.id });
        expect(order.lines.map((line: Json) => line.productVariant)).toEqual([
            { id: product.variants[1].id, name: 'সুতি টি-শার্ট - এম / গাঢ় সবুজ (জলপাই)' },
        ]);
    });

    it('refuses to delete a kind or an option in use, saying how many use it', async () => {
        const size = await kindNamed('Size');
        expect((await adminClient.query(DELETE_KIND, { id: size.id })).deleteBdVariationKind).toEqual({
            deleted: false,
            productCount: 1,
        });
        const withoutM = await adminClient.query(SAVE_KIND, {
            input: {
                id: size.id,
                name: size.name,
                options: size.options
                    .filter((o: Json) => o.name.en !== 'M')
                    .map((o: Json) => ({ id: o.id, name: o.name })),
            },
        });
        expect(withoutM.saveBdVariationKind.errors).toEqual([{ path: 'options', code: 'inUse' }]);
        expect((await kindNamed('Size')).options.find((o: Json) => o.name.en === 'M').variantCount).toBe(2);
    });

    it('refuses a kind or option that is not the store’s or the product’s', async () => {
        const form: ProductForm = await load(product.id);
        const bad = { ...form, kinds: [{ ...form.kinds[0]!, kindId: 'T_9999' }, form.kinds[1]!] };
        expect((await save(bad)).errors).toEqual([{ path: 'kinds.0.kindId', code: 'notFound' }]);
        const twice = {
            ...form,
            variants: [...form.variants, { ...form.variants[0]!, id: null, sku: '' }],
        };
        expect((await save(twice)).errors).toContainEqual({ path: 'variants.5.options', code: 'invalid' });
    });

    it('round-trips through the product CSV, with both kinds’ columns', async () => {
        const csv: string = (
            await adminClient.query(gql`
                {
                    bdProductsCsv
                }
            `)
        ).bdProductsCsv;
        const cells = splitCsv(csv.replace(/^\uFEFF/, ''))!;
        const header = cells[0]!;
        const at = (name: string) => header.indexOf(name);
        const lines = cells.slice(1).filter(line => line[at('sku')]?.startsWith('SC-'));
        expect(
            lines.map(line => [
                line[at('variation')],
                line[at('option_en')],
                line[at('variation_2')],
                line[at('option_2_bn')],
            ]),
        ).toEqual([
            ['size', 'M', 'colour', 'লাল'],
            ['size', 'M', 'colour', 'গাঢ় সবুজ (জলপাই)'],
            ['size', 'L', 'colour', 'লাল'],
            ['size', 'L', 'colour', 'গাঢ় সবুজ (জলপাই)'],
            ['size', 'XXL', 'colour', 'লাল'],
        ]);
        const file = path.join(tmp, 'two-kinds.csv');
        fs.writeFileSync(file, csv);
        const preview = async (upload: string) =>
            (
                await adminClient.fileUploadMutation({
                    mutation: PREVIEW,
                    filePaths: [upload],
                    mapVariables: () => ({ input: [{ file: null }] }),
                })
            ).previewBdProductImport;
        const same = await preview(file);
        expect(same.error).toBeNull();
        expect(same.import).toMatchObject({ created: 0, updated: 0, failed: 0 });
        // A new combination by its options (XXL in olive) and a price change by SKU.
        // Only the columns the file means to change (an empty cell would empty the field).
        const columns = [
            'sku',
            'slug',
            'variation',
            'option_bn',
            'option_en',
            'variation_2',
            'option_2_bn',
            'option_2_en',
            'price',
            'stock',
        ];
        const quote = (cell: string) => (/[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
        const row = (values: Record<string, string>) =>
            columns.map(name => quote(values[name] ?? '')).join(',');
        const changes = [
            columns.join(','),
            row({
                sku: 'SC-M-Red',
                variation: 'size',
                option_bn: SIZES[0]!.bn,
                option_en: 'M',
                variation_2: 'colour',
                option_2_bn: COLOURS[0]!.bn,
                option_2_en: 'Red',
                price: '1199',
                stock: '20',
            }),
            row({
                sku: 'SC-XXL-Olive',
                slug: 'cotton-t-shirt',
                variation: 'size',
                option_bn: SIZES[2]!.bn,
                option_en: 'XXL',
                variation_2: 'colour',
                option_2_bn: COLOURS[1]!.bn,
                option_2_en: 'Olive',
                price: '1250',
                stock: '3',
            }),
        ].join('\n');
        const changed = path.join(tmp, 'two-kinds-change.csv');
        fs.writeFileSync(changed, changes);
        const result = await preview(changed);
        expect(result.import.lines.map((line: Json) => [line.sku, line.action, line.errors])).toEqual([
            ['SC-M-Red', 'update', []],
            ['SC-XXL-Olive', 'update', []],
        ]);
        await adminClient.query(
            gql`
                mutation ($id: ID!) {
                    startBdProductImport(id: $id) {
                        id
                    }
                }
            `,
            { id: result.import.id },
        );
        const done = await waitFor(
            async () =>
                (
                    await adminClient.query(
                        gql`
                            query ($id: ID!) {
                                bdProductImport(id: $id) {
                                    status
                                }
                            }
                        `,
                        { id: result.import.id },
                    )
                ).bdProductImport.status,
            status => status === 'done' || status === 'failed',
            300,
        );
        expect(done).toBe('done');
        const after = await load(product.id);
        expect(snapshot(after).map((line: Json[]) => line.slice(1))).toEqual([
            ['M/Red', tk(1199), 20],
            ['M/Olive', tk(1150), 6],
            ['L/Red', tk(1100), 20],
            ['L/Olive', tk(1100), 7],
            ['XXL/Red', tk(1200), 20],
            ['XXL/Olive', tk(1250), 3],
        ]);
        expect(after.variants.slice(0, 5).map((v: Json) => v.id)).toEqual(
            product.variants.map((v: Json) => v.id),
        );
    });
});

describe('products made the old ways', () => {
    it('opens and saves a phase 05 single-kind product unchanged, and it still sells', async () => {
        const legacy = await saved({
            ...emptyProductForm(),
            name: { bn: 'পুরনো পাঞ্জাবি', en: 'Old Panjabi' },
            variationType: 'size',
            variants: ['M', 'L'].map((size, index) => ({
                ...emptyVariant(),
                option: { bn: size, en: size },
                price: tk(900 + index * 50),
                stock: 4 + index,
                isDefault: index === 0,
            })),
        });
        expect(legacy.kinds).toEqual([
            {
                kindId: expect.any(String),
                shared: false,
                type: 'size',
                name: { bn: 'সাইজ', en: 'Size' },
                options: [
                    { optionId: expect.any(String), name: { bn: 'M', en: 'M' } },
                    { optionId: expect.any(String), name: { bn: 'L', en: 'L' } },
                ],
            },
        ]);
        const opened = await load(legacy.id);
        expect(opened).toEqual(legacy);
        const again = await saved(opened);
        expect(snapshot(again)).toEqual(snapshot(legacy));
        expect(again.kinds[0].kindId).toBe(legacy.kinds[0].kindId);
        // An older caller's own edit (phase 05's fields only) still works the old way.
        const old = await saved({
            ...again,
            kinds: [],
            variants: again.variants.map((v: Json) => ({ ...v, options: [], price: v.price + tk(10) })),
        });
        expect(snapshot(old).map((row: Json[]) => [row[0], row[2]])).toEqual(
            snapshot(legacy).map((row: Json[]) => [row[0], row[2] + tk(10)]),
        );
        expect(old.kinds[0].kindId).toBe(legacy.kinds[0].kindId);
        const placed = await placePhoneOrder(shopClient, {
            phone: newPhone(),
            variantId: legacy.variants[0].id,
        });
        expect(placed.state).toBeTruthy();
    });

    it('opens a product with two groups of its own (WooCommerce before phase 29) and saves it without losing anything', async () => {
        const { productId, variantIds } = await importedShape('two', [
            ['woo-1-11:size', ['M', 'L']],
            ['woo-1-11:colour', ['Red', 'Blue']],
        ]);
        const form = await load(productId);
        expect(
            form.kinds.map((kind: Json) => [
                kind.shared,
                kind.type,
                kind.options.map((o: Json) => o.name.en),
            ]),
        ).toEqual([
            [false, 'size', ['M', 'L']],
            [false, 'colour', ['Red', 'Blue']],
        ]);
        expect(form.variants.map((v: Json) => v.options.map((o: Name) => o.en).join('/'))).toEqual([
            'M/Red',
            'M/Blue',
            'L/Red',
            'L/Blue',
        ]);
        const after = await saved(form);
        expect(after.variants.map((v: Json) => v.id)).toEqual(variantIds);
        expect(snapshot(after)).toEqual(snapshot(form));
        expect(after.kinds.map((kind: Json) => kind.kindId)).toEqual(
            form.kinds.map((kind: Json) => kind.kindId),
        );
    });

    it('keeps an imported product’s single own group (it used to replace every variation)', async () => {
        const { productId, variantIds } = await importedShape('one', [['woo-1-12:size', ['M', 'L']]]);
        const form = await load(productId);
        const after = await saved(form);
        expect(after.variants.map((v: Json) => v.id)).toEqual(variantIds);
        expect(snapshot(after)).toEqual(snapshot(form));
    });

    it('adds a second kind after a sale: the sold variation keeps its ID, stock, price and order', async () => {
        const product = await saved({
            ...emptyProductForm(),
            name: { bn: 'লুঙ্গি', en: 'Lungi' },
            variationType: 'size',
            variants: SIZES.slice(0, 2).map((size, index) => ({
                ...emptyVariant(),
                option: size,
                price: tk(450 + index * 50),
                stock: 6,
                isDefault: index === 0,
            })),
        });
        const placed = await placePhoneOrder(shopClient, {
            phone: newPhone(),
            variantId: product.variants[0].id,
        });
        const sold = await load(product.id);
        // The merchant adds Colour (red for what exists), then switches on M and L in olive.
        let form = addKind(sold, storeKind(await kindNamed('Colour'), COLOURS));
        form = setCombination(form, [SIZES[0]!, COLOURS[1]!], true, { price: tk(480) });
        form = setCombination(form, [SIZES[1]!, COLOURS[1]!], true, { price: tk(520) });
        const after = await saved(form);
        expect(snapshot(after)).toEqual([
            [sold.variants[0].id, 'M/Red', tk(450), sold.variants[0].stock],
            [sold.variants[1].id, 'L/Red', tk(500), 6],
            [expect.any(String), 'M/Olive', tk(480), 0],
            [expect.any(String), 'L/Olive', tk(520), 0],
        ]);
        const { order } = await adminClient.query(ORDER_LINES, { id: placed.id });
        expect(order.lines[0].productVariant).toEqual({ id: sold.variants[0].id, name: 'লুঙ্গি - এম / লাল' });
        expect((await kindNamed('Colour')).productCount).toBe(2);
    });
});

describe('WooCommerce variable products with several attributes', () => {
    let ctx: RequestContext;
    let migration: WooImportService;
    let sourceId: number;
    const fixture = JSON.parse(
        fs.readFileSync(path.join(__dirname, '../fixtures/woo/wordpress-export.json'), 'utf8'),
    ) as Record<string, WooRecord[]>;
    /** The fixture's size × colour shirt, with WooCommerce's global (store-wide) attributes. */
    const global = (id: number, slug: string): WooRecord => {
        const shirt = structuredClone(fixture.products.find(row => row.id === 11)!);
        const attributeIds: Record<string, number> = { Size: 1, Colour: 2 };
        const named = (name: string) => (name === 'Colour' ? 'Color' : name);
        return {
            ...shirt,
            id,
            slug,
            sku: `G-${id}`,
            name: `Global shirt ${id}`,
            permalink: `https://woo.fixture.test/item/${slug}/`,
            attributes: shirt.attributes.map((attribute: WooRecord) => ({
                ...attribute,
                id: attributeIds[attribute.name],
                name: named(attribute.name),
            })),
            _variations: shirt._variations.map((variation: WooRecord, index: number) => ({
                ...variation,
                id: id * 10 + index,
                sku: `G-${id}-${index}`,
                attributes: variation.attributes.map((attribute: WooRecord) => ({
                    ...attribute,
                    id: attributeIds[attribute.name],
                    name: named(attribute.name),
                })),
            })),
        };
    };
    const products = [
        fixture.products.find(row => row.id === 11)!,
        global(21, 'global-shirt'),
        global(31, 'global-shirt-2'),
    ];

    async function importOnce() {
        for (const mode of ['dryRun', 'import'] as const) {
            const run = await migration.start(ctx, sourceId, mode, true);
            await migration.process(Number(run.id), ctx).catch(() => undefined);
            const done = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(WooRun)
                .findOneByOrFail({ id: run.id });
            expect(['completed', 'needsReview']).toContain(done.status);
        }
    }
    async function productBySlug(slug: string): Promise<Json> {
        const { product } = await adminClient.query(
            gql`
                query ($slug: String!) {
                    product(slug: $slug) {
                        id
                        optionGroups {
                            id
                            code
                        }
                    }
                }
            `,
            { slug },
        );
        return product;
    }

    beforeAll(async () => {
        migration = server.app.get(WooImportService);
        await migration['queue'].stop();
        const user = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(User)
            .findOneOrFail({ where: { identifier: 'superadmin' }, relations: { roles: { channels: true } } });
        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin', user });
        vi.spyOn(WooRestConnector.prototype, 'inspectSettings').mockResolvedValue(
            fixture.settings[0] as never,
        );
        const feed: Record<string, WooRecord[]> = { products };
        vi.spyOn(WooRestConnector.prototype, 'page').mockImplementation(async (kind, offset, size) => ({
            records: structuredClone((feed[kind] ?? []).slice(offset, offset + size)),
            size,
            total: (feed[kind] ?? []).length,
        }));
        vi.spyOn(WooRestConnector.prototype, 'children').mockImplementation(async endpoint => {
            const [kind, id, child] = endpoint.split('/');
            const row = (feed[kind!] ?? []).find(r => r.id === Number(id));
            return structuredClone(child === 'variations' ? (row?._variations ?? []) : []);
        });
        const source = await migration.connect(ctx, {
            url: 'https://woo.fixture.test',
            key: 'ck_' + 'a'.repeat(40),
            secret: 'cs_' + 'b'.repeat(40),
            imageHosts: [],
            pricesIncludeTax: true,
            weightUnit: 'kg',
        });
        sourceId = Number(source.id);
    });

    it('puts global attributes into the store’s kinds (shared options), and keeps a product’s own attributes its own', async () => {
        await importOnce();
        const before = await kinds();
        const size = before.find(kind => kind.code === 'kind:size')!;
        const colour = before.find(kind => kind.code === 'kind:colour')!;
        // "Color" found the built-in Colour; "লাল" is its Red (by the Bangla name); Blue is new, at the end.
        expect(size.options.map((o: Json) => o.name.en)).toEqual(['M', 'L', 'XXL']);
        expect(colour.options.map((o: Json) => o.name.en)).toEqual(['Red', 'Olive', 'Blue']);
        const first = await productBySlug('global-shirt');
        const second = await productBySlug('global-shirt-2');
        expect(first.optionGroups.map((g: Json) => g.code).sort()).toEqual(['kind:colour', 'kind:size']);
        expect(second.optionGroups.map((g: Json) => g.id).sort()).toEqual(
            first.optionGroups.map((g: Json) => g.id).sort(),
        );
        const local = await productBySlug('fixture-shirt');
        expect(local.optionGroups.every((g: Json) => g.code.startsWith('woo-'))).toBe(true);
        // It opens in the matrix editor as two store kinds, every combination on.
        const form = await load(first.id);
        expect(form.kinds.map((kind: Json) => [kind.shared, kind.type])).toEqual([
            [true, 'size'],
            [true, 'colour'],
        ]);
        expect(form.variants.map((v: Json) => v.options.map((o: Name) => o.en).join('/'))).toEqual([
            'M/Red',
            'M/Blue',
            'L/Red',
            'L/Blue',
        ]);
        // Imported again: no kind or option is made twice, and the products are as they were.
        await importOnce();
        expect(await kinds()).toEqual(before.map(kind => ({ ...kind, productCount: expect.any(Number) })));
        expect((await productBySlug('global-shirt')).optionGroups).toEqual(first.optionGroups);
        expect((await load(first.id)).variants.map((v: Json) => v.id)).toEqual(
            form.variants.map((v: Json) => v.id),
        );
    });
});
