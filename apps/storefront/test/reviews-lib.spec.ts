import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { piecesByVariant } from '../src/lib/cart';
import { fullStars, readReviewForm, reviewPage, REVIEWS_PER_PAGE } from '../src/lib/reviews';

/** Reviews and the quantity offer on the storefront (roadmap phase 26): the parts without a page. */

const form = (fields: Array<[string, string | File]>) => {
    const data = new FormData();
    for (const [name, value] of fields) data.append(name, value);
    return data;
};
const photo = (bytes: number, name = 'p.jpg') =>
    new File([new Uint8Array(bytes)], name, { type: 'image/jpeg' });

describe('the page of reviews in the address', () => {
    it('is a whole number from 1; anything else is the first page', () => {
        const page = (query: string) => reviewPage(new URLSearchParams(query));
        expect(REVIEWS_PER_PAGE).toBe(10);
        expect(page('')).toBe(1);
        expect(page('reviews=2')).toBe(2);
        expect(page('reviews=0')).toBe(1);
        expect(page('reviews=-3')).toBe(1);
        expect(page('reviews=2.5')).toBe(1);
        expect(page('reviews=1000')).toBe(1);
        expect(page('reviews=%3Cscript%3E')).toBe(1);
    });
});

describe('stars', () => {
    it('are full for the rating, rounded like the number beside them', () => {
        expect(fullStars(5)).toBe(5);
        expect(fullStars(4.5)).toBe(5);
        expect(fullStars(4.4)).toBe(4);
        expect(fullStars(0)).toBe(0);
        expect(fullStars(9)).toBe(5);
        expect(fullStars(-1)).toBe(0);
    });
});

describe('the review form', () => {
    it('reads one review per rated product, in either digits, and skips the unrated', () => {
        const reviews = readReviewForm(
            form([
                ['rating-7', '5'],
                ['text-7', 'ভালো <b>পণ্য</b>'],
                ['photos-7', new File([], '')],
                ['rating-8', ''],
                ['text-8', 'no rating, so left out'],
                ['rating-9', '৪'],
                ['rating-99', '5'],
            ]),
            ['7', '8', '9'],
        );
        expect(reviews).toEqual([
            // The text goes on exactly as typed: it is stored and shown as plain text.
            { productId: '7', rating: 5, text: 'ভালো <b>পণ্য</b>', photos: [] },
            { productId: '9', rating: 4, text: '', photos: [] },
        ]);
    });

    it('takes up to 3 photos of 5 MB, and says "photo" beyond that', () => {
        const three = readReviewForm(
            form([
                ['rating-7', '4'],
                ['photos-7', photo(10)],
                ['photos-7', photo(20)],
                ['photos-7', photo(5 * 1024 * 1024)],
            ]),
            ['7'],
        );
        expect(three).not.toBe('photo');
        expect((three as Array<{ photos: File[] }>)[0]!.photos).toHaveLength(3);
        expect(
            readReviewForm(
                form([
                    ['rating-7', '4'],
                    ...[1, 2, 3, 4].map(() => ['photos-7', photo(10)] as [string, File]),
                ]),
                ['7'],
            ),
        ).toBe('photo');
        expect(
            readReviewForm(
                form([
                    ['rating-7', '4'],
                    ['photos-7', photo(5 * 1024 * 1024 + 1)],
                ]),
                ['7'],
            ),
        ).toBe('photo');
        // Photos on a product without a rating are not looked at.
        expect(readReviewForm(form([['photos-7', photo(6 * 1024 * 1024)]]), ['7'])).toEqual([]);
    });
});

describe('a quantity offer’s pieces', () => {
    const id = (fields: Record<string, string>) => (name: string) =>
        /^[\w-]{1,40}$/.test(fields[name] ?? '') ? fields[name]! : null;

    it('are all the chosen variation unless another is picked for a piece', () => {
        expect([...piecesByVariant('3', 1, id({}))]).toEqual([['3', 1]]);
        expect([...piecesByVariant('3', 4, id({}))]).toEqual([['3', 4]]);
        // "Same as the first" is an empty value.
        expect([...piecesByVariant('3', 2, id({ 'piece-2-2': '' }))]).toEqual([['3', 2]]);
        expect([
            ...piecesByVariant('3', 4, id({ 'piece-4-2': '4', 'piece-4-3': '5', 'piece-4-4': '4' })),
        ]).toEqual([
            ['3', 1],
            ['4', 2],
            ['5', 1],
        ]);
    });

    it('ignores the pieces of an option that wasn’t chosen, and anything that isn’t an ID', () => {
        expect([...piecesByVariant('3', 2, id({ 'piece-4-2': '4', 'piece-2-2': '5; DROP' }))]).toEqual([
            ['3', 2],
        ]);
    });
});

describe('the product page', () => {
    const read = (file: string) => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');

    it('prints review text as text: no set:html near a review, line breaks by CSS', () => {
        for (const file of [
            'components/ProductReviews.astro',
            'components/QuantityOffer.astro',
            'pages/r/[token].astro',
        ]) {
            expect(read(file), file).not.toContain('set:html');
        }
        expect(read('components/ProductReviews.astro')).toContain(
            '<p class="product-review-text">{review.text}</p>',
        );
        expect(read('styles/global.css')).toMatch(/\.product-review-text \{[^}]*white-space: pre-line/);
    });

    it('builds structured data from real reviews only', () => {
        const page = read('pages/product/[slug].astro');
        expect(page).toContain('count: reviewSummary!.realCount');
        expect(page).toContain('average: reviewSummary!.realAverage');
        expect(page).toContain('items: reviews.filter(review => review.real)');
    });

    it('needs no script for the offer or the reviews', () => {
        for (const file of [
            'components/ProductReviews.astro',
            'components/QuantityOffer.astro',
            'components/Stars.astro',
            'pages/r/[token].astro',
        ]) {
            expect(read(file), file).not.toContain('<script');
        }
        // Nothing starts hidden waiting for JavaScript: the only hiding is CSS on the unchosen option.
        expect(read('components/QuantityOffer.astro')).not.toMatch(/\bhidden\b/);
    });
});
