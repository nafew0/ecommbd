import { cleanText } from './text';

/** The media library (roadmap phase 29): limits shared by the core and the merchant admin. */
export const MEDIA_LIMITS = {
    /** Longest description (alt text) of a picture, in each language. */
    altMax: 250,
    /** Pictures per page in the library and the picker. */
    pageSize: 40,
    /** Most pictures one request may ask for. */
    maxTake: 100,
    /** Longest search. */
    searchMax: 100,
} as const;

/** A picture's description as stored: one line, cleaned (NFC, no control characters), cut to `altMax`. */
export function cleanAlt(input: unknown): string {
    return typeof input === 'string' ? cleanText(input).slice(0, MEDIA_LIMITS.altMax).trim() : '';
}
