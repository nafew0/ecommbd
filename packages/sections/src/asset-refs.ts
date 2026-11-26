import { isRecord } from './text';

/**
 * Pictures inside stored layout JSON (roadmap phase 29, the media library). Every image a layout,
 * a saved section or a sales page's settings shows is an object with an `assetId` (`ImageValue` in
 * fields.ts), wherever it sits: a section's field, its background, an element in a free section,
 * a live block. These walk the JSON itself, so a new image field needs no change here.
 */

/** An image value: an object holding an asset's ID. */
function isImage(value: Record<string, unknown>): boolean {
    return typeof value.assetId === 'string' || typeof value.assetId === 'number';
}

/** The IDs of every picture in `value`, once each. */
export function assetIdsIn(value: unknown): string[] {
    const found = new Set<string>();
    const visit = (item: unknown): void => {
        if (Array.isArray(item)) {
            item.forEach(visit);
        } else if (isRecord(item)) {
            if (isImage(item)) found.add(String(item.assetId));
            else Object.values(item).forEach(visit);
        }
    };
    visit(value);
    return [...found];
}

/**
 * `value` without the picture `assetId`: an image field showing it becomes empty (`null`), and an
 * entry in a list of images is dropped. `changed` says whether anything was removed.
 */
export function withoutAsset<T>(value: T, assetId: string): { value: T; changed: boolean } {
    let changed = false;
    const matches = (item: unknown) => isRecord(item) && isImage(item) && String(item.assetId) === assetId;
    const visit = (item: unknown): unknown => {
        if (Array.isArray(item)) {
            const kept = item.filter(entry => !matches(entry));
            if (kept.length !== item.length) changed = true;
            return kept.map(visit);
        }
        if (!isRecord(item)) return item;
        if (matches(item)) {
            changed = true;
            return null;
        }
        if (isImage(item)) return item;
        return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, visit(entry)]));
    };
    const next = visit(value) as T;
    return { value: changed ? next : value, changed };
}
