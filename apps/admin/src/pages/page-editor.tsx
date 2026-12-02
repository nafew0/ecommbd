import {
    canPublish,
    type CheckItem,
    hasPageContent,
    isSystemLayout,
    PAGE_CONTENT,
    SYSTEM_LAYOUTS,
    SYSTEM_PAGES,
    fillFromProduct,
    findNode,
    pageChecklist,
    landingTemplate,
    LAYOUT_LIMITS,
    type LayoutDocument,
    type NodeData,
    pasteStyle,
    pick,
    type SectionData,
    sectionDefinition,
} from '@ecommbd/sections';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Bookmark,
    ArrowLeft,
    CloudCheck,
    CloudOff,
    Compass,
    Copy,
    ExternalLink,
    Keyboard,
    Maximize2,
    Minimize2,
    History,
    ListTree,
    LoaderCircle,
    Monitor,
    PanelLeftClose,
    PanelLeftOpen,
    Plus,
    Redo2,
    Rocket,
    Settings2,
    Share2,
    Smartphone,
    Tablet,
    Trash2,
    Undo2,
    X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
    type AdminLayout,
    createPreviewLink,
    duplicatePage,
    fetchLayout,
    fetchPages,
    fetchSalesPage,
    type LayoutKind,
    productsById,
    type SalesPage,
} from '../components/design/design-api';
import { type AddTab, AddPanel } from '../components/design/add-panel';
import { type ContextItem, ContextMenu } from '../components/design/context-menu';
import {
    ChecklistDialog,
    ConflictDialog,
    HistoryDialog,
    SavePageDialog,
    ShortcutsDialog,
    SaveSectionDialog,
    ShareDialog,
} from '../components/design/dialogs';
import {
    type AddTarget,
    addToPage,
    editingSystemPage,
    insertSection,
    moveNode,
    moveSection,
    nodeName,
    PAGE_END,
    sectionIndexFor,
    sectionLabel,
    updateNode,
    updateSection,
} from '../components/design/document-ops';
import { startPanelDrag } from '../components/design/panel-drag';
import { BottomSheet, EditHeader } from '../components/design/editor-panel';
import { IconButton } from '../components/design/icon-button';
import {
    type Device,
    type PreviewHandle,
    type PreviewMessage,
    PreviewFrame,
} from '../components/design/preview-frame';
import { PLAY_MOTION } from '../components/design/node-advanced';
import { SectionForm } from '../components/design/section-form';
import { SectionIcon } from '../components/design/section-icon';
import { SalesSettingsPanel } from '../components/design/sales-settings';
import { RowMenu, SectionList } from '../components/design/section-list';
import { StructureWindow, useStructureWindow } from '../components/design/structure-window';
import { useCanvas } from '../components/design/use-canvas';
import { useLayoutEditor } from '../components/design/use-layout-editor';
import { Button } from '../components/ui/button';
import { EDITOR_TOUR_KEY, markTourDone, shouldStartTour, Tour } from '../layout/tour';
import { PageSkeleton } from '../components/ui/misc';
import { useAuth } from '../lib/auth';
import { cn } from '../lib/cn';
import { useConfirm } from '../lib/confirm';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { AnimatePresence, m as motionTag } from '../lib/motion';
import { useMediaQuery } from '../lib/use-media-query';

/**
 * The page editor (roadmap phase 15), full screen: the page's sections on the left, the live
 * preview in the middle (phone view first), the selected section's settings on the right. On a
 * phone the sections and the preview are two tabs, and a section's settings open over the list.
 */
export function PageEditorPage() {
    const { kind = 'home', pageId } = useParams();
    const { messages: m } = useI18n();
    const { can } = useAuth();
    const layoutKind: LayoutKind =
        kind === 'page' ? 'page' : kind === 'landing' ? 'landing' : isSystemLayout(kind) ? kind : 'home';
    editingSystemPage(layoutKind);
    const query = useQuery({
        queryKey: ['pageLayout', layoutKind, pageId ?? ''],
        queryFn: () => fetchLayout(layoutKind, pageId),
        staleTime: 0,
        gcTime: 0,
        refetchOnWindowFocus: false,
    });
    if (!can('EditStorefront')) {
        return <p className="p-10 text-center text-ink-muted">{m.errors.forbidden}</p>;
    }
    if (query.isPending) {
        return (
            <div className="mx-auto max-w-5xl p-6">
                <PageSkeleton />
            </div>
        );
    }
    if (!query.data) {
        return (
            <div className="mx-auto max-w-xl p-10 text-center">
                <p className="mb-4 text-ink-muted">{m.notFound.body}</p>
                <Link
                    to={layoutKind === 'landing' ? '/sales-pages' : '/store/pages'}
                    className="font-medium text-accent underline"
                >
                    {m.design.back}
                </Link>
            </div>
        );
    }
    return (
        <Editor
            key={query.data.id}
            initial={query.data}
            salesPageId={layoutKind === 'landing' ? pageId : undefined}
        />
    );
}

const RENEW_PREVIEW_MS = 12 * 60_000;
/** Where a copied style waits (the same place as the Style tab's own Copy style). */
const STYLE_CLIPBOARD = 'ecommbd:design-clipboard';

/** The screen size the merchant last chose, kept in this browser (redesign R1). */
const DEVICE_KEY = 'ecommbd.editor.device';

/** The last size chosen, else one that suits this screen: a computer opens in computer view. */
function initialDevice(): Device {
    try {
        const saved = window.localStorage.getItem(DEVICE_KEY);
        if (saved === 'phone' || saved === 'tablet' || saved === 'desktop') return saved;
    } catch {
        // Storage can be blocked; fall through to the screen's own size.
    }
    return window.innerWidth >= 1280 ? 'desktop' : window.innerWidth >= 1024 ? 'tablet' : 'phone';
}

/** The editor's tour, in this order: each step after the welcome points at its `data-tour` part. */
const EDITOR_TOUR = [
    'welcome',
    'editorPanel',
    'editorCanvas',
    'editorStructure',
    'editorDevices',
    'editorPublish',
] as const;

