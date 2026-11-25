import { type OnApplicationBootstrap } from '@nestjs/common';
import { I18nService, PluginCommonModule, VendurePlugin } from '@vendure/core';
import { manageContentPermission } from '../bd-content/constants';
import { BdCorePlugin, registerStoreDefaults } from '../bd-core';
import { BdImagesPlugin } from '../bd-images';
import { NotificationsPlugin } from '../notifications';
import { BD_REVIEWS_PLUGIN_OPTIONS, type BdReviewsPluginOptions } from './constants';
import { BdReview, BdReviewRequest } from './entities';
import { reviewTranslations } from './i18n';
import { ReviewService } from './review.service';
import { importedReviewsStep } from './reviews-defaults';
import { reviewAdminApiExtensions, reviewShopApiExtensions } from './reviews.api';
import {
    ReviewAdminFieldResolver,
    ReviewAdminResolver,
    ReviewProductResolver,
    ReviewShopFieldResolver,
    ReviewShopResolver,
} from './reviews.resolver';
import { ReviewSettingsService } from './settings.service';

registerStoreDefaults(importedReviewsStep);

/**
 * Product reviews (roadmap phase 26):
 * - a review: rating, plain text, photos through the image pipeline, a display name, the phone
 *   (never in the Shop API), the product and the delivered order it came from;
 * - collected by an SMS link after delivery (`/r/<token>`: single use, 30 days, only its hash kept);
 * - a moderation queue with automatic holds for links, phone numbers and blocked words;
 * - `Product.bdReviews` and `bdReviewSummary` for the product page;
 * - WooCommerce reviews with their original dates.
 * Reading and moderating need ManageContent (owner, manager, marketing); the phone is masked for
 * staff without ReadCustomerContact.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, BdImagesPlugin, NotificationsPlugin],
    entities: [BdReview, BdReviewRequest],
    providers: [
        { provide: BD_REVIEWS_PLUGIN_OPTIONS, useFactory: () => BdReviewsPlugin.options },
        ReviewSettingsService,
        ReviewService,
    ],
    exports: [ReviewService],
    shopApiExtensions: {
        schema: reviewShopApiExtensions,
        resolvers: [ReviewShopResolver, ReviewProductResolver, ReviewShopFieldResolver],
    },
    adminApiExtensions: {
        schema: reviewAdminApiExtensions,
        resolvers: [ReviewAdminResolver, ReviewAdminFieldResolver],
    },
    configuration: config => {
        config.settingsStoreFields = {
            ...config.settingsStoreFields,
            bdReviews: [
                {
                    name: 'settings',
                    readonly: true,
                    requiresPermission: {
                        read: manageContentPermission.Permission,
                        write: manageContentPermission.Permission,
                    },
                },
            ],
        };
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdReviewsPlugin implements OnApplicationBootstrap {
    static options: BdReviewsPluginOptions = {};

    static init(options: BdReviewsPluginOptions = {}) {
        this.options = options;
        return BdReviewsPlugin;
    }

    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', reviewTranslations.en);
        this.i18n.addTranslation('bn', reviewTranslations.bn);
    }
}
