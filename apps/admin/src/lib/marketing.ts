import type { MarketingSettings } from '@ecommbd/shared/marketing';

/**
 * Small pure helpers of the two marketing screens (roadmap phase 31): TikTok and Google tracking,
 * and the product feeds.
 */

/** The parts of the settings the tracking screen edits; the feeds screen edits `feeds`. */
export type TrackingPart = Pick<MarketingSettings, 'tiktok' | 'ga4' | 'gtm'>;

/**
 * The server takes the whole settings object, and two screens each edit a part of it. A save sends
 * the newest settings with only this screen's part changed, so one screen never undoes the other.
 */
export function withTracking(latest: MarketingSettings, part: TrackingPart): MarketingSettings {
    return { ...latest, tiktok: part.tiktok, ga4: part.ga4, gtm: part.gtm };
}

export function withFeeds(latest: MarketingSettings, feeds: MarketingSettings['feeds']): MarketingSettings {
    return { ...latest, feeds };
}

export function trackingPart(settings: MarketingSettings): TrackingPart {
    return { tiktok: settings.tiktok, ga4: settings.ga4, gtm: settings.gtm };
}

/** A Pixel code, measurement ID or container ID as typed: no spaces, capital letters. */
export function tidyId(value: string): string {
    return value.replace(/\s/g, '').toUpperCase();
}

/** A file size as people read it: "0 KB", "12 KB", "3.4 MB". Latin digits; the caller localizes. */
export function fileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface FeedState {
    builtAt: string | null;
    dirty: boolean;
    building: boolean;
}

/** One word for a feed's state; "being rebuilt" wins over "changes waiting". */
export function feedState(feed: FeedState): 'building' | 'dirty' | 'ready' | 'none' {
    if (feed.building) return 'building';
    if (feed.dirty) return 'dirty';
    return feed.builtAt ? 'ready' : 'none';
}

export interface TestAnswer {
    ok: boolean;
    code: string | null;
    message: string | null;
    validationMessages: Array<{ fieldPath: string; description: string; validationCode: string }>;
}

/**
 * What a "Send test event" answer means for the merchant:
 * - `ok`: the platform took it (GA4: the event is well formed)
 * - `setup`: something of ours is missing (`off`, `noSecret`, `noTestCode`)
 * - `invalid`: GA4 listed problems with the event
 * - `refused`: the platform said no, in its own words
 * - `unreachable`: no answer at all
 */
export function testOutcome(answer: TestAnswer): 'ok' | 'setup' | 'invalid' | 'refused' | 'unreachable' {
    if (answer.ok) return 'ok';
    if (answer.code && answer.code !== 'refused') return 'setup';
    if (answer.validationMessages.length > 0) return 'invalid';
    return answer.message?.trim() ? 'refused' : 'unreachable';
}
