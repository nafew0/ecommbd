import { MEDIA_LIMITS } from '@ecommbd/shared/media';
import { useQuery } from '@tanstack/react-query';
import { adminApi } from '../../lib/api';

/** The media library's calls (roadmap phase 29). Uploading is `useImageUpload` (form/image-upload). */

export interface MediaItem {
    id: string;
    name: string;
    preview: string;
    mimeType: string;
    width: number;
    height: number;
    fileSize: number;
    createdAt: string;
    alt: { bn: string; en: string };
    /** Phase 09's WebP sizes: pending, ready or failed. */
    status: string | null;
    usageCount: number;
}

export interface MediaUse {
    kind: string;
    ref: string | null;
    name: string;
}

const ITEM = 'id name preview mimeType width height fileSize createdAt alt { bn en } status usageCount';

const LIBRARY = `
    query MediaLibrary($search: String, $unused: Boolean, $skip: Int, $take: Int) {
        bdMediaLibrary(search: $search, unused: $unused, skip: $skip, take: $take) {
            totalItems
            items { ${ITEM} }
        }
    }
`;

const DETAILS = `
    query Media($id: ID!) {
        bdMedia(id: $id) {
            item { ${ITEM} }
            uses { kind ref name }
        }
    }
`;

export const SET_ALT = `
    mutation SetMediaAlt($id: ID!, $alt: BdMediaAltInput!) {
        updateBdMediaAlt(id: $id, alt: $alt) { ${ITEM} }
    }
`;

export const DELETE_MEDIA = `
    mutation DeleteMedia($id: ID!, $confirm: Boolean) {
        deleteBdMedia(id: $id, confirm: $confirm) { deleted error uses { kind ref name } }
    }
`;

export type MediaDeleteResult = {
    deleted: boolean;
    error: 'IN_USE' | 'LOGO' | 'NOT_FOUND' | null;
    uses: MediaUse[];
};

export const PAGE_SIZE = MEDIA_LIMITS.pageSize;

/** One page of the library; `page` starts at 1. */
export function useMediaLibrary(input: { search: string; unused: boolean; page: number; enabled?: boolean }) {
    return useQuery({
        queryKey: ['media', 'list', input.search, input.unused, input.page],
        enabled: input.enabled ?? true,
        queryFn: () =>
            adminApi<{ bdMediaLibrary: { totalItems: number; items: MediaItem[] } }>(LIBRARY, {
                search: input.search || null,
                unused: input.unused,
                skip: (input.page - 1) * PAGE_SIZE,
                take: PAGE_SIZE,
            }).then(result => result.bdMediaLibrary),
        placeholderData: previous => previous,
    });
}

export function useMediaDetails(id: string | null) {
    return useQuery({
        queryKey: ['media', 'details', id],
        enabled: !!id,
        queryFn: () =>
            adminApi<{ bdMedia: { item: MediaItem; uses: MediaUse[] } | null }>(DETAILS, { id }).then(
                result => result.bdMedia,
            ),
    });
}

/** "1.2 MB", "340 KB": a file size for people. */
export function fileSize(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
