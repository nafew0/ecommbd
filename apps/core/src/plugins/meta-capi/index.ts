import './types';

export { BdMetaEvent } from './entities';
export { EVENT_MAX_BYTES, manageTrackingPermission } from './constants';
export { MetaCapiPlugin } from './meta-capi.plugin';
export { MetaService, type PurchaseFacts } from './meta.service';
export { MetaSettingsService } from './meta-settings.service';
export { onPurchaseTrigger } from './purchase-trigger';
export type { CheckedBrowserEvent, CheckoutBrowserInput, TrackingSink } from './tracking-sink';
export type { MetaCapiPluginOptions } from './types';
