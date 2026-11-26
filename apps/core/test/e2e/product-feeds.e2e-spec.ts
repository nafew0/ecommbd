import { defaultMarketingSettings, defaultMetaSettings, type MarketingSettings } from '@ecommbd/shared';
import { AssetServerPlugin } from '@vendure/asset-server-plugin';
import { TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, PostgresInitializer, registerInitializer } from '@vendure/testing';
import { XMLParser } from 'fast-xml-parser';
import gql from 'graphql-tag';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FeedService } from '../../src/plugins/bd-marketing';
import { placePhoneOrder } from '../support/checkout';
import { gpsJpeg } from '../support/images';
import {
    addMigrationOnlyObjects,
    createTestConfig,
    testInitialData,
    testProductsCsvPath,
} from '../support/test-config';

registerInitializer('postgres', new PostgresInitializer());

/** JSON and parsed XML, read loosely in a test. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed data in a test.
type Json = Record<string, any>;

const PORT = 3158;
const config = createTestConfig(PORT);
// The asset server as in vendure-config.ts (other suites don't need it): the feeds link to pictures
// it serves, re-encoded as JPEG.
config.plugins.push(
    AssetServerPlugin.init({
        route: 'assets',
        assetUploadDir: fs.mkdtempSync(path.join(os.tmpdir(), `ecommbd-test-${PORT}-assets-`)),
    }),
);
const { server, adminClient, shopClient } = createTestEnvironment(config);
const core = `http://localhost:${PORT}`;
/** A few thousand variants for the streamed build. */
const LOAD_VARIANTS = 4_000;

const UPDATE = gql`
    mutation ($input: JSON!) {
        updateBdMarketingSettings(input: $input) {
            errors {
                path
                code
            }
        }
    }
`;
const FEEDS = gql`
    query {
        bdProductFeeds {
            enabled
            access
            token
            feeds {
                kind
                url
                builtAt
                itemCount
                excludedCount
                excluded {
                    productId
                    name
                    reason
                }
                bytes
                buildMs
                error
                errorAt
                dirty
                building
            }
        }
    }
`;
const REBUILD = gql`
    mutation {
        rebuildBdProductFeeds {
            outcome
            feeds {
                feeds {
                    kind
                    itemCount
                }
            }
        }
    }
`;
const NEW_TOKEN = gql`
    mutation {
        newBdFeedToken {
            token
        }
    }
`;
const UPDATE_PRODUCT = gql`
    mutation ($input: UpdateProductInput!) {
        updateProduct(input: $input) {
            id
        }
    }
`;
const UPDATE_VARIANTS = gql`
    mutation ($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
        }
    }
`;
const PRODUCTS = gql`
    query {
        products {
            items {
                id
                slug
                variants {
                    id
                }
            }
        }
    }
`;

const db = () => server.app.get(TransactionalConnection).rawConnection;
const feeds = () => server.app.get(FeedService);
const n = (id: string) => Number(String(id).replace(/^T_/, ''));

/** What each platform's product data specification requires of every item (read 2026-11-26). */
const REQUIRED: Record<string, string[]> = {
    meta: [
        'g:id',
        'g:title',
        'g:description',
        'g:availability',
        'g:condition',
        'g:price',
        'g:link',
        'g:image_link',
        'g:brand',
    ],
    google: ['g:id', 'g:title', 'g:description', 'g:link', 'g:image_link', 'g:availability', 'g:price'],
};
const AVAILABILITY: Record<string, string[]> = {
    meta: ['in stock', 'out of stock'],
    google: ['in_stock', 'out_of_stock'],
};
const LIMITS: Record<string, { id: number; title: number; description: number }> = {
    meta: { id: 100, title: 200, description: 9999 },
    google: { id: 50, title: 150, description: 5000 },
};

const parser = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    isArray: name => name === 'item' || name === 'g:additional_image_link',
});

async function settings(patch: Partial<MarketingSettings['feeds']> = {}) {
    const { updateBdMarketingSettings } = await adminClient.query(UPDATE, {
        input: { ...defaultMarketingSettings(), feeds: { enabled: true, access: 'private', ...patch } },
    });
    expect(updateBdMarketingSettings.errors).toEqual([]);
}

