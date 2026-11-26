import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import gql from 'graphql-tag';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BdReview } from '../../src/plugins/bd-reviews';
import { createStaff, DEFAULT_ROLES, type DefaultRole, forbidden, roleIds, staffApi } from '../support/staff';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

registerInitializer('postgres', new PostgresInitializer());

/**
 * The media library (roadmap phase 29): the list (newest first, search by file name and by the
 * description in Bangla or English, "not used", paging), the description saved on the picture and
 * shown on the Shop API, where a picture is used (each kind of place), deleting (straight away when
 * unused, asked first when used, then taken off every place; never a logo), and who may do what.
 * The admin screens and the storefront's alt text are tested in tests/browser/media-library.spec.ts.
 */

const PORT = 3154;
const config = createTestConfig(PORT);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const api = staffApi(PORT);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in tests.
type Json = any;

const tokens = {} as Record<DefaultRole, string>;
const as = (role: DefaultRole, query: string, variables: Record<string, unknown> = {}) =>
    api.call(query, variables, tokens[role], 'en');

const ITEM = 'id name preview width height fileSize mimeType createdAt alt { bn en } status usageCount';
const LIBRARY = gql`
    query ($search: String, $unused: Boolean, $skip: Int, $take: Int) {
        bdMediaLibrary(search: $search, unused: $unused, skip: $skip, take: $take) {
            totalItems
            items { ${ITEM} }
        }
    }
`;
const DETAILS = gql`
    query ($id: ID!) {
        bdMedia(id: $id) {
            item { ${ITEM} }
            uses { kind ref name }
        }
    }
`;
const SET_ALT = `mutation ($id: ID!, $alt: BdMediaAltInput!) { updateBdMediaAlt(id: $id, alt: $alt) { id alt { bn en } } }`;
const DELETE = `mutation ($id: ID!, $confirm: Boolean) {
    deleteBdMedia(id: $id, confirm: $confirm) { deleted error uses { kind ref name } }
}`;

/** A small picture of one colour (each colour is a different picture). */
const picture = (colour: string, width = 120, height = 90) =>
    sharp({ create: { width, height, channels: 3, background: colour } })
        .png()
        .toBuffer();

/** A GraphQL multipart upload as the admin sends it: the one way pictures arrive (phase 09). */
async function upload(data: Buffer, fileName: string, token = adminClient.getAuthToken()) {
    const form = new FormData();
    form.append(
        'operations',
        JSON.stringify({
            query: `mutation ($input: [CreateAssetInput!]!) { createAssets(input: $input) { ... on Asset { id } } }`,
            variables: { input: [{ file: null }] },
        }),
    );
    form.append('map', JSON.stringify({ 0: ['variables.input.0.file'] }));
    form.append('0', new Blob([new Uint8Array(data)], { type: 'image/png' }), fileName);
    const response = await fetch(`http://localhost:${PORT}/admin-api`, {
        method: 'POST',
        body: form,
        headers: { authorization: `Bearer ${token}`, 'apollo-require-preflight': 'true' },
    });
    return (await response.json()) as {
        data?: { createAssets: Array<{ id?: string }> };
        errors?: Array<{ extensions?: { code?: string } }>;
    };
}

async function uploaded(colour: string, fileName: string): Promise<string> {
    const body = await upload(await picture(colour), fileName);
    const id = body.data?.createAssets[0]?.id;
    if (!id) throw new Error(`Upload refused: ${JSON.stringify(body)}`);
    return id;
}

const raw = (id: string) => Number(id.replace(/^T_/, ''));
/**
 * An ID inside JSON input as a live store stores it. Vendure encodes only typed IDs; the brand, store
 * settings and sales page settings keep the asset ID as sent, and a live store's IDs are plain
 * numbers (the tests' `T_` encoding exists only here).
 */
const stored = (id: string) => String(raw(id));
const sql = (query: string, parameters: unknown[] = []) =>
    server.app.get(TransactionalConnection).rawConnection.query(query, parameters) as Promise<Json[]>;
const image = (id: string) => ({ assetId: id, preview: '' });

async function details(id: string) {
    return (await adminClient.query(DETAILS, { id })).bdMedia as Json;
}

async function library(variables: Record<string, unknown> = {}) {
    return (await adminClient.query(LIBRARY, variables)).bdMediaLibrary as {
        totalItems: number;
        items: Json[];
    };
}

