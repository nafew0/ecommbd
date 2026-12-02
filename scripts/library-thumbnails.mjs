#!/usr/bin/env node
/**
 * Pictures for the page editor's library (redesign R6): every ready section, store design, page
 * design, starter and sales template, drawn by the real storefront and saved as a small WebP in
 * apps/admin/public/library/, with a manifest the admin reads (library-pictures.json). Re-run it
 * when the library changes; the admin's unit test fails while an item has no picture.
 *
 * Run it against a local test store (never a real one: its products would end up in the pictures):
 *
 *   CORE_URL=http://localhost:3150 SUPERADMIN_USERNAME=… SUPERADMIN_PASSWORD=… \
 *     node scripts/library-thumbnails.mjs [--only ready:fashion-welcome]
 *
 * It makes a hidden page "Library pictures", shows each item alone on it through a share preview
 * at 1280 px wide, takes a picture of it and deletes the page at the end.
 */
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const S = require('../packages/sections/dist/index.js');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'apps/admin/public/library');
const MANIFEST = join(root, 'apps/admin/src/components/design/library-pictures.json');
const CORE = (process.env.CORE_URL ?? 'http://localhost:3150').replace(/\/$/, '');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const WIDTH = 480;

let token;
async function admin(query, variables = {}) {
    const response = await fetch(`${CORE}/admin-api`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ query, variables }),
    });
    token = response.headers.get('vendure-auth-token') ?? token;
    const json = await response.json();
    if (json.errors?.length) throw new Error(json.errors.map(error => error.message).join('; '));
    return json.data;
}

/** Everything the library offers, each with the key the admin looks its picture up by. */
function items() {
    const store = { name: 'Your store', description: '' };
    const list = [];
    for (const item of S.readySectionsFor('all', 'all')) {
        list.push({ key: `ready:${item.id}`, kind: 'section', build: () => ({ sections: [item.build()] }) });
    }
    for (const design of S.STORE_DESIGNS) {
        list.push({ key: `design:${design.id}`, kind: 'page', build: () => design.build(store) });
    }
    for (const design of S.PAGE_DESIGNS) {
        list.push({ key: `design:${design.id}`, kind: 'page', build: () => design.build(store) });
    }
    for (const name of S.STARTERS) {
        list.push({ key: `design:starter-${name}`, kind: 'page', build: () => S.starterLayout(name) });
    }
    for (const template of S.LANDING_TEMPLATES) {
        list.push({
            key: `landing:${template.id}`,
            kind: 'page',
            build: () =>
                S.fillFromProduct(template.build({ name: { bn: 'পণ্যের নাম', en: 'Product name' } }), {}),
        });
    }
    return only ? list.filter(item => item.key === only) : list;
}

const fileOf = key => `${key.replace(':', '-')}.webp`;

