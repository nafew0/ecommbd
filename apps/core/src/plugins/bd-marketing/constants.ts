import type { MarketingPlatform } from '@ecommbd/shared';

export const loggerCtx = 'BdMarketingPlugin';

export const MARKETING_OPTIONS = Symbol('MARKETING_OPTIONS');

/** Keys in Vendure's settings store. Secrets are encrypted and never readable through an API. */
export const MARKETING_SETTINGS_KEY = 'bdMarketing.settings';
export const MARKETING_SECRETS_KEY = 'bdMarketing.secrets';
/** Platforms whose events are held (a refused token or Pixel), shown in the admin until released. */
export const MARKETING_STATUS_KEY = 'bdMarketing.status';
/** The secret in a private feed's address. Staff who manage tracking can read it: it isn't a platform's secret. */
export const FEED_TOKEN_KEY = 'bdMarketing.feedToken';

/** The product feeds: `GET <STOREFRONT_URL>/feeds/meta.xml` and `/feeds/google.xml` (proxied to the core). */
export const FEEDS_ROUTE = 'feeds';

/** How much one run of the sending task (every minute) does: the same shape as Meta's (phase 20). */
export const SEND_LIMITS = {
    /** Batches per platform per run (TikTok: up to 1,000 events each; GA4: one purchase each). */
    batches: { tiktok: 5, ga4: 40 } satisfies Record<MarketingPlatform, number>,
    /** Requests per platform per run, including the split batches that look for a bad event. */
    requests: 40,
    /** No new batch starts after this long; the task's own timeout (10 minutes) is far above it. */
    runBudgetMs: 40_000,
    /** Events taken by a run aren't due for anyone else this long, even if that run dies. */
    leaseMs: 10 * 60_000,
    /** Queued browser events kept per platform; older ones are skipped (Purchase is never skipped). */
    browserBacklog: 20_000,
} as const;

export const SEND_TASK_TIMEOUT_MS = 10 * 60_000;

const HOUR = 60 * 60_000;

/**
 * How old an event may be when it is sent. GA4 takes 72 hours (Google's limit; an hour is kept
 * back for the request itself). TikTok documents no limit: we use Meta's 7 days, so a held Pixel's
 * events wait as long as Meta's do.
 */
export const MAX_AGE_MS: Record<MarketingPlatform, number> = { tiktok: 7 * 24 * HOUR, ga4: 71 * HOUR };

/** Feeds: variants loaded and written per page (never the whole catalogue in memory). */
export const FEED_PAGE_SIZE = 250;
/** Products left out of a feed that the admin lists by name. */
export const FEED_EXCLUDED_LISTED = 50;
/** A build that has run this long is taken for dead, and another may start. */
export const FEED_BUILD_LEASE_MS = 30 * 60_000;
/** "Rebuild now" answers after this long even if the build is still running (it carries on). */
export const FEED_REBUILD_WAIT_MS = 20_000;
/** What a platform is told when no feed has been built yet: come back in a minute. */
export const FEED_RETRY_AFTER_S = 60;
