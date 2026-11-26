import type { PurchaseTrigger } from '@ecommbd/shared';
import {
    type EventBus,
    type ID,
    OrderPlacedEvent,
    OrderStateTransitionEvent,
    type RequestContext,
} from '@vendure/core';
import { BdOrderConfirmedEvent } from '../bd-orders';

/**
 * Calls `handler` each time an order reaches one of the three moments a store can choose for
 * Purchase (phase 20): placed (at once, or for an online order once it's paid, phase 18), confirmed
 * by staff, or delivered. Every tracking platform listens through this one function (Meta here,
 * TikTok and GA4 in bd-marketing), so they can never disagree about when an order counts; each then
 * checks the store's trigger setting itself.
 */
export function onPurchaseTrigger(
    eventBus: EventBus,
    handler: (ctx: RequestContext, orderId: ID, trigger: PurchaseTrigger) => void,
): void {
    // The state the order is placed into, from the event itself (the order object may already
    // have moved on).
    eventBus.ofType(OrderPlacedEvent).subscribe(event => {
        if (event.toState !== 'AwaitingPayment') handler(event.ctx, event.order.id, 'placed');
    });
    eventBus.ofType(OrderStateTransitionEvent).subscribe(event => {
        if (event.fromState === 'AwaitingPayment' && event.toState !== 'Cancelled')
            handler(event.ctx, event.order.id, 'placed');
        if (event.toState === 'Delivered') handler(event.ctx, event.order.id, 'delivered');
    });
    eventBus
        .ofType(BdOrderConfirmedEvent)
        .subscribe(event => handler(event.ctx, event.order.id, 'confirmed'));
}
