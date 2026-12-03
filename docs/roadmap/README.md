# Ecomm BD product roadmap

> Plan v1 · 2026-10-20 · 50 phases in 9 milestones · extended 2026-11-14 to 66 phases in 12 milestones (after the [Boneek competitor check](../research/competitor-boneek.md)) · renumbered 2026-11-25: the phases not yet built are numbered in the order to build them, 69 phases in 13 milestones ([see why](#renumbering-2026-11-25))
> Companion to [mvp-spec.md](../mvp-spec.md), [architecture.md](../architecture.md) and the [setup guide](../../README.md)

This is the build plan for a **product**, not a one-off project. Hundreds of merchants will run their businesses on it, and their customers will trust it with their money and personal details. So every phase ships production-quality work:

- tests for its edge cases
- a security review
- Bangla and English text
- documentation

Every phase is also a **milestone**: it ends with something you can see working.

To build a phase, ask: **"Complete phase NN."**

## Contents

- [How each phase is written](#how-each-phase-is-written)
- [Phase execution protocol](#phase-execution-protocol)
- [Milestones](#milestones)
- [Phase map and status](#phase-map-and-status)
- [Renumbering (2026-11-25)](#renumbering-2026-11-25)
- [Critical path to the pilot](#critical-path-to-the-pilot)
- [Who builds what](#who-builds-what)
- [Which AI model builds what](#which-ai-model-builds-what)
- [Product standards (apply to every phase)](#product-standards-apply-to-every-phase)
- [Spec coverage](#spec-coverage)
- [Candidate features (not in the spec yet)](#candidate-features-not-in-the-spec-yet)
- [Lead-time items: start these now](#lead-time-items-start-these-now)
- [Top risks](#top-risks)
- [Decisions to make along the way](#decisions-to-make-along-the-way)

Milestone files, in the order they are built:

1. [M1 · Foundations](m1-foundations.md) (phases 01–02), built
2. [M2 · Bangladesh commerce core](m2-commerce-core.md) (03–11), built
3. [M3 · Storefront](m3-storefront.md) (12–17), built
4. [M4 · Payments, couriers and Meta](m4-integrations.md) (18–20), built
5. [M5 · WooCommerce migration](m5-migration.md) (21–22), built
6. [M10 · Back office](m10-back-office.md) (51–55), built
7. [M11 · Page builder v2](m11-page-builder.md) (56–62), built
   - [Page builder redesign](m11-builder-redesign.md) (sessions R1–R8, planned 2026-12-03): one panel, Elements / Sections / Pages, Structure window, Theme Builder
8. [M12 · Admin redesign](m12-admin-redesign.md) (63), built
9. [M6 · Merchant-ready admin](m6-merchant-ready.md) (23–31), **next**
10. [M7 · Storefront and shopper extras](m7-shopper-extras.md) (32–35)
11. [M8 · Platform and pilot](m8-platform-pilot.md) (36–44)
12. [M9 · Public launch](m9-launch.md) (45–50)
13. [M13 · Growth](m13-growth.md) (64–69)

## How each phase is written

Every phase uses the same layout:

| Part | What it holds |
|---|---|
| Header table | Milestone, the spec features it delivers (with P0/P1/P2), the phases it depends on, and a relative size |
| **Goal** | One or two sentences: what's true when it's done |
| **Decide at start** | Open questions to research first; each answer is recorded in `docs/decisions.md` |
| **Build** | Concrete deliverables: plugins, entities, APIs, screens, scripts |
| **Edge cases** | Situations that must work, each needing a test or a written decision |
| **Security** | Threats specific to this phase and how they're handled |
| **Tests** | What proves it works |
| **Done when** | Acceptance checklist, demonstrated with evidence |
| **Not in this phase** | Scope boundaries, so phases don't creep |

**Words used in the phases.** *Dashboard* and *admin* mean **our merchant admin** (`apps/admin`, built in phase 02b). Vendure's own admin is always called *Vendure's Dashboard*, and only our support team uses it.

**Sizes** are relative effort: **S** small, **M** medium, **L** large, **XL** very large (consider splitting when started). They are not promises of calendar time.

## Phase execution protocol

When you ask for a phase, I work through these steps:

1. **Read.** This README, the phase, the linked spec sections, [architecture.md](../architecture.md) and the repo's `CLAUDE.md`.
2. **Check readiness.**
   - Dependencies are marked done in the status table.
   - Lead-time items the phase needs are available (sandbox credentials, accounts, servers).
   - If something is missing, I say so before writing code.
3. **Decide.** Research every "Decide at start" item, then add a line to `docs/decisions.md` with the choice and the reason.
4. **Branch.** Work on your own branch (`nafew`, `imtiaz` or `solcodex`, see [Who builds what](#who-builds-what)) in small, reviewable commits.
5. **Build.** Vendure plugins in `apps/core/src/plugins/`, merchant admin screens in `apps/admin`, storefront pieces and migrations, following the [product standards](#product-standards-apply-to-every-phase).
6. **Prove.**
   - Tests for each listed edge case.
   - The security checklist for the phase's surface.
   - Performance budgets pass.
   - Bangla and English strings complete.
7. **Document.**
   - Update the architecture doc if a decision changed.
   - Update the setup guide (the root `README.md`) for new environment variables or commands.
   - Draft a Bangla help article for every merchant-facing feature.
   - Add a CHANGELOG entry.
8. **Demo.** Walk through the "Done when" list with evidence: test output, screenshots, recorded API calls.
9. **Hand over.** Open a pull request with a summary and mark the phase **Review** in the status table. You review and merge, and then it becomes **Done**.

A phase is never marked done with failing tests, open high-severity security findings, or a broken performance budget.

## Milestones

| Milestone | Phases | Exit criteria | Spec phase |
|---|---|---|---|
| **M1 · Foundations** | 01–02 | CI blocks bad code. A new store starts in BDT with Bangladesh, Bangla and English, and district/thana data | 0 — Foundations |
| **M2 · Bangladesh commerce core** | 03–11 | Through the API alone: a shopper orders by phone with COD, staff confirm, print and verify payments, the customer gets SMS, and fake orders are caught | 1 — Pilot |
| **M3 · Storefront** | 12–17 | A shopper completes a COD checkout on a cached storefront within the performance budget; merchants edit pages and sales pages | 1 — Pilot |
| **M4 · Payments, couriers and Meta** | 18–20 | Sandbox SSLCommerz/bKash payments, Steadfast/Pathao booking with status sync, and deduplicated Meta events | 1 — Pilot |
| **M5 · WooCommerce migration** | 21–22 | A copy of a real WooCommerce store migrates with a clean verification report and zero broken URLs | 1 — Pilot |
| **M6 · Merchant-ready admin** | 23–31 | A merchant we set up by hand runs the whole store from our admin: real SMS, staff with roles, the courier score and returns, coupons and the store controls Boneek merchants expect | Added 2026-11-25 (mostly spec phase 2) |
| **M7 · Storefront and shopper extras** | 32–35 | Shoppers log in with their phone; upsell, abandoned checkout SMS and a blog; more payment gateways; the product page fully designable | Added 2026-11-25 (spec phases 2–3) |
| **M8 · Platform and pilot** | 36–44 | On a real CloudPanel server: one command creates or updates a store, backups restore, alerts fire, and load and edge tests are decided. Then one migrated merchant live for 30 days, meeting the MVP success criteria | 0 — Foundations, 1 — Pilot |
| **M9 · Public launch** | 45–50 | All P1 features; a new merchant goes from signup to first order without help | 2 — Public launch |
| **M10 · Back office** | 51–55 | Owners record purchases and expenses and see a true monthly profit and loss; stock across branches; deeper products | Added 2026-11-14 |
| **M11 · Page builder v2** | 56–62 | Templates first, every element unlockable: nested flex/grid containers, per-device styles, canvas editing, every store page designable, budgets still met | Added 2026-11-14 |
| **M12 · Admin redesign** | 63 | New admin layout with search, notifications and dashboard | Added 2026-11-14 |
| **M13 · Growth** | 64–69 | Paid confirmation calls, more couriers, public API, mobile admin, platform payments, scale-out | 3 — Growth |

```mermaid
flowchart LR
  M1[M1 Foundations] --> M2[M2 Commerce core]
  M2 --> M3[M3 Storefront]
  M2 --> M4[M4 Integrations]
  M3 --> M4
  M2 --> M5[M5 Migration]
  M2 --> M10[M10 Back office]
  M3 --> M11[M11 Page builder v2]
  M2 --> M12[M12 Admin redesign]
  M4 --> M6[M6 Merchant-ready admin]
  M10 --> M6
  M12 --> M6
  M5 --> M7[M7 Shopper extras]
  M6 --> M7
  M11 --> M7
  M1 --> M8[M8 Platform and pilot]
  M7 --> M8
  M8 --> M9[M9 Public launch]
  M9 --> M13[M13 Growth]
```

## Phase map and status

Status values: **Not started** · **In progress** · **Review** · **Done**.

| # | Phase | Milestone | Delivers (spec priority) | Depends on | Size | Status |
|---|---|---|---|---|---|---|
| 00 | Engine benchmark and project setup | — | Vendure chosen, project runs | — | — | **Done** |
| [01](m1-foundations.md#phase-01--engineering-foundation) | Engineering foundation | M1 | Enables everything | 00 | M | **Done** (merged 2026-10-21) |
| [02](m1-foundations.md#phase-02--bangladesh-store-defaults-geo-data-store-settings-and-the-merchant-admin) | Bangladesh store defaults, geo data, store settings and the merchant admin | M1 | BD defaults, merchant admin (P0) | 01 | XL (02a, 02b) | **Done** (merged 2026-10-21) |
| [03](m2-commerce-core.md#phase-03--phone-first-customers-and-guest-checkout-api) | Phone-first customers and guest checkout API | M2 | Phone checkout, customer list (P0) | 02 | M | **Done** (merged 2026-10-21) |
| [04](m2-commerce-core.md#phase-04--bd-order-workflow-order-numbers-and-confirmation-queue) | BD order workflow, order numbers and confirmation queue | M2 | Statuses, confirmation (P0) | 03 | L | **Done** (merged 2026-10-21) |
| [05](m2-commerce-core.md#phase-05--products-categories-and-stock) | Products, categories and stock | M2 | Product screens, stock (P0) | 04 | M | **Review** (built by Imtiaz with manual orders and editing, which the plan now puts in 11a, 2026-10-21) |
| [06](m2-commerce-core.md#phase-06--invoices-packing-slips-and-courier-stickers) | Invoices, packing slips and courier stickers | M2 | Bulk printing (P0) | 04 | M | **Review** (built 2026-10-21; Windows print check open) |
| [07](m2-commerce-core.md#phase-07--shipping-zones-and-rates) | Shipping zones and rates | M2 | Dhaka / district rates (P0) | 02, 03 | M | **Review** (built by Imtiaz, 2026-10-21) |
| [08](m2-commerce-core.md#phase-08--payments-i-cod-manual-mobile-banking-and-partial-advance) | Payments I: COD, manual mobile banking, partial advance | M2 | COD, manual bKash/Nagad (P0), advance (P1) | 04, 07 | L | **Review** (built by Imtiaz, 2026-10-21) |
| [09](m2-commerce-core.md#phase-09--image-pipeline-and-upload-security) | Image pipeline and upload security | M2 | WebP compression (P0) | 01 | M | **Review** (built 2026-10-21; try one real phone photo) |
| [10](m2-commerce-core.md#phase-10--notifications-sms-templates-and-email-hygiene) | Notifications: SMS, templates and email hygiene | M2 | Order SMS (P0) | 04, 08 | M | **Review** (built by Imtiaz, 2026-10-21; the SMS provider is phase 23) |
| [11](m2-commerce-core.md#phase-11--manual-orders-order-editing-incomplete-orders-and-fake-order-protection) | Manual orders, order editing, incomplete orders and fake-order protection | M2 | Manual orders, order editing, incomplete orders (P0), OTP, block list (P1) | 05, 07, 08, 10 (11a); 03, 04 (11b) | XL (11a, 11b) | **Review** (built by Imtiaz: 11b, and most of 11a with phase 05, 2026-10-21) |
| [12](m3-storefront.md#phase-12--storefront-foundation) | Storefront foundation | M3 | Bangla/English storefront, SEO, pages (P0) | 02, 09 | L | **Done** (2026-10-21) |
| [13](m3-storefront.md#phase-13--catalog-browsing-search-and-filters) | Catalog browsing, search and filters | M3 | Categories, search, filters (P0) | 12 | M | **Review** (built 2026-10-22, with the storefront redesign) |
| [14](m3-storefront.md#phase-14--cart-checkout-and-order-tracking) | Cart, checkout and order tracking | M3 | Buy Now, cart, one-page checkout (P0) | 03, 07, 08, 11, 12 | L | **Review** (built 2026-10-22) |
| [15](m3-storefront.md#phase-15--sections-themes-and-the-page-editor) | Sections, themes and the page editor | M3 | Themes, editor (P0) | 12, 13, 14 | XL | **Review** (built 2026-10-22) |
| [16](m3-storefront.md#phase-16--sales-pages-landing-pages-funnels-and-attribution) | Sales pages: landing pages, funnels and attribution | M3 | Sales page builder (P0), order bump (P1) | 14, 15 | L | **Review** (built 2026-10-22) |
| [17](m3-storefront.md#phase-17--speed-layer-varnish-purging-and-performance-budgets) | Speed layer: Varnish, purging and budgets | M3 | Speed success criterion | 12–16 | M | **Review** (built/tested 2026-10-23; production deployment and BD field measurements remain 23–29) |
| [18](m4-integrations.md#phase-18--online-payments-sslcommerz-and-bkash) | Online payments: SSLCommerz and bKash | M4 | SSLCommerz (P0), bKash tokenized (P1) | 08, 14 | L | **Review** (built 2026-10-24 against a mock gateway; sandbox run waits for credentials) |
| [19](m4-integrations.md#phase-19--couriers-i-steadfast-and-pathao) | Couriers I: Steadfast and Pathao | M4 | Courier booking and sync (P0) | 04, 06, 08 | L | **Review** (built 2026-10-24 against a mock courier; real API check waits for credentials) |
| [20](m4-integrations.md#phase-20--meta-pixel-and-conversions-api) | Meta Pixel and Conversions API | M4 | Pixel + CAPI, Purchase trigger (P0), event log (P1) | 04, 14, 16 | L | **Review** (built 2026-10-24 against a mock Graph API; Test Events check waits for a Pixel and token) |
| [21](m5-migration.md#phase-21--woocommerce-importer-catalog-customers-and-orders) | WooCommerce importer: catalog, customers, orders | M5 | Woo import via API (P0) | 02, 03, 04, 09 | XL | **Review** (built 2026-10-22; real-store acceptance pending) |
| [22](m5-migration.md#phase-22--wordpress-helper-plugin-passwords-seo-urls-and-cutover) | WordPress helper plugin, passwords, SEO URLs, cutover | M5 | Helper plugin, URLs, final sync (P0), passwords, SEO (P1) | 21 | XL | **Review** (built/tested 2026-10-22; merchant rehearsal pending; Meta settings integration awaits 20) |
| [23](m6-merchant-ready.md#phase-23--sms-and-email-providers) | SMS and email providers | M6 | Real order SMS and COD codes (P0), real emails | 10 | S | **Review** (built 2026-11-25 against a mock of Alpha SMS; the real-phone, 30-second OTP and inbox checks need the real account and are open) |
| [24](m6-merchant-ready.md#phase-24--staff-roles-two-factor-sessions-and-activity-log) | Staff roles, two-factor, sessions and activity log | M6 | Roles, activity log (P1) | 02, 04, 23 | L | **Review** (built 2026-11-25; two-factor is not enforced on a development server, and the SMS alerts and email invitations need phase 23's real accounts to be seen arriving) |
| [25](m6-merchant-ready.md#phase-25--couriers-ii-redx-courier-fraud-check-returns-and-cod-reconciliation) | Couriers II: RedX, fraud check, returns, COD reconciliation | M6 | RedX, courier fraud check (P1) | 19 | L | **Review** (built 2026-11-25; RedX and the three courier fraud-check lookups are built on assumed API shapes against a mock, and the payout statement column titles are assumed: all wait for real accounts and sample files) |
| [26](m6-merchant-ready.md#phase-26--merchandising-extras-coupons-reviews-bulk-edit-alerts-and-custom-scripts) | Merchandising extras | M6 | Coupons, reviews, bulk edit, CSV, low stock, scripts (P1) | 10, 14, 22 | L | **Review** (built 2026-11-25; not built: a coupon field on sales pages, replies to reviews, the page builder's volume-offer element, an order export, images in the product CSV, the console-error count for custom scripts) |
| [27](m6-merchant-ready.md#phase-27--store-controls) | Store controls | M6 | Maintenance mode, noindex, VAT, prefixes, invoice logo | 12, 06, 17 | M | **Review** (built 2026-11-26; checked against the real Varnish image; not built: the return window shown to shoppers, a Shop API block during maintenance, VAT on delivery and the Mushak 6.3 invoice, a logo on the receipt) |
| [28](m6-merchant-ready.md#phase-28--order-confirmation-services-i) | Order confirmation services I | M6 | Device order limit, address clean-up | 11, 21 | M | **Review** (built 2026-11-26; matcher right on 96.5% of a made-up sample of 200; not done: the check on 200 real imported addresses (none on hand), courier address strings (couriers send none), the AI fallback tried only against a mock) |
| [29](m6-merchant-ready.md#phase-29--product-depth-ii-variation-matrix-and-media-library) | Product depth II: variation matrix and media library | M6 | Several kinds of variation per product, media library | 09, 55 | M | **Review** (built 2026-11-26; not built: choosing which kind is the matrix rows, a choice per kind on sales pages, the library picker for logos and category images, uploading several pictures at once; three kinds have only unit tests) |
| [30](m6-merchant-ready.md#phase-30--reports-and-analytics) | Reports and analytics | M6 | Reports (P1) | 16, 19, 25 | M | **Review** (built 2026-11-26; one summary row per order instead of daily tables; not built: a chart on the Speed tab) |
| [31](m6-merchant-ready.md#phase-31--marketing-integrations-and-product-feeds) | Marketing integrations and product feeds | M6 | GA4, TikTok, GTM, Meta catalog (P1) | 20 | M | **Review** (built 2026-11-26; tested against mock servers only: real TikTok, GA4 and Meta catalog accounts are still needed; feed links open the product, not the variation; Google Merchant Center does not list Bangladesh) |
| [32](m7-shopper-extras.md#phase-32--customer-accounts-phone-otp-login-and-shopper-privacy) | Customer accounts: phone OTP login and privacy | M7 | Customer login (P1) | 10, 14, 22 | M | **Review** (built 2026-12-04; not built: an account element for the page builder's header, social login and wishlists (later); the SMS code on a real phone needs phase 23's real account) |
| [33](m7-shopper-extras.md#phase-33--conversion-boosters-upsell-abandoned-checkout-sms-and-blog) | Conversion boosters: upsell, abandoned SMS, blog | M7 | Upsell, abandoned SMS, blog (P2) | 14, 16, 23 | M | Not started |
| [34](m7-shopper-extras.md#phase-34--more-payment-gateways-and-refunds) | More payment gateways and refunds | M7 | Nagad, aamarPay, ShurjoPay, refunds (P2) | 18 | M | Not started |
| [35](m7-shopper-extras.md#phase-35--page-builder-leftovers-product-parts-and-the-cart-drawer) | Page builder leftovers: product parts and cart drawer | M7 | Product page from separate parts, cart drawer layout | 60, 61 | M | Not started |
| [36](m8-platform-pilot.md#phase-36--server-baseline) | Server baseline | M8 | Platform security (P0) | 01 | L | Not started |
| [37](m8-platform-pilot.md#phase-37--store-provisioning-and-lifecycle) | Store provisioning and lifecycle | M8 | Create store, subdomain, custom domain (P0) | 02, 36 | L | Not started |
| [38](m8-platform-pilot.md#phase-38--central-system-foundation) | Central system foundation | M8 | Platform registry | 37 | L | Not started |
| [39](m8-platform-pilot.md#phase-39--deploy-agent-and-release-pipeline) | Deploy agent and release pipeline | M8 | One-command updates (success criterion) | 37, 38 | L | Not started |
| [40](m8-platform-pilot.md#phase-40--backups-restore-drills-and-merchant-data-export) | Backups, restore drills and data export | M8 | Backups (P0), data export (P1) | 36, 37, 38 | L | Not started |
| [41](m8-platform-pilot.md#phase-41--observability-alerting-and-uptime) | Observability, alerting and uptime | M8 | Uptime (P0) | 36, 38 | M | Not started |
| [42](m8-platform-pilot.md#phase-42--real-server-validation-capacity-load-chaos-and-the-bd-edge-test) | Real-server validation: capacity, load, chaos, edge test | M8 | Speed and capacity decisions | 17, 36, 37, 39, 41 | M | Not started |
| [43](m8-platform-pilot.md#phase-43--security-hardening-i-pre-pilot) | Security hardening I (pre-pilot) | M8 | Safety for real customers | Everything built before it: 03–42 and 51–63 | M | Not started |
| [44](m8-platform-pilot.md#phase-44--pilot-migrate-and-run-the-first-store-for-30-days) | Pilot: first store live for 30 days | M8 | MVP success criteria | 43, and all P0 phases | L | Not started |
| [45](m9-launch.md#phase-45--simple-admin-bangla-review-mobile-and-onboarding) | Simple admin: Bangla review, mobile and onboarding | M9 | Bangla admin reviewed by merchants (P1), onboarding | 24 | M | Not started |
| [46](m9-launch.md#phase-46--central-sms-gateway-and-fraud-network) | Central SMS gateway and fraud network | M9 | SMS credits, cross-store score (P1) | 10, 11, 23, 38 | L | Not started |
| [47](m9-launch.md#phase-47--plans-billing-and-limits) | Plans, billing and limits | M9 | Subscription billing (P1) | 38, 46 | L | Not started |
| [48](m9-launch.md#phase-48--self-serve-signup-custom-domains-and-onboarding) | Self-serve signup, custom domains and onboarding | M9 | Self-serve signup, migration wizard (P1) | 22, 37, 38, 39, 45, 47 | XL | Not started |
| [49](m9-launch.md#phase-49--security-hardening-ii-penetration-test-legal-and-disaster-recovery) | Security hardening II, pentest, legal, DR | M9 | Launch safety | Everything built for the launch: 24–35 and 45–48 | L | Not started |
| [50](m9-launch.md#phase-50--launch-readiness-help-center-support-and-launch-decision) | Launch readiness: help center, support, launch decision | M9 | Public launch criterion | 49 | M | Not started |
| [51](m10-back-office.md#phase-51--cost-and-profit) | Cost and profit | M10 | Cost per item, profit per order | 05, 21 | M | **Review** (built 2026-11-15) |
| [52](m10-back-office.md#phase-52--purchases-and-suppliers) | Purchases and suppliers | M10 | Suppliers, purchases, purchase returns | 51 | L | **Review** (built 2026-11-16) |
| [53](m10-back-office.md#phase-53--accounts-expenses-and-profit-and-loss) | Accounts, expenses and profit and loss | M10 | Accounts, expenses, P&L report | 51, 52 | L | **Review** (built 2026-11-18) |
| [54](m10-back-office.md#phase-54--branches-and-stock-transfers) | Branches and stock transfers | M10 | Several stock locations, transfers | 05, 19, 52 | L | **Review** (built 2026-11-19) |
| [55](m10-back-office.md#phase-55--product-depth) | Product depth | M10 | Multi-kind variations, units, brands, shipping classes, media library | 05, 07, 09, 13, 21 | L | **Review** (built 2026-11-19 without the variation matrix editor and the media library, which are now phase 29) |
| [56](m11-page-builder.md#phase-56--element-tree-and-containers) | Element tree and containers | M11 | Nested flex/grid containers, basic elements, migration | 15, 16 | XL (56a, 56b) | **Review** (built 2026-11-19; the editor's tree is a list in the panel until phase 58 puts it on the canvas) |
| [57](m11-page-builder.md#phase-57--responsive-style-system) | Responsive style system | M11 | Desktop/tablet/phone styles, full style groups | 56 | L | **Review** (built 2026-11-19) |
| [58](m11-page-builder.md#phase-58--canvas-editing) | Canvas editing | M11 | Select and edit on canvas, drag and drop, Navigator | 56 | L | **Review** (built 2026-11-19; try a real mouse drag from the element list onto the page by hand) |
| [59](m11-page-builder.md#phase-59--library-and-templates) | Library and templates | M11 | 60+ ready sections, store/page/sales designs, global widgets | 15, 16 | L | **Review** (ready sections, designs and templates built 2026-11-19; My library with linked sections, page templates and favourites built 2026-11-20) |
| [60](m11-page-builder.md#phase-60--system-pages-in-the-builder) | System pages in the builder | M11 | Header, footer, product, category, cart, checkout, thank-you layouts | 56, 13, 14 | XL | **Review** (built 2026-11-20: one locked block per page with sections around it; product parts as separate elements, the cart drawer and a choice of preview product are now phase 35) |
| [61](m11-page-builder.md#phase-61--element-library-to-70) | Element library to 70+ | M11 | Promotion, product, media and trust elements | 56, 57 | L | **Review** (built 2026-11-20: 47 elements and 26 ready blocks, a contact form with a Messages screen; the volume-offer element is still open: phase 26 built quantity offers on the product page, not the builder element) |
| [62](m11-page-builder.md#phase-62--publish-quality) | Publish quality | M11 | Pre-publish checklist, guided tour, saved styles | 57, 58 | M | **Review** (checklist, guided tour and shortcut sheet built 2026-11-19; saved styles built 2026-11-20; help videos come with phase 45) |
| [63](m12-admin-redesign.md#phase-63--admin-redesign) | Admin redesign | M12 | 63a: new look, menu, essentials-first screens ([design guide](../design/admin-design-guide.md)). 63b: every other screen. 63c: global search, notifications, dashboard, order screens | 02b, 04 | L (63a, 63b, 63c) | **Review** (63a, 63b and 63c built 2026-11-14, with Motion and a guided tour; 63c's courier score, order tags, help videos and real-time notifications are left for later, see the phase) |
| [64](m13-growth.md#phase-64--more-couriers-and-smart-courier-assignment) | More couriers and smart courier assignment | M13 | Paperfly, eCourier and others (P2) | 25 | M | Not started |
| [65](m13-growth.md#phase-65--order-confirmation-services-ii-paid) | Order confirmation services II (paid) | M13 | AI voice calls in Bangla, call centre (ours or partner) | 04, 28, 46, 47 | L | Not started |
| [66](m13-growth.md#phase-66--public-api-webhooks-and-integrations) | Public API, webhooks and integrations | M13 | Public API (Growth) | 50 | L | Not started |
| [67](m13-growth.md#phase-67--mobile-admin-app-and-push-notifications) | Mobile admin app and push notifications | M13 | Mobile admin (Growth) | 50 | L | Not started |
| [68](m13-growth.md#phase-68--platform-payments) | Platform payments | M13 | Platform-level payments (Later) | 47, 49 | XL | Not started |
| [69](m13-growth.md#phase-69--scale-and-performance-ii) | Scale and performance II | M13 | AVIF, scale-out, Banglish search | 42 | L | Not started |

## Renumbering (2026-11-25)

**Decided 2026-11-25.** Merchants are signed up by hand, through cold calls; there is no marketing or self-serve signup yet. So what a merchant uses every day comes first, and the server automation waits. The phases not yet built were put in that order and **renumbered: build them in numeric order from 23.**

- **Built phases keep their numbers** (01–22 and 51–63), so after 50 the list jumps to 64.
- **Three phases are new:** 23 (SMS and email providers, left open by phase 10), 29 (variation matrix and media library, left by phase 55) and 35 (product parts and the cart drawer, left by phase 60).
- **Milestones:** M6 is now the merchant-ready admin, M7 storefront and shopper extras, M8 the platform and the pilot, M9 the public launch, and M13 growth.

**Alongside, with no new code:**
- Real-account checks for 18–20 (payments, couriers, Meta). Each one moves its phase from Review to Done.
- A copy of a merchant's WooCommerce store, to finish 21–22.
- A fresh Lighthouse run on a page built with the page builder v2 elements. The last full run was in phase 17. The JavaScript budget is still checked on every build.

**If a merchant's store is already live** on a server we set up by hand (for example store1.ecomm.bd on host2), add nightly off-site backups and an uptime alert before phase 24: the small part of phases 40 and 41 needed now.

**Old numbers.** Commit messages, the CHANGELOG and notes written before 2026-11-25 use these. The docs and code comments were updated.

| Old | New | Phase |
|---|---|---|
| 23 | 36 | Server baseline |
| 24 | 37 | Store provisioning and lifecycle |
| 25 | 38 | Central system foundation |
| 26 | 39 | Deploy agent and release pipeline |
| 27 | 40 | Backups, restore drills and merchant data export |
| 28 | 41 | Observability, alerting and uptime |
| 29 | 42 | Real-server validation: capacity, load, chaos and the BD edge test |
| 30 | 43 | Security hardening I (pre-pilot) |
| 31 | 44 | Pilot: migrate and run the first store for 30 days |
| 32 | 24 | Staff roles, two-factor, sessions and activity log |
| 33 | 45 | Simple admin: Bangla review, mobile and onboarding |
| 34 | 32 | Customer accounts: phone OTP login and shopper privacy |
| 35 | 26 | Merchandising extras: coupons, reviews, bulk edit, alerts and custom scripts |
| 36 | 31 | Marketing integrations and product feeds |
| 37 | 25 | Couriers II: RedX, courier fraud check, returns and COD reconciliation |
| 38 | 46 | Central SMS gateway and fraud network |
| 39 | 47 | Plans, billing and limits |
| 40 | 48 | Self-serve signup, custom domains and onboarding |
| 41 | 30 | Reports and analytics |
| 42 | 49 | Security hardening II: penetration test, legal and disaster recovery |
| 43 | 50 | Launch readiness: help center, support and launch decision |
| 44 | 33 | Conversion boosters: upsell, abandoned checkout SMS and blog |
| 45 | 34 | More payment gateways and refunds |
| 46 | 64 | More couriers and smart courier assignment |
| 47 | 66 | Public API, webhooks and integrations |
| 48 | 67 | Mobile admin app and push notifications |
| 49 | 68 | Platform payments |
| 50 | 69 | Scale and performance II |
| 64 | 27 | Store controls |
| 65 | 28 | Order confirmation services I |
| 66 | 65 | Order confirmation services II (paid) |

## Critical path to the pilot

Since 2026-11-25 the phases are numbered in the order to build them. There are three tracks:

| Track | Phases | Note |
|---|---|---|
| Product (built) | 01 → 22, then 51 → 63 | Built; most are in Review until real accounts and a real store check them |
| Merchant and shopper | 23 → 24 → 25 → 26 → (27, 28) → 29 → 30 → 31, then 32 → 33 → 34 → 35 | 27 and 28 are small and can run in parallel with 26 |
| Platform | 36 → 37 → 38 → 39 → 40 → 41 → 42 | Touches different files (`infra/`, `apps/agent/`, `apps/central/`), so it can run in a separate session at any time |

The tracks meet at **43** (security hardening), then **44** (pilot).

### Changes after the Boneek competitor check (2026-11-14)

The [Boneek check](../research/competitor-boneek.md) and the [page builder check](../research/competitor-boneek-page-builder.md) added three milestones (M10–M12, phases 51–66; since the renumbering, 64–66 are phases 27, 28 and 65) and extra items to phases 24, 25, 26, 30, 45 and 67. Each item is marked "Added after the Boneek check" in its phase.

**Scope decisions:**
- **Dropshipping is out of scope.**
- **The back office is in** (M10).
- **Paid confirmation services** are offered by us or partners (phase 65).
- **There is no add-on store or marketplace:** each feature is built in as a normal setting.

**Suggested pulls ahead of the pilot** (63a and 63b, phase 25's courier score, the content of 59): 63 and 59 are built, and the courier score is the first part of phase 25.

M11 changes the phase 15 decision of "fixed sections, no free-form layout": layouts become trees of elements that the merchant can open up, but pages stay plain HTML and CSS within the speed budgets.

## Who builds what

**History:** this was the plan for phases 13–22, all built now. For the phases ahead, see [Which AI model builds what](#which-ai-model-builds-what).

From 2026-10-22 three developers work in parallel, each on their own branch, merging each finished phase to `main`. Phases 01–12 are built.

| Developer | Branch | Milestone and phases, in order | Can start now? |
|---|---|---|---|
| Nafew | `nafew` | **M3 Storefront:** 13 → 14 → 15 → 16 → 17 | Yes. 14 (cart and checkout) uses 07, 08 and 11, already on `main` |
| Imtiaz | `imtiaz` | **M4 Payments, couriers and Meta:** 19 → 18 → 20 | 19 (couriers) yes: it needs only 04, 06 and 08. 18 waits for Nafew's 14; 20 waits for 14 and 16 |
| SolCodex | `solcodex` | **M5 WooCommerce migration:** 21 → 22 | Yes. 21 needs 02, 03, 04 and 09, and fills the product fields from 05 and 07, all on `main` |

**Coordination notes:**

- **Nafew unblocks Imtiaz.** Merge 14 to `main` as soon as it's done (18 needs it), then 16 (20 needs it). While Imtiaz waits, the next free work is the platform track (36–41), once a CloudPanel server and the domain exist.
- **Checkout (14) and online payments (18):** 14 builds the checkout with COD and manual mobile banking (phase 08); 18 adds SSLCommerz and bKash to the same payment step. Agree on that step's shape when 14 starts.
- **Meta (20)** adds tracking to the storefront and sales pages (Nafew's code). Imtiaz adds the calls; Nafew reviews the storefront changes.
- **Couriers (19)** plug into the order editor's "cancel the booking first" guard (`registerOrderEditGuard`, from 11a) and print next to phase 06's stickers.
- **Migration (21–22) and the storefront:** product and category URLs are already WooCommerce-style, with slug history (phase 12), so migrated products need no redirects. 22's redirects table covers everything else; agree any storefront routing change with Nafew.
- **What the importer must reuse:** images go through phase 09's pipeline (`bd-images`); customers are keyed by phone with placeholder emails (03); order statuses map to phase 04's table, and imported orders set `imported = true`, so they fire no order events or SMS (04, 10); product fields come from 05 and 07.
- **Test data for M5:** a WooCommerce test store (WordPress + WooCommerce in Docker with sample products, variations, customers and orders), and later a copy of the pilot merchant's store (see the lead-time items).
- **Files every track touches:** the admin's `messages/en.ts` and `bn.ts`, `menu.ts` and `main.tsx`; `apps/core/src/plugins/index.ts`; `packages/shared/src/index.ts`; the store-defaults step list in `store-defaults.e2e-spec.ts`; `docs/decisions.md`, `CHANGELOG.md` and the status table. Add new entries at the end of each list.
- **Migrations and test ports:** each developer generates their own migrations and never edits the others'; after merging `main`, run `npm run migrate:run`, then `npm run migrate:generate -- check` should report no changes. Each end-to-end test file uses its own port: check `const PORT` in `apps/core/test/e2e` before picking one.

## Which AI model builds what

Added 2026-11-14. Claude usage is limited, so some phases go to a second model (Grok in Cursor). It is weaker at designing screens, but can follow a pattern that already exists. So:

- **Claude (Opus or Fable) builds anything that sets a pattern or designs a screen from nothing.**
- **The second model builds server work, and screens that copy a reference screen.** Give it the phase text plus [section 10 of the admin design guide](../design/admin-design-guide.md#10-rules-for-any-session-adding-an-admin-screen).
- **Claude reviews every phase the second model builds** (`/code-review`) before it merges to `main`. Look hardest at `@Allow` on every method, migrations, money maths and Bangla strings.

| Phases | Who | Why |
|---|---|---|
| **63a** | Claude | Sets the design every later screen copies |
| **63b** | Built by Claude on 2026-11-14, at the owner's request | — |
| **63c** | Built by Claude on 2026-11-14 | — |
| **51, 52, 53, 54** (back office) | Second model, after 63a | Mostly entities, services and list/form screens |
| **55** (product depth) | Split: second model for units, brands, shipping classes, statuses, prefixes | Built 2026-11-19 |
| **23** (SMS and email providers) | Either; Claude reviews | Small server work: one driver and its settings |
| **24, 43, 49** (staff roles, security) | Claude | A mistake here is costly |
| **25, 26, 31, 34, 64** (couriers II, coupons, reviews, bulk edit, feeds, more gateways and couriers) | Second model | They follow phases 18–20's patterns. Storefront parts (reviews and the quantity offer on the product page) go to Claude |
| **27, 28** (store controls, device limit, address clean-up) | Second model | Small settings and server rules. Claude builds the storefront maintenance page |
| **29** (variation matrix, media library) | Claude | The matrix editor is a new kind of screen |
| **30** (reports) | Split: second model for the queries and exports; Claude for the report screens and charts | |
| **56–62** (page builder v2) | Claude | Design-heavy, and bound by the storefront speed budget. Built 2026-11-19 to 11-20 |
| **Any storefront work** (`apps/storefront`): 32, 33, 35 | Claude | The [storefront design standard](../../CLAUDE.md) is strict |
| **36–42** (servers) | Claude, with a person at the keyboard | Real servers |
| **45, 48** (onboarding, signup) | Claude | First impressions |
| **46, 47** (SMS gateway, billing) | Second model for the server, Claude for review | Money: review carefully |
| **65** (paid calls) | Decide when it starts | Depends on the provider chosen |

## Product standards (apply to every phase)

These rules hold in every phase without being repeated. A phase's own sections only add to them.

> **For the MVP, these are goals, applied simply.** Tooling stays light: one CI job, plain tests, no strict audit gates ([decisions](../decisions.md), 2026-10-20). Stricter checks (automated permission audits, dependency-audit gates, security scanners) get added only when needed.

### Definition of done

- Every "Done when" item is demonstrated, with evidence in the PR.
- Every listed edge case has a test, or a note in `docs/decisions.md` explaining why not.
- CI is green: lint, typecheck, unit tests, end-to-end tests, build and browser tests.
- Database migrations are generated, reviewed and backward-compatible (see [Releases](#versioning-and-releases)).
- All shopper- and merchant-facing text exists in Bangla and English.
- New background work has logs, metrics and a visible failure state for staff (nothing fails silently).
- Docs are updated: architecture if a decision changed, setup guide for new environment variables, a Bangla help draft for merchant features, and the CHANGELOG.
- Performance budgets still pass.
- No secrets in the repo; new configuration is validated at startup with a clear error.

### Money, time, phone numbers and text

| Topic | Rule |
|---|---|
| Money | Stored as integers in minor units (Vendure's default). Prices, shipping and discounts are **whole taka**, so order totals and COD amounts are whole taka (couriers require it). Percentage discounts and fees round half-up to the nearest taka at line level. Display: `৳1,250`, using Bangladeshi lakh grouping for large amounts (`৳1,00,000`), with optional Bangla digits (`৳১,২৫০`) |
| Time | Stored in UTC. Shown and calculated in **Asia/Dhaka** (UTC+6, no daylight saving): "today", reports, quiet hours, cut-offs, promotion start and end. Bangladesh's weekend (Friday, often Saturday) matters for courier pickups |
| Phone numbers | One normalizer in `packages/shared`. Stored as E.164 (`+8801XXXXXXXXX`), shown as `01XXX-XXXXXX`. Accepts Bangla digits, `+880`, `880`, `00880`, spaces, dashes and brackets. Mobile prefixes are `013`–`019`. Landlines are rejected wherever an SMS-capable number is needed |
| Text | Trim, collapse spaces and normalize to Unicode NFC. Note that NFC turns `ড়` (U+09DC) into `ড` + `়`, so always compare normalized forms. **Never strip ZWJ/ZWNJ** (U+200D/U+200C): Bangla conjuncts need them. Strip only zero-width spaces and BOMs. Accept Bangla digits in number and phone inputs and convert them for storage |
| Names | Store one full-name field per order. Don't assume first/last structure, and allow Bangla script |
| IDs | Anything a shopper can look up needs two factors (order number + phone, or an unguessable token). Never expose guessable IDs alone |

### Reliability

- **Outbox:** every effect outside the database (SMS, Meta, couriers, gateways, purges, central calls) is written to an outbox row in the same transaction, then sent by a job.
- **Jobs:** idempotent, retried with exponential backoff and jitter, capped attempts, and a "Failed tasks" view in the Dashboard with manual retry.
- **Idempotency keys:** on every create-type mutation a client might retry (place order, book courier, start payment). Webhooks are de-duplicated by the provider's event or transaction ID.
- **Outbound HTTP:** one client wrapper in `packages/shared`, with connect and total timeouts, retries only for idempotent calls, a circuit breaker per provider, and logging with redaction.
- **Graceful degradation:** if Redis cache, Meta, SMS, a courier or central is down, shoppers can still order; the work queues and catches up.
- **Configuration:** environment variables validated at boot (zod). Per-store settings live in Vendure's settings store. Secrets are encrypted with AES-256-GCM under a per-store key, with key versions so keys can be rotated.

### Security baseline

OWASP ASVS Level 2 is the reference. Every phase applies:

| Area | Rule |
|---|---|
| Authorization | Every custom resolver and route declares permissions (`@Allow(...)` with our own permission definitions). Shop API resolvers check that the active order or customer belongs to the session. Checked in review: Vendure ignores `@Allow` on a class, so it goes on each method |
| Input | Validated at the boundary with typed schemas and length limits. Rich text is sanitized server-side on save and again on render. No `set:html` or `innerHTML` with unsanitized content |
| Rate limits | Redis-backed limits on login, OTP, checkout, coupons, tracking lookups and event endpoints. Limit by phone and session before IP: Bangladeshi mobile users share IPs behind carrier-grade NAT |
| Secrets | Never logged, encrypted at rest, least privilege, rotation documented |
| Webhooks | Signature or secret checked, timestamp tolerance, replay protection, idempotent handling |
| Uploads | Type sniffed from file bytes, size and pixel limits, re-encoded, never served from the upload path |
| Outbound URLs | Any URL that comes from data (imports, feeds, webhooks) goes through the SSRF guard: no private or link-local IP ranges, DNS checked at connect time, size and time limits, limited redirects |
| Exports | Cells starting with `=`, `+`, `-`, `@` or a tab are prefixed (CSV injection). Files are UTF-8 with BOM so Excel shows Bangla correctly |
| Logs | No full phone numbers, emails, addresses, tokens or OTPs (phones show the last 3 digits). Every request has an ID |
| Web | CSP, HSTS, `nosniff`, a strict Referrer-Policy and Permissions-Policy. Cookies are `Secure`, `HttpOnly` and `SameSite=Lax` |
| Supply chain | Lockfile, `npm ci`, CI audit. Each new dependency is reviewed for licence, maintenance and install scripts. Vendure upgrades follow the [setup guide](../../README.md), section 9 |

### Privacy

- Collect only what the feature needs. Shopper data belongs to the merchant; we process it on their behalf.
- **Default retention:** incomplete checkouts 30 days; raw IP addresses 90 days; application logs 30 days; audit logs 1 year; backups 30 days.
- Shoppers can request export or deletion through the merchant. Deletion anonymizes personal fields on orders and keeps the financial records.
- No shopper data goes to third parties except as the merchant configures (couriers, SMS, Meta with hashed fields, gateways).

### Testing

| Layer | Tool | Scope |
|---|---|---|
| Unit | Vitest | Pure logic: normalizers, calculators, mappers, state rules |
| API end-to-end | `@vendure/testing` against real PostgreSQL and Redis | Every mutation and query we add, including permission denials |
| Storefront end-to-end | Playwright on mobile emulation with a slow-4G profile, in Bangla and English | Every shopper flow touched |
| Contract | Recorded fixtures plus a mock server per external API; nightly runs against sandboxes where available | Gateways, couriers, SMS, Meta, WooCommerce |
| Load | k6 | Phases 17, 21, 42 and any hot path |
| Security | ZAP baseline, Semgrep, dependency audit, secret scan | CI plus pre-pilot and pre-launch |

### Performance

- Storefront budgets from [architecture.md](../architecture.md), Decision 2, are enforced in CI from phase 17: ≤ 30 KB first-party JS on product pages, ≤ 45 KB on landing pages with checkout, LCP ≤ 1.5 s at p75.
- Shop API targets: p95 < 100 ms for cart and checkout calls on a 2 vCPU server.
- No third-party script in the critical rendering path, ever.

### Bangla and English

- Every string has both languages from day one; Bangla is the default for the merchant-facing help.
- Use a shared glossary in `docs/glossary.md`, created in phase 01, so terms stay consistent (অর্ডার, ডেলিভারি, ক্যাশ অন ডেলিভারি…).
- Layouts are tested with long Bangla strings and Bangla digits.

### Environments

| Environment | Where | From phase |
|---|---|---|
| Local | `docker-compose.yml` (PostgreSQL, two Redis, later Varnish) | Now |
| CI | GitHub Actions with service containers | 01 |
| Staging | A real CloudPanel server, stores on `*.staging.ecomm.bd` | 23–24 |
| Production | CloudPanel servers, stores on `*.ecomm.bd` and custom domains | 24, used from 31 |

### Versioning and releases

- One version number for the whole product. Core, admin and storefront always ship together to a store.
- `CHANGELOG.md` uses the Keep a Changelog format; merchant-facing notes appear in the Dashboard's "What's new".
- **Expand and contract migrations:** a release may add tables and columns. Removing or renaming happens only in a later release, once no running version uses them. Review checks this, so any store can roll back one release without restoring its database.
- Feature flags (per store) gate risky or plan-specific features. They default on for internal test stores first.

## Spec coverage

Every feature in [mvp-spec.md](../mvp-spec.md) section 4 maps to a phase.

| Spec feature | Priority | Phase(s) |
|---|---|---|
| Sign up, create store, free subdomain | P0 | 37 (we provision for the pilot), 48 (self-serve) |
| Custom domain with automatic SSL | P0 | 37, 48 |
| Storefront in Bangla and English | P0 | 12 |
| Bangladesh defaults for every new store | P0 | 02 |
| Merchant admin of our own, Bangla and English | P0 | 02b (app and menu); 03, 04, 05, 06, 11, 19 (screens) |
| Admin reviewed by Bangla-only merchants, onboarding | P1 | 45 |
| Staff accounts with roles | P1 | 24 (roles defined early in 02) |
| Subscription billing | P1 | 47 |
| Merchant data export | P1 | 40 |
| Backups, uptime, security patches | P0 | 36, 39, 40, 41, 43 |
| Simple and variable products | P0 | Vendure core; product screens in 05; weight in 07; SEO fields in 12 |
| WebP image compression | P0 | 09 |
| Categories and tags | P0 | 13 |
| Search and filters | P0 | 13 |
| SEO title/description, clean URLs, sitemap | P0 | 12 |
| Bulk edit, CSV import/export | P1 | 26 |
| Product reviews | P1 | 26 (imported in 22) |
| Themes with settings | P0 | 15 |
| Sales page builder (landing pages) with embedded checkout | P0 | 16 |
| Buy Now and slide-out cart | P0 | 14 |
| WhatsApp / Messenger / call button | P0 | 12 |
| Static pages and menus | P0 | 12 |
| Custom head/footer scripts | P1 | 26 |
| Blog | P2 | 33 |
| One-page checkout | P0 | 03 (API), 14 (UI) |
| BD phone validation | P0 | 01 (library), 03, 14 |
| Shipping rates | P0 | 07 |
| Incomplete orders | P0 | 11 |
| Coupons | P1 | 26 |
| Order bump | P1 | 16 (built with the embedded checkout) |
| OTP for COD orders | P1 | 11 |
| One-click upsell | P2 | 33 |
| Cash on delivery | P0 | 08 |
| SSLCommerz | P0 | 18 |
| Manual bKash / Nagad | P0 | 08 |
| Partial advance | P1 | 08 (manual), 18 (online) |
| bKash tokenized checkout | P1 | 18 |
| Nagad direct, aamarPay, ShurjoPay | P2 | 34 |
| Refunds through gateway APIs | P2 | 34 |
| Platform-level payments | Later | 68 |
| Order list with BD statuses | P0 | 04 |
| Confirmation workflow | P0 | 04 |
| Manual order entry | P0 | 11a |
| Bulk invoice and sticker printing | P0 | 06 |
| Steadfast and Pathao | P0 | 19 |
| RedX | P1 | 25 |
| Paperfly, eCourier and others | P2 | 64 |
| COD fraud check | P1 | 11 (own store), 25 (couriers), 46 (cross-store) |
| Block list | P1 | 11 |
| Stock deduction | P0 | 05 |
| Low-stock alerts | P1 | 26 |
| Customer list keyed by phone | P0 | 03 |
| Order SMS in Bangla | P0 | 10, 23 (provider; credits: 46, 47) |
| Customer login | P1 | 32 (passwords from 22) |
| Meta Pixel + Conversions API | P0 | 20 |
| Purchase trigger setting | P0 | 20 |
| Meta event log | P1 | 20 (pulled forward: needed to debug the pilot) |
| Meta catalog feed | P1 | 31 |
| GA4, TikTok, GTM | P1 | 31 |
| Abandoned checkout SMS | P2 | 33 |
| Helper plugin or API-key connection | P0 | 21 (API keys), 22 (plugin) |
| Import products, customers, orders | P0 | 21 |
| Import coupons, reviews, SEO, Pixel ID | P1 | 22 (pulled forward: the plugin exports them anyway) |
| Keep WooCommerce URLs, 301s | P0 | 12 (URL scheme), 22 (redirects) |
| Customers keep passwords | P1 | 22 (verification), 32 (login screens) |
| Dry run → import → final sync | P0 | 21, 22 |
| Self-serve migration wizard | P1 | 48 |
| Dashboard home widgets | P0 | 04, 19 |
| Reports | P1 | 30 |
| Activity log | P1 | 24 |

**Success criteria:** speed (17, 42), migration time (21), Meta match quality (20), one-command updates (39), merchant never touches a server (37–41), pilot (44).

**Not in the spec but added, because a product needs them:**

- COD reconciliation (25)
- returns workflow (25)
- order numbers without gaps (04)
- shopper privacy and deletion (32)
- Digital Commerce Guidelines review (49)
- disaster recovery exercise (49)

## Candidate features (not in the spec yet)

These features came from the admin menu of the reference WooCommerce store (October 2026), where the merchant runs a plugin for each. They're **candidates**: before any of them joins the spec, check how many of the 20–30 surveyed stores use it (spec section 8, "Validating the feature list"), then give it a priority and a phase.

| Feature | What it does in the reference store | How we'd build it | Best-fit phase | Question to validate |
|---|---|---|---|---|
| **Brands** | Brand pages and a brand filter; brand shown on each product. Brands are now part of WooCommerce itself, so many imported stores will have brand data | A "brand" facet with logo and description per brand, brand pages, the brand filter, brand in JSON-LD and the products list, imported from WooCommerce's brand taxonomy | 13 (storefront), 21–22 (import), 55 (built there) | How many surveyed stores use brands, and do they need brand pages or only the filter? |
| **Linked Variations** | Links separate products (for example the same dress in different colours) and shows swatches on the product page to jump between them | A "product group" link between products with a swatch attribute (colour or size); swatches on the product page linking to each sibling's URL; imported from the plugin's data through the helper plugin, if readable | 15 (product page section), 22 (import) | Keep them as separate products (each with its own URL and SEO) or merge into one product with variants on import? |
| **Frequently Bought Together** | A bundle suggestion on the product page ("Buy these together for ৳X"), adding all items to the cart in one tap, sometimes with a bundle discount | A related-products list per product, a bundle discount through a promotion, and a product page section with a small "add all" island | 26 or 33 | Do merchants pick the pairs by hand, or expect automatic suggestions from order history? |
| **Custom Tabs** | Extra tabs on the product page: delivery information, care instructions, FAQs, set globally or per product | Product page sections with global defaults (store settings) and per-product or per-category overrides. On phones, accordions work better than tabs | 15 | Which tabs do stores actually use, and is store-wide content enough for most? |
| **Size Guides** | A size chart (table or image) per category or product, opened from a "Size guide" link next to the size selector | A size guide record (table rows and columns, or an image, in Bangla and English) assigned to categories or products, opened in a native `<dialog>` with no extra JavaScript | 15 or 26 | Tables or images? Inches, centimetres or both? |
| **Wishlists** | Shoppers save products to look at later | Guest wishlists saved in the browser, synced to the account after login (phase 32). Later, "back in stock" or "price dropped" SMS | 32 (+ 33 for alerts) | Do shoppers on COD, ad-driven stores use wishlists much? Check the reference store's wishlist data during migration |

## Lead-time items: start these now

These depend on other companies or the law and can take weeks. None of them needs code.

| Item | Needed by phase | Why it takes time |
|---|---|---|
| Register `ecomm.bd` (confirm .bd registry rules allow it) and choose a DNS host with an API | 23, 24 | Wildcard certificates for `*.ecomm.bd` need DNS-01 challenges, and BTCL's DNS has no API |
| A CloudPanel server for staging | 23 | Purchase and setup |
| A small VPS inside Bangladesh for latency and uptime probes | 28, 29 | Probes must run from Bangladeshi networks |
| SSLCommerz sandbox, then live merchant account | 18 | Application review |
| bKash PGW (tokenized checkout) sandbox and merchant credentials | 18 | Application review |
| Steadfast, Pathao (merchant API), RedX API access | 19, 37 | API credentials per merchant account |
| SMS provider account and a sender ID (masking) approval | 23 | Sender IDs need approval |
| Meta Business account, a test Pixel and a Conversions API token | 20 | Business verification |
| Off-site backup storage (S3-compatible, at a different provider, with object lock) | 27 | Account, billing |
| Pilot merchant agreement and a copy of their store data | 21, 31 | Consent and trust |
| Lawyer: privacy policy, terms, data protection, Digital Commerce Operation Guidelines 2021 | 42 | Legal review |
| Accountant: VAT on subscriptions, invoicing rules | 39 | Tax advice |

## Top risks

| Risk | Impact | Mitigation | Phase |
|---|---|---|---|
| Per-store memory is higher than planned (Vendure idle was 305–368 MB) | Fewer stores per server, higher cost | Run the worker in-process, turn off unused plugins, measure density on real hardware | 42 |
| Courier APIs are poorly documented or change without notice | Broken booking or status sync | Contract tests, nightly sandbox runs, polling fallback, manual booking fallback | 19, 25 |
| Gateway or courier approvals are slow | Pilot delayed | Start lead-time items now; COD and manual bKash work without any approval | 08 |
| WooCommerce data is far messier than expected | Migration failures, merchant distrust | Test on many real stores, dry-run reports, white-glove pilot migrations | 21, 22, 44 |
| `.bd` domain rules or DNS limits block wildcard subdomains | No free subdomains | Confirm early; fall back to a `.com` platform domain for subdomains if needed | Lead time |
| A security incident on a merchant store | Reputation loss | Hardening phases, per-store isolation, pentest, fast patch pipeline | 36, 43, 49 |
| Bangladesh law or payment rules change | Feature rework | Lawyer review, feature flags, compliance phase | 49, 68 |
| Review bandwidth: I write, your team reviews | Bugs slip through | Small PRs, strong tests, demos per phase, CI as the gate | All |

## Decisions to make along the way

Each answer is recorded in `docs/decisions.md` at the start of its phase.

| Decision | Phase |
|---|---|
| ~~Lint and format tooling; GitHub Actions layout; Dependabot or Renovate~~ (decided: ESLint + Prettier, one CI job, Dependabot) | 01 |
| Source and licence of the district/upazila/thana dataset; whether to use Vendure provinces for districts; rounding policy details | 02 |
| How names map to Vendure's first/last name fields; guest checkout for registered phones | 03 |
| Order number format; whether "New" maps to Vendure's PaymentAuthorized | 04 |
| How historical WooCommerce orders are stored (real Vendure orders vs a read-only legacy table) | 21 |
| SMS provider | 23 |
| Search engine for Bangla (Vendure's default vs a custom pg_trgm strategy) | 13 |
| Live stock and price checks on cached product pages, or purges only | 17 |
| Ansible vs plain scripts; OS version | 36 |
| Central system stack | 38 |
| Artifact signing tool and storage | 39 |
| Log, metrics and error-tracking stack | 41 |
| Worker in-process vs separate; CDN or BDIX; PgBouncer | 42 |
