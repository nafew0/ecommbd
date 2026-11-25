import {
    QUANTITY_OFFER_SCOPES,
    QUANTITY_PRICE_TYPES,
    type QuantityOfferOption,
    type QuantityOfferRules,
} from '@ecommbd/shared';
import type { Promotion } from '@vendure/core';
import { QUANTITY_OFFER_ACTION_CODE, QUANTITY_OFFER_CONDITION_CODE } from './constants';

type Operation = { code: string; args: Array<{ name: string; value: string }> };

const list = (value: string | undefined): unknown[] => {
    try {
        const parsed: unknown = JSON.parse(value || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

/** The offer kept in a promotion made by the quantity offer screen; null for any other promotion. */
export function readOffer(promotion: Pick<Promotion, 'conditions'>): QuantityOfferRules | null {
    const condition = (promotion.conditions as Operation[]).find(
        c => c.code === QUANTITY_OFFER_CONDITION_CODE,
    );
    if (!condition) return null;
    const arg = (name: string) => condition.args.find(a => a.name === name)?.value;
    const scope = QUANTITY_OFFER_SCOPES.find(value => value === arg('scope'));
    const priceType = QUANTITY_PRICE_TYPES.find(value => value === arg('priceType'));
    if (!scope || !priceType) return null;
    return {
        scope,
        priceType,
        productIds: list(arg('productIds')).map(String),
        collectionIds: list(arg('collectionIds')).map(String),
        // Saved by `parseQuantityOffer`, so the shape is known.
        options: list(arg('options')) as QuantityOfferOption[],
    };
}

/** An offer → the condition and action its Vendure promotion is saved with. */
export function toOperations(rules: QuantityOfferRules) {
    const args: Record<string, string> = {
        scope: rules.scope,
        priceType: rules.priceType,
        productIds: JSON.stringify(rules.productIds),
        collectionIds: JSON.stringify(rules.collectionIds),
        options: JSON.stringify(rules.options),
    };
    return {
        conditions: [
            {
                code: QUANTITY_OFFER_CONDITION_CODE,
                arguments: Object.entries(args).map(([name, value]) => ({ name, value })),
            },
        ],
        actions: [{ code: QUANTITY_OFFER_ACTION_CODE, arguments: [] }],
    };
}