const status = async () => (await adminClient.query(FEEDS)).bdProductFeeds as Json;
const feedStatus = async (kind: string) =>
    ((await status()).feeds as Json[]).find(feed => feed.kind === kind)!;

let token = '';
/** A change made through the admin marks the feeds dirty just after it commits; then the task's own call. */
async function rebuildAfterChange() {
    await vi.waitFor(async () => expect((await feedStatus('meta')).dirty).toBe(true), 5_000);
    return feeds().buildIfDirty();
}

const fetchFeed = (kind: string, query = `?token=${token}`, headers: Record<string, string> = {}) =>
    fetch(`${core}/feeds/${kind}.xml${query}`, { headers });

/** Fetches and parses a feed, checking it against its platform's required fields. */
async function readFeed(kind: string) {
    const response = await fetchFeed(kind);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    const xml = await response.text();
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    const parsed = parser.parse(xml) as Json;
    expect(parsed.rss['@_version']).toBe('2.0');
    expect(parsed.rss['@_xmlns:g']).toBe('http://base.google.com/ns/1.0');
    const channel = parsed.rss.channel as Json;
    for (const field of ['title', 'link', 'description']) expect(channel[field]).toBeTruthy();
    const items = (channel.item ?? []) as Json[];
    for (const item of items) {
        for (const field of REQUIRED[kind]!) expect(item[field], `${kind} ${field}`).toBeTruthy();
        expect(AVAILABILITY[kind]).toContain(item['g:availability']);
        expect(item['g:condition']).toBe('new');
        expect(item['g:price']).toMatch(/^\d+\.\d{2} BDT$/);
        if (item['g:sale_price']) expect(item['g:sale_price']).toMatch(/^\d+\.\d{2} BDT$/);
        expect(item['g:link']).toMatch(/^https:\/\/shop\.example\.com\/product\/[^/]+\/$/);
        expect(item['g:image_link']).toMatch(/^https:\/\/.+format=jpg$/);
        expect(item['g:id'].length).toBeLessThanOrEqual(LIMITS[kind]!.id);
        expect(Array.from(item['g:title'] as string).length).toBeLessThanOrEqual(LIMITS[kind]!.title);
        expect(item['g:description'].length).toBeLessThanOrEqual(LIMITS[kind]!.description);
        // Meta: a group's ID is never an item's ID.
        expect(item['g:item_group_id']).not.toBe(item['g:id']);
        if (kind === 'google') expect(item['g:identifier_exists']).toBe('no');
    }
    expect(new Set(items.map(item => item['g:id'])).size).toBe(items.length);
    return { xml, items, channel, response };
}

/** Uploads a picture as the admin does. */
async function uploadAsset(): Promise<string> {
    const form = new FormData();
    form.append(
        'operations',
        JSON.stringify({
            query: `mutation ($input: [CreateAssetInput!]!) { createAssets(input: $input) { ... on Asset { id } } }`,
            variables: { input: [{ file: null }] },
        }),
    );
    form.append('map', JSON.stringify({ 0: ['variables.input.0.file'] }));
    form.append(
        '0',
        new Blob([new Uint8Array(await gpsJpeg(800, 800))], { type: 'image/jpeg' }),
        'photo.jpg',
    );
    const response = await fetch(`${core}/admin-api`, {
        method: 'POST',
        body: form,
        headers: {
            authorization: `Bearer ${adminClient.getAuthToken()}`,
            'apollo-require-preflight': 'true',
        },
    });
    const json = (await response.json()) as Json;
    const id = json.data?.createAssets?.[0]?.id as string | undefined;
    if (!id) throw new Error(`Upload refused: ${JSON.stringify(json)}`);
    return id;
}

let panjabi: { id: string; variantId: string };
let saree: { id: string; variantId: string };
let assetId: string;