/** Saves and publishes a layout's sections through the editor's own calls. */
async function publishLayout(type: string, document: Json, pageId?: string) {
    const { bdPageLayout } = await adminClient.query(
        gql`
            query ($type: String!, $pageId: ID) {
                bdPageLayout(type: $type, pageId: $pageId) {
                    id
                    draftRevision
                    publishedVersion
                }
            }
        `,
        { type, pageId },
    );
    const saved = await adminClient.query(
        gql`
            mutation ($layoutId: ID!, $document: JSON!, $baseRevision: Int!) {
                saveBdLayoutDraft(layoutId: $layoutId, document: $document, baseRevision: $baseRevision) {
                    errors {
                        code
                    }
                }
            }
        `,
        { layoutId: bdPageLayout.id, document, baseRevision: bdPageLayout.draftRevision },
    );
    expect(saved.saveBdLayoutDraft.errors).toEqual([]);
    await adminClient.query(
        gql`
            mutation ($layoutId: ID!, $baseVersion: Int!) {
                publishBdLayout(layoutId: $layoutId, baseVersion: $baseVersion) {
                    errors {
                        code
                    }
                }
            }
        `,
        { layoutId: bdPageLayout.id, baseVersion: bdPageLayout.publishedVersion },
    );
    return bdPageLayout.id as string;
}

/** One picture per place, so each use can be checked on its own. */
const PLACES = [
    'main',
    'gallery',
    'feedback',
    'variant',
    'category',
    'brand',
    'review',
    'home',
    'page',
    'salesSection',
    'salesShare',
    'saved',
    'header',
    'storeLogo',
    'invoiceLogo',
] as const;
type Place = (typeof PLACES)[number];
const places = {} as Record<Place, string>;
let categoryId: string;
let brandId: string;
let pageId: string;
let salesPageId: string;
let reviewId: number;
let savedSectionId: string;

beforeAll(async () => {
    await server.init({ initialData: testInitialData, productsCsvPath: testProductsCsvPath });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const ids = await roleIds(adminClient);
    for (const role of DEFAULT_ROLES) {
        await createStaff(adminClient, {
            name: role,
            email: `${role}@media.example.com`,
            roleId: ids[role]!,
        });
        tokens[role] = (await api.signIn(`${role}@media.example.com`))!;
        expect(tokens[role]).toBeTruthy();
    }
}, 240_000);

afterAll(async () => {
    await server.destroy();
});

describe('the library list', () => {
    let first: string;
    let second: string;
    let third: string;

    beforeAll(async () => {
        first = await uploaded('#c33', 'red-saree.png');
        second = await uploaded('#3a3', 'green-panjabi.png');
        third = await uploaded('#33c', 'blue-ghee-jar.png');
        // A receipt (accounts, phase 53): a private paper, not a shop picture.
        const receipt = await uploaded('#999', 'electricity-bill.png');
        await sql(
            `INSERT INTO "bd_expense" ("day", "headId", "amount", "accountId", "note", "receiptAssetId")
             VALUES ('2026-11-26', 1, 1000, 1, '', $1)`,
            [raw(receipt)],
        );
    });

    it('lists every picture newest first, without receipts and bills', async () => {
        const { items, totalItems } = await library();
        expect(items.map(item => item.id)).toEqual([third, second, first]);
        expect(totalItems).toBe(3);
        expect(items[0]).toMatchObject({
            name: 'blue-ghee-jar.png',
            mimeType: 'image/png',
            width: 120,
            height: 90,
            alt: { bn: '', en: '' },
            usageCount: 0,
        });
        expect(items[0].fileSize).toBeGreaterThan(0);
        expect(items[0].preview).toMatch(/preview\/.+__preview\.png$/);
    });

    it('pages through the list', async () => {
        const page = await library({ skip: 1, take: 1 });
        expect(page.totalItems).toBe(3);
        expect(page.items.map(item => item.id)).toEqual([second]);
    });

    it('searches file names and descriptions, Bangla too', async () => {
        await adminClient.query(gql(SET_ALT), {
            id: first,
            alt: { bn: 'লাল জামদানি শাড়ি', en: 'Red Jamdani saree' },
        });
        expect((await library({ search: 'PANJABI' })).items.map(item => item.id)).toEqual([second]);
        expect((await library({ search: 'জামদানি' })).items.map(item => item.id)).toEqual([first]);
        expect((await library({ search: 'jamdani' })).items.map(item => item.id)).toEqual([first]);
        // LIKE's own characters are searched as themselves.
        expect((await library({ search: '%' })).totalItems).toBe(0);
        expect((await library({ search: 'বিল' })).totalItems).toBe(0);
    });
});

