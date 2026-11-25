import { I18nError, LogLevel } from '@vendure/core';

/** Too many review links opened or forms sent; `extensions.code` is `RATE_LIMITED`. */
export class ReviewRateLimitedError extends I18nError {
    constructor(readonly retryAfterSeconds: number) {
        super(
            'error.bd-reviews.rate-limited',
            { seconds: retryAfterSeconds },
            'RATE_LIMITED',
            LogLevel.Verbose,
        );
    }
}
