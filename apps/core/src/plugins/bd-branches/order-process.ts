import { type OrderProcess } from '@vendure/core';
import { BranchService } from './branch.service';

const PLACING = new Set(['PaymentAuthorized', 'PaymentSettled', 'AwaitingPayment']);

/**
 * When an order is placed, remember which branch should ship it and whether the goods are
 * somewhere else. Cancel-before-ship is Vendure's own release.
 *
 * A returned order no longer puts stock back by itself (changed in phase 25): the units go back
 * when staff receive the parcel in "Returned parcels", to the branch each sale came out of, and
 * only the ones they restock. `returnStockRestored` is set there, once everything is received.
 */
export function branchOrderProcess(): OrderProcess<never> {
    let branches: BranchService;

    return {
        init(injector) {
            branches = injector.get(BranchService);
        },

        async onTransitionEnd(fromState, toState, { ctx, order }) {
            if (PLACING.has(toState) && !PLACING.has(fromState)) {
                const branchId = await branches.shippingBranchId(ctx, order);
                order.customFields.shippingBranchId = Number(branchId);
                order.customFields.transferNeeded = await branches.transferNeeded(ctx, order.id, branchId);
            }
        },
    };
}
