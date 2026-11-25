export { BdAddressError, type BdAddressErrorCode, normalizeAddressInput } from './address/normalize-address';
export { BdCorePlugin } from './bd-core.plugin';
export { BdActivityEvent, type BdActivityInput } from './activity-event';
export { canSeeContacts, hideEmail, hidePhone } from './contact/contact-mask';
export {
    exportDataPermission,
    readCustomerContactPermission,
    updateStoreSettingsPermission,
} from './constants';
export { registerStoreDefaults, type StoreDefaultsStep } from './store-defaults/registry';
export { StoreDefaultsService } from './store-defaults/store-defaults.service';
export { mergeDefaults, StoreSettingsService } from './settings/store-settings.service';
export type { BdCorePluginOptions } from './types';
