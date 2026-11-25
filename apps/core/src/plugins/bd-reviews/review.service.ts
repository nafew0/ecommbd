import {
    averageRating,
    cleanReviewName,
    cleanReviewText,
    dhakaInputToDate,
    initialReviewStatus,
    newTrackingToken,
    parseBdMobile,
    parseRating,
    REVIEW_LIMITS,
    REVIEW_STATUSES,
    reviewHoldReasons,
    type ReviewStatus,
    richTextToPlain,
    type SmsLanguage,
} from '@ecommbd/shared';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import {
    Asset,
    EventBus,
    type ID,
    Logger,
    Order,
    OrderService,
    OrderStateTransitionEvent,
    Product,
    ProductService,
    RequestContext,
    TransactionalConnection,
    TranslatorService,
} from '@vendure/core';
import { createHash, webcrypto } from 'node:crypto';
import { In, IsNull } from 'typeorm';
import { BdActivityEvent, StoreSettingsService } from '../bd-core';
import { BdImageService } from '../bd-images';
import { StorefrontChangedEvent } from '../cache-purge';
import { SmsService } from '../notifications';
import { WooMapping } from '../woo-import/entities';
import { WooExtra } from '../woo-import/helper-entities';
import { BD_REVIEWS_PLUGIN_OPTIONS, type BdReviewsPluginOptions, loggerCtx } from './constants';
import { BdReview, BdReviewRequest } from './entities';
import { ReviewSettingsService } from './settings.service';

/** Why a review form wasn't taken. `invalid` covers a link that is unknown, and an order no longer delivered. */
export type ReviewSubmitError = 'invalid' | 'used' | 'expired' | 'rating' | 'photo';

export interface ReviewFormInput {
    productId: ID;
    rating: number;
    text?: string | null;
    /** Photos already read from the upload, at most 5 MB each. */
    photos?: Array<{ data: Buffer; fileName: string }>;
}

export interface ReviewRequestView {
    status: 'ok' | 'used' | 'expired';
    /** The name the order was placed with: the form's suggestion for the display name. */
    name: string;
    products: Product[];
}

export interface ReviewListOptions {
    status?: string | null;
    productId?: ID | null;
    skip?: number | null;
    take?: number | null;
}

export interface StaffReviewInput {
    productId: ID;
    rating: number;
    text?: string | null;
    name: string;
    /** `2026-11-25T23:59`, Dhaka time; empty: now. */
    reviewedAtDhaka?: string | null;
}

const DAY = 24 * 60 * 60 * 1000;
const UNIQUE_VIOLATION = '23505';
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Product reviews (roadmap phase 26).
 * - **Collected** by an SMS after delivery: a link with a random token (only its hash is kept) that
 *   works once, for 30 days, and opens a form for the order's products. Those reviews are
 *   "verified"; nothing else ever is.
 * - **Moderated:** every review waits for staff, unless the store publishes verified reviews by
 *   itself; one with a link, a phone number or a blocked word always waits.
 * - **Shown** on the product page once approved. Approving or hiding one refreshes that product's
 *   cached pages.
 * - **Imported** WooCommerce reviews keep their date and come in approved, never verified.
 */
@Injectable()
export class ReviewService implements OnApplicationBootstrap {
    constructor(
        @Inject(BD_REVIEWS_PLUGIN_OPTIONS) private options: BdReviewsPluginOptions,
        private connection: TransactionalConnection,
        private eventBus: EventBus,
        private orders: OrderService,
        private products: ProductService,
        private translator: TranslatorService,
        private settings: ReviewSettingsService,
        private storeSettings: StoreSettingsService,
        private sms: SmsService,
        private images: BdImageService,
    ) {}

    onApplicationBootstrap() {
        this.eventBus.ofType(OrderStateTransitionEvent).subscribe(event => {
            if (event.toState !== 'Delivered') return;
            this.requestFor(event.ctx, event.order.id).catch((error: unknown) =>
                Logger.error(
                    `Could not ask for a review of order ${event.order.id}: ${String(error)}`,
                    loggerCtx,
                ),
            );
        });
    }

    // ----- collecting -----

