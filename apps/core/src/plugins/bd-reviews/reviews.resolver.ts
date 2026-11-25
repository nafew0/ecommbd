import { DEFAULT_BLOCKED_WORDS, REVIEW_LIMITS, type ReviewSettings } from '@ecommbd/shared';
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { ModuleRef } from '@nestjs/core';
import { Allow, Ctx, type ID, Permission, Product, RequestContext, Transaction } from '@vendure/core';
import type { Readable } from 'node:stream';
import { CheckoutRateLimiter } from '../bd-checkout';
import { manageContentPermission } from '../bd-content/constants';
import { hidePhone } from '../bd-core';
import {
    BD_REVIEWS_PLUGIN_OPTIONS,
    type BdReviewsPluginOptions,
    DEFAULT_REVIEW_RATE_LIMITS,
} from './constants';
import type { BdReview } from './entities';
import { ReviewRateLimitedError } from './errors';
import {
    type ReviewFormInput,
    type ReviewListOptions,
    ReviewService,
    type StaffReviewInput,
} from './review.service';
import { ReviewSettingsService } from './settings.service';
import { Inject } from '@nestjs/common';

interface Upload {
    filename?: string;
    createReadStream: () => Readable;
}

/** The shopper's address: behind Nginx (and the storefront) Express' `trustProxy` gives the real one. */
const clientIp = (ctx: RequestContext) => ctx.req?.ip ?? 'unknown';

/** Reads an upload, stopping just past the limit (the service refuses anything that long). */
async function readCapped(stream: Readable): Promise<Buffer> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
        const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += part.length;
        parts.push(part);
        if (size > REVIEW_LIMITS.photoBytes) {
            stream.destroy();
            break;
        }
    }
    return Buffer.concat(parts);
}

@Resolver()
export class ReviewShopResolver {
    constructor(
        private reviews: ReviewService,
        private moduleRef: ModuleRef,
        @Inject(BD_REVIEWS_PLUGIN_OPTIONS) private options: BdReviewsPluginOptions,
    ) {}

    /** Counted in the cache Redis by bd-checkout's limiter; every try counts, found or not. */
    private async limit(ctx: RequestContext, kind: 'lookupPerIp' | 'submitPerIp') {
        const rule = { ...DEFAULT_REVIEW_RATE_LIMITS, ...this.options.rateLimits }[kind];
        const wait = await this.moduleRef
            .get(CheckoutRateLimiter, { strict: false })
            .hit(`review:${kind}:${clientIp(ctx)}`, rule);
        if (wait) throw new ReviewRateLimitedError(wait);
    }

    @Query()
    @Allow(Permission.Public)
    async bdReviewRequest(@Ctx() ctx: RequestContext, @Args() args: { token: string }) {
        await this.limit(ctx, 'lookupPerIp');
        return this.reviews.lookup(ctx, String(args.token).slice(0, 40));
    }

    @Mutation()
    @Allow(Permission.Public)
    async submitBdReviews(
        @Ctx() ctx: RequestContext,
        @Args()
        args: {
            token: string;
            name?: string | null;
            reviews: Array<{
                productId: ID;
                rating: number;
                text?: string | null;
                photos?: Array<Promise<Upload>> | null;
            }>;
        },
    ) {
        await this.limit(ctx, 'submitPerIp');
        const forms: ReviewFormInput[] = [];
        for (const review of (args.reviews ?? []).slice(0, 50)) {
            const photos: NonNullable<ReviewFormInput['photos']> = [];
            // One more than allowed is read, so the service can say "too many".
            for (const pending of (review.photos ?? []).slice(0, REVIEW_LIMITS.photos + 1)) {
                const upload = await pending;
                photos.push({
                    data: await readCapped(upload.createReadStream()),
                    fileName: String(upload.filename ?? 'photo.jpg').slice(-80),
                });
            }
            forms.push({ productId: review.productId, rating: review.rating, text: review.text, photos });
        }
        const result = await this.reviews.submit(ctx, String(args.token).slice(0, 40), args.name, forms);
        return result.error
            ? { error: result.error, saved: 0, published: 0 }
            : { error: null, saved: result.saved, published: result.published };
    }
}

@Resolver('Product')
export class ReviewProductResolver {
    constructor(private reviews: ReviewService) {}

    @ResolveField()
    bdReviewSummary(@Ctx() ctx: RequestContext, @Parent() product: Product) {
        return this.reviews.summary(ctx, product.id);
    }

    @ResolveField()
    bdReviews(
        @Ctx() ctx: RequestContext,
        @Parent() product: Product,
        @Args() args: { skip?: number | null; take?: number | null },
    ) {
        return this.reviews.forProduct(ctx, product.id, args);
    }
}

/** A review as shoppers see it: no phone, no status. */
@Resolver('BdReview')
export class ReviewShopFieldResolver {
    constructor(private reviews: ReviewService) {}

    @ResolveField()
    real(@Parent() review: BdReview) {
        return review.source !== 'staff';
    }

    @ResolveField()
    photos(@Ctx() ctx: RequestContext, @Parent() review: BdReview) {
        return this.reviews.photos(ctx, review);
    }
}

/** A review as staff see it: the phone is masked for those without ReadCustomerContact (phase 24). */
@Resolver('BdReview')
export class ReviewAdminFieldResolver {
    constructor(private reviews: ReviewService) {}

    @ResolveField()
    phone(@Ctx() ctx: RequestContext, @Parent() review: BdReview) {
        return hidePhone(ctx, review.phone);
    }

    @ResolveField()
    photos(@Ctx() ctx: RequestContext, @Parent() review: BdReview) {
        return this.reviews.photos(ctx, review);
    }
}

const settingsView = (settings: ReviewSettings) => ({
    ...settings,
    builtInWords: [...DEFAULT_BLOCKED_WORDS.bn, ...DEFAULT_BLOCKED_WORDS.en],
});

/** The moderation queue and the review settings: ManageContent (owner, manager, marketing). */
@Resolver()
export class ReviewAdminResolver {
    constructor(
        private reviews: ReviewService,
        private settings: ReviewSettingsService,
    ) {}

    @Query()
    @Allow(manageContentPermission.Permission)
    bdReviews(@Ctx() ctx: RequestContext, @Args() args: ReviewListOptions) {
        return this.reviews.list(ctx, args);
    }

    @Query()
    @Allow(manageContentPermission.Permission)
    bdReviewCounts(@Ctx() ctx: RequestContext) {
        return this.reviews.counts(ctx);
    }

    @Query()
    @Allow(manageContentPermission.Permission)
    async bdReviewSettings(@Ctx() ctx: RequestContext) {
        return settingsView(await this.settings.get(ctx));
    }

    @Mutation()
    @Transaction()
    @Allow(manageContentPermission.Permission)
    setBdReviewStatus(@Ctx() ctx: RequestContext, @Args() args: { ids: ID[]; status: string }) {
        return this.reviews.setStatus(ctx, args.ids, args.status);
    }

    @Mutation()
    @Transaction()
    @Allow(manageContentPermission.Permission)
    createBdReview(@Ctx() ctx: RequestContext, @Args() args: { input: StaffReviewInput }) {
        return this.reviews.createByStaff(ctx, args.input);
    }

    @Mutation()
    @Allow(manageContentPermission.Permission)
    async updateBdReviewSettings(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        const result = await this.settings.update(ctx, args.input);
        return result.ok
            ? { settings: settingsView(result.settings), errors: [] }
            : { settings: null, errors: result.errors };
    }
}