async function main() {
    const user = process.env.SUPERADMIN_USERNAME;
    const pass = process.env.SUPERADMIN_PASSWORD;
    if (!user || !pass)
        throw new Error('Set SUPERADMIN_USERNAME and SUPERADMIN_PASSWORD (a local test store).');
    const { login } = await admin(
        'mutation ($u: String!, $p: String!) { login(username: $u, password: $p) { __typename } }',
        { u: user, p: pass },
    );
    if (login.__typename !== 'CurrentUser') throw new Error('Could not sign in.');

    const text = (title, slug) => ({ title, slug, body: '', seoTitle: '', seoDescription: '' });
    const { saveBdPage } = await admin(
        'mutation ($input: JSON!) { saveBdPage(input: $input) { page { id } errors { path code } } }',
        {
            input: {
                enabled: false,
                translations: {
                    bn: text('লাইব্রেরির ছবি', 'library-pictures-tmp'),
                    en: text('Library pictures', 'library-pictures-tmp'),
                },
            },
        },
    );
    const pageId = saveBdPage.page?.id;
    if (!pageId) throw new Error(`Could not make the page: ${JSON.stringify(saveBdPage.errors)}`);

    await mkdir(OUT, { recursive: true });
    const manifest = JSON.parse(await readFile(MANIFEST, 'utf8').catch(() => '{}'));
    const browser = await chromium.launch();
    const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        reducedMotion: 'reduce',
    });
    const tab = await context.newPage();
    const failed = [];
    try {
        const { bdPageLayout: layout } = await admin(
            'query ($id: ID!) { bdPageLayout(type: "page", pageId: $id) { id draftRevision } }',
            { id: pageId },
        );
        let revision = layout.draftRevision;
        let link = null;
        let linkUntil = 0;
        for (const item of items()) {
            try {
                const document = item.build();
                const { saveBdLayoutDraft } = await admin(
                    `mutation ($id: ID!, $document: JSON!, $base: Int!) {
                        saveBdLayoutDraft(layoutId: $id, document: $document, baseRevision: $base, force: true) {
                            layout { draftRevision } errors { code }
                        }
                    }`,
                    { id: layout.id, document, base: revision },
                );
                revision = saveBdLayoutDraft.layout?.draftRevision ?? revision;
                if (!link || Date.now() > linkUntil) {
                    const { createBdPreviewLink } = await admin(
                        'mutation ($id: ID!) { createBdPreviewLink(layoutId: $id, language: "en", share: true) { url } }',
                        { id: layout.id },
                    );
                    link = createBdPreviewLink.url;
                    linkUntil = Date.now() + 20 * 60_000;
                }
                const response = await tab.goto(link, { waitUntil: 'networkidle' });
                if (!response?.ok()) throw new Error(`the page answered ${response?.status()}`);
                await tab.addStyleTag({ content: '.preview-bar,.floating-contact{display:none!important}' });
                // The test store's own product and category names stay out of the pictures.
                await tab.evaluate(() => {
                    const names = ['Clothing', 'Beauty', 'Home', 'Gifts', 'Kids', 'Food'];
                    document.querySelectorAll('.card-title, .featured-name').forEach(element => {
                        element.textContent = 'Product name';
                    });
                    document.querySelectorAll('.tile-name').forEach((element, index) => {
                        element.textContent = names[index % names.length];
                    });
                });
                const sections = tab.locator('main section.section');
                if ((await sections.count()) === 0) throw new Error('nothing drawn');
                // Lazy pictures load as they come into view.
                for (let index = 0; index < (await sections.count()); index++) {
                    await sections.nth(index).scrollIntoViewIfNeeded();
                }
                await tab.evaluate(() => globalThis.scrollTo(0, 0));
                await tab
                    .waitForFunction(() => [...document.images].every(image => image.complete), null, {
                        timeout: 8000,
                    })
                    .catch(() => undefined);
                const first = sections.first();
                const last = sections.last();
                const top = (await first.boundingBox()).y;
                const bottom = (await last.boundingBox()).y + (await last.boundingBox()).height;
                // A section whole; a page down to about two screens.
                const height = Math.min(bottom - top, item.kind === 'page' ? 1600 : 1200);
                const shot = await tab.screenshot({
                    clip: {
                        x: 0,
                        y: top + (await tab.evaluate(() => globalThis.scrollY)),
                        width: 1280,
                        height,
                    },
                    fullPage: true,
                });
                await sharp(shot)
                    .resize({ width: WIDTH })
                    .webp({ quality: 70 })
                    .toFile(join(OUT, fileOf(item.key)));
                manifest[item.key] = fileOf(item.key);
                process.stdout.write('.');
            } catch (error) {
                failed.push(`${item.key}: ${error.message}`);
                process.stdout.write('x');
            }
        }
    } finally {
        await browser.close();
        await admin('mutation ($id: ID!) { deleteBdPage(id: $id) }', { id: pageId }).catch(() => undefined);
    }
    const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
    await writeFile(MANIFEST, `${JSON.stringify(sorted, null, 2)}\n`);
    console.log(`\n${Object.keys(sorted).length} pictures in the manifest.`);
    if (failed.length) {
        console.log(`Not drawn (${failed.length}):\n  ${failed.join('\n  ')}`);
        process.exitCode = 1;
    }
}

await main();
