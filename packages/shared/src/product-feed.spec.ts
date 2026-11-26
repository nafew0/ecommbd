import { describe, expect, it } from 'vitest';
import {
    buildFeedItem,
    FEED_CLOSE_XML,
    feedItemXml,
    feedOpenXml,
    feedPrice,
    feedTitle,
    type FeedVariant,
    isFeedKind,
    xmlText,
} from './product-feed';

const variant = (patch: Partial<FeedVariant> = {}): FeedVariant => ({
    id: '12',
    groupId: 'p-7',
    productName: 'সুতি পাঞ্জাবি',
    variantName: 'সুতি পাঞ্জাবি লাল L',
    variantCount: 3,
    description: '<p>ঈদের জন্য <strong>সুতি</strong> পাঞ্জাবি</p><p>Soft &amp; light</p>',
    link: 'https://shop.example.com/product/cotton-panjabi/',
    images: ['https://shop.example.com/assets/a.jpg?format=jpg', 'https://shop.example.com/assets/b.jpg'],
    brand: 'Aarong',
    inStock: true,
    price: 125000,
    oldPrice: null,
    ...patch,
});

const item = (patch: Partial<FeedVariant> = {}, kind: 'meta' | 'google' = 'meta') => {
    const built = buildFeedItem(kind, variant(patch));
    if (!built.ok) throw new Error(built.reason);
    return built.item;
};

describe('feed prices', () => {
    it('writes whole taka with two decimals and the currency code', () => {
        expect(feedPrice(125000)).toBe('1250.00 BDT');
        expect(feedPrice(100)).toBe('1.00 BDT');
        expect(feedPrice(99950)).toBe('999.50 BDT');
        expect(feedPrice(1_000_000_00)).toBe('1000000.00 BDT');
    });

    it('shows a discount as the old price and a sale price', () => {
        expect(item({ oldPrice: 150000 })).toMatchObject({ price: '1500.00 BDT', salePrice: '1250.00 BDT' });
        // An old price that isn't higher is no discount.
        expect(item({ oldPrice: 125000 })).toMatchObject({ price: '1250.00 BDT', salePrice: null });
        expect(item({ oldPrice: 100000 })).toMatchObject({ price: '1250.00 BDT', salePrice: null });
        expect(item()).toMatchObject({ price: '1250.00 BDT', salePrice: null });
    });
});

describe('feed items', () => {
    it('leaves out a variant with no price or no picture, and says why', () => {
        expect(buildFeedItem('meta', variant({ price: null }))).toEqual({ ok: false, reason: 'noPrice' });
        expect(buildFeedItem('meta', variant({ price: 0 }))).toEqual({ ok: false, reason: 'noPrice' });
        expect(buildFeedItem('google', variant({ images: [] }))).toEqual({ ok: false, reason: 'noImage' });
        expect(buildFeedItem('google', variant({ images: [''] }))).toEqual({ ok: false, reason: 'noImage' });
    });

    it('titles a variant with the product name, and the variant’s when there are several', () => {
        expect(feedTitle({ productName: 'Silk Saree', variantName: 'Silk Saree', variantCount: 1 })).toBe(
            'Silk Saree',
        );
        expect(feedTitle({ productName: 'Silk Saree', variantName: 'Silk Saree Red', variantCount: 1 })).toBe(
            'Silk Saree',
        );
        expect(
            feedTitle({ productName: 'Silk  Saree', variantName: 'silk saree Red', variantCount: 2 }),
        ).toBe('silk saree Red');
        expect(feedTitle({ productName: 'Silk Saree', variantName: 'Red', variantCount: 2 })).toBe(
            'Silk Saree - Red',
        );
        expect(feedTitle({ productName: 'Silk Saree', variantName: ' ', variantCount: 2 })).toBe(
            'Silk Saree',
        );
        expect(feedTitle({ productName: 'Silk Saree', variantName: 'Silk Saree', variantCount: 2 })).toBe(
            'Silk Saree',
        );
        expect(feedTitle({ productName: '', variantName: 'Red', variantCount: 2 })).toBe('Red');
        expect(feedTitle({ productName: '', variantName: 'Red', variantCount: 1 })).toBe('Red');
        expect(item().title).toBe('সুতি পাঞ্জাবি লাল L');
    });

    it('keeps the description plain text, and falls back to the title', () => {
        expect(item().description).toBe('ঈদের জন্য সুতি পাঞ্জাবি Soft & light');
        expect(item({ description: '' }).description).toBe('সুতি পাঞ্জাবি লাল L');
        expect(item({ description: '<p> </p>' }).description).toBe('সুতি পাঞ্জাবি লাল L');
    });

    it('cuts long text at each platform’s limit, never inside a character', () => {
        const long = 'ক'.repeat(300);
        expect(Array.from(item({ productName: long, variantCount: 1 }, 'meta').title)).toHaveLength(200);
        expect(Array.from(item({ productName: long, variantCount: 1 }, 'google').title)).toHaveLength(150);
        // A character outside the basic plane (two code units) is kept whole or dropped whole.
        const emoji = '😀'.repeat(160);
        const title = item({ productName: emoji, variantCount: 1 }, 'google').title;
        expect(Array.from(title)).toHaveLength(150);
        expect(title.length).toBe(300);
        const description = 'word '.repeat(3000);
        expect(item({ description }, 'google').description.length).toBeLessThanOrEqual(5000);
        expect(item({ description }, 'meta').description.length).toBeLessThanOrEqual(9999);
        expect(item({ description }, 'meta').description.length).toBeGreaterThan(5000);
        expect(item({ brand: ` ${'b'.repeat(90)} ` }, 'google').brand).toHaveLength(70);
        expect(item({ brand: 'b'.repeat(90) }, 'meta').brand).toHaveLength(90);
    });

    it('puts the main picture first and up to ten more, each once', () => {
        const images = Array.from(
            { length: 14 },
            (_, index) => `https://shop.example.com/assets/${index}.jpg`,
        );
        const built = item({ images: [images[0]!, images[0]!, ...images, images[3]!] });
        expect(built.imageLink).toBe(images[0]);
        expect(built.moreImages).toEqual(images.slice(1, 11));
    });
});

