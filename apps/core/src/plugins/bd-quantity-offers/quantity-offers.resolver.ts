import type { QuantityOfferOption } from '@ecommbd/shared';
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import {
    Allow,
    Ctx,
    ForbiddenError,
    type ID,
    Permission,
    Product,
    RequestContext,
    Transaction,
} from '@vendure/core';
import { type QuantityOfferInput, QuantityOfferService } from './quantity-offer.service';

/** `Product.bdQuantityOffer` in the Shop API: the options, with the label in the shopper's language. */
@Resolver('Product')
export class QuantityOfferProductResolver {
    constructor(private offers: QuantityOfferService) {}

    @ResolveField()
    async bdQuantityOffer(@Ctx() ctx: RequestContext, @Parent() product: Product) {
        const offer = await this.offers.forProduct(ctx, product.id);
        if (!offer) return null;
        const language = ctx.languageCode === 'en' ? 'en' : 'bn';
        return {
            priceType: offer.priceType,
            options: offer.options.map(option => ({
                quantity: option.quantity,
                value: option.value,
                label: option.label[language] || option.label.bn || option.label.en,
                isDefault: option.isDefault,
            })),
        };
    }
}

/** An option as the admin's form has it: the label's two languages as two fields. */
@Resolver('BdQuantityOfferOption')
export class QuantityOfferOptionResolver {
    @ResolveField()
    labelBn(@Parent() option: QuantityOfferOption) {
        return option.label?.bn ?? '';
    }

    @ResolveField()
    labelEn(@Parent() option: QuantityOfferOption) {
        return option.label?.en ?? '';
    }
}

@Resolver()
export class QuantityOfferAdminResolver {
    constructor(private offers: QuantityOfferService) {}

    @Query()
    @Allow(Permission.ReadPromotion)
    bdQuantityOffers(@Ctx() ctx: RequestContext) {
        return this.offers.list(ctx);
    }

    @Query()
    @Allow(Permission.ReadPromotion)
    bdQuantityOffer(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.offers.get(ctx, args.id);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.CreatePromotion, Permission.UpdatePromotion)
    saveBdQuantityOffer(@Ctx() ctx: RequestContext, @Args() args: { input: QuantityOfferInput }) {
        // Either permission opens the call; the one for this save is checked here.
        const needed = args.input.id ? Permission.UpdatePromotion : Permission.CreatePromotion;
        if (!ctx.userHasPermissions([needed])) throw new ForbiddenError();
        return this.offers.save(ctx, args.input);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.UpdatePromotion)
    setBdQuantityOfferEnabled(@Ctx() ctx: RequestContext, @Args() args: { id: ID; enabled: boolean }) {
        return this.offers.setEnabled(ctx, args.id, args.enabled);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.DeletePromotion)
    deleteBdQuantityOffer(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.offers.delete(ctx, args.id);
    }
}
