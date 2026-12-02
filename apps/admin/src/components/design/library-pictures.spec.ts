import {
    LANDING_TEMPLATES,
    PAGE_DESIGNS,
    readySectionsFor,
    STARTERS,
    STORE_DESIGNS,
} from '@ecommbd/sections';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import pictures from './library-pictures.json';

/**
 * Every card in the Add panel's Sections and Pages tabs shows a real picture (redesign R6).
 * A new ready section, design or sales template fails here until its picture is made:
 * run scripts/library-thumbnails.mjs against a local test store.
 */
describe('library pictures', () => {
    const manifest: Record<string, string> = pictures;
    const keys = [
        ...readySectionsFor('all', 'all').map(item => `ready:${item.id}`),
        ...STORE_DESIGNS.map(design => `design:${design.id}`),
        ...PAGE_DESIGNS.map(design => `design:${design.id}`),
        ...STARTERS.map(name => `design:starter-${name}`),
        ...LANDING_TEMPLATES.map(template => `landing:${template.id}`),
    ];

    it('has a picture for every ready section, design and sales template', () => {
        expect(keys.filter(key => !manifest[key])).toEqual([]);
    });

    it('has every picture it lists on disk', () => {
        const folder = join(__dirname, '../../../public/library');
        expect(Object.values(manifest).filter(file => !existsSync(join(folder, file)))).toEqual([]);
    });
});