describe('feed XML', () => {
    it('escapes markup and drops characters XML does not allow', () => {
        expect(xmlText(`Tom & Jerry <b>"big"</b> 'sale'`)).toBe(
            'Tom &amp; Jerry &lt;b&gt;&quot;big&quot;&lt;/b&gt; &apos;sale&apos;',
        );
        const controls = [0, 8, 11, 12, 14, 31, 127, 0xfffe, 0xffff].map(code => String.fromCharCode(code));
        expect(xmlText(`a${controls.join('')}b`)).toBe('ab');
        // Tab, new line and carriage return are allowed.
        expect(xmlText('a\tb\nc\rd')).toBe('a\tb\nc\rd');
        // Half of a pair is dropped; a whole pair and Bangla stay.
        const high = String.fromCharCode(0xd83d);
        const low = String.fromCharCode(0xde00);
        expect(xmlText(`a${high}b${low}c`)).toBe('abc');
        expect(xmlText(`a${high}${low}c`)).toBe(`a${high}${low}c`);
        expect(xmlText('সুতি পাঞ্জাবি ১২৫০৳')).toBe('সুতি পাঞ্জাবি ১২৫০৳');
    });

    it('writes Meta’s item with its required fields', () => {
        const xml = feedItemXml(
            'meta',
            item({ oldPrice: 150000, productName: 'Tom & <Jerry>', variantCount: 1 }),
        );
        expect(xml).toContain('<g:id>12</g:id>');
        expect(xml).toContain('<g:item_group_id>p-7</g:item_group_id>');
        expect(xml).toContain('<g:title>Tom &amp; &lt;Jerry&gt;</g:title>');
        expect(xml).toContain('<g:description>ঈদের জন্য সুতি পাঞ্জাবি Soft &amp; light</g:description>');
        expect(xml).toContain('<g:link>https://shop.example.com/product/cotton-panjabi/</g:link>');
        expect(xml).toContain(
            '<g:image_link>https://shop.example.com/assets/a.jpg?format=jpg</g:image_link>',
        );
        expect(xml).toContain(
            '<g:additional_image_link>https://shop.example.com/assets/b.jpg</g:additional_image_link>',
        );
        expect(xml).toContain('<g:brand>Aarong</g:brand>');
        expect(xml).toContain('<g:condition>new</g:condition>');
        expect(xml).toContain('<g:availability>in stock</g:availability>');
        expect(xml).toContain('<g:price>1500.00 BDT</g:price>');
        expect(xml).toContain('<g:sale_price>1250.00 BDT</g:sale_price>');
        expect(xml).not.toContain('identifier_exists');
        expect(feedItemXml('meta', item({ inStock: false }))).toContain(
            '<g:availability>out of stock</g:availability>',
        );
    });

    it('writes Google’s item with underscores and "no identifiers"', () => {
        const xml = feedItemXml('google', item({ images: ['https://shop.example.com/a.jpg'] }, 'google'));
        expect(xml).toContain('<g:availability>in_stock</g:availability>');
        expect(xml).toContain('<g:identifier_exists>no</g:identifier_exists>');
        expect(xml).not.toContain('sale_price');
        expect(xml).not.toContain('additional_image_link');
        expect(feedItemXml('google', item({ inStock: false }, 'google'))).toContain(
            '<g:availability>out_of_stock</g:availability>',
        );
    });

    it('opens and closes an RSS 2.0 channel with Google’s namespace', () => {
        const open = feedOpenXml({
            title: 'রহিম & Sons',
            link: 'https://shop.example.com/',
            description: 'Products',
        });
        expect(open.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
        expect(open).toContain('<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">');
        expect(open).toContain('<title>রহিম &amp; Sons</title>');
        expect(FEED_CLOSE_XML).toBe('</channel>\n</rss>\n');
        expect(isFeedKind('meta')).toBe(true);
        expect(isFeedKind('google')).toBe(true);
        expect(isFeedKind('tiktok')).toBe(false);
    });
});
