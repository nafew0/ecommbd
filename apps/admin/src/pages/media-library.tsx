import { useQueryClient } from '@tanstack/react-query';
import { Images, Search, Upload } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useImageUpload } from '../components/form/image-upload';
import { useMediaLibrary } from '../components/media/media-api';
import { MediaDetailsDialog } from '../components/media/media-details';
import { MediaGrid, MediaPager } from '../components/media/media-grid';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Card, CardBody, EmptyState, PageHeader } from '../components/ui/misc';
import { Tabs } from '../components/ui/tabs';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useDebounced } from '../lib/use-debounced';
import { useToast } from '../lib/toast';

/**
 * Products → Media library (roadmap phase 29): every uploaded picture, newest first, with search by
 * file name or description (Bangla too), the pictures nobody uses, and each picture's details:
 * description, where it is used and Delete. A list page (template A) whose rows are tiles.
 */
export function MediaLibraryPage() {
    const { messages: m } = useI18n();
    const t = m.media;
    const { can } = useAuth();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [params, setParams] = useSearchParams();
    const tab = params.get('tab') === 'unused' ? 'unused' : 'all';
    const [search, setSearch] = useState('');
    const term = useDebounced(search.trim(), 300);
    const [page, setPage] = useState(1);
    const [openId, setOpenId] = useState<string | null>(null);
    const list = useMediaLibrary({ search: term, unused: tab === 'unused', page });
    const items = list.data?.items ?? [];
    const canUpload = can('CreateAsset') || can('CreateCatalog');
    const upload = useImageUpload({
        onUploaded: image => {
            toast.success(t.uploaded);
            setPage(1);
            void queryClient.invalidateQueries({ queryKey: ['media'] });
            // Straight to its details, where the description is written.
            setOpenId(image.id);
        },
    });

    return (
        <Page width="full">
            <PageHeader
                title={t.title}
                description={t.description}
                actions={
                    canUpload && (
                        <>
                            {upload.fileInput}
                            <Button loading={upload.busy} onClick={upload.choose}>
                                <Upload className="size-4" aria-hidden />
                                {upload.busy ? upload.busyLabel : t.upload}
                            </Button>
                        </>
                    )
                }
            />
            <div className="mb-4 space-y-2 empty:hidden">{upload.status}</div>
            <Card>
                <Tabs
                    label={t.tabsLabel}
                    className="px-2"
                    items={[
                        { key: 'all', label: t.tabs.all },
                        { key: 'unused', label: t.tabs.unused },
                    ]}
                    active={tab}
                    onChange={key => {
                        setParams(key === 'unused' ? { tab: key } : {}, { replace: true });
                        setPage(1);
                    }}
                />
                <CardBody className="space-y-4">
                    <div className="relative">
                        <Search
                            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint"
                            aria-hidden
                        />
                        <Input
                            type="search"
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
                        term ? (
                            <p className="py-8 text-center text-sm text-ink-muted">{t.noResults}</p>
                        ) : (
                            <EmptyState
                                icon={<Images className="size-6" aria-hidden />}
                                title={tab === 'unused' ? t.emptyUnused : t.empty}
                                body={tab === 'unused' ? '' : t.emptyBody}
                            />
                        )
                    ) : (
                        <MediaGrid
                            items={items}
                            loading={list.isLoading}
                            showUsage
                            label={item => t.open(item.name)}
                            onSelect={item => setOpenId(item.id)}
                        />
                    )}
                    <MediaPager page={page} total={list.data?.totalItems ?? 0} onChange={setPage} />
                </CardBody>
            </Card>
            <MediaDetailsDialog id={openId} onClose={() => setOpenId(null)} />
        </Page>
    );
}