describe('the description (alt text)', () => {
    it('is cleaned, saved on the picture and given to the storefront', async () => {
        const id = await uploaded('#a5a', 'honey.png');
        const { updateBdMediaAlt } = await adminClient.query(gql(SET_ALT), {
            id,
            alt: { bn: '  খাঁটি   সুন্দরবনের\nমধু  ', en: `Pure honey ${'x'.repeat(300)}` },
        });
        expect(updateBdMediaAlt.alt.bn).toBe('খাঁটি সুন্দরবনের মধু');
        expect(updateBdMediaAlt.alt.en).toHaveLength(250);
        await adminClient.query(
            gql`
                mutation ($id: ID!, $asset: ID!) {
                    updateProduct(input: { id: $id, featuredAssetId: $asset, assetIds: [$asset] }) {
                        id
                    }
                }
            `,
            { id: 'T_2', asset: id },
        );
        const { product } = await shopClient.query(gql`
            {
                product(id: "T_2") {
                    featuredAsset {
                        customFields {
                            altBn
                            altEn
                        }
                    }
                }
            }
        `);
        expect(product.featuredAsset.customFields.altBn).toBe('খাঁটি সুন্দরবনের মধু');
        expect(product.featuredAsset.customFields.altEn).toMatch(/^Pure honey x+$/);
    });

    it('is not found for a picture that is not in the library', async () => {
        const answer = await adminClient.query(gql(SET_ALT), { id: 'T_99999', alt: { bn: 'ক', en: 'a' } });
        expect(answer.updateBdMediaAlt).toBeNull();
    });
});

