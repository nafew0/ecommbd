import { describe, expect, it } from 'vitest';
import { assetIdsIn, withoutAsset } from './asset-refs';
import { createSection } from './document';

const image = (assetId: string | number) => ({ assetId, preview: `/assets/${assetId}.jpg` });

/** A stored layout with pictures in a field, a background, a free section's element and a list. */
const stored = {
    sections: [
        {
            uid: 'hero',
            type: 'hero',
            settings: { image: image('7'), phoneImage: null },
            style: { background: 'image', backgroundImage: image(8) },
            blocks: [],
        },
        {
            uid: 'free',
            type: 'custom',
            settings: {},
            children: [
                { uid: 'n1', type: 'image', settings: { image: image('7'), alt: { bn: '', en: '' } } },
                { uid: 'n2', type: 'gallery', settings: { photos: [image('9'), image('7')] } },
            ],
        },
    ],
};

describe('pictures in layout JSON', () => {
    it('finds every picture once, wherever it sits', () => {
        expect(assetIdsIn(stored).sort()).toEqual(['7', '8', '9']);
        expect(assetIdsIn(null)).toEqual([]);
        expect(assetIdsIn({ seo: { title: { bn: '', en: '' }, image: image('12') } })).toEqual(['12']);
    });

    it('finds the pictures of a real section', () => {
        const section = createSection('hero');
        section.settings.image = { assetId: '21', preview: '' };
        expect(assetIdsIn({ sections: [section] })).toEqual(['21']);
    });

    it('empties fields showing a deleted picture and drops it from lists', () => {
        const { value, changed } = withoutAsset(stored, '7');
        expect(changed).toBe(true);
        expect(value.sections[0]!.settings.image).toBeNull();
        expect(value.sections[0]!.style?.backgroundImage).toEqual(image(8));
        expect(value.sections[1]!.children![0]!.settings.image).toBeNull();
        expect(value.sections[1]!.children![1]!.settings.photos).toEqual([image('9')]);
        expect(assetIdsIn(value).sort()).toEqual(['8', '9']);
        // The stored copy is untouched.
        expect(assetIdsIn(stored)).toContain('7');
    });

    it('matches numbers and strings alike, and leaves a document without it as it was', () => {
        expect(withoutAsset(stored, '8').value.sections[0]!.style?.backgroundImage).toBeNull();
        const untouched = withoutAsset(stored, '99');
        expect(untouched).toEqual({ value: stored, changed: false });
        expect(untouched.value).toBe(stored);
        expect(withoutAsset('text', '7')).toEqual({ value: 'text', changed: false });
    });
});
