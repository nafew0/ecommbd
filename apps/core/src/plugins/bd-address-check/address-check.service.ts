import {
    type AddressMatch,
    findDistrict,
    findDistrictByName,
    findThanaByName,
    isThanaInDistrict,
    matchAddress,
    OTHER_THANA_ID,
    tidyStreet,
} from '@ecommbd/bd-geo';
import { bdStatusOf, cleanText, EDITABLE_STATUSES } from '@ecommbd/shared';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
    HistoryService,
    type ID,
    Logger,
    Order,
    OrderService,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import type { OrderAddress } from '@vendure/common/lib/generated-types';
import { createHash } from 'node:crypto';
import { BdAddressError, normalizeAddressInput } from '../bd-core';
import { editBlockedBy } from '../bd-manual-orders';
import { type AddressAiDriver, OpenRouterAddressAi } from './address-ai';
import {
    ADDRESS_FIX_HISTORY_TYPE,
    BD_ADDRESS_CHECK_OPTIONS,
    type BdAddressCheckPluginOptions,
    loggerCtx,
} from './constants';
import type { AddressParts } from './types';

export type SuggestionSource = 'rules' | 'ai';

export interface AddressSuggestion {
    districtId: string;
    thanaId: string | null;
    street: string;
    confidence: AddressMatch['confidence'];
    /** bd-geo's ADDRESS_MATCH_REASONS, or `aiSuggestion` (plus `noThana`) for the AI's. */
    reasons: string[];
    source: SuggestionSource;
}

export interface AddressCheck {
    current: AddressParts;
    suggestion: AddressSuggestion | null;
}

export interface AddressFixInput {
    streetLine1: string;
    customFields: { districtId: string; thanaId: string; area?: string | null };
}

export type AddressFixError =
    'NOT_FOUND' | 'NOT_EDITABLE' | 'COURIER_BOOKED' | 'INVALID_ADDRESS' | 'NOTHING_CHANGED';

export class AddressFixRefusal extends Error {
    constructor(readonly code: AddressFixError) {
        super(code);
    }
}

/** AI answers are kept a day per address text, so a page refreshing doesn't ask (and pay) again. */
const AI_CACHE_SIZE = 500;
const AI_CACHE_MS = 24 * 60 * 60_000;

/**
 * Address clean-up (roadmap phase 28): for an order whose shipping address isn't on bd-geo's lists
 * (no district, or the thana "Other / not listed": imported, phone and web orders typed as text),
 * suggests a district, thana and tidy street line. Rules first (bd-geo's names and spellings); the
 * AI only when they find nothing or only a guess. Nothing changes until staff confirm; then the
 * address checks run and the order's history keeps the old and new address.
 *
 * Couriers don't send back an address of their own in any API we use (Steadfast, Pathao and RedX
 * keep only status and charges), so there is no courier address to clean.
 */
@Injectable()
export class AddressCheckService implements OnApplicationShutdown {
    private readonly ai: AddressAiDriver;
    private readonly aiCache = new Map<string, { at: number; guess: AddressSuggestion | null }>();

    constructor(
        private connection: TransactionalConnection,
        private orderService: OrderService,
        private historyService: HistoryService,
        @Inject(BD_ADDRESS_CHECK_OPTIONS) options: BdAddressCheckPluginOptions,
    ) {
        this.ai = new OpenRouterAddressAi(options.ai);
    }

    async onApplicationShutdown() {
        await this.ai.close();
    }

    /** Whether staff should check this address: not a listed thana of a known district. */
    static needsCheck(address: Partial<OrderAddress> | undefined): boolean {
        const fields = (address?.customFields ?? {}) as {
            districtId?: string | null;
            thanaId?: string | null;
        };
        if (address?.countryCode && address.countryCode.toUpperCase() !== 'BD') return false;
        if (!fields.districtId || !findDistrict(fields.districtId)) return true;
        return (
            !fields.thanaId ||
            fields.thanaId === OTHER_THANA_ID ||
            !isThanaInDistrict(fields.districtId, fields.thanaId)
        );
    }