describe('where a picture is used', () => {
    beforeAll(async () => {
        for (const [index, place] of PLACES.entries()) {
            const colour = (0x204060 + index * 0x0a0b0c).toString(16).padStart(6, '0').slice(-6);
            places[place] = await uploaded(`#${colour}`, `${place}.png`);
        }
        // A product: main photo, gallery and customer feedback; its variation has its own photo.
        await adminClient.query(
            gql`
                mutation ($main: ID!, $gallery: ID!, $feedback: ID!, $variant: ID!) {
                    updateProduct(
                        input: {
                            id: "T_1"
                            featuredAssetId: $main
                            assetIds: [$main, $gallery]
                            customFields: { feedbackAssetsIds: [$feedback] }
                        }
                    ) {
                        id
                    }
                    updateProductVariants(
                        input: [{ id: "T_1", featuredAssetId: $variant, assetIds: [$variant] }]
                    ) {
                        id
                    }
                }
            `,
            {
                main: places.main,
                gallery: places.gallery,
                feedback: places.feedback,
                variant: places.variant,
            },
        );
        const { createCollection } = await adminClient.query(
            gql`
                mutation ($asset: ID!) {
                    createCollection(
                        input: {
                            featuredAssetId: $asset
                            assetIds: [$asset]
                            translations: [
                                { languageCode: en, name: "Sarees", slug: "sarees", description: "" }
                            ]
                            filters: []
                        }
                    ) {
                        id
                    }
                }
            `,
            { asset: places.category },
        );
        categoryId = createCollection.id;
        const { saveBdBrand } = await adminClient.query(
            gql`
                mutation ($input: JSON!) {
                    saveBdBrand(input: $input) {
                        brand {
                            id
                        }
                    }
                }
            `,
            { input: { name: { bn: 'আড়ং', en: 'Aarong' }, logoAssetId: stored(places.brand) } },
        );
        brandId = saveBdBrand.brand.id;
        const review = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(BdReview)
            .save(
                new BdReview({
                    productId: 1,
                    orderId: null,
                    rating: 5,
                    text: 'ভালো',
                    name: 'রহিম',
                    phone: null,
                    status: 'approved',
                    holdReasons: [],
                    verified: false,
                    source: 'staff',
                    sourceKey: null,
                    assetIds: [raw(places.review)],
                    reviewedAt: new Date(),
                }),
            );
        reviewId = Number(review.id);
        await publishLayout('home', {
            sections: [{ uid: 'hero1', type: 'hero', settings: { image: image(places.home) }, blocks: [] }],
        });
        const { saveBdPage } = await adminClient.query(
            gql`
                mutation ($input: JSON!) {
                    saveBdPage(input: $input) {
                        page {
                            id
                        }
                    }
                }
            `,
            {
                input: {
                    enabled: true,
                    translations: {
                        bn: { title: 'আমাদের কথা', slug: '', body: '', seoTitle: '', seoDescription: '' },
                        en: { title: 'About us', slug: '', body: '', seoTitle: '', seoDescription: '' },
                    },
                },
            },
        );
        pageId = saveBdPage.page.id;
        await publishLayout(
            'page',
            {
                sections: [
                    {
                        uid: 'iwt1',
                        type: 'image-with-text',
                        settings: { image: image(places.page) },
                        blocks: [],
                    },
                ],
            },
            pageId,
        );
        await publishLayout('header', {
            sections: [
                { uid: 'pc', type: 'page-content', settings: {}, blocks: [] },
                { uid: 'b1', type: 'banner', settings: { image: image(places.header) }, blocks: [] },
            ],
        });
        const { createBdSalesPage } = await adminClient.query(gql`
            mutation {
                createBdSalesPage(
                    input: { title: "Eid offer", template: "fashion-single", productId: "T_1" }
                ) {
                    page {
                        id
                        layoutId
                        settings
                    }
                }
            }
        `);
        salesPageId = createBdSalesPage.page.id;
        const settings = createBdSalesPage.page.settings;
        await adminClient.query(
            gql`
                mutation ($id: ID!, $input: BdSalesPageInput!) {
                    updateBdSalesPage(id: $id, input: $input) {
                        errors {
                            code
                        }
                    }
                }
            `,
            {
                id: salesPageId,
                input: {
                    settings: {
                        ...settings,
                        seo: { ...settings.seo, image: image(stored(places.salesShare)) },
                    },
                },
            },
        );
        await publishLayout(
            'landing',
            {
                sections: [
                    {
                        uid: 'sh',
                        type: 'sales-hero',
                        settings: { media: 'image', image: image(places.salesSection) },
                        blocks: [],
                    },
                ],
            },
            salesPageId,
        );
        const { saveBdSection } = await adminClient.query(
            gql`
                mutation ($section: JSON!) {
                    saveBdSection(name: "Eid banner", section: $section) {
                        id
                    }
                }
            `,
            { section: { uid: 's1', type: 'banner', settings: { image: image(places.saved) }, blocks: [] } },
        );
        savedSectionId = saveBdSection.id;
        const { bdStoreSettings } = await adminClient.query(gql`
            {
                bdStoreSettings {
                    settings
                }
            }
        `);
        const store = bdStoreSettings.settings;
        const updatedStore = await adminClient.query(
            gql`
                mutation ($input: JSON!) {
                    updateBdStoreSettings(input: $input) {
                        errors {
                            path
                            code
                        }
                    }
                }
            `,
            {
                input: {
                    ...store,
                    profile: {
                        ...store.profile,
                        storeName: { bn: 'মিতুর দোকান', en: 'Mitu Shop' },
                        logoAssetId: stored(places.storeLogo),
                    },
                },
            },
        );
        expect(updatedStore.updateBdStoreSettings.errors).toEqual([]);
        const { bdPrintSettings } = await adminClient.query(gql`
            {
                bdPrintSettings
            }
        `);
        const print = await adminClient.query(
            gql`
                mutation ($input: JSON!) {
                    updateBdPrintSettings(input: $input) {
                        errors {
                            path
                        }
                    }
                }
            `,
            {
                input: {
                    ...bdPrintSettings,
                    invoice: { ...bdPrintSettings.invoice, logoAssetId: places.invoiceLogo },
                },
            },
        );
        expect(print.updateBdPrintSettings.errors).toEqual([]);
    }, 120_000);

    it('finds each kind of place, with its name', async () => {
        const use = async (place: Place) => (await details(places[place])).uses as Json[];
        for (const place of ['main', 'gallery', 'feedback', 'variant'] as const) {
            expect(await use(place)).toEqual([{ kind: 'product', ref: 'T_1', name: 'Cotton Panjabi' }]);
        }
        expect(await use('category')).toEqual([{ kind: 'category', ref: categoryId, name: 'Sarees' }]);
        expect(await use('brand')).toEqual([{ kind: 'brand', ref: brandId, name: 'আড়ং' }]);
        expect(await use('review')).toEqual([
            { kind: 'review', ref: `T_${reviewId}`, name: 'Cotton Panjabi' },
        ]);
        expect(await use('home')).toEqual([{ kind: 'home', ref: null, name: '' }]);
        expect(await use('page')).toEqual([{ kind: 'page', ref: pageId, name: 'আমাদের কথা' }]);
        expect(await use('header')).toEqual([{ kind: 'systemPage', ref: null, name: 'header' }]);
        expect(await use('salesSection')).toEqual([
            { kind: 'salesPage', ref: salesPageId, name: 'Eid offer' },
        ]);
        expect(await use('salesShare')).toEqual([{ kind: 'salesPage', ref: salesPageId, name: 'Eid offer' }]);
        expect(await use('saved')).toEqual([
            { kind: 'savedSection', ref: savedSectionId, name: 'Eid banner' },
        ]);
        expect(await use('storeLogo')).toEqual([{ kind: 'storeLogo', ref: null, name: '' }]);
        expect(await use('invoiceLogo')).toEqual([{ kind: 'invoiceLogo', ref: null, name: '' }]);
    });

    it('counts the places in the list, and "not used" leaves the used ones out', async () => {
        const all = await library({ take: 100 });
        const count = (id: string) => all.items.find(item => item.id === id)?.usageCount;
        expect(count(places.main)).toBe(1);
        expect(count(places.salesShare)).toBe(1);
        const unused = (await library({ unused: true, take: 100 })).items.map(item => item.id);
        for (const id of Object.values(places)) expect(unused).not.toContain(id);
        expect(unused.length).toBeGreaterThan(0);
    });
});