beforeAll(async () => {
    await server.init({
        initialData: testInitialData,
        productsCsvPath: testProductsCsvPath,
        customerCount: 1,
    });
    await addMigrationOnlyObjects(server);
    await adminClient.asSuperAdmin();
    const { products } = await adminClient.query(PRODUCTS);
    const find = (slug: string) => {
        const product = (products.items as Json[]).find(item => item.slug === slug)!;
        return { id: product.id as string, variantId: product.variants[0].id as string };
    };
    panjabi = find('cotton-panjabi');
    saree = find('silk-saree');
    // The panjabi has a picture; the saree has none yet.
    assetId = await uploadAsset();
    await adminClient.query(UPDATE_PRODUCT, {
        input: { id: panjabi.id, featuredAssetId: assetId, assetIds: [assetId] },
    });
}, 120_000);

afterAll(async () => {
    await server.destroy();
});

describe('the feed addresses', () => {
    it('answers 404 while feeds are off, and 503 with Retry-After until the first build', async () => {
        expect((await fetchFeed('meta', '')).status).toBe(404);
        expect((await status()).token).toBeNull();
        await settings();
        const setup = await status();
        token = setup.token;
        expect(token).toMatch(/^[\w-]{32}$/);
        expect(setup).toMatchObject({ enabled: true, access: 'private' });
        expect(setup.feeds.map((feed: Json) => feed.url)).toEqual([
            `https://shop.example.com/feeds/meta.xml?token=${token}`,
            `https://shop.example.com/feeds/google.xml?token=${token}`,
        ]);
        // Turning feeds on marks them dirty: the next run of the task builds them.
        expect(setup.feeds.every((feed: Json) => feed.dirty && !feed.builtAt)).toBe(true);
        // A platform that comes before that is told to come back, and its visit starts the build.
        const early = await fetchFeed('meta');
        expect(early.status).toBe(503);
        expect(early.headers.get('retry-after')).toBe('60');
        await vi.waitFor(async () => expect((await feedStatus('meta')).builtAt).not.toBeNull(), 15_000);
        expect((await fetchFeed('meta')).status).toBe(200);
        expect((await fetchFeed('google')).status).toBe(200);
    });

    it('needs the token while private: without it or with a wrong one, the same 404', async () => {
        for (const query of ['', '?token=', '?token=wrong', `?token=${token}x`, `?token=${token.slice(1)}`]) {
            const response = await fetchFeed('meta', query);
            expect(response.status, query).toBe(404);
            expect(await response.text()).toBe('Not found');
        }
        expect((await fetchFeed('other')).status).toBe(404);
        expect((await fetch(`${core}/feeds/meta.csv?token=${token}`)).status).toBe(404);
        const ok = await fetchFeed('meta');
        expect(ok.status).toBe(200);
        // Never kept by a shared cache (the address carries the token) or a search engine.
        expect(ok.headers.get('cache-control')).toBe('private, no-cache');
        expect(ok.headers.get('x-robots-tag')).toBe('noindex');
    });

    it('answers "not modified" to a platform that already has this copy', async () => {
        const first = await fetchFeed('meta');
        const etag = first.headers.get('etag')!;
        const modified = first.headers.get('last-modified')!;
        expect(etag).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);
        expect(Number.isNaN(Date.parse(modified))).toBe(false);
        expect(first.headers.get('content-length')).toBe(String((await first.arrayBuffer()).byteLength));
        expect((await fetchFeed('meta', undefined, { 'if-none-match': etag })).status).toBe(304);
        expect((await fetchFeed('meta', undefined, { 'if-modified-since': modified })).status).toBe(304);
        expect((await fetchFeed('meta', undefined, { 'if-none-match': '"other"' })).status).toBe(200);
    });

    it('is open to anyone when the store makes it public, and a new token ends the old address', async () => {
        await settings({ access: 'public' });
        expect((await fetchFeed('meta', '')).status).toBe(200);
        expect((await feedStatus('meta')).url).toBe('https://shop.example.com/feeds/meta.xml');
        await settings();
        expect((await fetchFeed('meta', '')).status).toBe(404);
        const old = token;
        token = (await adminClient.query(NEW_TOKEN)).newBdFeedToken.token;
        expect(token).not.toBe(old);
        expect((await fetchFeed('meta', `?token=${old}`)).status).toBe(404);
        expect((await fetchFeed('meta')).status).toBe(200);
    });
});