    /**
     * The order's address and a suggestion, or null when there's nothing to check: the address is
     * on the lists, staff dismissed it, or the order can't be changed any more (shipped, closed).
     */
    async check(ctx: RequestContext, orderId: ID): Promise<AddressCheck | null> {
        const order = await this.orderService.findOne(ctx, orderId, []);
        if (!order || order.customFields.addressCheck === 'dismissed') return null;
        const status = bdStatusOf(order.state);
        if (!status || !(EDITABLE_STATUSES as readonly string[]).includes(status)) return null;
        if (!AddressCheckService.needsCheck(order.shippingAddress)) return null;
        const current = partsOf(order.shippingAddress);
        return { current, suggestion: await this.suggest(current, order.shippingAddress.province) };
    }

    private async suggest(current: AddressParts, province?: string): Promise<AddressSuggestion | null> {
        const given = current.districtId && findDistrict(current.districtId) ? current.districtId : null;
        const rule = matchAddress(current.street, {
            district: given ?? province ?? null,
            city: current.area,
        });
        if (rule && rule.confidence !== 'low') return { ...rule, source: 'rules' };
        const ai = await this.askAi(current, given);
        // The AI's answer wins over a guess only when it names a thana the rules didn't settle.
        if (ai && (!rule || ai.thanaId)) return ai;
        return rule ? { ...rule, source: 'rules' } : null;
    }

    private async askAi(current: AddressParts, given: string | null): Promise<AddressSuggestion | null> {
        if (!this.ai.enabled) return null;
        const district = given ? findDistrict(given) : undefined;
        // Only the address: street, area, and the district already chosen. Never a name or phone.
        const text = [current.street, current.area, district?.en].filter(Boolean).join(', ');
        const key = createHash('sha256')
            .update(`${given ?? ''}\n${text}`)
            .digest('hex');
        const cached = this.aiCache.get(key);
        if (cached && Date.now() - cached.at < AI_CACHE_MS) return cached.guess;
        let suggestion: AddressSuggestion | null;
        try {
            const guess = await this.ai.guess(text);
            suggestion = guess ? checkedGuess(guess, given, current.street) : null;
        } catch (error) {
            // Never the address or the key: only what kind of failure it was.
            Logger.warn(`No AI address suggestion: ${(error as Error).name}`, loggerCtx);
            return null;
        }
        this.aiCache.delete(key);
        this.aiCache.set(key, { at: Date.now(), guess: suggestion });
        if (this.aiCache.size > AI_CACHE_SIZE) this.aiCache.delete(this.aiCache.keys().next().value!);
        return suggestion;
    }

    /** Puts the confirmed district, thana and street on the order's shipping address. */
    async apply(ctx: RequestContext, orderId: ID, input: AddressFixInput, source: string): Promise<Order> {
        return this.connection.withTransaction(ctx, async txCtx => {
            const order = await this.editable(txCtx, orderId);
            let normalized: AddressFixInput & { city?: string | null; province?: string | null };
            try {
                normalized = normalizeAddressInput({
                    streetLine1: cleanText(input.streetLine1 ?? '').slice(0, 255),
                    countryCode: 'BD',
                    customFields: {
                        districtId: input.customFields.districtId,
                        thanaId: input.customFields.thanaId,
                        area: input.customFields.area ?? null,
                    },
                });
            } catch (error) {
                if (error instanceof BdAddressError) throw new AddressFixRefusal('INVALID_ADDRESS');
                throw error;
            }
            if (!normalized.streetLine1) throw new AddressFixRefusal('INVALID_ADDRESS');
            const before = order.shippingAddress;
            const fields = normalized.customFields!;
            const after: OrderAddress = {
                ...before,
                streetLine1: normalized.streetLine1,
                city: normalized.city ?? undefined,
                province: normalized.province ?? undefined,
                countryCode: 'BD',
                customFields: {
                    ...(before.customFields ?? {}),
                    districtId: fields.districtId,
                    thanaId: fields.thanaId,
                    area: fields.area ?? null,
                },
            };
            const [old, next] = [partsOf(before), partsOf(after)];
            if (JSON.stringify(old) === JSON.stringify(next)) throw new AddressFixRefusal('NOTHING_CHANGED');
            // Straight to the column, like Vendure's own setShippingAddress, but without its price
            // recalculation: a placed order's delivery charge stays what the customer agreed to.
            await this.connection
                .getRepository(txCtx, Order)
                .update(order.id, { shippingAddress: after, customFields: { addressCheck: 'fixed' } });
            await this.historyService.createHistoryEntryForOrder({
                ctx: txCtx,
                orderId: order.id,
                type: ADDRESS_FIX_HISTORY_TYPE,
                data: {
                    action: 'fixed',
                    source: SOURCES.has(source) ? source : 'staff',
                    before: old,
                    after: next,
                },
            });
            return (await this.orderService.findOne(txCtx, order.id))!;
        });
    }