describe('deleting a picture', () => {
    it('deletes a picture nobody uses straight away', async () => {
        const id = await uploaded('#123456', 'spare.png');
        const answer = await as('owner', DELETE, { id });
        expect(answer.data.deleteBdMedia).toEqual({ deleted: true, error: null, uses: [] });
        expect(await details(id)).toBeNull();
    });

    it('asks first when the picture is used, and then takes it off every place', async () => {
        const refused = (await as('manager', DELETE, { id: places.main })).data.deleteBdMedia;
        expect(refused).toMatchObject({ deleted: false, error: 'IN_USE' });
        expect(refused.uses).toEqual([{ kind: 'product', ref: 'T_1', name: 'Cotton Panjabi' }]);
        expect(await details(places.main)).not.toBeNull();

        for (const place of [
            'main',
            'feedback',
            'variant',
            'category',
            'brand',
            'review',
            'home',
            'page',
            'header',
            'salesSection',
            'salesShare',
            'saved',
        ] as const) {
            const answer = (await as('manager', DELETE, { id: places[place], confirm: true })).data
                .deleteBdMedia;
            expect([place, answer.deleted, answer.error]).toEqual([place, true, null]);
            expect(await details(places[place])).toBeNull();
        }

        // The gallery photo became the main photo; the feedback photo and the variation's photo are gone.
        const { product } = await adminClient.query(gql`
            {
                product(id: "T_1") {
                    featuredAsset {
                        id
                    }
                    assets {
                        id
                    }
                    customFields {
                        feedbackAssets {
                            id
                        }
                    }
                    variants {
                        id
                        featuredAsset {
                            id
                        }
                        assets {
                            id
                        }
                    }
                }
            }
        `);
        expect(product.featuredAsset.id).toBe(places.gallery);
        expect(product.assets.map((asset: Json) => asset.id)).toEqual([places.gallery]);
        expect(product.customFields.feedbackAssets).toEqual([]);
        const variant = product.variants.find((item: Json) => item.id === 'T_1');
        expect(variant).toMatchObject({ featuredAsset: null, assets: [] });
        const [collection] = await sql(`SELECT "featuredAssetId" FROM "collection" WHERE "id" = $1`, [
            raw(categoryId),
        ]);
        expect(collection.featuredAssetId).toBeNull();
        const [brand] = await sql(`SELECT "customFieldsLogoid" FROM "facet_value" WHERE "id" = $1`, [
            raw(brandId),
        ]);
        expect(brand.customFieldsLogoid).toBeNull();
        const [review] = await sql(`SELECT "assetIds" FROM "bd_review" WHERE "id" = $1`, [reviewId]);
        expect(review.assetIds).toEqual([]);
        // Layouts, saved sections and sales page settings hold no reference to any deleted picture.
        const deleted = new Set(
            ['home', 'page', 'header', 'salesSection', 'salesShare', 'saved'].map(place =>
                String(raw(places[place as Place])),
            ),
        );
        const json = JSON.stringify([
            await sql(`SELECT "draft", "published" FROM "bd_page_layout"`),
            await sql(`SELECT "section", "document" FROM "bd_saved_section"`),
            await sql(`SELECT "settings" FROM "bd_sales_page"`),
        ]);
        for (const id of deleted) expect(json).not.toContain(`"assetId":"${id}"`);
        const [salesPage] = await sql(`SELECT "settings" FROM "bd_sales_page" WHERE "id" = $1`, [
            raw(salesPageId),
        ]);
        expect(salesPage.settings.seo.image).toBeNull();
        // An editor still open on the home page's old draft is told it changed.
        const [home] = await sql(`SELECT "draftRevision" FROM "bd_page_layout" WHERE "key" = 'home'`);
        expect(home.draftRevision).toBeGreaterThan(1);
    });

    it('never deletes a logo: it is changed in the settings first', async () => {
        for (const place of ['storeLogo', 'invoiceLogo'] as const) {
            const answer = (await as('owner', DELETE, { id: places[place], confirm: true })).data
                .deleteBdMedia;
            expect(answer).toMatchObject({ deleted: false, error: 'LOGO' });
            expect(await details(places[place])).not.toBeNull();
        }
    });

    it('says when there is nothing to delete', async () => {
        const answer = (await as('owner', DELETE, { id: 'T_99999' })).data.deleteBdMedia;
        expect(answer).toEqual({ deleted: false, error: 'NOT_FOUND', uses: [] });
    });

    it('records the delete in the activity log', async () => {
        const { bdActivityLog } = await adminClient.query(gql`
            {
                bdActivityLog(take: 50) {
                    items {
                        action
                        before
                    }
                }
            }
        `);
        const entries = bdActivityLog.items.filter((entry: Json) => entry.action === 'media.deleted');
        expect(entries.length).toBeGreaterThanOrEqual(13);
        expect(entries.map((entry: Json) => entry.before.name)).toContain('spare.png');
    });
});