    /**
     * After delivery: makes the order's review link and queues the "review" SMS with it. Nothing
     * happens when the SMS is off (the default), the customer opted out, or the order was imported.
     * One link per order, ever.
     */
    async requestFor(ctx: RequestContext, orderId: ID): Promise<void> {
        const base = this.options.storefrontUrl?.replace(/\/+$/, '');
        if (!base) return;
        const order = await this.orders.findOne(ctx, orderId, ['customer']);
        if (!order || order.customFields.imported || order.customFields.sendSms === false) return;
        const to = order.shippingAddress?.phoneNumber || order.customer?.customFields.phone;
        if (!to) return;
        const requests = this.connection.getRepository(ctx, BdReviewRequest);
        if (await requests.findOne({ where: { orderId: order.id } })) return;
        const token = newTrackingToken(bytes => webcrypto.getRandomValues(bytes));
        const language: SmsLanguage = order.customFields.locale === 'en' ? 'en' : 'bn';
        const { profile } = await this.storeSettings.get(ctx);
        const message = await this.sms.queueSms(ctx, {
            event: 'review',
            to,
            language,
            orderId: order.id,
            key: `order:${order.id}:review:${to}`,
            values: {
                name: order.shippingAddress?.fullName ?? order.customer?.firstName,
                orderNumber: order.customFields.orderNumber ?? order.code,
                storeName: profile.storeName[language] || profile.storeName.bn || profile.storeName.en,
                reviewUrl: `${base}/r/${token}`,
            },
        });
        // Off, opted out, not a mobile number, over the day's limit: no SMS carries the link, so no link.
        if (!message || message.status === 'skipped') return;
        try {
            await requests.save(
                new BdReviewRequest({
                    orderId: order.id,
                    tokenHash: hash(token),
                    expiresAt: new Date(Date.now() + REVIEW_LIMITS.linkDays * DAY),
                    usedAt: null,
                }),
            );
        } catch (error) {
            // The same event twice at the same moment: the other one's link stands.
            if ((error as { driverError?: { code?: string } }).driverError?.code !== UNIQUE_VIOLATION)
                throw error;
        }
    }

    private async requestByToken(ctx: RequestContext, token: string) {
        if (!/^[A-Za-z0-9_-]{20,32}$/.test(token)) return null;
        const request = await this.connection
            .getRepository(ctx, BdReviewRequest)
            .findOne({ where: { tokenHash: hash(token) } });
        if (!request) return null;
        const order = await this.orders.findOne(ctx, request.orderId, [
            'customer',
            'lines',
            'lines.productVariant',
        ]);
        // A returned or cancelled order is no longer "delivered": its link stops working.
        if (!order || order.state !== 'Delivered') return null;
        const status: ReviewRequestView['status'] = request.usedAt
            ? 'used'
            : request.expiresAt.getTime() <= Date.now()
              ? 'expired'
              : 'ok';
        const productIds = [
            ...new Set(
                order.lines.filter(line => line.quantity > 0).map(line => line.productVariant.productId),
            ),
        ];
        return { request, order, status, productIds };
    }

    /** What the review form shows for this link; null when the link is not one of ours. */
    async lookup(ctx: RequestContext, token: string): Promise<ReviewRequestView | null> {
        const found = await this.requestByToken(ctx, token);
        if (!found) return null;
        const products =
            found.status === 'ok'
                ? await this.products.findByIds(ctx, found.productIds, ['featuredAsset'])
                : [];
        return {
            status: found.status,
            name: cleanReviewName(found.order.shippingAddress?.fullName),
            products: products.filter(product => product.enabled),
        };
    }

    /**
     * Saves the form's reviews: one per product of the order, each with a rating. The link is used
     * up by the first form that saves anything. Returns how many showed at once.
     */
    async submit(
        ctx: RequestContext,
        token: string,
        name: string | null | undefined,
        forms: ReviewFormInput[],
    ): Promise<{ error: ReviewSubmitError } | { error: null; saved: number; published: number }> {
        const found = await this.requestByToken(ctx, token);
        if (!found) return { error: 'invalid' };
        if (found.status !== 'ok') return { error: found.status };
        const { order, request } = found;
        const allowed = new Set(found.productIds.map(String));
        const chosen = new Map<string, ReviewFormInput & { rating: number }>();
        for (const form of forms.slice(0, 50)) {
            const rating = parseRating(form.rating);
            const productId = String(form.productId);
            if (rating && allowed.has(productId) && !chosen.has(productId))
                chosen.set(productId, { ...form, rating });
        }
        if (!chosen.size) return { error: 'rating' };
        for (const form of chosen.values()) {
            const photos = form.photos ?? [];
            if (
                photos.length > REVIEW_LIMITS.photos ||
                photos.some(photo => !photo.data.length || photo.data.length > REVIEW_LIMITS.photoBytes)
            ) {
                return { error: 'photo' };
            }
        }
        try {
            // One transaction: a refused photo undoes everything, so the shopper can send the form again.
            return await this.connection.withTransaction(ctx, tx =>
                this.save(tx, request, order, name, chosen),
            );
        } catch (error) {
            if (error instanceof ReviewPhotoError) return { error: 'photo' };
            throw error;
        }
    }

