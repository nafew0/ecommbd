/* eslint-disable @typescript-eslint/no-require-imports -- size-limit loads CommonJS configuration. */
/**
 * JavaScript budgets for the storefront's built files (roadmap phase 17, architecture.md
 * Decision 2), gzipped, checked by `npm run test:speed` and CI after `npm run build`.
 *
 * - Every file: 30 kB, or 45 kB for checkout and sales-page scripts.
 * - The speed beacon, which every page with it ships: its loader within 600 B, and web-vitals
 *   (loaded by sampled visits only) within 3.5 kB. See docs/decisions.md, 2026-10-23.
 * - The custom-scripts loader (phase 26) within 600 B. The merchant's own scripts are not ours and
 *   are not counted here: the admin shows their size.
 * - The tracker (phases 20 and 31), only on stores with Meta, TikTok, GA4's tag or Tag Manager:
 *   within 2.5 kB. TikTok's, GA4's and Tag Manager's part (phase 31) is a file of its own, fetched
 *   only by stores that turned one of their browser scripts on: within 2 kB. The platforms' own
 *   scripts are not ours and load only after the page is idle or touched.
 */
const fs = require('node:fs');
const path = require('node:path');
const dir = 'apps/storefront/dist/client/_astro';

function limit(file) {
    if (/^VitalsBeacon\./.test(file)) return '600 B';
    if (/^web-vitals\./.test(file)) return '3.5 kB';
    // The custom-scripts loader (phase 26): only on pages of stores that use custom scripts.
    if (/^custom-scripts\./.test(file)) return '600 B';
    // The tracker and its phase 31 part: only on stores that use them.
    if (/^meta\./.test(file)) return '2.5 kB';
    if (/^marketing\./.test(file)) return '2 kB';
    return /checkout|sales|order-form/i.test(file) ? '45 kB' : '30 kB';
}

module.exports = fs
    .readdirSync(dir)
    .filter(file => file.endsWith('.js'))
    .map(file => ({ name: file, path: path.join(dir, file), limit: limit(file), gzip: true }));