describe('what the feeds hold', () => {
    it('lists each variant with its platform’s required fields; a product without a picture is left out and named', async () => {
        expect((await adminClient.query(REBUILD)).rebuildBdProductFeeds.outcome).toBe('built');
        for (const kind of ['meta', 'google']) {
            const { items, channel } = await readFeed(kind);
            expect(channel.link).toBe('https://shop.example.com/');
            expect(items).toHaveLength(1);
            expect(items[0]).toMatchObject({
                'g:id': panjabi.variantId,
                'g:item_group_id': `p-${panjabi.id}`,
                'g:title': 'Cotton Panjabi',
                'g:description': 'A cotton panjabi for Eid',
                'g:link': 'https://shop.example.com/product/cotton-panjabi/',
                'g:price': '1250.00 BDT',
                'g:availability': kind === 'meta' ? 'in stock' : 'in_stock',
            });
            expect(items[0]!['g:sale_price']).toBeUndefined();
            const feed = await feedStatus(kind);
            expect(feed).toMatchObject({
                itemCount: 1,
                excludedCount: 1,
                excluded: [{ productId: saree.id, name: 'Silk Saree', reason: 'noImage' }],
                error: null,
                dirty: false,
                building: false,
            });
            expect(feed.bytes).toBeGreaterThan(300);
            expect(new Date(feed.builtAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
        }
    });

    it('links pictures as JPEG the asset server really serves (Meta takes no WebP)', async () => {
        const { items } = await readFeed('meta');
        const link = items[0]!['g:image_link'] as string;
        expect(link).toMatch(
            /^https:\/\/shop\.example\.com\/assets\/preview\/.+\?w=1200&h=1200&mode=resize&format=jpg$/,
        );
        // The same address on the test server (in production /assets is the core's own route).
        const response = await fetch(link.replace('https://shop.example.com', core));
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('image/jpeg');
        const bytes = new Uint8Array(await response.arrayBuffer());
        // JPEG's first bytes.
        expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xff, 0xd8, 0xff]);
    });

    it('uses the same IDs as the content_ids of a Purchase for the same product', async () => {
        await adminClient.query(
            gql`
                mutation ($input: JSON!) {
                    updateBdMetaSettings(input: $input) {
                        errors {
                            path
                        }
                    }
                }
            `,
            {
                input: {
                    ...defaultMetaSettings(),
                    enabled: true,
                    pixelIds: ['1111111111'],
                    purchaseTrigger: 'placed',
                },
            },
        );
        await placePhoneOrder(shopClient, { phone: '01911000031' });
        await vi.waitFor(async () => {
            const rows = await db().query(`SELECT payload FROM bd_meta_event WHERE "eventName" = 'Purchase'`);
            expect(rows).toHaveLength(1);
        }, 5_000);
        const [{ payload }] = await db().query(
            `SELECT payload FROM bd_meta_event WHERE "eventName" = 'Purchase'`,
        );
        const { items } = await readFeed('meta');
        expect(payload.custom_data.content_ids).toEqual([items[0]!['g:id']]);
        expect(payload.custom_data.contents[0].id).toBe(items[0]!['g:id']);
    });

    it('shows a discount, an out-of-stock item, Bangla text and a brand; leaves out what is off or has no price', async () => {
        // The saree gets a picture, an old price above its price, and sells out.
        await adminClient.query(UPDATE_PRODUCT, { input: { id: saree.id, featuredAssetId: assetId } });
        await adminClient.query(UPDATE_VARIANTS, {
            input: [{ id: saree.variantId, customFields: { oldPrice: 500000 }, stockOnHand: 0 }],
        });
        // The panjabi gets a Bangla name with characters XML must escape, and a brand.
        const { saveBdBrand } = await adminClient.query(
            gql`
                mutation ($input: JSON!) {
                    saveBdBrand(input: $input) {
                        brand {
                            id
                        }
                        errors {
                            path
                            code
                        }
                    }
                }
            `,
            { input: { name: { bn: 'আড়ং', en: 'Aarong' } } },
        );
        expect(saveBdBrand.errors).toEqual([]);
        await adminClient.query(UPDATE_PRODUCT, {
            input: {
                id: panjabi.id,
                facetValueIds: [saveBdBrand.brand.id],
                translations: [
                    {
                        languageCode: 'bn',
                        name: 'সুতি পাঞ্জাবি <ঈদ> & "নতুন"',
                        slug: 'সুতি-পাঞ্জাবি',
                        description:
                            '<p>ঈদের জন্য <strong>সুতি</strong> পাঞ্জাবি</p><ul><li>নরম &amp; হালকা</li></ul>',
                    },
                ],
            },
        });
        // Those changes marked the feeds dirty; the 10-minute task rebuilds.
        expect((await rebuildAfterChange())?.outcome).toBe('built');
        expect((await feedStatus('meta')).dirty).toBe(false);
        // Nothing changed since: the task does nothing.
        expect(await feeds().buildIfDirty()).toBeNull();

        const meta = await readFeed('meta');
        expect(meta.xml).toContain('<g:title>সুতি পাঞ্জাবি &lt;ঈদ&gt; &amp; &quot;নতুন&quot;</g:title>');
        const byId = (items: Json[], id: string) => items.find(item => item['g:id'] === id)!;
        expect(byId(meta.items, panjabi.variantId)).toMatchObject({
            'g:title': 'সুতি পাঞ্জাবি <ঈদ> & "নতুন"',
            // Plain text: no tags.
            'g:description': 'ঈদের জন্য সুতি পাঞ্জাবি নরম & হালকা',
            'g:link': `https://shop.example.com/product/${encodeURIComponent('সুতি-পাঞ্জাবি')}/`,
            'g:brand': 'আড়ং',
        });
        expect(byId(meta.items, saree.variantId)).toMatchObject({
            'g:title': 'Silk Saree',
            // The old price is the price; the price now is the sale price.
            'g:price': '5000.00 BDT',
            'g:sale_price': '4500.00 BDT',
            // Sold out stays in the feed.
            'g:availability': 'out of stock',
        });
        // No brand of its own: the store's name stands in.
        expect(byId(meta.items, saree.variantId)['g:brand']).toBe(meta.channel.title);
        const google = await readFeed('google');
        expect(byId(google.items, saree.variantId)['g:availability']).toBe('out_of_stock');
        expect(byId(google.items, saree.variantId)['g:sale_price']).toBe('4500.00 BDT');
        expect((await feedStatus('meta')).excludedCount).toBe(0);

        // A disabled product, a disabled variant and a deleted product are simply not there.
        await adminClient.query(UPDATE_PRODUCT, { input: { id: saree.id, enabled: false } });
        await rebuildAfterChange();
        expect((await readFeed('meta')).items.map(item => item['g:id'])).toEqual([panjabi.variantId]);
        expect(await feedStatus('meta')).toMatchObject({ itemCount: 1, excludedCount: 0 });
        await adminClient.query(UPDATE_PRODUCT, { input: { id: saree.id, enabled: true } });
        await adminClient.query(UPDATE_VARIANTS, { input: [{ id: saree.variantId, enabled: false }] });
        await rebuildAfterChange();
        expect((await readFeed('google')).items.map(item => item['g:id'])).toEqual([panjabi.variantId]);
        await adminClient.query(UPDATE_VARIANTS, { input: [{ id: saree.variantId, enabled: true }] });
        await rebuildAfterChange();

        // No price: left out, counted and named.
        await db().query(`UPDATE product_variant_price SET price = 0 WHERE "variantId" = $1`, [
            n(saree.variantId),
        ]);
        await feeds().markDirty();
        await feeds().buildIfDirty();
        expect(await feedStatus('google')).toMatchObject({
            itemCount: 1,
            excludedCount: 1,
            excluded: [{ productId: saree.id, name: 'Silk Saree', reason: 'noPrice' }],
        });
        await db().query(`UPDATE product_variant_price SET price = 450000 WHERE "variantId" = $1`, [
            n(saree.variantId),
        ]);
        await feeds().markDirty();
        await feeds().buildIfDirty();
        expect((await readFeed('meta')).items).toHaveLength(2);
    });

    it('holds no personal data: only catalogue fields', async () => {
        const { xml } = await readFeed('meta');
        expect(xml).not.toMatch(/01911000031|8801911000031|@phone\.invalid/);
        const tags = new Set([...xml.matchAll(/<(g:[a-z_]+)>/g)].map(match => match[1]));
        expect([...tags].sort()).toEqual(
            [
                'g:additional_image_link',
                'g:availability',
                'g:brand',
                'g:condition',
                'g:description',
                'g:id',
                'g:image_link',
                'g:item_group_id',
                'g:link',
                'g:price',
                'g:sale_price',
                'g:title',
            ].filter(tag => tags.has(tag)),
        );
    });
});

