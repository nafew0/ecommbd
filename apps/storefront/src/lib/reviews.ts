import { print } from '@0no-co/graphql.web';
import { REVIEW_LIMITS } from '@ecommbd/shared/reviews';
import { env } from '../env';
import { SUBMIT_REVIEWS } from './checkout-queries';
import { CoreUnavailableError, RateLimitedError } from './core';
import { formInteger } from './cart';
import type { Lang } from './i18n';

/** Reviews on a product page: how many show at once, and the page a `?reviews=` asks for. */
export const REVIEWS_PER_PAGE = 10;

/** The page of reviews in the address (`?reviews=2`): a whole number from 1, at most 999. */
export function reviewPage(params: URLSearchParams): number {
    const value = params.get('reviews') ?? '';
    return /^\d{1,3}$/.test(value) ? Math.max(1, Number(value)) : 1;
}

/** How many of five stars are drawn full: 4.5 and above rounds up, as the number beside them says. */
export function fullStars(rating: number): number {
    return Math.min(5, Math.max(0, Math.round(rating)));
}

export interface ReviewForm {
    productId: string;
    rating: number;
    text: string;
    photos: File[];
}

/**
 * The review form's fields, per product: `rating-<id>`, `text-<id>` and `photos-<id>`. A product
 * without a rating is left out. Returns `photo` when a product has too many photos or one is too
 * large (the core checks again, and checks that each really is an image).
 */
export function readReviewForm(form: FormData, productIds: string[]): ReviewForm[] | 'photo' {
    const reviews: ReviewForm[] = [];
    for (const productId of productIds) {
        const rating = formInteger(form.get(`rating-${productId}`), 1, 5);
        if (!rating) continue;
        const text = form.get(`text-${productId}`);
        const photos = form
            .getAll(`photos-${productId}`)
            // An empty file field arrives as a file with no name and no bytes.
            .filter((entry): entry is File => typeof entry !== 'string' && entry.size > 0);
        if (
            photos.length > REVIEW_LIMITS.photos ||
            photos.some(photo => photo.size > REVIEW_LIMITS.photoBytes)
        ) {
            return 'photo';
        }
        reviews.push({
            productId,
            rating,
            text: typeof text === 'string' ? text.slice(0, REVIEW_LIMITS.text * 4) : '',
            photos,
        });
    }
    return reviews;
}

export type SubmitReviewsResult = { error: string | null; saved: number; published: number };

/**
 * Sends the form to the core as a GraphQL multipart request (the photos are files, so the JSON
 * client in lib/core.ts doesn't fit). The core's address comes from our own settings, never from
 * the request.
 */
export async function submitReviews(
    input: { token: string; name: string; reviews: ReviewForm[] },
    lang: Lang,
    clientIp: string | undefined,
): Promise<SubmitReviewsResult> {
    const { CORE_URL, CORE_TIMEOUT_MS } = env();
    const body = new FormData();
    const map: Record<string, string[]> = {};
    const files: File[] = [];
    const variables = {
        token: input.token,
        name: input.name,
        reviews: input.reviews.map((review, r) => ({
            productId: review.productId,
            rating: review.rating,
            text: review.text,
            photos: review.photos.map((photo, p) => {
                map[String(files.length)] = [`variables.reviews.${r}.photos.${p}`];
                files.push(photo);
                return null;
            }),
        })),
    };
    body.append('operations', JSON.stringify({ query: print(SUBMIT_REVIEWS), variables }));
    body.append('map', JSON.stringify(map));
    files.forEach((file, index) => body.append(String(index), file, file.name || 'photo.jpg'));
    const headers: Record<string, string> = {
        accept: 'application/json',
        // A multipart request without this header is refused by the core's CSRF protection.
        'apollo-require-preflight': 'true',
    };
    if (clientIp) headers['x-forwarded-for'] = clientIp;
    let response: Response;
    try {
        response = await fetch(`${CORE_URL}/shop-api?languageCode=${lang}`, {
            method: 'POST',
            headers,
            body,
            // Photos take longer than a query.
            signal: AbortSignal.timeout(Math.max(CORE_TIMEOUT_MS, 30_000)),
        });
    } catch (error) {
        throw new CoreUnavailableError(`The core did not answer: ${(error as Error).name}`);
    }
    if (response.status >= 500) throw new CoreUnavailableError(`The core answered HTTP ${response.status}`);
    const json = (await response.json().catch(() => null)) as {
        data?: { submitBdReviews: SubmitReviewsResult };
        errors?: Array<{ extensions?: { code?: string } }>;
    } | null;
    if (json?.errors?.[0]?.extensions?.code === 'RATE_LIMITED') throw new RateLimitedError();
    // Anything else the core refuses (a file it can't read as a form part) is a photo problem.
    return json?.data?.submitBdReviews ?? { error: 'photo', saved: 0, published: 0 };
}