    private async save(
        ctx: RequestContext,
        request: BdReviewRequest,
        order: Order,
        name: string | null | undefined,
        chosen: Map<string, ReviewFormInput & { rating: number }>,
    ): Promise<{ error: 'used' } | { error: null; saved: number; published: number }> {
        // Single use, also when two forms arrive together: only one of them takes the link.
        const taken = await this.connection
            .getRepository(ctx, BdReviewRequest)
            .update({ id: request.id, usedAt: IsNull() }, { usedAt: new Date() });
        if (!taken.affected) return { error: 'used' };
        const settings = await this.settings.get(ctx);
        const shownName =
            cleanReviewName(name) || cleanReviewName(order.shippingAddress?.fullName) || 'Customer';
        const parsedPhone = parseBdMobile(
            order.shippingAddress?.phoneNumber || order.customer?.customFields.phone || '',
        );
        const reviews: BdReview[] = [];
        for (const [productId, form] of chosen) {
            const assetIds: number[] = [];
            for (const photo of form.photos ?? []) {
                let asset: unknown;
                try {
                    // The phase 09 pipeline: type and size checks, EXIF and location removed, WebP sizes.
                    asset = await this.images.createImageAsset(ctx, photo);
                } catch {
                    asset = null;
                }
                if (!(asset instanceof Asset)) throw new ReviewPhotoError();
                assetIds.push(Number(asset.id));
            }
            const text = cleanReviewText(form.text);
            const holdReasons = reviewHoldReasons(text, shownName, settings.blockedWords);
            reviews.push(
                new BdReview({
                    productId: Number(productId),
                    orderId: order.id,
                    rating: form.rating,
                    text,
                    name: shownName,
                    phone: parsedPhone.ok ? parsedPhone.phone.e164 : null,
                    status: initialReviewStatus({
                        held: holdReasons.length > 0,
                        verified: true,
                        autoPublishVerified: settings.autoPublishVerified,
                    }),
                    holdReasons,
                    verified: true,
                    source: 'sms',
                    sourceKey: null,
                    assetIds,
                    reviewedAt: new Date(),
                }),
            );
        }
        await this.connection.getRepository(ctx, BdReview).save(reviews);
        const published = reviews.filter(review => review.status === 'approved');
        await this.purge(
            ctx,
            published.map(review => review.productId),
        );
        return { error: null, saved: reviews.length, published: published.length };
    }

    // ----- the storefront -----

    /**
     * A product's approved reviews in numbers. `real…` leaves out reviews staff wrote: only those
     * go into the page's structured data (AggregateRating).
     */
    async summary(ctx: RequestContext, productId: ID) {
        const rows: Array<{ real: boolean; count: string; sum: string }> = await this.connection
            .getRepository(ctx, BdReview)
            .createQueryBuilder('review')
            .select(`review.source != 'staff'`, 'real')
            .addSelect('COUNT(*)', 'count')
            .addSelect('SUM(review.rating)', 'sum')
            .where('review.productId = :productId', { productId })
            .andWhere(`review.status = 'approved'`)
            .groupBy(`review.source != 'staff'`)
            .getRawMany();
        const total = (list: typeof rows) => ({
            count: list.reduce((sum, row) => sum + Number(row.count), 0),
            sum: list.reduce((sum, row) => sum + Number(row.sum), 0),
        });
        const all = total(rows);
        const real = total(rows.filter(row => row.real));
        return {
            count: all.count,
            average: averageRating(all.sum, all.count),
            realCount: real.count,
            realAverage: averageRating(real.sum, real.count),
        };
    }

    /** A product's approved reviews, newest first. */
    async forProduct(
        ctx: RequestContext,
        productId: ID,
        options: { skip?: number | null; take?: number | null },
    ) {
        const [items, totalItems] = await this.connection.getRepository(ctx, BdReview).findAndCount({
            where: { productId, status: 'approved' },
            order: { reviewedAt: 'DESC', id: 'DESC' },
            skip: Math.max(0, options.skip ?? 0),
            take: Math.min(50, Math.max(1, options.take ?? 10)),
        });
        return { items, totalItems };
    }

    /** A review's photos, in the order they were added. */
    async photos(ctx: RequestContext, review: Pick<BdReview, 'assetIds'>): Promise<Asset[]> {
        const ids = (review.assetIds ?? []).slice(0, REVIEW_LIMITS.photos);
        if (!ids.length) return [];
        const assets = await this.connection.getRepository(ctx, Asset).find({ where: { id: In(ids) } });
        return ids.map(id => assets.find(asset => Number(asset.id) === id)).filter((a): a is Asset => !!a);
    }

