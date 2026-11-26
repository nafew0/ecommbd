import type { BrowserEventData, BrowserEventName } from '@ecommbd/shared';
import type { Order, RequestContext } from '@vendure/core';

/** One event from the storefront, after every check of `/bd-events` (phase 20). */
export interface CheckedBrowserEvent {
    event: BrowserEventName;
    eventId: string;
    /** The page address, already cleaned of secrets. */
    url: string;
    data?: BrowserEventData;
    /** TikTok's cookie and click ID, when the storefront sent them. */
    ttp?: string;
    ttclid?: string;
    ip: string | null;
    userAgent: string;
    time: Date;
}

/** What the storefront sends once at checkout (`setBdMetaBrowser`): each platform's browser IDs. */
export type CheckoutBrowserInput = Record<string, string | null | undefined>;

/**
 * Another tracking platform fed by the same intake as Meta (phase 31: TikTok and GA4, in
 * bd-marketing). `/bd-events` and `setBdMetaBrowser` stay the storefront's only two calls: each is
 * checked and rate-limited once, here in meta-capi, then handed to every sink.
 */
export interface TrackingSink {
    /** Whether it wants the storefront's events now (its platform is on and set up). */
    wantsBrowserEvents(ctx: RequestContext): Promise<boolean>;
    browserEvent(ctx: RequestContext, event: CheckedBrowserEvent): Promise<void>;
    /** Saves its own browser IDs on the order at checkout. */
    checkoutContext(ctx: RequestContext, order: Order, input: CheckoutBrowserInput): Promise<void>;
}
