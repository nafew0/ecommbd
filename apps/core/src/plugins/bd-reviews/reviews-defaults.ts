import type { StoreDefaultsStep } from '../bd-core';
import { ReviewService } from './review.service';

/**
 * Store defaults (phase 26): the approved WooCommerce reviews an import kept before this phase
 * (phase 22, table `woo_extra`) become reviews here, with their original dates. Imports made from
 * now on copy each review as it arrives (woo-import's extras.service.ts).
 */
export const importedReviewsStep: StoreDefaultsStep = {
    id: 'woo-reviews-as-reviews',
    description: 'WooCommerce reviews kept by earlier imports are shown as product reviews',
    async run({ ctx, injector }) {
        const created = await injector.get(ReviewService).importAllWoo(ctx);
        return created ? [`${created} WooCommerce reviews copied`] : [];
    },
};