function Editor({ initial, salesPageId }: { initial: AdminLayout; salesPageId?: string }) {
    const { messages: m, language: ui } = useI18n();
    const d = m.design;
    const p = d.panel;
    const toast = useToast();
    const confirm = useConfirm();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const editor = useLayoutEditor(initial);
    const { layout, document } = editor;
    const [language, setLanguage] = useState<'bn' | 'en'>(ui);
    const [device, setDevice] = useState<Device>(initialDevice);
    /** A size the merchant picks is remembered; the checklist's switch to phone is not. */
    const chooseDevice = useCallback((next: Device) => {
        setDevice(next);
        try {
            window.localStorage.setItem(DEVICE_KEY, next);
        } catch {
            // Not remembered; nothing else changes.
        }
    }, []);
    const [selected, setSelected] = useState<string | null>(null);
    // The node chosen inside the selected free section (phase 58): on the canvas, in the Navigator
    // or in the settings panel, it's the same one everywhere.
    const [selectedNode, setSelectedNode] = useState<string | null>(null);
    const select = useCallback((sectionUid: string | null, nodeUid: string | null = null) => {
        setSelected(sectionUid);
        setSelectedNode(sectionUid ? nodeUid : null);
    }, []);
    /** Where the Add panel puts what is clicked (redesign R3): it follows the selection. */
    const [addTarget, setAddTarget] = useState<AddTarget>(PAGE_END);
    const [addTab, setAddTab] = useState<AddTab>('elements');
    /** The canvas alone, without the side panels. */
    const [expanded, setExpanded] = useState(false);
    /** Percent, or null to fit the space. */
    const [zoom, setZoom] = useState<number | null>(null);
    const [fit, setFit] = useState(100);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    // The pre-publish checklist (phase 62): what the page's data shows, plus what the preview
    // frame measures at phone width when the checklist is opened.
    const [checklistOpen, setChecklistOpen] = useState(false);
    const [measuring, setMeasuring] = useState(false);
    const [measured, setMeasured] = useState<CheckItem[]>([]);
    /** A design being tried: its name, and the page as it was, to put back. */
    const [trying, setTrying] = useState<{ name: string; previous: LayoutDocument } | null>(null);
    // A first visit to the editor gets a short tour (phase 62); it can be skipped at any step and
    // started again from the "More" menu.
    const [tourOpen, setTourOpen] = useState(() => shouldStartTour(EDITOR_TOUR_KEY));
    const closeTour = useCallback(() => {
        markTourDone(EDITOR_TOUR_KEY);
        setTourOpen(false);
    }, []);
    /** Phones: what the sheet over the page shows (null: closed). */
    const [sheet, setSheet] = useState<'panel' | 'structure' | null>(null);
    /** Computers: the panel folded to a narrow rail (by default on narrow computer screens). */
    const [panelCollapsed, setPanelCollapsed] = useState(() => window.innerWidth < 1150);
    const structure = useStructureWindow();
    /** The right-click menu (redesign R5): for which item, and where on the screen. */
    const [context, setContext] = useState<{
        section: string;
        node: string | null;
        x: number;
        y: number;
    } | null>(null);
    const closeContext = useCallback(() => setContext(null), []);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);
    const [saving, setSaving] = useState<SectionData | null>(null);
    const [savingPage, setSavingPage] = useState(false);
    const [publishing, setPublishing] = useState(false);
    // A sales page's own settings (phase 16), in place of a section's.
    const [pageSettings, setPageSettings] = useState(false);
    const landing = initial.type === 'landing';
    const salesPage = useQuery({
        queryKey: ['salesPage', salesPageId],
        queryFn: () => fetchSalesPage(salesPageId!),
        enabled: landing && !!salesPageId,
    });
    const preview = useRef<PreviewHandle>(null);
    // One settings form at a time: beside the preview on computers, over the list on phones.
    const wide = useMediaQuery('(min-width: 1024px)');
    const digits = useCallback(
        (n: number) =>
            ui === 'bn' ? String(n).replace(/\d/g, digit => '০১২৩৪৫৬৭৮৯'[Number(digit)]!) : String(n),
        [ui],
    );

    const pages = useQuery({ queryKey: ['designPages'], queryFn: fetchPages, staleTime: 60_000 });
    const link = useQuery({
        queryKey: ['editorPreview', layout.id, language],
        queryFn: () => createPreviewLink(layout.id, language),
        staleTime: Infinity,
        gcTime: 0,
    });
    const src = link.data?.url ?? null;
    const liveUrl = src
        ? (() => {
              const url = new URL(src, window.location.href);
              return `${url.origin}${url.pathname}`;
          })()
        : null;

    // The frame's token lasts 15 minutes: hand it a new one before then, without a reload.
    useEffect(() => {
        const timer = window.setInterval(async () => {
            try {
                const renewed = await createPreviewLink(layout.id, language);
                preview.current?.post({ type: 'token', url: renewed.url });
            } catch {
                // Next time.
            }
        }, RENEW_PREVIEW_MS);
        return () => window.clearInterval(timer);
    }, [layout.id, language]);

    // After every save the preview redraws its sections from the draft.
    const firstSave = useRef(editor.savedCount);
    useEffect(() => {
        if (editor.savedCount !== firstSave.current) preview.current?.post({ type: 'refresh' });
    }, [editor.savedCount]);

    // The Advanced tab's "Play" button: the preview plays that element's entrance once.
    useEffect(() => {
        const play = (event: Event) =>
            preview.current?.post({ type: 'play', node: (event as CustomEvent<string>).detail });
        window.addEventListener(PLAY_MOTION, play);
        return () => window.removeEventListener(PLAY_MOTION, play);
    }, []);

    useEffect(() => {
        preview.current?.post({ type: 'select', uid: selected, node: selectedNode });
    }, [selected, selectedNode]);

    // The page learns which of its sections are this layout's: its "+" and drop places use them.
    const sectionUids = document.sections.map(section => section.uid).join(' ');
    useEffect(() => {
        preview.current?.post({ type: 'sections', uids: sectionUids ? sectionUids.split(' ') : [] });
    }, [sectionUids]);

    const canvas = useCanvas({
        document,
        change: editor.change,
        undo: editor.undo,
        redo: editor.redo,
        flush: editor.flush,
        selected,
        selectedNode,
        select,
        language,
        post: message => preview.current?.post(message),
        addSectionAt: (index, library) => openAdd({ kind: 'page', index }, library ? 'sections' : 'elements'),
        addNode: (target, node) => addNodeAt(target, node),
        onContext: (sectionUid, nodeUid, x, y) => {
            const point = preview.current?.toScreen(x, y) ?? { x, y };
            setContext({ section: sectionUid, node: nodeUid, ...point });
        },
        start: what =>
            openAdd(PAGE_END, what === 'layout' ? 'elements' : what === 'section' ? 'sections' : 'pages'),
        addInside: (sectionUid, nodeUid) =>
            openAdd({ kind: 'inside', section: sectionUid, parent: nodeUid, index: null }, 'elements'),
        toggleExpanded: () => setExpanded(value => !value),
        toggleStructure: () =>
            wide ? structure.toggle() : setSheet(open => (open === 'structure' ? null : 'structure')),
        showShortcuts: () => setShortcutsOpen(true),
        expanded,
        say: {
            refused: d.tree.refused,
            copied: d.tree.copied,
            pasted: d.tree.pasted,
            nothingToPaste: d.tree.nothingToPaste,
            pasteNeedsSection: d.tree.pasteNeedsSection,
            savedNow: d.tree.savedNow,
            tooMany: d.tooMany(digits(LAYOUT_LIMITS.sections)),
        },
        toast,
    });

    const checks = useMemo(
        () => [...pageChecklist(document, { layoutType: layout.type }), ...measured],
        [document, layout.type, measured],
    );
    const openChecklist = () => {
        setChecklistOpen(true);
        setMeasured([]);
        setMeasuring(true);
        // Fitting is judged on a phone: the preview goes there, settles, then measures itself.
        setDevice('phone');
        window.setTimeout(() => preview.current?.post({ type: 'audit' }), 900);
        window.setTimeout(() => setMeasuring(false), 5000);
    };
    /** What the phone-width checks found: parts that stick out, and buttons too small to tap. */
    const onAudit = (message: PreviewMessage) => {
        const places = (value: unknown) =>
            (Array.isArray(value) ? value : []).filter(
                (item): item is { uid: string; node: string | null } =>
                    typeof item === 'object' &&
                    item !== null &&
                    typeof (item as { uid?: unknown }).uid === 'string',
            );
        setMeasured([
            ...places(message.overflow).map(item => ({
                code: 'overflow' as const,
                level: 'warning' as const,
                sectionId: item.uid,
                nodeId: item.node ?? undefined,
            })),
            ...places(message.small).map(item => ({
                code: 'smallTap' as const,
                level: 'tip' as const,
                sectionId: item.uid,
                nodeId: item.node ?? undefined,
            })),
        ]);
        setMeasuring(false);
    };

    const onPreviewMessage = (message: PreviewMessage) => {
        if (message.type === 'audit-result') onAudit(message);
        if (message.type === 'ready') {
            preview.current?.post({ type: 'select', uid: selected, node: selectedNode });
            preview.current?.post({ type: 'sections', uids: document.sections.map(section => section.uid) });
        }
        if (message.type === 'select' && typeof message.uid === 'string') {
            select(message.uid, typeof message.node === 'string' ? message.node : null);
            setSheet('panel');
        }
        if (message.type === 'expired') void link.refetch();
        if (canvas.onMessage(message) && message.type === 'add-inside') setSheet('panel');
    };

    // Shortcuts (the list is under "?"), outside text fields, which keep their own keys. The
    // preview frame sends on the same keys when it has the keyboard.
    const runKey = useRef(canvas.runKey);
    runKey.current = canvas.runKey;
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement;
            // A dialog that is open has the keyboard to itself (Escape closes it).
            if (window.document.querySelector('dialog[open]')) return;
            if (target.closest('input, textarea, [contenteditable="true"], select')) return;
            if (event.altKey) return;
            const command = event.ctrlKey || event.metaKey;
            // Arrow keys on a drag handle or in a list reorder or scroll there.
            if (
                !command &&
                event.key.startsWith('Arrow') &&
                target.closest('button, [role="radio"], [role="tab"]')
            ) {
                return;
            }
            const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
            if (runKey.current(key, command, event.shiftKey)) event.preventDefault();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const selectedSection = document.sections.find(section => section.uid === selected) ?? null;
    useEffect(() => {
        if (selected && !selectedSection) select(null);
    }, [selected, selectedSection, select]);
    // Choosing a section closes the page settings, and opening them unselects the section.
    useEffect(() => {
        if (selected) setPageSettings(false);
    }, [selected]);

    // The Add panel's target follows the selection: after the selected element, inside the
    // selected box, or below the selected section. "+" on the page aims it somewhere else.
    const selectionTarget = useMemo((): AddTarget | null => {
        if (!selectedSection) return null;
        const tree = selectedSection.children;
        const found = tree && selectedNode ? findNode(tree, selectedNode) : null;
        if (tree && found) {
            if (found.node.type === 'container') {
                return { kind: 'inside', section: selectedSection.uid, parent: found.node.uid, index: null };
            }
            const siblings = found.parent?.children ?? tree;
            return {
                kind: 'inside',
                section: selectedSection.uid,
                parent: found.parent?.uid ?? null,
                index: siblings.indexOf(found.node) + 1,
            };
        }
        if (tree) return { kind: 'inside', section: selectedSection.uid, parent: null, index: null };
        return { kind: 'page', index: document.sections.indexOf(selectedSection) + 1 };
    }, [document, selectedSection, selectedNode]);
    const selectionKey = JSON.stringify(selectionTarget);
    useEffect(() => {
        if (selectionTarget) setAddTarget(selectionTarget);
        // Only when the place itself changes.
    }, [selectionKey]);

    /** Opens the Add panel aimed at a place (the "+" buttons on the page, "Add inside"). */
    const openAdd = (target: AddTarget, tab: AddTab) => {
        select(null);
        setPageSettings(false);
        setAddTarget(target);
        setAddTab(tab);
        setPanelCollapsed(false);
        setSheet('panel');
    };

    /** Where the target is, in words, for the line under the Add panel's search box. */
    const targetText = (() => {
        const a = d.add;
        if (addTarget.kind === 'page') {
            if (addTarget.index === null || addTarget.index >= document.sections.length) return a.end;
            if (addTarget.index === 0) return a.top;
            return a.below(sectionLabel(document.sections[addTarget.index - 1]!, ui).name);
        }
        const section = document.sections.find(item => item.uid === addTarget.section);
        if (!section?.children) return a.end;
        const found = addTarget.parent ? findNode(section.children, addTarget.parent) : null;
        const holder = found?.node ?? null;
        const list = holder ? (holder.children ?? []) : section.children;
        const before = addTarget.index !== null ? list[addTarget.index - 1] : undefined;
        if (before) return a.after(nodeName(before, ui));
        if (!holder) return a.inside(sectionLabel(section, ui).name);
        // A column is named by its place: "Column 2".
        const columns = found?.parent?.props.mode === 'grid' ? found.parent.children : null;
        const place = columns && columns.length > 1 ? ` ${digits(columns.indexOf(holder) + 1)}` : '';
        return a.inside(`${nodeName(holder, ui)}${place}`);
    })();

    const addSection = (section: SectionData) => {
        if (document.sections.length >= LAYOUT_LIMITS.sections) {
            toast.error(d.tooMany(digits(LAYOUT_LIMITS.sections)));
            return;
        }
        editor.change(insertSection(document, section, sectionIndexFor(document, addTarget)));
        select(section.uid);
    };

    /** An element or a layout from the Add panel, at the target (a section is made around it if needed). */
    const addNode = (node: NodeData) => addNodeAt(addTarget, node);
    const addNodeAt = (target: AddTarget, node: NodeData) => {
        const result = addToPage(document, target, node);
        if (result.refused) {
            toast.error(
                result.refused === 'tooManySections'
                    ? d.tooMany(digits(LAYOUT_LIMITS.sections))
                    : (d.tree.refused[result.refused] ?? result.refused),
            );
            return;
        }
        editor.change(result.document);
        if (!result.section) return;
        if (node.type === 'container') {
            // A layout stays in Add: the next element goes into its first column.
            const first = node.children?.[0];
            setAddTarget({
                kind: 'inside',
                section: result.section,
                parent: (first ?? node).uid,
                index: null,
            });
            preview.current?.post({ type: 'select', uid: result.section, node: (first ?? node).uid });
        } else {
            select(result.section, node.uid);
            setSheet('panel');
        }
    };

    /**
     * A whole design (phase 59) replaces the page's sections straight away, so it can be looked at
     * on the real page at every screen size. A bar over the canvas keeps it or puts the page back.
     */
    const applyDesign = (next: LayoutDocument, name: string) => {
        if (document.sections.length) setTrying({ name, previous: document });
        else toast.success(d.templateApplied);
        editor.change(next);
        select(null);
    };

    /** Sales pages (phase 16): one of the sales templates, filled from the page's product. */
    const applyLandingTemplate = async (id: string) => {
        const template = landingTemplate(id);
        if (!template) return;
        const productId = salesPage.data?.productId;
        const product = productId ? (await productsById([productId]))[0] : undefined;
        const name = product?.name ?? salesPage.data?.title ?? '';
        applyDesign(
            fillFromProduct(template.build({ name: { bn: name, en: name } }), {}),
            pick(template.name, ui),
        );
    };

    const publish = async (force = false) => {
        // A blocker in the checklist (a page that would be too heavy, a broken link) stops it here.
        if (!canPublish(checks)) {
            toast.error(d.checklist.blocked);
            openChecklist();
            return;
        }
        setPublishing(true);
        try {
            const result = await editor.publish(force);
            if (result.ok) {
                toast.success(d.publishedToast);
                void queryClient.invalidateQueries({ queryKey: ['layoutVersions', layout.id] });
            } else if (result.errors.length) {
                toast.error(d.publishBlocked);
                const first = result.errors.find(error => error.sectionId);
                if (first) {
                    select(first.sectionId, first.blockId ?? null);
                    setSheet('panel');
                }
            }
        } catch {
            toast.error(d.saveFailed);
        } finally {
            setPublishing(false);
        }
    };

    /** Saved page settings change what's around the sections too: reload the preview. */
    const onSalesSaved = (page: SalesPage) => {
        queryClient.setQueryData(['salesPage', salesPageId], page);
        void link.refetch();
    };

    const reloadTheirs = async () => {
        const fresh = await fetchLayout(layout.type, layout.pageId ?? undefined);
        if (fresh) editor.reset(fresh);
    };

    const pageTitle =
        layout.type === 'home'
            ? d.homePage
            : isSystemLayout(layout.type)
              ? pick(SYSTEM_PAGES[layout.type].name, ui)
              : (salesPage.data?.title ?? layout.title) || d.untitled;
    const pageValue = layout.type === 'page' ? `page:${layout.pageId}` : layout.type;

    const status = (() => {
        switch (editor.status) {
            case 'saving':
            case 'pending':
                return {
                    icon: LoaderCircle,
                    text: d.saving,
                    tone: 'text-ink-muted',
                    spin: editor.status === 'saving',
                };
            case 'offline':
                return { icon: CloudOff, text: d.offline, tone: 'text-warn', spin: false };
            case 'error':
                return { icon: CloudOff, text: d.saveFailed, tone: 'text-danger', spin: false };
            default:
                return { icon: CloudCheck, text: d.saved, tone: 'text-ink-muted', spin: false };
        }
    })();
    const liveText = layout.publishedVersion
        ? editor.hasChanges
            ? d.unpublishedChanges
            : d.live(digits(layout.publishedVersion))
        : d.notPublished;

    const moreItems = [
        { label: d.history, icon: History, run: () => setHistoryOpen(true) },
        { label: d.tree.shortcuts, icon: Keyboard, run: () => setShortcutsOpen(true) },
        { label: m.tour.again, icon: Compass, run: () => setTourOpen(true) },
        { label: d.share, icon: Share2, run: () => setShareOpen(true) },
        // A page made from nothing can be a starting point for others (phase 59).
        ...(!isSystemLayout(layout.type) && layout.type !== 'landing' && document.sections.length > 0
            ? [{ label: d.mine.savePage, icon: Bookmark, run: () => setSavingPage(true) }]
            : []),
        ...(liveUrl && layout.publishedVersion
            ? [
                  {
                      label: d.viewLive,
                      icon: ExternalLink,
                      run: () => window.open(liveUrl, '_blank', 'noopener'),
                  },
              ]
            : []),
        ...(layout.type === 'page' && layout.pageId
            ? [
                  {
                      label: d.duplicatePage,
                      icon: Copy,
                      run: async () => {
                          await editor.flush();
                          const copy = await duplicatePage(layout.pageId!);
                          if (copy) {
                              toast.success(d.duplicated);
                              navigate(`/store/design/page/${copy.id}`);
                          }
                      },
                  },
              ]
            : []),
        ...(layout.publishedVersion
            ? [
                  {
                      label: d.discard,
                      icon: Trash2,
                      danger: true,
                      run: async () => {
                          if (
                              await confirm({
                                  title: d.discard,
                                  body: d.discardConfirm,
                                  danger: true,
                                  confirmLabel: d.discard,
                              })
                          ) {
                              if (await editor.discard()) toast.success(d.discarded);
                          }
                      },
                  },
              ]
            : []),
    ];

    const definition = selectedSection ? sectionDefinition(selectedSection.type) : undefined;

    // The panel's mode follows the selection: Add with nothing selected, Edit otherwise.
    const panelMode: 'add' | 'edit' | 'page' =
        selectedSection && definition ? 'edit' : pageSettings && salesPage.data ? 'page' : 'add';
    const panelBody =
        panelMode === 'edit' && selectedSection ? (
            <>
                <EditHeader
                    document={document}
                    section={selectedSection}
                    nodeUid={selectedNode}
                    onBack={() => select(null)}
                    onSelect={select}
                    onChange={editor.change}
                    onSaveForReuse={setSaving}
                    onRemoved={() => {
                        select(null);
                        toast.info(d.removed);
                    }}
                />
                <div className="relative min-h-0 flex-1 overflow-y-auto">
                    <SectionForm
                        key={selectedSection.uid}
                        section={selectedSection}
                        document={document}
                        language={language}
                        warnings={editor.warnings}
                        layoutType={layout.type}
                        onChange={editor.change}
                        landing={landing}
                        device={device === 'desktop' ? 'base' : device}
                        onDevice={next => chooseDevice(next === 'base' ? 'desktop' : next)}
                        node={selectedNode}
                        onNode={uid => setSelectedNode(uid)}
                        onAddHere={parent =>
                            openAdd(
                                { kind: 'inside', section: selectedSection.uid, parent, index: null },
                                'elements',
                            )
                        }
                    />
                </div>
            </>
        ) : panelMode === 'page' && salesPage.data ? (
            <>
                <PanelHeader
                    title={d.pageSettings}
                    type="settings"
                    onClose={() => setPageSettings(false)}
                    closeLabel={m.common.close}
                />
                <div className="relative min-h-0 flex-1 overflow-y-auto">
                    <SalesSettingsPanel page={salesPage.data} language={language} onSaved={onSalesSaved} />
                </div>
            </>
        ) : (
            <AddPanel
                document={document}
                layoutType={layout.type}
                targetText={targetText}
                targetSet={addTarget.kind !== 'page' || addTarget.index !== null}
                onResetTarget={() => setAddTarget(PAGE_END)}
                tab={addTab}
                onTab={setAddTab}
                // A page has its own part once.
                exclude={hasPageContent(document) ? [PAGE_CONTENT] : []}
                onAddNode={addNode}
                onAddSection={addSection}
                onDesign={applyDesign}
                onLandingTemplate={id => void applyLandingTemplate(id)}
                onDragNew={(make, event, label) =>
                    startPanelDrag(event, make, label, {
                        preview: () => preview.current,
                        begin: next => canvas.dragNew(next),
                        cancel: () => canvas.dragNew(null),
                    })
                }
            />
        );
    const panel = (
        <AnimatePresence mode="wait" initial={false}>
            <motionTag.div
                key={panelMode === 'edit' ? `edit-${selected}` : panelMode}
                initial={{ opacity: 0, x: panelMode === 'add' ? -10 : 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                className="flex min-h-0 flex-1 flex-col"
            >
                {panelBody}
            </motionTag.div>
        </AnimatePresence>
    );
    const contextItems = ((): ContextItem[] => {
        if (!context) return [];
        const section = document.sections.find(item => item.uid === context.section);
        if (!section) return [];
        const found = context.node && section.children ? findNode(section.children, context.node) : null;
        const node = found?.node ?? null;
        const k = d.menu;
        const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
        const index = document.sections.indexOf(section);
        const siblings = found ? (found.parent?.children ?? section.children ?? []) : document.sections;
        const at = node ? siblings.indexOf(node as never) : index;
        const restyle = (style: NodeData['style']) =>
            node &&
            editor.change(
                updateNode(document, section.uid, node.uid, item => {
                    const { styleRef: _ref, ...rest } = item;
                    return { ...rest, style };
                }),
            );
        return [
            {
                label: k.edit,
                run: () => {
                    select(section.uid, node?.uid ?? null);
                    setPanelCollapsed(false);
                    setSheet('panel');
                },
            },
            {
                label: k.duplicate,
                shortcut: `${mod}D`,
                run: canvas.duplicate,
                disabled: section.type === PAGE_CONTENT,
            },
            { label: k.copy, shortcut: `${mod}C`, run: canvas.copy, divider: true },
            { label: k.paste, shortcut: `${mod}V`, run: canvas.paste },
            {
                label: k.copyStyle,
                disabled: !node,
                run: () => {
                    try {
                        window.localStorage.setItem(STYLE_CLIPBOARD, JSON.stringify(node!.style));
                        toast.success(d.tree.designCopied);
                    } catch {
                        toast.error(d.tree.clipboardBlocked);
                    }
                },
            },
            {
                label: k.pasteStyle,
                disabled: !node,
                run: () => {
                    let copied: unknown = null;
                    try {
                        copied = JSON.parse(window.localStorage.getItem(STYLE_CLIPBOARD) ?? 'null');
                    } catch {
                        // Nothing usable there.
                    }
                    if (!copied) return toast.info(d.tree.nothingCopied);
                    restyle(pasteStyle(copied, node!.type));
                    toast.success(d.tree.designPasted);
                },
            },
            {
                label: k.resetStyle,
                disabled: !node,
                run: () => {
                    restyle({ base: {} });
                    toast.info(k.styleReset);
                },
            },
            {
                label: d.moveUp,
                divider: true,
                disabled: at <= 0,
                run: () =>
                    editor.change(
                        node
                            ? moveNode(document, section.uid, node.uid, -1)
                            : moveSection(document, index, index - 1),
                    ),
            },
            {
                label: d.moveDown,
                disabled: at < 0 || at >= siblings.length - 1,
                run: () =>
                    editor.change(
                        node
                            ? moveNode(document, section.uid, node.uid, 1)
                            : moveSection(document, index, index + 1),
                    ),
            },
            {
                label: k.selectParent,
                disabled: !node,
                run: () => select(section.uid, found?.parent?.uid ?? null),
            },
            {
                label: k.saveToLibrary,
                disabled: !!node || section.type === PAGE_CONTENT,
                run: () => setSaving(section),
            },
            { label: k.remove, shortcut: 'Delete', danger: true, divider: true, run: canvas.remove },
        ];
    })();

    const structureList = (
        <SectionList
            document={document}
            selected={selected}
            warnings={editor.warnings}
            language={language}
            selectedNode={selectedNode}
            // On a phone, choosing in Structure brings up that item's settings.
            onSelect={uid => {
                select(uid);
                if (!wide) setSheet('panel');
            }}
            onSelectNode={(sectionUid, nodeUid) => {
                select(sectionUid, nodeUid);
                if (!wide) setSheet('panel');
            }}
            onChange={editor.change}
            onAdd={() => openAdd(PAGE_END, 'sections')}
            onSaveForReuse={setSaving}
            onRemoved={() => toast.info(d.removed)}
            reveal={addTarget.kind === 'inside' ? addTarget.section : null}
            onContext={(sectionUid, nodeUid, x, y) => {
                select(sectionUid, nodeUid);
                setContext({ section: sectionUid, node: nodeUid, x, y });
            }}
        />
    );

    return (
        <div className="flex h-dvh flex-col bg-surface-muted text-ink">
            {/* Top bar */}
            <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-2 sm:px-3">
                <Link
                    to={
                        layout.type === 'page'
                            ? '/store/pages'
                            : landing
                              ? '/sales-pages'
                              : isSystemLayout(layout.type)
                                ? '/store/theme-builder'
                                : '/store'
                    }
                    className="flex size-10 items-center justify-center rounded-md text-ink-muted hover:bg-surface-muted hover:text-ink"
                    aria-label={d.back}
                    title={d.back}
                >
                    <ArrowLeft className="size-5" aria-hidden />
                </Link>
                <div className="min-w-0">
                    {landing ? (
                        <p className="max-w-44 truncate font-semibold sm:max-w-64">{pageTitle}</p>
                    ) : (
                        <>
                            <label htmlFor="editor-page" className="sr-only">
                                {d.choosePage}
                            </label>
                            <select
                                id="editor-page"
                                value={pageValue}
                                onChange={async event => {
                                    await editor.flush();
                                    const value = event.target.value;
                                    navigate(
                                        value.startsWith('page:')
                                            ? `/store/design/page/${value.slice(5)}`
                                            : `/store/design/${value}`,
                                    );
                                }}
                                className="block min-h-9 max-w-44 truncate rounded-md border border-transparent bg-surface pr-7 pl-2 font-semibold text-ink hover:border-line-strong focus:outline-2 focus:outline-accent sm:max-w-64"
                            >
                                <option value="home">{d.homePage}</option>
                                <optgroup label={d.systemPages}>
                                    {SYSTEM_LAYOUTS.map(type => (
                                        <option key={type} value={type}>
                                            {pick(SYSTEM_PAGES[type].name, ui)}
                                        </option>
                                    ))}
                                </optgroup>
                                {(pages.data?.length ?? 0) > 0 && (
                                    <optgroup label={d.pagesGroup}>
                                        {pages.data!.map(page => {
                                            const translation =
                                                page.translations.find(item => item.languageCode === ui) ??
                                                page.translations[0];
                                            return (
                                                <option key={page.id} value={`page:${page.id}`}>
                                                    {translation?.title}
                                                </option>
                                            );
                                        })}
                                    </optgroup>
                                )}
                            </select>
                            <p className="sr-only">{pageTitle}</p>
                        </>
                    )}
                </div>
                <div
                    className={cn('hidden items-center gap-1.5 text-xs md:flex', status.tone)}
                    role="status"
                    aria-live="polite"
                >
                    <status.icon className={cn('size-4', status.spin && 'animate-spin')} aria-hidden />
                    <span className="max-w-56 truncate">{status.text}</span>
                    <span className="text-ink-faint" aria-hidden>
                        ·
                    </span>
                    <span
                        className={cn(
                            editor.hasChanges && layout.publishedVersion ? 'text-warn' : 'text-ink-muted',
                        )}
                    >
                        {liveText}
                    </span>
                </div>
                <div className="ml-auto flex items-center gap-1">
                    <div
                        className="hidden rounded-md bg-surface-muted p-0.5 lg:flex"
                        role="radiogroup"
                        aria-label={d.previewSize}
                        data-tour="editorDevices"
                    >
                        {(
                            [
                                { key: 'phone', icon: Smartphone, label: d.phone },
                                { key: 'tablet', icon: Tablet, label: d.tablet },
                                { key: 'desktop', icon: Monitor, label: d.desktop },
                            ] as const
                        ).map(item => (
                            <button
                                key={item.key}
                                type="button"
                                role="radio"
                                aria-checked={device === item.key}
                                aria-label={item.label}
                                title={item.label}
                                onClick={() => chooseDevice(item.key)}
                                className={cn(
                                    'flex size-8 items-center justify-center rounded',
                                    device === item.key
                                        ? 'bg-surface text-accent shadow-sm'
                                        : 'text-ink-muted hover:text-ink',
                                )}
                            >
                                <item.icon className="size-4" aria-hidden />
                            </button>
                        ))}
                    </div>
                    <div
                        className="flex rounded-md bg-surface-muted p-0.5"
                        role="radiogroup"
                        aria-label={d.textLanguage}
                        title={d.textLanguage}
                    >
                        {(['bn', 'en'] as const).map(code => (
                            <button
                                key={code}
                                type="button"
                                role="radio"
                                aria-checked={language === code}
                                onClick={() => setLanguage(code)}
                                className={cn(
                                    'h-8 rounded px-2 text-xs font-medium',
                                    language === code
                                        ? 'bg-surface text-accent shadow-sm'
                                        : 'text-ink-muted hover:text-ink',
                                )}
                            >
                                {code === 'bn' ? 'বাং' : 'EN'}
                            </button>
                        ))}
                    </div>
                    <div className="hidden items-center sm:flex">
                        <IconButton
                            aria-label={d.undo}
                            title={`${d.undo} (${d.keyboardHint})`}
                            disabled={!editor.canUndo}
                            onClick={editor.undo}
                        >
                            <Undo2 className="size-4" aria-hidden />
                        </IconButton>
                        <IconButton
                            aria-label={d.redo}
                            title={d.redo}
                            disabled={!editor.canRedo}
                            onClick={editor.redo}
                        >
                            <Redo2 className="size-4" aria-hidden />
                        </IconButton>
                    </div>
                    {landing && salesPage.data && (
                        <Button
                            variant={pageSettings ? 'primary' : 'secondary'}
                            size="sm"
                            aria-pressed={pageSettings}
                            onClick={() => {
                                select(null);
                                setPageSettings(!pageSettings);
                                setSheet('panel');
                            }}
                        >
                            <Settings2 className="size-4" aria-hidden />
                            <span className="hidden sm:inline">{d.pageSettings}</span>
                        </Button>
                    )}
                    <IconButton
                        aria-label={p.structure}
                        title={`${p.structure} (${p.structureShortcut})`}
                        aria-pressed={structure.open}
                        data-tour="editorStructure"
                        onClick={structure.toggle}
                        className={cn('hidden lg:flex', structure.open && 'bg-accent-soft text-accent')}
                    >
                        <ListTree className="size-4" aria-hidden />
                    </IconButton>
                    <RowMenu label={d.more} items={moreItems} />
                    <Button
                        variant="secondary"
                        size="sm"
                        className="hidden sm:inline-flex"
                        onClick={openChecklist}
                    >
                        {d.checklist.button}
                        {checks.length > 0 && (
                            <span
                                className={cn(
                                    'min-w-5 rounded-full px-1.5 text-center text-xs font-semibold tabular-nums',
                                    canPublish(checks) ? 'bg-surface-muted text-ink' : 'bg-danger text-white',
                                )}
                            >
                                {digits(checks.length)}
                            </span>
                        )}
                    </Button>
                    <Button
                        size="sm"
                        data-tour="editorPublish"
                        loading={publishing}
                        disabled={publishing || (!editor.hasChanges && layout.publishedVersion > 0)}
                        onClick={() => void publish()}
                        className="ml-1"
                    >
                        <Rocket className="size-4" aria-hidden />
                        {d.publish}
                    </Button>
                </div>
            </header>

            <div className="relative flex min-h-0 flex-1">
                {/* The one panel (redesign R2): Add with nothing selected, the selection's settings otherwise. */}
                {wide && !expanded && panelCollapsed && (
                    <div className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-2">
                        <IconButton
                            aria-label={p.showPanel}
                            title={p.showPanel}
                            onClick={() => setPanelCollapsed(false)}
                        >
                            <PanelLeftOpen className="size-4" aria-hidden />
                        </IconButton>
                        <IconButton
                            aria-label={p.openAdd}
                            title={p.openAdd}
                            onClick={() => {
                                select(null);
                                setPageSettings(false);
                                setPanelCollapsed(false);
                            }}
                        >
                            <Plus className="size-4" aria-hidden />
                        </IconButton>
                    </div>
                )}
                {wide && !expanded && !panelCollapsed && (
                    <aside
                        data-tour="editorPanel"
                        aria-label={panelMode === 'add' ? p.addTitle : p.sheet}
                        className="flex w-[320px] shrink-0 flex-col overflow-hidden border-r border-line bg-surface"
                    >
                        {panel}
                    </aside>
                )}

                {/* Live preview */}
                <main className="flex min-w-0 flex-1 flex-col p-2 lg:p-4 lg:pt-2">
                    {/* The canvas's own controls: the panel, its size, and the page alone. */}
                    <div className="mb-2 hidden items-center gap-1 text-xs lg:flex">
                        {!expanded && !panelCollapsed && (
                            <button
                                type="button"
                                onClick={() => setPanelCollapsed(true)}
                                className="flex h-7 items-center gap-1.5 rounded-md px-2 font-medium text-ink-muted hover:bg-surface hover:text-ink"
                            >
                                <PanelLeftClose className="size-3.5" aria-hidden />
                                {p.hidePanel}
                            </button>
                        )}
                        <div
                            className="ml-auto flex items-center rounded-md bg-surface text-ink-muted shadow-sm ring-1 ring-line"
                            role="group"
                            aria-label={d.tree.zoom}
                        >
                            <button
                                type="button"
                                className="h-7 w-7 rounded-l-md hover:bg-surface-muted hover:text-ink"
                                aria-label={`${d.tree.zoom} −`}
                                onClick={() =>
                                    setZoom(Math.max(30, Math.round(((zoom ?? fit) - 10) / 10) * 10))
                                }
                            >
                                −
                            </button>
                            <button
                                type="button"
                                className="h-7 min-w-16 px-1 font-medium tabular-nums hover:bg-surface-muted hover:text-ink"
                                title={d.tree.zoomFit}
                                onClick={() => setZoom(null)}
                            >
                                {zoom === null ? `${d.tree.zoomFit} · ` : ''}
                                {digits(zoom ?? fit)}%
                            </button>
                            <button
                                type="button"
                                className="h-7 w-7 rounded-r-md hover:bg-surface-muted hover:text-ink"
                                aria-label={`${d.tree.zoom} +`}
                                onClick={() =>
                                    setZoom(Math.min(150, Math.round(((zoom ?? fit) + 10) / 10) * 10))
                                }
                            >
                                +
                            </button>
                        </div>
                        <button
                            type="button"
                            aria-pressed={expanded}
                            onClick={() => setExpanded(!expanded)}
                            className="flex h-7 items-center gap-1.5 rounded-md bg-surface px-2.5 font-medium text-ink-muted shadow-sm ring-1 ring-line hover:text-ink"
                        >
                            {expanded ? (
                                <Minimize2 className="size-3.5" aria-hidden />
                            ) : (
                                <Maximize2 className="size-3.5" aria-hidden />
                            )}
                            {expanded ? d.tree.exitExpanded : d.tree.expandCanvas}
                        </button>
                    </div>
                    <div className="min-h-0 flex-1" data-tour="editorCanvas">
                        <PreviewFrame
                            ref={preview}
                            src={src}
                            device={device}
                            title={d.previewTitle}
                            onMessage={onPreviewMessage}
                            zoom={zoom}
                            onFit={setFit}
                        />
                    </div>
                    {/* Below the page, where the notices at the top never cover it. */}
                    {trying && (
                        <div
                            role="status"
                            className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-ink px-3 py-2 text-sm text-white"
                        >
                            <span className="min-w-0 flex-1">{d.lib.trying(trying.name)}</span>
                            <button
                                type="button"
                                className="min-h-8 rounded px-2.5 font-medium text-white/80 underline-offset-2 hover:text-white hover:underline"
                                onClick={() => {
                                    editor.change(trying.previous);
                                    setTrying(null);
                                    toast.info(d.lib.putBackDone);
                                }}
                            >
                                {d.lib.putBack}
                            </button>
                            <button
                                type="button"
                                className="min-h-8 rounded bg-white px-3 font-medium text-ink hover:bg-white/90"
                                onClick={() => {
                                    setTrying(null);
                                    toast.success(d.lib.kept);
                                }}
                            >
                                {d.lib.keep}
                            </button>
                        </div>
                    )}
                </main>
            </div>

            <AnimatePresence>
                {wide && structure.open && !expanded && (
                    <StructureWindow window={structure}>{structureList}</StructureWindow>
                )}
            </AnimatePresence>

            {/* Phones: the page fills the screen; the panel and Structure open as a sheet over it. */}
            {!wide && (
                <>
                    <nav className="flex shrink-0 border-t border-line bg-surface" aria-label={p.sheet}>
                        <button
                            type="button"
                            onClick={() => {
                                select(null);
                                setPageSettings(false);
                                setSheet('panel');
                            }}
                            className="flex min-h-12 flex-1 items-center justify-center gap-2 text-sm font-medium text-accent"
                        >
                            <Plus className="size-4" aria-hidden />
                            {p.openAdd}
                        </button>
                        <button
                            type="button"
                            aria-pressed={sheet === 'structure'}
                            onClick={() => setSheet(sheet === 'structure' ? null : 'structure')}
                            className="flex min-h-12 flex-1 items-center justify-center gap-2 text-sm font-medium text-ink-muted"
                        >
                            <ListTree className="size-4" aria-hidden />
                            {p.structure}
                        </button>
                    </nav>
                    <BottomSheet
                        open={sheet !== null}
                        onClose={() => setSheet(null)}
                        label={sheet === 'structure' ? p.structure : p.sheet}
                    >
                        {sheet === 'structure' ? structureList : panel}
                    </BottomSheet>
                </>
            )}

            <ContextMenu at={context} items={contextItems} label={d.menu.label} onClose={closeContext} />
            <SaveSectionDialog
                section={saving}
                onClose={() => setSaving(null)}
                // Saved as a linked section: the one it was saved from is linked too.
                onLinked={(section, id) =>
                    editor.change(updateSection(document, section.uid, item => ({ ...item, linked: id })))
                }
            />
            <SavePageDialog document={savingPage ? document : null} onClose={() => setSavingPage(false)} />
            <HistoryDialog
                open={historyOpen}
                onClose={() => setHistoryOpen(false)}
                layoutId={layout.id}
                publishedVersion={layout.publishedVersion}
                onRestore={async version => {
                    if (await editor.restore(version)) toast.success(d.restored(digits(version)));
                }}
            />
            <ShareDialog
                open={shareOpen}
                onClose={() => setShareOpen(false)}
                layoutId={layout.id}
                language={language}
            />
            <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
            <ChecklistDialog
                open={checklistOpen}
                onClose={() => setChecklistOpen(false)}
                items={checks}
                measuring={measuring}
                onShow={item => {
                    select(item.sectionId, item.nodeId ?? null);
                    setSheet('panel');
                }}
                nameOf={item => {
                    const section = document.sections.find(entry => entry.uid === item.sectionId);
                    if (!section) return '';
                    const found = item.nodeId ? findNode(section.children ?? [], item.nodeId) : null;
                    const name = sectionLabel(section, ui).name;
                    return found ? `${name} · ${nodeName(found.node, ui)}` : name;
                }}
            />
            <Tour
                open={tourOpen && wide && !expanded}
                steps={EDITOR_TOUR}
                copy={d.tour}
                onClose={closeTour}
            />
            <ConflictDialog
                conflict={editor.conflict}
                onClose={editor.dismissConflict}
                onReload={() => void reloadTheirs()}
                onKeepMine={() => void editor.keepMine()}
                onPublishAnyway={() => {
                    editor.dismissConflict();
                    void publish(true);
                }}
            />
        </div>
    );
}

function PanelHeader({
    title,
    type,
    onClose,
    closeLabel,
}: {
    title: string;
    type: string;
    onClose(): void;
    closeLabel: string;
}) {
    return (
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
            <span className="flex size-7 items-center justify-center rounded bg-accent text-white">
                <SectionIcon type={type} className="size-4" />
            </span>
            <h2 className="min-w-0 flex-1 truncate font-semibold">{title}</h2>
            <IconButton aria-label={closeLabel} title={closeLabel} onClick={onClose}>
                <X className="size-4" aria-hidden />
            </IconButton>
        </div>
    );
}

export default PageEditorPage;