describe('rebuilding', () => {
    // The private page loader, replaced for one call to hold a build open or make it fail.
    const loader = () => vi.spyOn(feeds() as unknown as { loadPage: () => Promise<unknown> }, 'loadPage');

    it('serves the last good copy while a rebuild is running', async () => {
        const before = await (await fetchFeed('meta')).text();
        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));
        const spy = loader();
        spy.mockImplementationOnce(async () => {
            await gate;
            return null;
        });
        const building = feeds().build();
        try {
            await vi.waitFor(async () => expect((await feedStatus('meta')).building).toBe(true), 5_000);
            // A second build doesn't start beside it: the same one is awaited.
            expect(feeds().build()).toBe(building);
            const during = await fetchFeed('meta');
            expect(during.status).toBe(200);
            expect(await during.text()).toBe(before);
        } finally {
            release();
        }
        // That build saw no products (the held page ended it): an empty, valid feed replaces the copy.
        expect((await building).outcome).toBe('built');
        spy.mockRestore();
        expect((await readFeed('meta')).items).toEqual([]);
        expect((await feeds().build()).outcome).toBe('built');
        expect(await (await fetchFeed('meta')).text()).toBe(before);
    });

    it('keeps the last good copy when a rebuild fails, says why, and tries again', async () => {
        const before = await (await fetchFeed('google')).text();
        const builtAt = (await feedStatus('google')).builtAt;
        const spy = loader();
        spy.mockRejectedValueOnce(new Error('disk full (test)'));
        expect((await feeds().build()).outcome).toBe('failed');
        spy.mockRestore();
        const failed = await feedStatus('google');
        expect(failed).toMatchObject({ error: 'disk full (test)', building: false, dirty: true, builtAt });
        expect(failed.errorAt).not.toBeNull();
        const after = await fetchFeed('google');
        expect(after.status).toBe(200);
        expect(await after.text()).toBe(before);
        // Still dirty, so the next run of the task builds it, and the error is gone.
        expect((await feeds().buildIfDirty())?.outcome).toBe('built');
        expect(await feedStatus('google')).toMatchObject({ error: null, errorAt: null, dirty: false });
    });

    it('stays dirty when the catalogue changes while a build is running', async () => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));
        const spy = loader();
        spy.mockImplementationOnce(async () => {
            await gate;
            return null;
        });
        const building = feeds().build();
        try {
            await vi.waitFor(async () => expect((await feedStatus('meta')).building).toBe(true), 5_000);
            await new Promise(resolve => setTimeout(resolve, 20));
            await adminClient.query(UPDATE_VARIANTS, { input: [{ id: saree.variantId, stockOnHand: 3 }] });
            await vi.waitFor(async () => expect((await feedStatus('meta')).dirty).toBe(true), 5_000);
        } finally {
            release();
        }
        await building;
        spy.mockRestore();
        // The change came after that build began: it must be built again.
        expect((await feedStatus('meta')).dirty).toBe(true);
        expect((await feeds().buildIfDirty())?.outcome).toBe('built');
        const { items } = await readFeed('meta');
        expect(items.find(item => item['g:id'] === saree.variantId)!['g:availability']).toBe('in stock');
    });

    it('does nothing while feeds are off', async () => {
        await adminClient.query(UPDATE, { input: defaultMarketingSettings() });
        expect((await feeds().build()).outcome).toBe('off');
        expect(await feeds().buildIfDirty()).toBeNull();
        expect((await adminClient.query(REBUILD)).rebuildBdProductFeeds.outcome).toBe('off');
        expect((await fetchFeed('meta')).status).toBe(404);
        expect((await feedStatus('meta')).url).toBeNull();
        await settings();
    });
});

