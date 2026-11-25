import { type OrderProcess } from '@vendure/core';
import { ReturnsService } from './returns.service';

/**
 * When an order becomes Returned, the goods are on their way back: a return record is made for
 * staff to receive in "Returned parcels". Stock moves there, not here (phase 54 used to put it
 * back at once; see docs/decisions.md, phase 25).
 */
export function returnsOrderProcess(): OrderProcess<never> {
    let returns: ReturnsService;

    return {
        init(injector) {
            returns = injector.get(ReturnsService);
        },

        async onTransitionEnd(fromState, toState, { ctx, order }) {
            if (toState === 'Returned') await returns.onReturned(ctx, order, fromState);
        },
    };
}
