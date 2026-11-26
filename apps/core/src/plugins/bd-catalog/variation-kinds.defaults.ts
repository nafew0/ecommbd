import type { StoreDefaultsStep } from '../bd-core';
import { VariationKindService } from './variation-kinds.service';

/**
 * Phase 29: every store starts with two store kinds of variation, Size and Colour, with no options
 * yet (sizes and colours differ by shop). A store that already has a kind by that name keeps it.
 */
export const variationKindsStep: StoreDefaultsStep = {
    id: 'variation-kinds',
    description: 'The Size and Colour kinds of variation',
    async run({ ctx, injector }) {
        return injector.get(VariationKindService).ensureBuiltIn(ctx);
    },
};