    // ----- the merchant admin -----

    async list(ctx: RequestContext, options: ReviewListOptions) {
        const status = REVIEW_STATUSES.find(value => value === options.status);
        const [items, totalItems] = await this.connection.getRepository(ctx, BdReview).findAndCount({
            where: {
                ...(status ? { status } : {}),
                ...(options.productId ? { productId: options.productId } : {}),
            },
            // The queue reads oldest first; everything else newest first.
            order:
                status === 'pending' ? { reviewedAt: 'ASC', id: 'ASC' } : { reviewedAt: 'DESC', id: 'DESC' },
            skip: Math.max(0, options.skip ?? 0),
            take: Math.min(100, Math.max(1, options.take ?? 25)),
        });
        const names = await this.productNames(
            ctx,
            items.map(item => item.productId),
        );
        const numbers = await this.orderNumbers(
            ctx,
            items.map(item => item.orderId),
        );
        return {
            items: items.map(item => ({
                ...item,
                productName: names.get(String(item.productId)) ?? '',
                orderNumber: item.orderId ? (numbers.get(String(item.orderId)) ?? null) : null,
            })),
            totalItems,
        };
    }

    /** How many reviews are in each status, for the screen's tabs. */
    async counts(ctx: RequestContext): Promise<Record<ReviewStatus, number>> {
        const rows: Array<{ status: ReviewStatus; count: string }> = await this.connection
            .getRepository(ctx, BdReview)
            .createQueryBuilder('review')
            .select('review.status', 'status')
            .addSelect('COUNT(*)', 'count')
            .groupBy('review.status')
            .getRawMany();
        const counts = { pending: 0, approved: 0, rejected: 0, spam: 0 };
        for (const row of rows) counts[row.status] = Number(row.count);
        return counts;
    }

    /** Approve, reject or mark as spam. Returns how many changed. */
    async setStatus(ctx: RequestContext, ids: ID[], status: string): Promise<number> {
        const next = REVIEW_STATUSES.find(value => value === status);
        if (!next || !ids.length) return 0;
        const repo = this.connection.getRepository(ctx, BdReview);
        const reviews = (await repo.find({ where: { id: In(ids.slice(0, 100)) } })).filter(
            review => review.status !== next,
        );
        for (const review of reviews) {
            const before = review.status;
            await repo.update(review.id, { status: next });
            await this.eventBus.publish(
                new BdActivityEvent(ctx, {
                    action: `review.${next}`,
                    entityType: 'BdReview',
                    entityId: review.id,
                    before: { status: before },
                    after: { status: next },
                }),
            );
        }
        // Showing one, or taking a shown one down, changes the product's page.
        await this.purge(
            ctx,
            reviews
                .filter(review => next === 'approved' || review.status === 'approved')
                .map(review => review.productId),
        );
        return reviews.length;
    }

    /**
     * A review typed in by staff (one a customer sent on Messenger, say). It shows at once, is
     * never "verified", and is left out of the page's structured data.
     */
    async createByStaff(
        ctx: RequestContext,
        input: StaffReviewInput,
    ): Promise<{ review: BdReview | null; errors: Array<{ path: string; code: string }> }> {
        const errors: Array<{ path: string; code: string }> = [];
        const rating = parseRating(input.rating);
        const name = cleanReviewName(input.name);
        if (!rating) errors.push({ path: 'rating', code: 'invalid' });
        if (!name) errors.push({ path: 'name', code: 'required' });
        const product = await this.connection
            .getRepository(ctx, Product)
            .findOne({ where: { id: input.productId, deletedAt: IsNull() } });
        if (!product) errors.push({ path: 'productId', code: 'notFound' });
        const typed = (input.reviewedAtDhaka ?? '').trim();
        const reviewedAt = typed ? dhakaInputToDate(typed) : new Date();
        if (!reviewedAt || reviewedAt.getTime() > Date.now() + 60_000) {
            errors.push({ path: 'reviewedAtDhaka', code: 'invalid' });
        }
        if (errors.length || !rating || !product || !reviewedAt) return { review: null, errors };
        const review = await this.connection.getRepository(ctx, BdReview).save(
            new BdReview({
                productId: product.id,
                orderId: null,
                rating,
                text: cleanReviewText(input.text),
                name,
                phone: null,
                status: 'approved',
                holdReasons: [],
                verified: false,
                source: 'staff',
                sourceKey: null,
                assetIds: [],
                reviewedAt,
            }),
        );
        await this.eventBus.publish(
            new BdActivityEvent(ctx, {
                action: 'review.created',
                entityType: 'BdReview',
                entityId: review.id,
                after: { productId: String(product.id), rating, name },
            }),
        );
        await this.purge(ctx, [product.id]);
        return { review, errors: [] };
    }

