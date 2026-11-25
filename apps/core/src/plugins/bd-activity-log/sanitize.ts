import { redactObject } from '@ecommbd/shared';
import { createHash } from 'node:crypto';
import { MAX_DATA_LENGTH } from './constants';

/** Besides what `redactObject` already drops (password, secret, token, otp, key, session…). */
const NEVER = /totp|recovery|^code$/i;

/**
 * What may be kept of a "before" or "after": no secrets, passwords, tokens or codes (dropped by
 * field name), phone numbers and emails masked wherever they appear in text, and nothing big.
 * Returns JSON text, or null for nothing.
 */
export function sanitizeData(value: Record<string, unknown> | null | undefined): string | null {
    if (value == null) return null;
    const clean = dropNever(redactObject(value));
    const json = JSON.stringify(clean);
    if (json === undefined || json === '{}') return null;
    if (json.length <= MAX_DATA_LENGTH) return json;
    return JSON.stringify({ truncated: true, fields: Object.keys(value).slice(0, 40) });
}

function dropNever(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(dropNever);
    if (value === null || typeof value !== 'object') return value;
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
        if (!NEVER.test(key)) copy[key] = dropNever(item);
    }
    return copy;
}

export interface HashedContent {
    at: Date;
    administratorId: string | null;
    actorName: string;
    action: string;
    entityType: string;
    entityId: string;
    before: string | null;
    after: string | null;
    ip: string;
    device: string;
}

/** SHA-256 over the previous entry's hash and everything this entry says. */
export function entryHash(prevHash: string, entry: HashedContent): string {
    return createHash('sha256')
        .update(
            JSON.stringify([
                prevHash,
                entry.at.toISOString(),
                entry.administratorId,
                entry.actorName,
                entry.action,
                entry.entityType,
                entry.entityId,
                entry.before,
                entry.after,
                entry.ip,
                entry.device,
            ]),
        )
        .digest('hex');
}

/** The dotted paths (two levels deep) whose values differ: which settings changed, never their values. */
export function changedPaths(before: unknown, after: unknown, depth = 2, prefix = ''): string[] {
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    const isMap = (value: unknown): value is Record<string, unknown> =>
        value !== null && typeof value === 'object' && !Array.isArray(value);
    if (depth === 0 || !isMap(before) || !isMap(after)) return [prefix || 'value'];
    const paths: string[] = [];
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        paths.push(...changedPaths(before[key], after[key], depth - 1, prefix ? `${prefix}.${key}` : key));
    }
    return paths;
}
