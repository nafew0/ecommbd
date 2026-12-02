# M11 · Page builder redesign (sessions R1–R8)

> Follows [M11 · Page builder v2](m11-page-builder.md) · [Roadmap overview](README.md)
> Written 2026-12-03 after a hands-on review of our editor and of Elementor 4 on a live WordPress site.
> **Exit criteria:** a shop owner who has never seen the editor adds a heading, a picture and a button to a blank page, moves the button into the next column with the mouse, and publishes, without help and without meeting the words "free section", "node", "grid" or "flex". Everything an advanced user can do today is still there, one click away.

Work through the sessions in order. Each session is sized to be built, tested and committed on its own. Before starting one, read it again, refine it here if anything changed, then build. Mark it done in the [status table](#status) when it ships.

---

## 1. Why this redesign

The page builder works, and what it stores is sound: the element tree (phase 56), per-device styles (57), canvas editing (58), the library (59), system pages (60), 47 elements (61), the checklist, saved styles and motion (62). **The engine stays.** What fails is the editor around it: it shows the merchant how a page is stored instead of letting them point at the page and change it.

### 1.1 What we saw in our editor (2026-12-03, local store, 1440 × 900 screen)

| # | Problem | Where it comes from |
|---|---|---|
| P1 | Three columns: a 300 px left panel (sections and layers), the page, and a 360 px right panel (settings). On a computer the page preview shrinks to **58%**: text is hard to read, handles are tiny. | `pages/page-editor.tsx` (`lg:w-[300px]` and `w-[360px]` asides) |
| P2 | The editor opens in **phone** view, even on a computer. | `page-editor.tsx`: `useState<Device>('phone')` |
| P3 | To build from scratch you must open "Add section", go to the **second** tab, scroll to the **last** card, "Free section" (নিজের মতো সেকশন). Most merchants will never find it. | `components/design/dialogs.tsx` (`AddSectionDialog`, tabs `ready / sections / saved / templates`) |
| P4 | The element list is **inside the right panel**, inside the section's Content tab, behind "Add a layout or element". Elementor shows it by default. | `section-form.tsx` → `node-tree.tsx` → `element-picker.tsx` |
| P5 | Four tabs to add something; "Ready sections" and "Sections" read the same. Wireframe thumbnails all look alike. | `dialogs.tsx`, `section-thumbnail.tsx` |
| P6 | Tabs change by level. A section has **Content / Style / Design**; an element has **Content / Design / Advanced**, nested inside the section's Content tab, under a header that still says "Free section". Style and Design both set background and spacing. | `section-form.tsx`, `node-settings.tsx`, `node-advanced.tsx` |
| P7 | Developer words: Grid, Row, Column, Container, "Flexible / Grid", columns chosen from a "Two equal" dropdown. | `element` definitions, `messages/*.ts` (`design.tree`) |
| P8 | The left panel is a fully open layer tree. The home page's first section alone is about 25 rows; the other 12 sections are pushed out of view; names are cut off. | `section-list.tsx` (`collapsed` starts empty), `navigator.tsx` |
| P9 | Moving an element only works from an ~8 px handle that appears after selecting. Grabbing the element itself selects its text instead. | `apps/storefront/src/scripts/preview.ts` (toolbar `drag` tool, `dragstart` on the frame) |
| P10 | No "+" between elements once a section has content, no right-click menu, no dragging a column edge to resize. | `preview.ts` |

### 1.2 Bugs found in the same review

| # | Bug | Cause |
|---|---|---|
| B1 | **A hidden page can't be designed.** The preview never loads until the page is visible to shoppers. | `apps/storefront/src/pages/[slug].astro` looks the page up through the public Shop API (enabled pages only) and answers 404 before it reads the preview token. |
| B2 | **Selecting an element can leave you editing the section.** With the section's Style or Design tab open, clicking a heading highlights it on the page but the panel keeps showing the section's settings. | `section-form.tsx`: `const inNode = tab === 'content' && …` |
| B3 | Grabbing an element by its body doesn't move it (see P9). | `preview.ts` |
| B4 | Dragging a new element from the panel onto the page did nothing in our test. Our test mouse can't drag into Elementor's page either, so this needs a **real-mouse check**; the merchant's own report says it fails. | `element-picker.tsx` (`draggable`, `onDragNew`) → `use-canvas.ts` (`dragNew`) → `preview.ts` (`dragover`, `drop`) |
| B5 | After saving a new page there is no way into the builder from that screen; there are two ways to give a page content (the text box and sections). | `pages/content-page-edit.tsx` (no link to `/store/design/page/:id`) |

### 1.3 What Elementor 4 does (checked on lrdreams.com.bd, 2026-12-03)

- **One left panel.** With nothing selected it shows **Widgets / Components / Globals** with a search box. Selecting something turns the *same* panel into "Edit Heading" with **General / Style / Interactions**; every style group (Layout, Spacing, Size, Position, Typography, Background, Border, Effects) starts **closed**.
- **The page gets the rest of the screen** at 100%.
- **Building from nothing:** an empty area shows **+** (structure), a **folder** (library) and AI. "+" asks "Flexbox or Grid?", then shows 12 column structures. Each empty column then shows its own **+**; pressing it brings back the widget list with that column as the target, and a plain **click** on a widget puts it there. Dragging works too.
- **Library** (folder button): **Blocks / Pages / Templates** (saved), real screenshots, category filter, favourites, search.
- **Structure** (layers): a top-bar button opens a small **floating window**, closed by default.
- **Right-click** an element: Edit, Duplicate, Copy, Paste, Paste style, Reset style, Notes, Structure, Delete.
- **Theme Builder:** Header, Footer, Single Post, Single Page, Archive, Search Results, Single Product, Products Archive, Loop Item, Error 404, each with display conditions.

---

## 2. Principles

1. **Simple by default, everything one click away.** A beginner sees the page, one panel and a few clear buttons. Advanced controls stay, behind "More" groups, the Advanced tab or the Structure window. Nothing is removed.
2. **The page is the editor.** Merchants work on the page: click to select, grab to move, "+" to add, right-click for actions. Panels support the page.
3. **One panel, two modes.** Add (nothing selected) and Edit (something selected), in the same place, always on the left on a computer.
4. **The same three tabs everywhere:** Content / Style / Advanced, for sections and elements alike.
5. **Plain words, in Bangla and English** (see [§ 4 Words](#4-words)).
6. **No rewrite of the stored data.** Layout documents keep their shape (`packages/sections`). Older pages open unchanged. Any new field is optional and read with a default.
7. **Speed budgets unchanged.** The editor may grow; shopper pages may not. The budget tests stay the gate.
8. **The project rules still hold:** design guide tokens and templates ([admin-design-guide.md](../design/admin-design-guide.md)), animation only through `src/lib/motion.tsx`, our own icons, every string in `messages/en.ts` and `bn.ts`.

---

## 3. Target design

### 3.1 Screen layout (computer, ≥ 1024 px)

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ←  Home page ▾   Draft saved · Live v5      [▭ ▯ ▢]  বাং/EN  ↶ ↷  ⧉  👁  ⋯  [Checklist] [Publish] │
├────────────────────┬─────────────────────────────────────────────────────────┤
│ PANEL (320 px)     │ PAGE (rest of the screen, 100% on a computer)           │
│                    │                                                         │
│ Add mode:          │   ┌─────────────────────────────────────────────┐       │
│ [Elements|Sections|│   │ Section (outline + name on hover)           │       │
│  Pages]            │   │  ┌ Column ──────┐ ┌ Column ──────┐          │       │
│ 🔍 Search          │   │  │ Heading      │ │      +       │          │       │
│ Layout tiles       │   │  │ Text         │ │              │          │       │
│ Element tiles      │   │  └──────────────┘ └──────────────┘          │       │
│                    │   └─────────────────────────────────────────────┘       │
│ Edit mode:         │              ( + )  ( 📁 )   ← between sections         │
│ ← Heading          │                                                         │
│ Section › Col › H  │                                      ┌ Structure ─ × ┐  │
│ [Content|Style|Adv]│                                      │ ▸ Hero         │  │
│ groups, closed     │                                      │ ▾ Free… → Box  │  │
│                    │                                      └────────────────┘  │
└────────────────────┴─────────────────────────────────────────────────────────┘
```

- Top bar adds a **Structure** button (⧉) and keeps device switch, language, undo/redo, More, Checklist, Publish.
- **No right panel.** Settings live in the left panel.
- **Phone (< 1024 px):** the page fills the screen. The panel opens as a bottom sheet (Add with "+", Edit by tapping an element). Structure opens full screen.

### 3.2 The panel: Add mode (nothing selected)

Three tabs, as the merchant asked:

| Tab | Shows | Sources today |
|---|---|---|
| **Elements** (এলিমেন্ট) | Search; **Layouts** (column structures); then the 47 elements by group: Basic, Promotion, Products, Media, Trust, Store; then **Ready blocks** (sections that live inside a section) | `STRUCTURE_PRESETS`, `ELEMENTS`, `liveBlock` (`packages/sections`) |
| **Sections** (সেকশন) | Ready sections with real pictures, filtered by store type and category, search, favourites; **My library** sections (copies and linked) at the top when the store has any | `READY_SECTIONS`, `readySectionsFor`, `bdSavedSections` (kind `section`, `global`) |
| **Pages** (পেজ) | Whole-page designs: store designs (home), page designs (About, Contact…), sales templates on sales pages; **My library** pages | `STORE_DESIGNS`, `PAGE_DESIGNS`, `LANDING_TEMPLATES`, `bdSavedSections` (kind `page`) |

Behaviour:
- **Click** a tile → it goes to the **current target**: after the selected element, inside the selected container, into the column whose "+" was pressed, or at the end of the page. The target is named under the search box ("Adds to: Column 2 of Hero").
- **Drag** a tile onto the page → a line shows where it lands.
- An element added **outside any section** gets a **blank section made around it**. The merchant never chooses "Free section".
- A ready section is added as it is today; a whole page goes through the existing "Try it / Keep it / Put my page back" bar.
- The old Add section dialog is retired.

### 3.3 The panel: Edit mode (something selected)

- Header: **← back to Add**, the item's icon and name, the actions (hide, duplicate, delete), a breadcrumb (`Hero › Column › Heading`, each part clickable).
- Tabs, the same for sections and elements:
  - **Content** (কনটেন্ট): what it says and shows; for a ready-made section, its form.
  - **Style** (স্টাইল): the look. Section: the former Style presets **and** Design values in one tab (presets first, exact values under "More styling"). Element: the style groups, closed except the first; the 4–6 most used controls first, the rest under "More styling". Device switch and saved style at the top.
  - **Advanced** (অ্যাডভান্সড): Move to, show on devices, motion, ID, CSS class, saved-style management.
- **Search settings** stays, above the tabs.
- Selecting anything always shows **that** item's panel (fixes B2 for good).

### 3.4 The page (canvas)

| Action | Behaviour |
|---|---|
| Hover | Thin outline and a small name tag. No toolbar until selected. |
| Click | Selects; the panel switches to Edit. Double-click on text edits in place (already built). |
| **Drag by body** | Press on any element or box and move more than 5 px: it lifts and moves; a line shows where it lands; dropping into another column works. A short press without movement is a click. |
| **+ inside** | Every empty column shows a large "+". Pressing it opens Add → Elements with that column as the target. |
| **+ between** | Between sections and at the end of the page: **+** (blank section with a structure picker) and **📁** (Sections / Pages library). |
| **Right-click** | Edit · Duplicate · Copy · Paste · Copy style · Paste style · Reset style · Move up / down · Select parent · Save to my library · Delete. |
| **Column edge** | Dragging the line between two columns resizes them, snapping to 25 / 33 / 50 / 66 / 75%. Writes the container's column template. |
| Keyboard | Existing shortcuts stay; add Ctrl/⌘+I for Structure. |

### 3.5 Structure window

- Opened from the top bar (⧉) or Ctrl/⌘+I; **closed by default**; remembers whether it was open and where (browser storage, per user).
- Floats over the right side of the page, about 280 × 420 px, movable by its title bar, resizable at the corner, closed with ×.
- Contents: today's Navigator (sections, then their boxes and elements): select, rename by double-click, drag to reorder or nest, hide, duplicate, delete, search.
- Sections start **collapsed**; the selected item's branch opens on its own.

### 3.6 Theme Builder

- "Online store → Shop pages" becomes **Theme Builder** (থিম বিল্ডার): one card per site part with a small picture, its state ("Store default" or "Designed · Live v3") and "Edit".
- Parts today: Header, Footer, Product page, Category & search, Cart, Checkout, Thank-you.
- Added in R7: **Error 404** (`notfound`). Planned after: **Product card** (Elementor's "loop item"), **display conditions** (a different product page per category).

---

## 4. Words

| Today (en / bn) | New (en / bn) | Where |
|---|---|---|
| Free section / নিজের মতো সেকশন | Not shown. Internally still `custom`. In Structure: **Section / সেকশন** | everywhere |
| Ready sections / তৈরি সেকশন + Sections / সেকশন | **Sections / সেকশন** (one tab) | Add panel |
| Templates / টেমপ্লেট | **Pages / পেজ** | Add panel |
| Add a layout or element | **Elements / এলিমেন্ট** tab | Add panel |
| Grid / Row / Column / Container | **Columns / কলাম** (a grid), **Box / বক্স** (a flexible container), **Column / কলাম** (its parts) | element names, Structure |
| Flexible / Grid | Advanced → "Layout type"; default chosen by the structure picked | Style tab |
| Style + Design (section) | **Style / স্টাইল** | Edit panel |
| Design (element) | **Style / স্টাইল** | Edit panel |
| Layers / Navigator | **Structure / কাঠামো** | top bar, window |
| Shop pages / শপের পেজ | **Theme Builder / থিম বিল্ডার** | Online store |

Exact strings are decided in each session and go into `messages/en.ts` and `bn.ts`; [glossary.md](../glossary.md) gets the new terms.

---

## 5. Sessions

| Session | Title | Size | Depends on |
|---|---|---|---|
| [R1](#r1--quick-fixes-and-better-defaults) | Quick fixes and better defaults | S | — |
| [R2](#r2--one-panel-editor-shell) | One-panel editor shell | L | R1 |
| [R3](#r3--add-panel-elements--sections--pages) | Add panel: Elements / Sections / Pages | L | R2 |
| [R4](#r4--edit-panel-content--style--advanced) | Edit panel: Content / Style / Advanced | M | R2 |
| [R5](#r5--working-on-the-page) | Working on the page | L | R2, R3 |
| [R6](#r6--real-pictures-in-the-library) | Real pictures in the library | M | R3 |
| [R7](#r7--theme-builder) | Theme Builder | M | R2 |
| [R8](#r8--tour-help-tests-and-rollout) | Tour, help, tests and rollout | M | R1–R7 |

R4 and R7 can run beside R3 or R5 if two people work on the builder, as long as they touch different files (noted in each session).

---

### R1 · Quick fixes and better defaults

**Goal.** Remove the bugs and the worst first impressions before the big changes. Small, safe, shippable on its own.

**Build**

1. **B1: design a hidden page.**
   - Core: `bdLayoutPreview` (Shop API, `bd-sections`) also returns, for a `page` layout, the page's translations (`title`, `slug`) even when the page is hidden. Only with a valid preview token. `@Allow(Permission.Public)` stays, since the token is the check.
   - Storefront `pages/[slug].astro`: when the URL has `?preview=`, read the preview first; if it is valid and for a page, use its page id and title instead of the public lookup. Without a token, hidden pages still answer 404.
   - The page is never cached or indexed (already true for previews).
2. **B2: selection always shows the selected item.** In `section-form.tsx`, selecting a node switches the section form to its Content tab (or drop the `tab === 'content'` condition from `inNode`).
3. **B5: a way into the builder from the page form.** `content-page-edit.tsx`: a primary **"Design this page"** button (top right and after the first save) → `/store/design/page/:id`. Under the text box: "For pictures, columns and buttons, use Design this page."
4. **Default device:** desktop when the window is at least 1280 px wide, tablet from 1024, phone below. Remember the last choice per user (browser storage).
5. **Layers start closed:** `section-list.tsx` starts with every section collapsed; the selected section opens on its own.
6. **No empty settings panel:** the right panel only shows when something is selected; otherwise the page takes its space. (Interim: R2 removes the panel.)
7. **Bigger toolbar handle:** the canvas toolbar keeps a constant on-screen size whatever the preview zoom (scale it by `1 / zoom` in `preview.ts`), so the drag handle is at least 24 px.
8. **B4 real-mouse check:** test dragging from the element list onto the page by hand, locally (admin :3000, page :4321) and on store1 (same address). Write the result in this file. If it fails, note how; R5 rebuilds it.

**Files:** `apps/core/src/plugins/bd-sections/{sections.api.ts,layout.service.ts}`, `apps/storefront/src/pages/[slug].astro`, `apps/storefront/src/scripts/preview.ts`, `apps/admin/src/pages/{page-editor.tsx,content-page-edit.tsx}`, `apps/admin/src/components/design/{section-form.tsx,section-list.tsx}`, `messages/{en,bn}.ts`.

**Edge cases**
- A preview token for a page that was deleted → the normal 404.
- A page hidden while being edited keeps previewing.
- The saved device choice is "phone" but the screen is wide → use the saved choice (the merchant chose it).

**Tests**
- Core e2e: a preview of a hidden page returns its title; without a token the Shop API still hides it.
- Browser: create a hidden page, open the builder, the preview shows "Add an image"; select a heading while the section's Design tab is open → the heading's settings show; the page form has "Design this page".

**Done when:** B1, B2 and B5 are fixed and tested; the editor opens in computer view on a computer with layers closed; B4's real-mouse result is written here.

**B4 result (2026-12-03).** Our automated mice (Claude in Chrome, Playwright) cannot carry the browser's own drag from the admin into the page's frame, in our editor or in Elementor's, and the merchant reports it fails by hand. The built-in drag also depends on the frame's address: locally the admin and the page are two origins. R5 therefore uses pointer events (option B): the drag is followed by the admin over the frame, and the frame only answers "where would this land". That works the same with a mouse, a trackpad, touch, both addresses, and in tests.

---

### R2 · One-panel editor shell

**Goal.** The page gets the screen. One left panel switches between Add and Edit. Structure becomes a floating window.

**Build**

1. **Layout.** `page-editor.tsx`: remove the right `aside`. Left panel 320 px, collapsible to an icon rail (‹ button, as Elementor). The page area takes the rest; computer view fits at ≥ 85% on a 1440 px screen.
2. **Panel modes.** New `components/design/editor-panel.tsx` holds:
   - `mode: 'add' | 'edit'`, derived from the selection (`selected`, `selectedNode`).
   - **Add mode**, until R3: today's section list and an "Add section" button (the old dialog).
   - **Edit mode**: today's `SectionForm` / `NodeSettings`, with a header (← Add, name, actions) and breadcrumb.
   - Esc or ← returns to Add (clears the selection).
3. **Structure window.** New `components/design/structure-window.tsx`: floating, draggable, resizable, closable; contains `Navigator` and the section rows from `section-list.tsx` (moved, not rewritten). Top-bar button (our own icon) and Ctrl/⌘+I. Open state and position kept in browser storage.
4. **Section list moves.** The section list (drag to reorder, hide, duplicate, remove, ⋯ menu) lives in the Structure window. Add mode shows a short "Page" summary instead (section names, click to select) until R3 replaces it.
5. **Phone layout.** Below 1024 px: page full screen; the panel is a bottom sheet with a handle (peek, half, full), opened by "+", by tapping an element, or by the Structure button. Replaces today's Sections / Preview tabs.
6. **Motion.** Panel mode change: short slide (150–200 ms) through `src/lib/motion.tsx`; Structure window: fade and rise. Off for reduced motion.
7. **Tour.** Update the steps' targets (`layout/tour.tsx`, `EDITOR_TOUR_KEY` bumped so everyone sees the new tour once).

**Files:** `pages/page-editor.tsx` (split into smaller parts as needed), new `components/design/{editor-panel.tsx,structure-window.tsx}`, `components/design/section-list.tsx`, `navigator.tsx`, `layout/tour.tsx`, `messages/{en,bn}.ts`.
Does not touch `packages/sections` or the storefront, so R7 can run beside it.

**Edge cases**
- A sales page keeps its page settings (product, packs, colours): the ⋯ menu's "Page settings" opens them in the panel.
- Expanded canvas (`P`) hides the panel and the Structure window; Esc brings them back.
- Very narrow computer windows (1024–1150 px): the panel collapses to its rail by default.

**Tests**
- Browser (`tests/browser/builder.spec.ts`): selecting switches the panel to Edit and back; Structure opens, moves, closes, remembers; the computer preview fits at ≥ 85% at 1440 px; phone sheet opens and closes.
- Update every builder test that clicks the old right panel or the left list.

**Done when:** no right panel; Edit and Add share the left panel; Structure is a floating window closed by default; all builder browser tests pass.

---

### R3 · Add panel: Elements / Sections / Pages

**Goal.** Adding anything is one panel with three tabs. Merchants never look for "Free section".

**Build**

1. **Add panel** (`components/design/add-panel.tsx`), Add mode of the editor panel:
   - Tabs **Elements / Sections / Pages**, search across all three (results grouped by tab).
   - **Target line** under the search: "Adds to: end of the page" / "after Heading" / "inside Column 2". Changed by selecting an element or pressing a "+" on the page; "×" resets it to the end of the page.
2. **Elements tab.** Reuse `element-picker.tsx` (tiles, groups, search, stagger animation), now full height in the panel:
   - **Layouts** first: the column structures as pictures (`STRUCTURE_PRESETS`), named in plain words ("2 columns", "Wide + narrow", "Side by side", "One below another").
   - Then the element groups, then **Ready blocks**.
   - Click → add at the target; drag → drop on the page (R5 improves the drag).
3. **Blank section made for you.** New `document-ops.ts` function `addToPage(document, target, node)`:
   - target inside a section → `insertNode` as today;
   - target at page level (between sections or the end) → a new `custom` section holding the node (a layout node becomes the section's top container; a single element goes in as is).
   - Respects the limits (40 sections, 400 nodes, depth 3) with the existing messages.
4. **Sections tab.** The former "Ready sections", "Sections" and "My library → sections" together:
   - Filters: store type, category (Basic, Promotion, Products, Media, Trust, Contact), **Favourites**.
   - Order: My library (if any) → ready sections → the plain section types (Hero, Product grid…) under "Start from an empty section of a kind".
   - Click adds at the target; linked library sections add as linked (unchanged behaviour).
5. **Pages tab.** Store designs (home page), page designs, sales templates (sales pages only), My library pages. Click → the existing **Try it** bar (Keep it / Put my page back).
6. **Retire** `AddSectionDialog` (`dialogs.tsx`) and the "Add a layout or element" disclosure in `node-tree.tsx`; keep their parts as components used by the Add panel.
7. **Empty page.** The empty page shows, on the page itself: "Start with a layout" (structure picker), "Pick a section", "Use a page design". Replaces `EmptyLayout`.

**Files:** new `components/design/add-panel.tsx`; `element-picker.tsx`, `my-library.tsx`, `dialogs.tsx`, `node-tree.tsx`, `document-ops.ts` (+ spec), `pages/page-editor.tsx`, `messages/{en,bn}.ts`.

**Edge cases**
- System pages (header, footer, product…): the Pages tab is hidden; the locked page-content block can't be added twice (existing `exclude`).
- Sales pages: the Pages tab shows sales templates; the order-form block stays once per page.
- Adding at the target when the target was deleted meanwhile → falls back to the end of the page.
- Search with no results in one tab shows matches in the others ("3 in Sections").

**Tests**
- Unit (`document-ops.spec.ts`): `addToPage` at page level makes a section; inside a column inserts; limits refuse with the right code.
- Browser: on a blank page, click Elements → Heading → a section with the heading appears; "2 columns" layout → then click "+" in the right column → Button goes there; Sections tab favourites; Pages → Try it → Put my page back.

**Done when:** a new user adds a heading to an empty page in two clicks (Elements, Heading); "Free section" appears nowhere in the interface; the old Add section dialog is gone.

---

### R4 · Edit panel: Content / Style / Advanced

**Goal.** One set of tabs everywhere, essentials first.

**Build**

1. **Same tabs** for sections and elements: Content / Style / Advanced, in the Edit panel header (not nested).
2. **Section Style** = former Style + Design tabs:
   - Presets first (background, text colour, space S/M/L, width, alignment, show on).
   - Exact values under "More styling" (colours, spacing per side and per phone, width, corners, border, heading and text sizes, shade).
   - Section Advanced: ID, motion, hide on devices, CSS class.
3. **Element Style**: style groups from `styleGroupsFor(type)`; the first group open, others closed; inside each group the most used controls first, the rest under "More". The "essentials" list per element type lives in `packages/sections/src/node-style.ts` (`ESSENTIAL_STYLE_PROPS`), unit-tested.
4. **Element Advanced**: today's `node-advanced.tsx` (Move to, show on devices, motion, ID, CSS class) plus saved-style management moved from the Style top.
5. **Breadcrumb** in the header, each part selects that level.
6. **Device switch** stays at the top of Style; a dot shows settings changed on that device (existing).
7. **Ready-made sections** (hero, product grid…): Content is their form; "Open up to edit freely" becomes "Edit as elements" in Advanced, with the existing explanation.

**Files:** `section-form.tsx`, `node-settings.tsx`, `node-advanced.tsx`, `field-controls.tsx`, `saved-style-control.tsx`, `packages/sections/src/node-style.ts` (+ spec), `messages/{en,bn}.ts`.
Does not touch `preview.ts` or the Add panel, so it can run beside R3 or R5.

**Edge cases**
- A setting searched for in "Search settings" opens its group and "More" automatically (existing search behaviour, now across closed groups).
- Old pages with Design values: shown in Style → More styling; nothing changes in the data.

**Tests**
- Unit: essential props exist for every element type that has style groups.
- Browser: the phase 57 style test rewritten for the new tabs; section background set in Style (preset) and overridden in More styling.

**Done when:** no screen shows "Design" as a tab name; sections and elements share Content / Style / Advanced; style groups start closed except the first.

---

### R5 · Working on the page

**Goal.** Elementor-like direct manipulation: grab to move, "+" to add, right-click for actions, drag column edges.

**Decide at start**
- **How dragging works.** Today it uses the browser's built-in drag and drop, both inside the page and from the panel into the page. On store1 the admin and the page share one address; locally they use two ports.
  - Option A: keep built-in drag and drop and fix what R1's real-mouse check found.
  - Option B (recommended if A fails anywhere): pointer events. The page reports element boxes to the editor; the editor draws the ghost and the landing line in an overlay above the frame; works the same on touch screens and both addresses.
  Write the choice here before building.
- **Chosen (2026-12-03): option B, pointer events.** R1 found the built-in drag can't be trusted across the frame. Inside the page, a node is grabbed by its body (5 px threshold, fingers use the toolbar handle); from the panel, the admin follows the pointer under a sheet over the window and tells the frame where it is (`drag-over`, `drop-at`); the frame draws the line and reports the landing. The "+" between sections opens the Add panel on its layouts (the structure picker lives there, not on the page).

**Build**

1. **Drag by body** (`preview.ts`): pointer down on an element or box, move more than 5 px → drag starts (no text selection; `user-select: none` while dragging); a short press is a click; text editing (double-click) unaffected. Landing line as today (`landing()`), including into other columns and empty columns.
2. **From panel to page**: tiles in the Add panel drag onto the page with the same landing line.
3. **"+" in empty columns**: a large "+" in every empty box/column (replaces "Add inside"); sets the Add target and opens Add → Elements.
4. **Between sections**: "+" and "📁" buttons on hover between sections and always at the end of the page (replaces today's "Add section" label). "+" → structure picker on the page (as Elementor: choose Columns or Box, then a structure); "📁" → Add → Sections.
5. **Right-click menu** (page and Structure window): Edit, Duplicate, Copy, Paste, Copy style, Paste style, Reset style, Move up, Move down, Select parent, Save to my library, Delete. Shortcuts shown beside items. Our own menu in the admin, placed at the pointer (the page sends the position).
6. **Column resize**: in a Columns container, a handle on each column edge; dragging shows the widths; snaps to 25 / 33 / 50 / 66 / 75%; writes `columns` (`COLUMN_TEMPLATES`, extended if a new ratio is needed, read with fallback) for the current device.
7. **Hover**: outline and name only; toolbar only on the selected element, constant size (R1).

**Files:** `apps/storefront/src/scripts/preview.ts` (split into `preview/*.ts` modules if it passes ~800 lines), `apps/storefront/src/styles/sections.css` (canvas chrome), `components/design/{use-canvas.ts,preview-frame.tsx}`, new `components/design/context-menu.tsx`, `document-ops.ts`, `packages/sections/src/elements.ts` (column templates, if extended), `messages/{en,bn}.ts`.
The editor-only script must not reach shoppers: it loads only in the editor's frame (`PreviewTools`), and the budget tests stay green.

**Edge cases**
- Dropping a container into itself or deeper than 3 levels → refused with the existing message, line turns red.
- Dragging a locked page-content block: allowed between sections only.
- Touch screens (tablet): long-press to lift (option B), tap to select.
- Right-click on a live block inside a section: Edit opens the block's form.

**Tests**
- Browser: move a heading into the other column by dragging its body (Playwright pointer moves; for option A keep the dispatched-event fallback); "+" in an empty column → Text lands there; right-click → Duplicate, Paste style; resize columns to 66/33 and check the generated CSS.
- **Manual real-mouse checklist** (written in this file at the end of the session): local and store1, Chrome and Safari, mouse and trackpad.

**Done when:** a merchant moves any element by grabbing it, adds into any column with its "+", resizes columns by dragging, and uses the right-click menu, with a real mouse, locally and on store1.

---

### R6 · Real pictures in the library

**Goal.** Choose sections and pages by how they look.

**Decide at start** (chosen 2026-12-03: pre-rendered pictures, made on the seeded test store with product and category names replaced by neutral words, about 5 KB each, 132 items, 630 KB)
- Pre-rendered pictures (recommended): a script renders every ready section, store design, page design and sales template on the demo store and saves a small WebP per item in `apps/admin/public/library/` (≈ 20 KB each, loaded lazily). Re-run when the library changes.
- Alternative: live previews in a hidden frame (always current, but slower and heavier).

**Build**
1. Script `scripts/library-thumbnails.mjs` (Playwright against a local store): for each library item, render it alone on a preview page at 1280 px, capture, resize to 480 px wide WebP; write `library/<id>.webp` and a manifest.
2. `section-thumbnail.tsx`: use the picture when the manifest has it, the wireframe otherwise.
3. Hover (computer) or long-press (phone) on a card → a larger preview with "Add" / "Try it".
4. My library items: a picture taken when saved (from the editor's frame) or the wireframe.

**Files:** new `scripts/library-thumbnails.mjs`, `apps/admin/public/library/*`, `section-thumbnail.tsx`, `add-panel.tsx`, `my-library.tsx`.

**Tests:** a unit check that every ready section, design and template has a picture in the manifest (or is listed as pending); browser: hovering a card shows the larger preview.

**Done when:** every card in Sections and Pages shows a real picture.

---

### R7 · Theme Builder

**Goal.** One clear place for the parts of the site that aren't single pages, named as Elementor names them.

**Build**
1. Rename "Shop pages" (Online store overview) to **Theme Builder**, with its own screen `/store/theme-builder`: a card per part with picture (from R6's script or a live mini frame), state (Store default / Designed · Live vN / Draft changes), Edit, and "Back to store default" (asks first).
2. Parts: Header, Footer, Product page, Category & search, Cart, Checkout, Thank-you, and **Error 404** (new).
3. **Error 404 layout**: new layout type `notfound` in `SYSTEM_LAYOUTS` (`packages/sections/src/define.ts`), its locked block shows the store's "not found" message and search; storefront `pages/404.astro` and the `Missing` component draw sections around it; core accepts the type, as phase 60 did for the others. No migration (layouts are rows keyed by type).
4. Editor page switcher groups: Pages · Theme Builder parts.
5. Menu: "Theme Builder" under Online store; "Theme" (colours, fonts) stays as site settings.

**Files:** `packages/sections/src/{define.ts,system-pages.ts}` (+ spec), `apps/core/src/plugins/bd-sections/*`, `apps/storefront/src/pages/404.astro`, `components/Missing.astro`, `apps/admin/src/pages/{online-store.tsx,theme-builder.tsx}`, `layout/menu.ts` (+ spec), `main.tsx`, `messages/{en,bn}.ts`.

**Edge cases:** a 404 inside a preview of another page shows that page's preview notice; the 404 layout must not load product data it doesn't show.

**Tests:** core e2e for the new type; browser: Theme Builder lists eight parts with states; a section above the 404 message shows on a missing address.

**Done when:** Theme Builder exists with eight parts, Error 404 is designable, and the old "Shop pages" name is gone.

**Later (not in R7):** Product card designer ("loop item": one card layout used in every product list, within the speed budget); display conditions (a product page per category, a header per page).

---

### R8 · Tour, help, tests and rollout

**Goal.** Ship the redesign as one coherent change.

**Build**
1. **Tour** rewritten for the new layout (5 steps: Add panel, the page, Edit panel, Structure, Publish), shown once to everyone (`EDITOR_TOUR_KEY` bumped).
2. **Shortcut sheet** updated (Ctrl/⌘+I, right-click).
3. **Help** in Bangla: `docs/help/bn/page-editor.md` rewritten around the new words; short "how to" for: build a section from scratch, move an element, resize columns, use a ready section, design the header.
4. **Tests:** builder, sections, system-pages and sales-pages browser suites updated; visual baselines refreshed; the budget tests unchanged and green.
5. **Docs:** decisions (`docs/decisions.md`) for each "decide at start", changelog entry, roadmap status, glossary terms.
6. **Usability check:** two people who have never used the editor do the exit-criteria task (see top) while someone watches; note where they hesitate; fix the top three.
7. Deploy to store1 and store2 together (the deploy updates both).

**Done when:** the exit criteria at the top are met by both test users, all test suites pass, and the help is in Bangla.

---

## 6. What stays the same

- Stored layouts, migrations, element definitions and their versions (`packages/sections`).
- Autosave, undo/redo, version history, share-preview links, conflict handling.
- The checklist, saved styles, linked sections, My library, motion settings.
- Sales-page settings and the order form.
- Shopper pages: HTML and CSS only, budgets unchanged; the editor script loads only in the editor's frame.

## 7. Risks

| Risk | What we do |
|---|---|
| Dragging still unreliable with real mice | R1 checks it by hand first; R5 decides between built-in drag and pointer events with that result. |
| The redesign breaks many browser tests at once | Each session updates the tests it breaks before it is committed; R2 is the largest, budget a day for tests. |
| Merchants used to the current editor get lost | The new tour runs once for everyone; help rewritten; the words table keeps old names searchable in "Search settings". |
| Pre-rendered pictures go stale | The thumbnail script runs in the library's own test: a missing picture fails the check. |
| Editor gets slow with the page at 100% on big pages | Measure on the home page (13 sections) after R2 and R5; the frame already redraws only what changed. |

## 8. Test plan for every session

1. `npm run lint && npm run typecheck && npm test`
2. `npm run test:e2e` when the core changes.
3. Builder browser tests on spare ports (`tests/browser/builder.spec.ts`, `system-pages.spec.ts`, `sections.spec.ts`, `sales-pages.spec.ts`).
4. A real-mouse pass of what the session changed, locally and (from R5) on store1.
5. Screenshots at 1440 × 900 and 390 × 844 attached to the session's notes below.

## Final check of R1–R7 (2026-12-03)

- Lint, type checks and every unit suite pass (1,463 tests); the core's sections e2e passes (19), including the hidden-page preview and the Error 404 layout.
- Browser suites on a seeded test store (spare ports): builder, sections, system pages, sales pages, content, admin, media library and storefront pass (90 + 48 + 7, the rest skipped by design per device); the visual baselines pass (16). Updated for the new screens: Structure opened from the top bar, the Add panel's tabs, Style instead of Design, a real pointer drag from the panel, the Theme Builder.
- Found and fixed while testing: the try-a-design bar sat under the notices (moved below the page); Structure now keeps open the section being added into; choosing in Structure on a phone opens that item's settings.
- By hand in Chrome (local admin): a two-column layout, a heading and a button added to an empty page, the button dragged by its body into the other column, a Text tile dragged from the panel into a column, right-click Duplicate, the column divider dragged to 75/25, real pictures and the hover preview in the Sections tab.
- Not checked yet: Safari, a trackpad, store1 (not deployed), the speed suite (it builds its own core); R8 (tour text review, help, usability check, rollout) is still to do.

## Status

| Session | Status | Notes |
|---|---|---|
| R1 | Done 2026-12-03 | Hidden pages preview (B1), selection (B2), "Design this page" (B5), computer view by default, sections folded, no empty right panel, toolbar keeps its size |
| R2 | Done 2026-12-03 | One left panel (Add / Edit header with breadcrumb and actions), no right panel, Structure window (Ctrl/⌘+I, remembered), phone bottom sheet, panel rail, new tour |
| R3 | Done 2026-12-03 | Add panel (Elements / Sections / Pages, one search with counts, "Adds to" line that follows the selection), `addToPage` makes a section around an element, old dialog and "Add a layout or element" retired, "Free section" now "Section". The on-page empty-state buttons moved to R5 with the other canvas buttons |
| R4 | Done 2026-12-03 | Content / Style / Advanced for sections and elements; section Style = presets + "More styling" (former Design); section Advanced = ID, motion, devices, "Edit as elements"; element style groups show `ESSENTIAL_STYLE_PROPS` first. The saved-style picker stays at the top of Style (picking one is styling); its delete and update stay with it |
| R5 | Done 2026-12-03 | Pointer-event drag (grab by body; panel to page), "+" and folder between sections and at the end, empty-page starting buttons, large "+" in empty columns, right-click menu (page and Structure), column resize with snapping (25/33/50/66/75, new templates `3-1` and `1-3`). Checked with a real mouse in Chrome locally; Safari and store1 in the final pass |
| R6 | Done 2026-12-03 | `scripts/library-thumbnails.mjs` (hidden page + share preview, so it also exercises B1), pictures in `apps/admin/public/library`, manifest `library-pictures.json` with a unit test; real pictures on ready sections, designs and sales templates; larger picture on hover (computer). My library items keep their wireframe (the editor can't photograph its cross-origin frame); no long-press preview on phones yet |
| R7 | Done 2026-12-03 | `/store/theme-builder` with eight parts (state, Edit, Back to store default); new `notfound` layout drawn around the "not found" message on every 404 (404.astro, pages, categories, brands, products); menu link replaces "Product page"; the editor's page switcher group and back link say Theme Builder. Cards use an icon, not a picture, for now |
| R8 | Not started | |