    // ----- imports -----

    /**
     * One approved WooCommerce review (phase 22 keeps them in `woo_extra`) as a review here, with
     * its original date. Safe to repeat: a review already copied only gets its text, rating and
     * name refreshed; what staff decided about it stays.
     */
    async importWoo(
        ctx: RequestContext,
        sourceId: ID,
        data: Record<string, unknown>,
    ): Promise<'created' | 'updated' | 'skipped'> {
        const rating = parseRating(Number(data.rating));
        if (!rating || data.id == null || data.product_id == null) return 'skipped';
        const mapping = await this.connection.getRepository(ctx, WooMapping).findOne({
            where: { sourceId: Number(sourceId), kind: 'products', sourceKey: String(data.product_id) },
        });
        if (!mapping?.targetId) return 'skipped';
        const sourceKey = `woo:${sourceId}:${String(data.id)}`.slice(0, 100);
        const written = new Date(`${String(data.date_created_gmt ?? '')}Z`);
        const fields = {
            productId: Number(mapping.targetId),
            rating,
            // WooCommerce reviews are HTML: only their text is kept.
            text: cleanReviewText(richTextToPlain(String(data.review ?? ''), REVIEW_LIMITS.text)),
            name: cleanReviewName(String(data.reviewer ?? '')) || 'Customer',
            reviewedAt: Number.isNaN(written.getTime()) ? new Date() : written,
        };
        const repo = this.connection.getRepository(ctx, BdReview);
        const existing = await repo.findOne({ where: { sourceKey } });
        if (existing) {
            await repo.update(existing.id, fields);
            return 'updated';
        }
        await repo.save(
            new BdReview({
                ...fields,
                orderId: null,
                phone: null,
                status: 'approved',
                holdReasons: [],
                verified: false,
                source: 'import',
                sourceKey,
                assetIds: [],
            }),
        );
        return 'created';
    }

    /** Every review the WooCommerce import has kept so far (the store-defaults step). */
    async importAllWoo(ctx: RequestContext): Promise<number> {
        const rows = await this.connection.getRepository(ctx, WooExtra).find({ where: { kind: 'reviews' } });
        let created = 0;
        const productIds = new Set<ID>();
        for (const row of rows) {
            if ((await this.importWoo(ctx, row.sourceId, row.data)) === 'created') created++;
            const mapped = await this.connection.getRepository(ctx, BdReview).findOne({
                where: { sourceKey: `woo:${row.sourceId}:${row.sourceKey}` },
                select: { id: true, productId: true },
            });
            if (mapped) productIds.add(mapped.productId);
        }
        if (created) await this.purge(ctx, [...productIds]);
        return created;
    }

    // ----- helpers -----

    /** Refreshes the cached pages of these products (phase 17). */
    private async purge(ctx: RequestContext, productIds: ID[]) {
        const tags = [...new Set(productIds.map(id => `product:${id}`))];
        if (!tags.length) return;
        await this.eventBus.publish(new StorefrontChangedEvent(ctx, tags.length > 50 ? ['products'] : tags));
    }

    private async productNames(ctx: RequestContext, ids: ID[]): Promise<Map<string, string>> {
        const unique = [...new Set(ids.map(String))];
        if (!unique.length) return new Map();
        const products = await this.connection
            .getRepository(ctx, Product)
            .find({ where: { id: In(unique) }, relations: { translations: true } });
        return new Map(
            products.map(product => [String(product.id), this.translator.translate(product, ctx).name]),
        );
    }

    private async orderNumbers(ctx: RequestContext, ids: Array<ID | null>): Promise<Map<string, string>> {
        const unique = [...new Set(ids.filter((id): id is ID => id != null).map(String))];
        if (!unique.length) return new Map();
        const rows: Array<{ id: string; number: string }> = await this.connection.rawConnection.query(
            `SELECT id::text AS id, COALESCE("customFieldsOrdernumber", code) AS number FROM "order" WHERE id = ANY($1::int[])`,
            [unique.map(Number)],
        );
        return new Map(rows.map(row => [row.id, row.number]));
    }
}

/** A photo the image pipeline refused; the resolver turns it into the form's "photo" answer. */
export class ReviewPhotoError extends Error {}
