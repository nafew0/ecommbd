import { LanguageCode, PromotionCondition, PromotionLineAction } from '@vendure/core';
import { QUANTITY_OFFER_ACTION_CODE, QUANTITY_OFFER_CONDITION_CODE } from './constants';
import { type OfferEvaluation, QuantityOfferService } from './quantity-offer.service';

let offers: QuantityOfferService | undefined;

/**
 * The one condition of a quantity offer made in our admin. Its arguments are the whole offer;
 * QuantityOfferService decides whether it gives anything on this order, and hands the action what
 * to take off each line. Not meant to be edited in Vendure's Dashboard.
 */
export const quantityOfferCondition = new PromotionCondition({
    code: QUANTITY_OFFER_CONDITION_CODE,
    description: [
        { languageCode: LanguageCode.en, value: 'Quantity offer (edit in the merchant admin)' },
        { languageCode: LanguageCode.bn, value: 'পরিমাণ অফার (মার্চেন্ট অ্যাডমিনে এডিট করুন)' },
    ],
    args: {
        scope: { type: 'string' },
        priceType: { type: 'string' },
        // JSON, not ID lists: the options are JSON anyway, and nothing here is typed by hand.
        productIds: { type: 'string' },
        collectionIds: { type: 'string' },
        options: { type: 'string' },
    },
    init(injector) {
        offers = injector.get(QuantityOfferService);
    },
    async check(ctx, order, _args, promotion) {
        if (!offers) return false;
        return (await offers.evaluate(ctx, order, promotion)) ?? false;
    },
});

/** Money off one line: its share of the offer (whole taka), never more than the line still costs. */
export const quantityOfferAction = new PromotionLineAction({
    code: QUANTITY_OFFER_ACTION_CODE,
    description: [
        { languageCode: LanguageCode.en, value: 'The quantity offer’s price, in whole taka' },
        { languageCode: LanguageCode.bn, value: 'পরিমাণ অফারের দাম, পূর্ণ টাকায়' },
    ],
    args: {},
    conditions: [quantityOfferCondition],
    execute(ctx, line, _args, state) {
        const evaluation = (state as Record<string, OfferEvaluation | undefined> | undefined)?.[
            QUANTITY_OFFER_CONDITION_CODE
        ];
        const share = evaluation?.shares.get(String(line.id)) ?? 0;
        const left = ctx.channel.pricesIncludeTax
            ? line.discountedLinePriceWithTax
            : line.discountedLinePrice;
        return -Math.min(share, Math.max(0, left));
    },
});
