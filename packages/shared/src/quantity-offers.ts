import { percentOfWholeTaka, roundToWholeTaka } from './money';
import { cleanText } from './text';

/**
 * Quantity offers on the product page (roadmap phase 26): "1 piece / 2 pieces / 4 pieces", each
 * with its price. The maths is shared by the core's promotion (what the order is charged) and the
 * storefront (what the product page shows), so the two can't differ. Amounts are poisha, every
 * discount is whole taka. Written out in docs/decisions/promotions.md.
 */

/** One product, some categories, or every product. */
export const QUANTITY_OFFER_SCOPES = ['product', 'categories', 'all'] as const;
export type QuantityOfferScope = (typeof QUANTITY_OFFER_SCOPES)[number];

/**
 * How an option is priced. `total`: the price of that many pieces together, like a sales page pack
 * (phase 16); only for an offer on one product. `percent`: that much off those pieces.
 */
export const QUANTITY_PRICE_TYPES = ['total', 'percent'] as const;
export type QuantityPriceType = (typeof QUANTITY_PRICE_TYPES)[number];

export const QUANTITY_OFFER_LIMITS = {
    name: 80,
    options: 6,
    label: 30,
    maxQuantity: 99,
    /** Categories one offer can be for. */
    targets: 100,
    /** ৳10,00,000 */
    maxAmount: 100_000_000,
} as const;

export interface QuantityOfferOption {
    /** How many pieces. */
    quantity: number;
    /** `total`: poisha for that many. `percent`: the percentage off. */
    value: number;
    /** A short label beside the option ("Best value"); empty: none. */
    label: { bn: string; en: string };
    /** The option chosen when the product page opens. */
    isDefault: boolean;
}

export interface QuantityOfferRules {
    scope: QuantityOfferScope;
    priceType: QuantityPriceType;
    productIds: string[];
    collectionIds: string[];
    options: QuantityOfferOption[];
}

export type QuantityOfferErrorCode =
    | 'required'
    | 'invalid'
    | 'tooMany'
    | 'duplicate'
    | 'totalNeedsProduct'
    | 'chooseProduct'
    | 'chooseCategory';

export interface QuantityOfferError {
    path: string;
    code: QuantityOfferErrorCode;
}

