import { richTextToPlain } from './rich-text';

/**
 * Product feeds for Meta's catalog and Google Merchant Center (roadmap phase 31): RSS 2.0 with
 * Google's `g:` namespace, which both read. One item per variant. Pure: the core loads the
 * catalogue a page at a time and writes what this builds.
 */

export const FEED_KINDS = ['meta', 'google'] as const;
export type FeedKind = (typeof FEED_KINDS)[number];

export function isFeedKind(value: unknown): value is FeedKind {
    return (FEED_KINDS as readonly unknown[]).includes(value);
}

/**
 * Each platform's limits (their product data specifications, read 2026-11-26). Meta takes up to 50
 * more images and Google 10; ten is plenty for both.
 */
export const FEED_LIMITS = {
    meta: { id: 100, title: 200, description: 9999, brand: 100, moreImages: 10 },
    google: { id: 50, title: 150, description: 5000, brand: 70, moreImages: 10 },
} as const;

/** Meta writes availability with spaces, Google with underscores. */
const AVAILABILITY = {
    meta: { in: 'in stock', out: 'out of stock' },
    google: { in: 'in_stock', out: 'out_of_stock' },
} as const;

/** What the core knows about one variant. Money is integer poisha. */
export interface FeedVariant {
    /** The variant's ID as the storefront shows it: the same as `content_ids` in events (phase 20). */
    id: string;
    /** The product's group ID: never the same as any variant's `id`. */
    groupId: string;
    productName: string;
    variantName: string;
    /** How many variants the product has that shoppers can buy. */
    variantCount: number;
    /** Rich text or plain text. */
    description: string;
    link: string;
    /** Absolute addresses, the main picture first. */
    images: string[];
    brand: string;
    inStock: boolean;
    price: number | null;
    /** The struck-through price, when the variant is discounted. */
    oldPrice: number | null;
}

/** Why a variant is left out of the feeds. */
export type FeedExclusion = 'noImage' | 'noPrice';

export interface FeedItem {
    id: string;
    groupId: string;
    title: string;
    description: string;
    link: string;
    imageLink: string;
    moreImages: string[];
    brand: string;
    inStock: boolean;
    /** The regular price, `1250.00 BDT`. */
    price: string;
    /** The price now, when it is lower than the regular price. */
    salePrice: string | null;
}

/** `125000` poisha → `1250.00 BDT`: a number with a period, a space, the currency code. */
export function feedPrice(poisha: number): string {
    return `${(Math.round(poisha) / 100).toFixed(2)} BDT`;
}

/** At most `max` characters, never half of a character outside the basic plane. */
function cut(text: string, max: number): string {
    const characters = Array.from(text);
    return characters.length <= max ? text : characters.slice(0, max).join('').trimEnd();
}

/**
 * The item's title: the product's name, and the variant's when the product has several. Vendure
 * usually names a variant "Product Red L" already; a variant name that doesn't start with the
 * product's is added after it.
 */
export function feedTitle(
    variant: Pick<FeedVariant, 'productName' | 'variantName' | 'variantCount'>,
): string {
    const product = variant.productName.replace(/\s+/g, ' ').trim();
    const name = variant.variantName.replace(/\s+/g, ' ').trim();
    if (variant.variantCount <= 1 || !name || name === product) return product || name;
    if (!product || name.toLowerCase().startsWith(product.toLowerCase())) return name;
    return `${product} - ${name}`;
}

/**
 * One variant as a feed item for a platform, or why it is left out: no picture, or no price.
 * The description is plain text (rich text stripped), or the title when there is none. A variant
 * with an old price above its price shows the old price as the price and its own as the sale price.
 */
export function buildFeedItem(
    kind: FeedKind,
    variant: FeedVariant,
): { ok: true; item: FeedItem } | { ok: false; reason: FeedExclusion } {
    const limits = FEED_LIMITS[kind];
    if (variant.price == null || variant.price <= 0) return { ok: false, reason: 'noPrice' };
    const [imageLink, ...moreImages] = variant.images.filter(Boolean);
    if (!imageLink) return { ok: false, reason: 'noImage' };
    const title = cut(feedTitle(variant), limits.title);
    const discounted = variant.oldPrice != null && variant.oldPrice > variant.price;
    return {
        ok: true,
        item: {
            id: variant.id,
            groupId: variant.groupId,
            title,
            description: richTextToPlain(variant.description, limits.description) || title,
            link: variant.link,
            imageLink,
            moreImages: [...new Set(moreImages)].filter(url => url !== imageLink).slice(0, limits.moreImages),
            brand: cut(variant.brand.trim(), limits.brand),
            inStock: variant.inStock,
            price: feedPrice(discounted ? variant.oldPrice! : variant.price),
            salePrice: discounted ? feedPrice(variant.price) : null,
        },
    };
}

/**
 * Characters XML 1.0 does not allow at all (control characters other than tab, new line and
 * carriage return; lone halves of a pair; U+FFFE and U+FFFF): a feed with one is refused whole.
 */
const XML_FORBIDDEN =
    // eslint-disable-next-line no-control-regex -- control characters are exactly what it removes.
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Text safe inside an XML element or attribute. Bangla and every other script stay as they are. */
export function xmlText(value: string): string {
    return value
        .replace(XML_FORBIDDEN, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

const tag = (name: string, value: string) => `<${name}>${xmlText(value)}</${name}>`;

/** The start of a feed: the channel with the store's name and address. */
export function feedOpenXml(channel: { title: string; link: string; description: string }): string {
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">',
        '<channel>',
        tag('title', channel.title),
        tag('link', channel.link),
        tag('description', channel.description),
        '',
    ].join('\n');
}

export const FEED_CLOSE_XML = '</channel>\n</rss>\n';

/**
 * One `<item>`. Every item is `new`. We keep no barcodes (GTIN) or manufacturer part numbers, so
 * Google is told there are none (`identifier_exists` = `no`; an invented MPN is against its rules);
 * Meta needs one of GTIN, MPN or brand, and gets the brand.
 */
export function feedItemXml(kind: FeedKind, item: FeedItem): string {
    const availability = AVAILABILITY[kind];
    return [
        '<item>',
        tag('g:id', item.id),
        tag('g:item_group_id', item.groupId),
        tag('g:title', item.title),
        tag('g:description', item.description),
        tag('g:link', item.link),
        tag('g:image_link', item.imageLink),
        ...item.moreImages.map(url => tag('g:additional_image_link', url)),
        tag('g:brand', item.brand),
        tag('g:condition', 'new'),
        tag('g:availability', item.inStock ? availability.in : availability.out),
        tag('g:price', item.price),
        ...(item.salePrice ? [tag('g:sale_price', item.salePrice)] : []),
        ...(kind === 'google' ? [tag('g:identifier_exists', 'no')] : []),
        '</item>',
        '',
    ].join('\n');
}
