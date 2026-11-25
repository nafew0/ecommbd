import type { StoreDefaultsStep } from '../bd-core';
import { StoreStatusService } from './store-status.service';

/**
 * Store defaults (phase 27): the staff preview link's token, so the link is ready the first time a
 * merchant closes the store. The store itself starts open and visible to search engines: those are
 * the settings' defaults, nothing to store.
 */
export const storePreviewTokenStep: StoreDefaultsStep = {
    id: 'store-preview-token',
    description: 'A random token for the staff preview link of maintenance mode',
    async run({ ctx, injector }) {
        const service = injector.get(StoreStatusService);
        if (await service.previewToken(ctx)) return [];
        await service.newPreviewToken(ctx);
        // The token itself is never written to the log.
        return ['preview link token'];
    },
};