    /** Staff looked and the address is fine as it is: the panel goes away for this order. */
    async dismiss(ctx: RequestContext, orderId: ID): Promise<boolean> {
        return this.connection.withTransaction(ctx, async txCtx => {
            const order = await this.editable(txCtx, orderId);
            await this.connection
                .getRepository(txCtx, Order)
                .update(order.id, { customFields: { addressCheck: 'dismissed' } });
            await this.historyService.createHistoryEntryForOrder({
                ctx: txCtx,
                orderId: order.id,
                type: ADDRESS_FIX_HISTORY_TYPE,
                data: { action: 'dismissed' },
            });
            return true;
        });
    }

    /** The order, locked, when its address may still change (as for editing an order). */
    private async editable(ctx: RequestContext, orderId: ID): Promise<Order> {
        const [locked] = await this.connection
            .getRepository(ctx, Order)
            .createQueryBuilder('order')
            .setLock('pessimistic_write')
            .where('order.id = :id', { id: orderId })
            .getMany();
        const order = locked ? await this.orderService.findOne(ctx, orderId, []) : undefined;
        if (!order) throw new AddressFixRefusal('NOT_FOUND');
        const status = bdStatusOf(order.state);
        if (!status || !(EDITABLE_STATUSES as readonly string[]).includes(status)) {
            throw new AddressFixRefusal('NOT_EDITABLE');
        }
        if (await editBlockedBy(ctx, order)) throw new AddressFixRefusal('COURIER_BOOKED');
        return order;
    }
}

const SOURCES = new Set(['rules', 'ai', 'staff']);

function partsOf(address: Partial<OrderAddress> | undefined): AddressParts {
    const fields = (address?.customFields ?? {}) as {
        districtId?: string | null;
        thanaId?: string | null;
        area?: string | null;
    };
    return {
        street: [address?.streetLine1, address?.streetLine2].filter(Boolean).join(', '),
        area: fields.area || null,
        districtId: fields.districtId || null,
        thanaId: fields.thanaId || null,
    };
}

/**
 * The AI's names, checked against bd-geo: an unknown district drops the answer, an unknown thana
 * drops the thana, and a district other than the one the order already has drops the answer. At
 * most medium confidence; the street is the rules' tidy line, never the model's rewrite.
 */
export function checkedGuess(
    guess: { district: string; thana: string },
    given: string | null,
    street: string,
): AddressSuggestion | null {
    const district = findDistrictByName(guess.district);
    if (!district || (given && district.id !== given)) return null;
    const thana = guess.thana ? findThanaByName(district.id, guess.thana) : undefined;
    return {
        districtId: district.id,
        thanaId: thana?.id ?? null,
        street: tidyStreet(street),
        confidence: thana ? 'medium' : 'low',
        reasons: thana ? ['aiSuggestion'] : ['aiSuggestion', 'noThana'],
        source: 'ai',
    };
}
