import { Images, Search } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { useDebounced } from '../../lib/use-debounced';
import { ImageUpload, type ImageUploadProps, type UploadedImage } from '../form/image-upload';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Input } from '../ui/input';
import { type MediaItem, useMediaLibrary } from './media-api';
import { MediaGrid, MediaPager } from './media-grid';

/**
 * "Upload new" or "From library" (roadmap phase 29): the one picture field of the product form, the
 * page editor's image fields and sales pages. A picture uploaded once is chosen anywhere else
 * without uploading it again; uploading still goes through phase 09's pipeline.
 */
export function ImagePicker(props: Omit<ImageUploadProps, 'uploadLabel' | 'extra'>) {
    const { messages: m } = useI18n();
    const { can } = useAuth();
    const [open, setOpen] = useState(false);
    const canBrowse = can('ReadAsset') || can('ReadCatalog');
    return (
        <>
            <ImageUpload
                {...props}
                uploadLabel={m.media.uploadNew}
                extra={
                    canBrowse && (
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={props.disabled}
                            onClick={() => setOpen(true)}
                        >
                            <Images className="size-4" aria-hidden />
                            {m.media.fromLibrary}
                        </Button>
                    )
                }
            />
            <MediaPickerDialog
                open={open}
                selectedId={props.value?.id ?? null}
                onClose={() => setOpen(false)}
                onPick={item => {
                    props.onChange({ id: item.id, preview: item.preview });
                    setOpen(false);
                }}
            />
        </>
    );
}

/** The library as a picker: search, a grid and pages; one tap uses the picture. */
export function MediaPickerDialog({
    open,
    selectedId,
    onClose,
    onPick,
}: {
    open: boolean;
    selectedId: string | null;
    onClose(): void;
    onPick(image: UploadedImage & { item: MediaItem }): void;
}) {
    const { messages: m } = useI18n();
    const t = m.media;
    return (
        <Dialog
            open={open}
            onClose={onClose}
            title={t.pickerTitle}
            description={t.pickerDescription}
            size="wide"
        >
            <PickerBody
                selectedId={selectedId}
                onPick={item => onPick({ id: item.id, preview: item.preview, item })}
            />
        </Dialog>
    );
}

function PickerBody({ selectedId, onPick }: { selectedId: string | null; onPick(item: MediaItem): void }) {
    const { messages: m } = useI18n();
    const t = m.media;
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const term = useDebounced(search.trim(), 250);
    const list = useMediaLibrary({ search: term, unused: false, page });
    const items = list.data?.items ?? [];
    return (
        <div className="space-y-3">
            <div className="relative">
                <Search
                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint"
                    aria-hidden
                />
                <Input
                    type="search"
                    autoFocus
                    className="pl-9"
                    value={search}
                    placeholder={t.search}
                    aria-label={t.search}
                    onChange={event => {
                        setSearch(event.target.value);
                        setPage(1);
                    }}
                />
            </div>
            {!list.isLoading && items.length === 0 ? (
                <p className="py-8 text-center text-sm text-ink-muted">
                    {term ? t.noResults : t.pickerEmpty}
                </p>
            ) : (
                <MediaGrid
                    items={items}
                    loading={list.isLoading}
                    selectedId={selectedId}
                    label={item => t.use(item.name)}
                    onSelect={onPick}
                />
            )}
            <MediaPager page={page} total={list.data?.totalItems ?? 0} onChange={setPage} />
        </div>
    );
}
