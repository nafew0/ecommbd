import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { BdCouponsPlugin } from '../bd-coupons';
import { quantityOfferAction, quantityOfferCondition } from './promotion-operations';
import { QuantityOfferService } from './quantity-offer.service';
import { quantityOfferAdminApiExtensions, quantityOfferShopApiExtensions } from './quantity-offers.api';
import {
    QuantityOfferAdminResolver,
    QuantityOfferOptionResolver,
    QuantityOfferProductResolver,
} from './quantity-offers.resolver';

/**
 * Quantity offers on the product page (roadmap phase 26): "1 piece / 2 pieces / 4 pieces", each
 * with its price, for one product, some categories or every product, with dates.
 * - Each offer is a Vendure promotion with one condition of ours (the whole offer) and one action
 *   that takes the difference off the lines in whole taka: the price-rule idea of phase 16's packs.
 * - `Product.bdQuantityOffer` in the Shop API gives the product page its options.
 * - The admin's list and form: `bdQuantityOffers`, `saveBdQuantityOffer`…
 * Where it sits beside coupons and automatic promotions: docs/decisions/promotions.md.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCouponsPlugin],
    providers: [QuantityOfferService],
    exports: [QuantityOfferService],
    shopApiExtensions: {
        schema: quantityOfferShopApiExtensions,
        resolvers: [QuantityOfferProductResolver],
    },
    adminApiExtensions: {
        schema: quantityOfferAdminApiExtensions,
        resolvers: [QuantityOfferAdminResolver, QuantityOfferOptionResolver],
    },
    configuration: config => {
        config.promotionOptions.promotionConditions = [
            ...(config.promotionOptions.promotionConditions ?? []),
            quantityOfferCondition,
        ];
        config.promotionOptions.promotionActions = [
            ...(config.promotionOptions.promotionActions ?? []),
            quantityOfferAction,
        ];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdQuantityOffersPlugin {}
