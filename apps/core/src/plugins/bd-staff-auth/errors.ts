import { I18nError, LogLevel } from '@vendure/core';

/**
 * This account must set up two-factor before it can do anything else; `extensions.code` is
 * `TWO_FACTOR_SETUP_REQUIRED`.
 */
export class TwoFactorSetupRequiredError extends I18nError {
    constructor() {
        super(
            'error.bd-staff-auth.two-factor-setup-required',
            {},
            'TWO_FACTOR_SETUP_REQUIRED',
            LogLevel.Verbose,
        );
    }
}