describe('permissions', () => {
    it('keeps the feed token, rebuilds and new tokens for staff who manage tracking', async () => {
        await adminClient.asAnonymousUser();
        await expect(adminClient.query(FEEDS)).rejects.toThrow();
        await expect(adminClient.query(REBUILD)).rejects.toThrow();
        await expect(adminClient.query(NEW_TOKEN)).rejects.toThrow();
        await adminClient.asSuperAdmin();
    });
});

describe('a large catalogue', () => {
    it(`builds ${LOAD_VARIANTS} variants a page at a time`, async () => {
        // Copies of the panjabi's variant, made in SQL (seconds, not minutes).
        const variantId = n(panjabi.variantId);
        const columns: Array<{ column_name: string }> = await db().query(
            `SELECT column_name FROM information_schema.columns
             WHERE table_name = 'product_variant' AND column_name <> 'id'`,
        );
        const names = columns.map(column => `"${column.column_name}"`).join(', ');
        const values = columns
            .map(column => (column.column_name === 'sku' ? `'LOAD-' || n` : `v."${column.column_name}"`))
            .join(', ');
        await db().query(
            `INSERT INTO product_variant (${names})
             SELECT ${values} FROM product_variant v, generate_series(1, ${LOAD_VARIANTS}) n WHERE v.id = $1`,
            [variantId],
        );
        const copies = `(SELECT id FROM product_variant WHERE sku LIKE 'LOAD-%')`;
        await db().query(
            `INSERT INTO product_variant_translation ("languageCode", name, "baseId")
             SELECT t."languageCode", t.name || ' ' || c.id, c.id
             FROM product_variant_translation t, ${copies} c WHERE t."baseId" = $1`,
            [variantId],
        );
        await db().query(
            `INSERT INTO product_variant_price ("currencyCode", "channelId", price, "variantId")
             SELECT p."currencyCode", p."channelId", p.price, c.id
             FROM product_variant_price p, ${copies} c WHERE p."variantId" = $1`,
            [variantId],
        );
        await db().query(
            `INSERT INTO product_variant_channels_channel ("productVariantId", "channelId")
             SELECT c.id, x."channelId" FROM product_variant_channels_channel x, ${copies} c
             WHERE x."productVariantId" = $1`,
            [variantId],
        );
        await db().query(
            `INSERT INTO stock_level ("stockOnHand", "stockAllocated", "productVariantId", "stockLocationId")
             SELECT s."stockOnHand", s."stockAllocated", c.id, s."stockLocationId"
             FROM stock_level s, ${copies} c WHERE s."productVariantId" = $1`,
            [variantId],
        );
        const result = await feeds().build();
        expect(result.outcome).toBe('built');
        expect(result.items).toBe(LOAD_VARIANTS + 2);
        const feed = await feedStatus('meta');
        // Printed even when the test passes (vitest hides console.log of passing tests here).
        process.stdout.write(
            `Feeds for ${result.items} variants built in ${result.ms} ms (${Math.round(feed.bytes / 1024)} KB each)\n`,
        );
        // Generous for CI machines; locally a few seconds.
        expect(result.ms).toBeLessThan(60_000);
        for (const kind of ['meta', 'google']) {
            const { items } = await readFeed(kind);
            expect(items).toHaveLength(LOAD_VARIANTS + 2);
            // Several variants now: each is titled with its own name, in the same group.
            const copy = items.find(
                item => item['g:id'] !== panjabi.variantId && item['g:item_group_id'] === `p-${panjabi.id}`,
            )!;
            expect(copy['g:title']).not.toBe(items[0]!['g:title']);
        }
    }, 180_000);
});