export type ParseQuantityOfferResult =
    { ok: true; rules: QuantityOfferRules } | { ok: false; errors: QuantityOfferError[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const idList = (value: unknown): string[] =>
    Array.isArray(value) ? [...new Set(value.map(String).filter(id => /^[\w-]{1,40}$/.test(id)))] : [];

const label = (value: unknown) =>
    [...cleanText(typeof value === 'string' ? value : '')].slice(0, QUANTITY_OFFER_LIMITS.label).join('');

/**
 * Checks an offer as the admin sends it and returns it tidy: options in order of quantity, exactly
 * one default (the first when none or several are marked), IDs only for the chosen scope.
 */
export function parseQuantityOffer(input: unknown): ParseQuantityOfferResult {
    const raw = isRecord(input) ? input : {};
    const errors: QuantityOfferError[] = [];
    const scope = QUANTITY_OFFER_SCOPES.find(value => value === raw.scope);
    const priceType = QUANTITY_PRICE_TYPES.find(value => value === raw.priceType);
    if (!scope) errors.push({ path: 'scope', code: 'invalid' });
    if (!priceType) errors.push({ path: 'priceType', code: 'invalid' });
    if (priceType === 'total' && scope && scope !== 'product') {
        errors.push({ path: 'priceType', code: 'totalNeedsProduct' });
    }
    const productIds = scope === 'product' ? idList(raw.productIds) : [];
    const collectionIds = scope === 'categories' ? idList(raw.collectionIds) : [];
    if (scope === 'product' && productIds.length !== 1)
        errors.push({ path: 'productIds', code: 'chooseProduct' });
    if (scope === 'categories' && !collectionIds.length) {
        errors.push({ path: 'collectionIds', code: 'chooseCategory' });
    }
    if (collectionIds.length > QUANTITY_OFFER_LIMITS.targets) {
        errors.push({ path: 'collectionIds', code: 'tooMany' });
    }
    const list = Array.isArray(raw.options) ? raw.options : [];
    if (!list.length) errors.push({ path: 'options', code: 'required' });
    if (list.length > QUANTITY_OFFER_LIMITS.options) errors.push({ path: 'options', code: 'tooMany' });
    const options: QuantityOfferOption[] = [];
    list.slice(0, QUANTITY_OFFER_LIMITS.options).forEach((item, index) => {
        const option = isRecord(item) ? item : {};
        const quantity = Number(option.quantity);
        const value = Number(option.value);
        const text = isRecord(option.label) ? option.label : {};
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > QUANTITY_OFFER_LIMITS.maxQuantity) {
            errors.push({ path: `options.${index}.quantity`, code: 'invalid' });
        } else if (options.some(other => other.quantity === quantity)) {
            errors.push({ path: `options.${index}.quantity`, code: 'duplicate' });
        }
        const validValue =
            priceType === 'percent'
                ? Number.isFinite(value) && value >= 0 && value < 100 && Number.isInteger(value * 100)
                : // A pack's price: whole taka, more than nothing.
                  Number.isInteger(value) &&
                  value > 0 &&
                  value % 100 === 0 &&
                  value <= QUANTITY_OFFER_LIMITS.maxAmount;
        if (!validValue) errors.push({ path: `options.${index}.value`, code: 'invalid' });
        options.push({
            quantity,
            value,
            label: { bn: label(text.bn), en: label(text.en) },
            isDefault: option.isDefault === true,
        });
    });
    if (errors.length || !scope || !priceType) return { ok: false, errors };
    options.sort((a, b) => a.quantity - b.quantity);
    const chosen = options.find(option => option.isDefault) ?? options[0]!;
    for (const option of options) option.isDefault = option === chosen;
    return { ok: true, rules: { scope, priceType, productIds, collectionIds, options } };
}

/**
 * What an offer takes off one product's lines in an order, in poisha (whole taka).
 *
 * The pieces are covered by the largest option that fits, again and again, then the next: with
 * options for 2 and 4, five pieces are one "4" and one piece at the normal price; six are a "4" and
 * a "2". Pieces of different variations are priced at their average, so which piece is "in" which
 * option never matters.
 *
 * @param quantity Every piece of the product in the order, all variations together.
 * @param normalTotal What those pieces cost without the offer.
 */
export function quantityOfferDiscount(
    priceType: QuantityPriceType,
    options: readonly QuantityOfferOption[],
    quantity: number,
    normalTotal: number,
): number {
    if (quantity <= 0 || normalTotal <= 0) return 0;
    let left = quantity;
    let discount = 0;
    for (const option of [...options].sort((a, b) => b.quantity - a.quantity)) {
        const times = Math.floor(left / option.quantity);
        if (!times) continue;
        left -= times * option.quantity;
        const normal = (normalTotal * option.quantity * times) / quantity;
        discount +=
            priceType === 'total'
                ? Math.max(0, normal - option.value * times)
                : (normal * option.value) / 100;
    }
    // A pack's price is exact, so part of a taka (mixed variations) stays with the shop; a
    // percentage rounds half up like every other percentage.
    const whole = priceType === 'total' ? Math.floor(discount / 100) * 100 : roundToWholeTaka(discount);
    return Math.min(whole, Math.floor(normalTotal / 100) * 100);
}

/** The price the product page shows for an option, for pieces that cost `unitPrice` each. */
export function quantityOfferPrice(
    priceType: QuantityPriceType,
    option: Pick<QuantityOfferOption, 'quantity' | 'value'>,
    unitPrice: number,
): number {
    const normal = unitPrice * option.quantity;
    return priceType === 'total'
        ? Math.min(option.value, normal)
        : normal - percentOfWholeTaka(normal, option.value);
}

export interface QuantityOfferTarget {
    id: string | number;
    scope: QuantityOfferScope;
    productIds: readonly string[];
    collectionIds: readonly string[];
}

const SPECIFIC: Record<QuantityOfferScope, number> = { product: 0, categories: 1, all: 2 };

/**
 * The one offer a product gets when several fit: its own first, then one for a category it is in,
 * then the one for every product; the newest (largest ID) of the same kind.
 */
export function pickQuantityOffer<T extends QuantityOfferTarget>(
    offers: readonly T[],
    productId: string,
    collectionIds: readonly string[],
): T | null {
    const fits = offers.filter(offer =>
        offer.scope === 'product'
            ? offer.productIds.includes(productId)
            : offer.scope === 'categories'
              ? offer.collectionIds.some(id => collectionIds.includes(id))
              : true,
    );
    fits.sort((a, b) => SPECIFIC[a.scope] - SPECIFIC[b.scope] || Number(b.id) - Number(a.id));
    return fits[0] ?? null;
}