describe('who may do what', () => {
    let target: string;

    beforeAll(async () => {
        target = await uploaded('#654321', 'permissions.png');
    });

    it('every role sees the library and where pictures are used', async () => {
        for (const role of DEFAULT_ROLES) {
            const answer = await as(
                role,
                `{ bdMediaLibrary(take: 1) { totalItems } bdMedia(id: "${target}") { uses { kind } } }`,
            );
            expect([role, forbidden(answer)]).toEqual([role, false]);
        }
    });

    it('owner, manager and marketing upload and describe pictures; order staff and packers can’t', async () => {
        const expected: Record<DefaultRole, boolean> = {
            owner: true,
            manager: true,
            'order-staff': false,
            packer: false,
            marketing: true,
        };
        for (const role of DEFAULT_ROLES) {
            const described = await as(role, SET_ALT, { id: target, alt: { bn: role, en: role } });
            const sent = await upload(await picture('#0f0f0f', 30, 30), `${role}.png`, tokens[role]);
            const uploadedOk = !!sent.data?.createAssets?.[0]?.id;
            expect([role, !forbidden(described), uploadedOk]).toEqual([role, expected[role], expected[role]]);
        }
    });

    it('only the owner and the manager delete pictures', async () => {
        for (const role of ['order-staff', 'packer', 'marketing'] as const) {
            expect([role, forbidden(await as(role, DELETE, { id: target }))]).toEqual([role, true]);
        }
        expect((await as('owner', DELETE, { id: target })).data.deleteBdMedia.deleted).toBe(true);
    });
});
