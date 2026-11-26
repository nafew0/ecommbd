# M6 · Merchant-ready admin

> Phases 23–31 · [Roadmap overview](README.md)
> **Exit criteria:** a merchant we set up by hand runs the whole store from our admin. Real SMS, staff with roles, the courier score and returns, coupons and the rest of the store controls a Boneek merchant expects are all there.

**Why this milestone comes first (2026-11-25).** Merchants are signed up by hand, through cold calls, with no marketing or self-serve signup yet. What they need first is a complete admin, not platform automation, so the server work moved to M8. Most of these phases were in the old M8 (public launch) or M12; the [renumbering table](README.md#renumbering-2026-11-25) gives their old numbers.

**If a merchant's store is already live** on a server we set up by hand (for example store1.ecomm.bd on host2), add the small part of phases 40 and 41 it needs now: nightly off-site backups with one restore drill, and an uptime check that alerts us.

---

## Phase 23 — SMS and email providers

| | |
|---|---|
| Milestone | M6 |
| Delivers | Order SMS and the COD code sent to real phones (P0); real emails for staff invites and password resets |
| Depends on | 10 |
| Size | S |

**Goal.** The messages phase 10 already prepares reach real people. Today the only SMS senders are "write to the log" and "send nothing".

**Added 2026-11-25** from what phase 10 left open (the user's call then: the provider is chosen later).

**Built 2026-11-25 (status: Review).** Provider: **Alpha SMS** (sms.net.bd), `SMS_DRIVER=alpha`; email: **ZeptoMail** recommended, Amazon SES as fallback, through the existing `SMTP_*` settings (see `docs/decisions.md`). Built: the `AlphaSmsDriver` (send, status, balance, delivery-report parsing) with the fallback to an unmasked send when the sender ID is refused; the store's API key encrypted in Settings → SMS; delivery status by a check every 5 minutes (each SMS is asked about up to 6 times over 24 hours) and by a webhook (`/bd-sms/delivery-report/<SMS_WEBHOOK_SECRET>`); the balance on the settings screen with a per-store warning level and a line in the bell; "Send a test SMS" and "Send a test email". Tested against a mock of Alpha's documented API (`apps/core/test/e2e/sms-provider.e2e-spec.ts`) and in the browser with the `log` driver.

Not done, and why:

- **The three "Done when" checks are open.** They need the real Alpha SMS account and key, a real phone and a real inbox: the user's check. Nothing here has been sent through the real provider.
- **The delivery-report webhook is unconfirmed.** Alpha publishes no callback, so the route reads the shape of its report API; ask Alpha's support whether a callback exists, its format, and the exact status words (only "Sent" is documented). The status check works without it.
- **The provider's addresses are not checked** on the webhook: Alpha publishes none. The secret in the address is the check.
- **Uptime** could not be compared: none of the three providers publishes a figure.

### Decide at start

- **SMS provider:** compare 2–3 Bangladeshi providers on API quality, delivery reports, masking (sender ID), price and uptime. Record the choice in `docs/decisions.md`.
- **Email provider (SMTP):** chosen for deliverability. The transport already reads the `SMTP_*` settings.

### Build

1. **One SMS driver** implementing `SmsDriver` (`send`, `getStatus`, `parseDeliveryReport`), chosen with `SMS_DRIVER`. Nothing that sends SMS changes.
2. **Provider keys per store**, encrypted, entered in Settings → SMS. Never logged.
3. **Delivery reports:** a webhook if the provider has one, otherwise a status check. Each message shows sent, delivered or failed.
4. **Balance:** shown on the SMS settings screen, and in the notification bell when it runs low (phase 63c left this out).
5. **Test buttons:** "Send a test SMS" and "Send a test email".

### Edge cases

- The provider is down: retry and mark failed, as phase 10 already does. Orders are never held up.
- The sender ID is not approved yet: send without masking, and say so on the settings screen.
- Bangla SMS use Unicode, so a part holds about 70 characters: the cost estimate counts parts.

### Security

- Keys are encrypted; OTP codes and full phone numbers are never logged.
- The delivery-report webhook checks a shared secret, and the provider's addresses if it publishes them.

### Tests

- The driver against a mock server: success, errors, timeouts and delivery reports (the contract test phase 10 left for this choice).

### Done when

- [ ] A real order on a test store sends the Bangla "order placed" SMS to a real phone, once.
- [ ] The COD code arrives within 30 seconds.
- [ ] A staff invite email lands in the inbox, not in spam.

### Not in this phase

The central SMS gateway with credits and a second provider to fall back on (46).

---

## Phase 24 — Staff roles, two-factor, sessions and activity log

| | |
|---|---|
| Milestone | M6 |
| Delivers | Staff accounts with roles (P1), activity log (P1), staff two-factor (architecture) |
| Depends on | 02, 04, 23 (SMS and email for invites and alerts) |
| Size | L |

**Built 2026-11-25 (status: Review).** Three new plugins (`bd-staff-auth`, `bd-staff`, `bd-activity-log`), call queues and the staff report in `bd-orders`, and the screens in the merchant admin. The decisions are in [decisions.md](../decisions.md) (the 2026-11-25 "Phase 24" rows) and the role table in [decisions/staff-permissions.md](../decisions/staff-permissions.md).

- **Built on the server:** the five roles made assignable, with the new permissions `ManageStaff`, `ExportData`, `ReadCustomerContact`, `ReadActivityLog`, `ReadStaffReport` and `ManageTracking`; custom roles from a fixed list; invitations by email or mobile (single-use, 48 hours); deactivate and reactivate; the last-owner rule; ownership transfer with re-authentication and a 24-hour window; TOTP two-factor with recovery codes and "remember this device"; the session list with 12-hour idle and 7-day limits; limits on wrong tries with a lock; SMS to the owner for a new device and a lock; customer phones and emails masked for roles without `ReadCustomerContact`; the append-only activity log with a hash chain, filters, CSV export and one-year retention; call queues (pick, unpick, pick limit) and the staff report. Tested in `bd-staff-auth`, `bd-staff`, `bd-activity-log`, `call-queue` and `staff-permissions` (the role table, cell by cell) e2e specs.
- **Built in the merchant admin:** the code step on the sign-in page; the forced setup screen; **My security** (`/admin/account/security`: two-factor with a QR code, recovery codes, sessions); **Settings → Staff** (`/admin/settings/staff`: staff, invitations, roles, "two-factor for all", ownership transfer); the join page (`/admin/invite/<token>`); **Settings → Activity log** (`/admin/settings/activity`); **Orders → My tasks** (`/admin/orders/tasks`) and **Staff report** (`/admin/orders/staff-report`); pick limit and unpick in Settings → Orders; a plain "your role can't open this" on any screen a role may not use. Browser spec: `tests/browser/staff.spec.ts`.
- **The activity log is in our admin, not Vendure's Dashboard** as the build list says: merchants never open the Dashboard.

**Not built, or built differently (for the owner to decide):**

- **Location is the IP address only.** There is no geo lookup, so the session list shows no city.
- **The lock notification is an SMS to the owner only.** The locked staff member is told on the sign-in page, not by SMS or email.
- **The ownership-transfer SMS is a notice, not a code to type.** The protection is the password (and code) and the 24-hour window.
- **No staff delete:** deactivate only.
- **No password reset for staff invited by mobile number** (they have no email). The owner deactivates and invites again.
- **What the activity log leaves out:** a settings change lists the names of the fields that changed, not the values; a product edit records the product's name only; a shopper's own checkout steps, bulk imports and anything done in Vendure's Dashboard are not recorded.
- **Names and street addresses are not masked for packers** (they are on the slip); phones and emails are.
- **The Packer still holds `UpdateOrder` and `BookCourier`**, and **the Manager can't change store settings**: both are earlier phases' decisions that differ from this phase's role list.
- **A lost two-factor device** is recovered by hand: the owner resets a staff member's two-factor; an owner without recovery codes needs support.
- **Two-factor enforcement needs `SECRETS_KEYRING`** and is off in development (`STAFF_2FA_ENFORCE`).
- **In the admin:** the recovery codes can be copied and printed but not downloaded as a file; the activity log's staff filter lists everyone only for whoever manages staff (a manager sees the people in the entries loaded so far); a custom role's summary is a count of its permissions; "Print" was checked on screen only, not on paper.

**Goal.** Owners give each staff member exactly the access they need. Every account is protected by a second factor, and every action is recorded.

### Build

1. **Roles** (defined in phase 02, now assignable), each a set of our permissions plus Vendure's:
   - **Owner:** everything, including billing, staff management, exports and dangerous settings.
   - **Manager:** all operations except billing, staff and exports.
   - **Order staff:**
     - orders, confirmation, printing, courier booking, incomplete orders
     - customer contact details (needed to call)
     - no sales totals, no settings, no exports
   - **Packer:** packed state, packing slips and stickers only; phone numbers partly masked.
   - **Marketing:** storefront editor, pages, landing pages, coupons, tracking settings and campaign reports. No customer contact details.
   - A **custom role** option for advanced owners.
2. **Staff management:**
   - invite by email or phone (single-use, 48-hour link), deactivate
   - **ownership transfer:** current owner re-authenticates, the new owner accepts, and there's an SMS confirmation and a 24-hour cancellation window
3. **Two-factor (TOTP):**
   - mandatory for owners and optional per store for other roles (a store setting can make it mandatory)
   - recovery codes (shown once, stored hashed)
   - "remember this device for 30 days" using a signed cookie
   - built into our admin's sign-in page (phase 02b) plus a custom authentication strategy step on the server
4. **Sessions:**
   - list of active sessions per user with device and approximate location; revoke one or all
   - idle timeout 12 hours, absolute 7 days
   - **new-device login alert** by SMS to the owner
5. **Brute-force protection:** limits per account and per IP, increasing delays, a temporary lock with notification. Error messages never reveal whether an account exists.
6. **Activity log** (Dashboard page):
   - **What's recorded:**
     - order transitions, price and stock changes, product edits
     - settings changes, staff changes
     - exports, logins, two-factor changes
   - who, what, before and after, when, from which IP and device
   - filters and export; retention 1 year
   - **Append-only**, even for the owner. Optionally, each entry stores a hash of the previous one, so tampering is detectable.

**Added after the Boneek check (2026-11-14):**

- **Call-staff queues:** a staff member "picks" new orders to call, with a pick limit per person (a store setting), an optional "unpick", and "My tasks" showing picked and new orders.
- **Staff report:** follow-ups done and pending per staff member.

### Edge cases

- **An owner loses their 2FA device without recovery codes:** support-assisted recovery (through the central system once phase 38 exists, by hand in Vendure's Dashboard before that) with identity checks (registered phone OTP plus business documents). It's a slow, logged process, because this is the classic social-engineering target.
- **A staff member leaves:** deactivation revokes all their sessions immediately.
- **Permissions changed while someone is logged in:** applied on their next request.
- **The last owner can't be removed or demoted** without a completed transfer.
- **Shared accounts:** discouraged in the UI, and new-device alerts make them visible.

### Security

- TOTP secrets are encrypted; recovery codes hashed; comparisons in constant time.
- Hidden UI never stands in for permissions: every API call checks permissions server-side, tested for each role.
- Activity log entries can't be edited or deleted through any API.

### Tests

- **Permission matrix:** an end-to-end test for every role × key action (about 60 combinations), allowed or denied.
- **Two-factor:** enrol, login, wrong code, recovery code use, remember-device expiry.
- Lockout and unlock; session revoke takes effect immediately.
- Activity log completeness for every recorded action type.

### Done when

- [ ] An owner invites order staff who can confirm and print orders, but can't see sales totals or export customers.
- [ ] Owners can't log in without two-factor.
- [ ] Every recorded action appears in the activity log, and nobody can delete it.

### Not in this phase

Single sign-on (not planned); our own staff's support access (50).

---

## Phase 25 — Couriers II: RedX, courier fraud check, returns and COD reconciliation

| | |
|---|---|
| Milestone | M6 |
| Delivers | RedX (P1); COD fraud check from courier data (P1); returns workflow and COD reconciliation (not in the spec, but every COD merchant needs them) |
| Depends on | 19 |
| Size | L |

**Goal.** Cover the third major courier, catch fake orders with courier history, handle returns properly, and show merchants whether couriers paid them everything they collected.

**Built 2026-11-25 (status: Review).**

*Built, part A:* the courier score card on the order page and in the confirmation queue (own-store history plus courier lookups, cached 24 hours per phone, `ReadRisk` only, one combined risk score); RedX (credentials, areas with the mapping queue, booking, bulk, polling and webhook, cancel); fraud-check lookups for Steadfast, Pathao and RedX, off by default; "your own courier" and Forces Courier booked by hand with charges per zone and a pickup branch; a default courier per zone or district (fixed, cheapest, best delivery rate); mock couriers runnable by env settings.

*Built, part B:* **Returned parcels** (scan or type a consignment ID, order number or return number; per item restocked at the branch it left or a chosen one, or damaged; reason; the courier's return charge; receiving twice changes nothing); **partial deliveries** (what was kept and the amount collected; status, COD payment, customer stats, profit and branch stock agree); **returns after delivery** (all items: the order becomes Returned by the new `Delivered → Returned` transition; some items: it keeps its status; a pending refund is recorded; the return window warns); **exchanges** (a linked replacement order with the delivery rule: free, usual or fixed); return and replacement **number prefixes**; **COD reconciliation** (CSV statements for Steadfast, Pathao, RedX and a generic layout, strict checks, matching by consignment ID, per-order expected, collected, charges, paid out and net revenue, the discrepancies queue with dispute, resolve, write off and dismiss, posting to phase 53's ledger, "settle COD when the payout is received"); **lost-parcel claims**; the permissions `ReadFinance` and `ManageReconciliation`. See [decisions.md](../decisions.md) (phase 25) and the Bangla help drafts `docs/help/bn/returns.md` and `reconciliation.md`.

*Not built or not verified:*

- The RedX contract and all three fraud-check lookups are built on assumed, unpublished API shapes against a mock, and wait for credentials and each courier's written permission. RedX's webhook is checked by a secret in its address only.
- The network score (phase 46) and smart assignment (phase 64). The queue asks for one score per card (not batched).
- **Payout statements by API:** none is built; no courier's payout API is documented well enough. The CSV column titles per courier are assumed and editable; the sample files are made up. Real statements from a merchant's panel are needed, so "a month of payouts reconciles automatically" is proven only against made-up files.
- A settled refund is not written to the ledger (phase 53 posts payments only): after paying a customer back, staff record the money going out by hand.
- An unknown statement line can't be attached to an order later; it can only be dismissed. A statement can't be un-posted.
- Partial delivery for an order sent in more than one parcel (our admin never makes one) is refused.
- The return window is a staff warning only; phase 27 shows it to shoppers. No SMS is sent for a return or an exchange.
- An exchange does not record the goods coming back by itself: staff use "Return items" on the original order.

### Decide at start

- Which couriers offer a "customer success rate" (fraud check) API today, and its terms of use.
- Courier payout statement formats (API or CSV) for Steadfast, Pathao and RedX.

### Build

1. **RedX driver:** location IDs mapped like Pathao's (sync, automatic match, manual mapping queue), booking, status sync, bulk.
2. **Courier fraud check:**
   - query courier success-rate APIs where available, cached per phone for 24 hours
   - combined with phase 11's own-store score (and phase 46's network score) in **one risk panel** in the confirmation queue
3. **Returns workflow:**
   - **Receiving:** a "returned parcels" screen; scan the barcode to receive.
   - **Per item:** restock or mark damaged, with a return reason and the courier's return charge recorded.
   - **Partial deliveries:** the customer kept some items; the amount collected is recorded.
   - **Exchanges:** a new order linked to the original, with delivery charge rules.
4. **COD reconciliation:**
   - Courier payout statements imported by API or CSV upload, and matched to orders by consignment ID.
   - **For each order:** expected COD vs collected vs paid out, minus courier charges (delivery fee, COD fee, return fee).
   - **A discrepancies queue:** missing payouts, short payments, unknown consignments.
   - **COD payments are settled when the payout is received** (or on delivery, per store setting).
   - Net revenue per order goes to reports (30).
5. **Default courier per zone** using simple rules (cheapest, or best delivery rate for that district from history). Full smart assignment is phase 64.

**Added after the Boneek check (2026-11-14):**

- **Courier score card on every order page:** the phone's total orders and delivery success rate. **Consider pulling it ahead of the pilot.**
- **Returns and replacements:** an order return screen with a return window (phase 27's setting), and replacements.
- **More couriers:** Forces Courier, and a "your own courier" option with its own charges per area (inside Dhaka, outside, suburbs; regular and express) and a pickup branch.

### Edge cases

- Statements with IDs that don't match any order (unknown consignment, listed for review).
- Partial payouts, several payouts for one order, and rounding differences of a taka.
- Disputes with the courier: an order is marked disputed, with notes.
- A parcel returned after it was marked delivered (rare): the order is reversed with staff confirmation.
- **Lost parcels:** a claim workflow with status.

### Security

- Payout files are validated strictly (types, sizes, formats), and uploads go through the same checks as other imports.
- Financial screens need `ReadFinance` (owner and manager by default). Every reconciliation action is recorded.
- Courier fraud data is shown only to staff and never to shoppers.

### Tests

- Reconciliation matching unit tests with real (anonymized) statement samples from each courier.
- Returns end to end: scan, restock and damaged, partial delivery, exchange.
- RedX contract tests and mapping coverage, as in phase 19.

### Done when

- [ ] A month of courier payouts reconciles automatically, with discrepancies listed.
- [ ] Returned parcels are received by barcode and restocked correctly.
- [ ] RedX bookings work; the risk panel shows courier history.

### Not in this phase

More couriers and smart assignment (64).

---

## Phase 26 — Merchandising extras: coupons, reviews, bulk edit, alerts and custom scripts

| | |
|---|---|
| Milestone | M6 |
| Delivers | Coupons (P1), product reviews (P1), bulk edit and CSV import/export (P1), low-stock alerts (P1), custom head/footer scripts (P1) |
| Depends on | 10, 14, 22 |
| Size | L |

**Built 2026-11-25 (status: Review).** Seven new plugins (`bd-coupons`, `bd-tags`, `bd-reviews`, `bd-quantity-offers`, `bd-bulk`, `bd-stock-alerts`, `bd-custom-scripts`), three add-only migrations, one new permission (`ImportProducts`). Decisions are in [decisions.md](../decisions.md) (rows "Phase 26") and [decisions/promotions.md](../decisions/promotions.md).

- **Part A, built:** coupons and automatic promotions (four types; minimum order, products/categories and first-order conditions; total and per-phone limits; Dhaka dates; whole-taka rounding per line; one coupon plus the best automatic offer plus free delivery); rate-limited, non-enumerable coupon entry at checkout (works without JavaScript) and in manual orders; coupon removal on order edit with a quote first; WooCommerce coupons in the same list with "Needs review"; customer tags (Fraud/New/Regular/VIP plus custom) and order tags with filters; draft orders; duplicate order. **Not built:** a coupon field on sales pages (sales-page orders take no coupon or automatic promotion); a lock across carts for per-customer limits; a list-row on/off switch.
- **Part B, built:** product reviews (SMS link after delivery, moderation queue with automatic holds, verified purchase, photos, product page list and rating, structured data, WooCommerce reviews with dates); quantity offers on the product page (pack price or percent, per-piece variation choice, product/category/all scope, dates, priority with coupons and automatic offers). **Not built:** the page builder's volume-offer element (still open in phase 61's status row); replies to reviews.
- **Part C, built:**
  - **Bulk edit** (Products → Bulk edit): price, old price, stock and status in a grid; all-or-nothing save of only the changed cells; stock through the catalog's adjustment ("recount"); a batch per save with before and after; undo of the last batch, skipping cells changed since.
  - **CSV:** product export and customer export (owner only, `ExportData`; byte-order mark; formula cells prefixed; placeholder emails left empty); product import with strict file checks, a dry-run preview, a background job with progress and a downloadable result, matching by SKU then slug, one cache purge at the end; a round trip is "no change". It saves through the product form's code, not Vendure's importer (see decisions).
  - **Low stock:** an alert quantity per variation or the store's (replacing the fixed 5); a daily digest to the owner by SMS and/or email, naming an item once until it is restocked; the home page list. "Continue selling when out of stock" is phase 05's pre-order switch renamed, and the product page now says "Available on order".
  - **Custom scripts** (Marketing → Custom scripts): `<script>`, `<noscript>` and `<meta>` only, parsed strictly and stored as structured entries; loaded after the page is interactive by a 0.4 KB loader; the CSP allows exactly the listed domains and each inline script's hash, and is unchanged without scripts; safe mode; never in the admin or previews; on the cart and checkout pages only when the owner allows it; the admin shows the estimated speed cost.
  - **Part C, not built:** an order export; images in the product CSV (and cost); a bell item for low stock; `?safe-mode=1`; the console-error count from real-user reporting (the roadmap's edge case for a broken script: the storefront still renders, but nothing is counted); per-directive domain lists (one list serves script, connect, img and frame sources); "Frequently Bought Together" (only a candidate in the roadmap's table).

**Goal.** The everyday tools merchants expect, without breaking the speed budget or opening security holes.

### Build

1. **Coupons and automatic promotions:** a simplified UI on top of Vendure promotions.
   - **Types:** fixed amount or percentage off the order, free delivery, and buy X get ৳Y off.
   - **Conditions:** minimum order, specific products or collections, first order only.
   - **Usage limits:** total and **per customer, by phone**.
   - **Dates** in Dhaka time.
   - **Stacking rule:** at most one coupon, plus automatic promotions.
   - **Rounding** to whole taka per the money rules.
   - A coupon field at checkout and in manual orders. Imported WooCommerce coupons appear here.
2. **Reviews:**
   - **What a review holds:** rating, text, optional photos (through the image pipeline), display name, and the phone (never shown).
   - **"Verified purchase" badge** only when linked to a delivered order.
   - **Collection:** an SMS link after delivery (phase 10 template) opens a short review form; no login needed, using a single-use token.
   - **Moderation queue:** approve, reject, spam; and auto-hold for links or profanity (Bangla and English lists).
   - **Display** on product pages, plus **AggregateRating** in JSON-LD (only from approved real reviews).
   - Imported WooCommerce reviews shown with their original date.
3. **Bulk edit:** a spreadsheet-like grid for price, compare-at price, stock and status across many variants, with an undo of the last bulk change.
4. **CSV import and export** for products, using Vendure's importer:
   - Imports run as background jobs with a dry-run preview.
   - Exports are UTF-8 with BOM and protected against CSV injection.
5. **Low-stock alerts:**
   - a threshold per variant or a store default
   - a daily digest to the owner by SMS or email
   - a home widget
6. **Custom head/footer scripts:**
   - **What's allowed:** `<script>`, `<noscript>` and `<meta>` tags only.
   - **Speed:** loaded **after the page is interactive**, and the Dashboard shows an estimated speed cost.
   - **CSP:** the merchant lists the domains their scripts need, and the storefront's CSP allows exactly those.
   - **Safe mode:** one switch disables all custom scripts instantly.
   - **Where scripts run:** never in the Dashboard. On checkout only if the merchant explicitly allows it, with a warning.

**Added after the Boneek check (2026-11-14):**

- **Customer tags:** Fraud, New, Regular, VIP and custom tags, shown on orders and usable as a filter.
- **Orders:** draft orders, duplicating an order, and order tags (left from phase 63c).
- **Volume offers on the product page (quantity breaks):**
  - options like "1 piece / 2 pieces / 4 pieces" with a price, a badge and a default choice
  - a variation choice per piece
  - applies to one product, some categories or all products, with active dates
  - reuses the sales-page packs (phase 16)
- **Stock alert quantity** per product, and "continue selling when out of stock".

### Edge cases

- **Coupons:**
  - **Brute-force guessing of codes:** rate limit `applyCouponCode` per session and per phone; responses don't reveal near-misses.
  - **Percentage discounts producing paisa:** rounded to whole taka.
  - **Overlapping promotions:** priority rules, written down and tested.
- **Reviews:** spam and abuse in Bangla (moderation lists); a merchant writing fake reviews (allowed but never marked verified); photos with personal data (EXIF stripped by phase 09).
- **CSV:** Bangla text with commas, quotes and line breaks; very large imports run as background jobs with progress.
- **Custom scripts:** a broken script (the storefront still renders, and the Dashboard shows a console-error count from real-user reporting); a script trying to read checkout fields (warned about, and checkout is excluded by default).

### Security

- **XSS:** reviews are plain text only, with photos through the image pipeline.
- **CSP:** custom scripts get nonce- or hash-based CSP entries and are never injected into the Dashboard.
- **CSV import:** validated per field; imports need `ImportProducts` permission.
- **Coupons:** codes are never listed publicly or enumerable.

### Tests

- Promotion calculation matrix, covering rounding and stacking.
- Review flow from SMS link to moderation to display, plus JSON-LD.
- CSV round trip with Bangla, opened in Excel; CSV injection test.
- CSP behaviour with and without custom scripts; safe mode.
- Budgets: custom scripts are excluded from the first-party JS budget but measured and shown.

### Done when

- [ ] Every P1 merchandising feature above works end to end.
- [ ] Performance budgets still pass with custom scripts off; with them on, the Dashboard shows the speed cost.

### Not in this phase

Loyalty points, gift cards (later).

---

## Phase 27 — Store controls

| | |
|---|---|
| Milestone | M6 |
| Delivers | Maintenance mode, hide from search engines, VAT %, more number prefixes, invoice logo, storefront switches |
| Depends on | 12, 06, 17 |
| Size | M |

**Built 2026-11-26 (status: Review).** New plugin `bd-store-status`, one add-only migration (`store-controls`: hard purges), no new permission or environment setting. Decisions are in [decisions.md](../decisions.md) (rows "Phase 27").

- **Built:**
  - Maintenance mode in Online store → Store status: a "back soon" page (503 with `Retry-After`, no script, Bangla and English, the store's name or logo, a message and "back by" time). Cart and checkout are closed; thank-you and tracking pages stay open.
  - A staff preview link: a random token, a cookie, `private, no-store`, passed by Varnish, renewable by the owner.
  - Hide from search engines: `noindex, nofollow` meta and header, robots.txt `Disallow: /`, warnings on the screen and the home page.
  - Both purge the whole store hard, again 10 s later, and Varnish keeps the "back soon" page only 10 s. Checked against the real Varnish image: no stale page either way, robots.txt and meta within seconds.
  - VAT rate on invoices and receipts ("VAT included", products after discounts, whole taka half up).
  - A separate invoice logo through the image pipeline.
  - Storefront switches in the theme: cart drawer or cart page, breadcrumbs, back to top (CSS only).
  - A reason required for returns after the return window.
- **Already there:** order, return and replacement number prefixes (phases 04 and 25; tests now show earlier numbers stay); the return window (phase 25).
- **Not built:**
  - Showing the return window to shoppers.
  - A block on the Shop API during maintenance (a direct API client could still order).
  - A rate limit on the preview-token check (the token can't be guessed).
  - VAT on delivery, VAT per line, the store's BIN and the Mushak 6.3 invoice.
  - A logo on the 80 mm receipt.
  - A Bangla help draft, and the hard purge in `docs/runbooks/storefront-cache.md`.
- **Verified:** the full `npm run test:speed` (Lighthouse) runs after phase 29; here only its new maintenance test ran, through Varnish.
- **Done when:** both items are demonstrated (real Varnish run; browser spec `tests/browser/store-controls.spec.ts`, desktop and phone, Bangla).

**Goal.** The small store settings competitors have, done properly.

### Build

1. **Maintenance mode:** a "we'll be back soon" page that is cached correctly (phase 17 purges it) and returns 503 with Retry-After. Staff with a preview link still see the store.
2. **Hide from search engines:** `noindex` plus a `robots.txt` change, with a warning, for the whole store.
3. **VAT %:** prices include VAT by default, as is usual in Bangladesh. It is shown on invoices.
4. **Number prefixes:** order, order return and replacement (the other prefixes are in phase 55).
5. **Invoice logo,** separate from the store logo.
6. **Storefront switches:** cart drawer or cart page, breadcrumbs, back-to-top button. These become simple theme settings.
7. **Return window in days:** used by returns (phase 25).

### Done when

- [ ] Maintenance mode can be switched on and off without stale pages anywhere.
- [ ] Turning on "hide from search engines" is visible in `robots.txt` and on every page within a minute.

---

## Phase 28 — Order confirmation services I

| | |
|---|---|
| Milestone | M6 |
| Delivers | An order limit per device; address clean-up for free-text addresses |
| Depends on | 11, 21 |
| Size | M |

**Built 2026-11-26 (status: Review).** Phase 11's `fraud-guard` was extended, plus a new plugin `bd-address-check` and one add-only migration (`order-confirmation`). Optional environment settings `ADDRESS_AI_*`; no new permission. Decisions are in [decisions.md](../decisions.md) (rows "Phase 28").

- **Built:**
  - **Order limit per device:** a first-party device ID (cookie plus localStorage, kept in step by the checkout script, set by the server without JavaScript) on the checkout and sales pages. The core keeps only a keyed hash on the order. N orders in X hours (default 3 in 24; Settings → Fake-order protection) are refused with phase 11's message; staff orders are not limited. The privacy policy template says so (store-defaults step `privacy-device-id`). The storefront now shows the core's own refusal messages, phase 11's included.
  - **Address clean-up:** `matchAddress` in bd-geo (Bangla, Banglish, misspellings, Bangla digits, district from a unique thana, shared names at low confidence, "Sadar", a tidy street line), with an OpenRouter AI fallback for what the rules can't place (address text only, checked against bd-geo, at most medium confidence). The order page has a "Check the address" card (use, change then save, or dismiss); confirming runs the address checks, leaves the delivery charge, and writes old and new to the history. The orders list has an "Address needs checking" filter.
  - **Measuring:** `npm run measure -w @ecommbd/bd-geo` on a made-up sample of 200 messy addresses: 100% district, 96.5% district and thana. On the 12 street lines of a store copy's web orders (read-only, kept outside the repo), the rules suggested a place for one (right) and nothing for the other 11, which name no place.
- **Not built or not verified:**
  - Courier address strings: no courier API we use returns one.
  - Imported orders reach real orders only with a resolved address (phase 21), so in practice the panel serves web and phone orders.
  - "Right for at least 90% of 200 real imported addresses" is open: no imported orders on this machine.
  - The AI fallback has run only against a mock.
  - A direct API client sending no device ID isn't limited.
  - A Bangla help draft; an activity-log entry for address fixes (order history only, like order edits).
- **Done when:** the device limit stops repeat test orders from one browser, even after clearing its cookies, while a fresh browser orders (`tests/browser/order-confirmation.spec.ts`, desktop and phone, English and Bangla). The 90% line waits for real imported addresses.

**Goal.** Fewer fake and undeliverable orders before anyone picks up a phone.

### Build

1. **Order limit per device:** a first-party device ID (a cookie plus a localStorage value). Up to N orders per device in X hours, with the same message as phase 11's limits. Disclosed in the privacy policy.
2. **Address clean-up:**
   - for addresses typed as free text: imported orders (21), phone orders, and the courier's own address strings
   - suggests the district, thana and a tidy street line
   - staff must confirm the suggestion; nothing is changed silently
   - rule-based matching on bd-geo first; an AI model only as a fallback, sending no personal data beyond the address text
   - every change is recorded in the order timeline

### Done when

- [ ] The device limit stops repeat test orders from one browser.
- [ ] Address suggestions are right for at least 90% of a sample of 200 real imported addresses.

---

## Phase 29 — Product depth II: variation matrix and media library

| | |
|---|---|
| Milestone | M6 |
| Delivers | More than one kind of variation per product, with a matrix editor; a media library |
| Depends on | 09, 55 |
| Size | M |

**Built 2026-11-26 (status: Review).** Part A, store kinds of variation and the matrix editor, is in `bd-catalog`. Part B, the media library, is a new plugin `bd-media`. Two add-only migrations (`variation-kinds`, `media-library`), a new store-defaults step (`variation-kinds`), and no new permission or environment setting. Decisions are in [decisions.md](../decisions.md) (rows "Phase 29").

- **Built (part A):**
  - Store kinds (Products → More → Kinds of variation): add, rename in Bangla and English, reorder options, see product counts. A kind in use can't be deleted.
  - Up to three kinds per product, from the store's list or the product's own.
  - The matrix editor: rows × columns on wider screens, sections and a list on a phone. Each combination can be switched on or off. Bulk price and stock for all, a row or a column.
  - Old single-kind products work unchanged, with no data migration.
  - A second kind added after a sale keeps the sold variation's ID, stock, price and order.
  - A storefront picker with one control per kind; it works without JavaScript.
  - CSV with two or three kinds. WooCommerce global attributes go into store kinds, with no duplicates on re-import.
  - Fixed: an imported product with one local attribute lost its variation IDs on an unchanged save, and a product with two groups couldn't be saved.
- **Not built (part A):**
  - Choosing which kind is rows: the order is fixed (the product's own lists, then store kinds).
  - A choice per kind on sales pages: they keep a flat list.
  - Three kinds have only unit tests.
- **Verified (part A):** `variation-matrix.e2e-spec.ts`; `tests/browser/variation-matrix.spec.ts` (desktop, phone, Bangla); size-limit (the product page's own script is 695 B gzipped).
- **Built (part B):**
  - Products → More → Media library: every uploaded picture, with search (file name and description, Bangla too), a "Not used" tab, paging, and upload through phase 09's pipeline. Each picture's details show its size, upload time, description and where it is used.
  - The description (alt text, Bangla and English) is kept on the picture and used as the storefront's `alt` wherever the place has none of its own.
  - One "Upload new / From library" picker on the product form (variation photos too), the page editor and sales pages.
  - Delete asks first and lists where the picture is used, then takes it off those places. Logos are refused.
- **Already there (part B):** phase 09's upload checks, WebP sizes and 7-day clean-up; Vendure's asset permissions on every role.
- **Not built (part B):**
  - The page editor's checklist still suggests a description for an Image element whose picture already has one.
  - The store logo, favicon, invoice logo, brand logos and category images keep the plain upload button.
  - Uploading several files at once.
  - Removing a deleted picture from earlier published versions of a page.
  - A Bangla help draft.
- **Verified (part B):** `media-library.e2e-spec.ts` and the permissions matrix; `tests/browser/media-library.spec.ts`. It uploads a picture once, uses it on a product and a sales page, checks the storefront's `alt` in both languages, and shows the delete warning, on desktop and phone in Bangla.
- **Speed (`npm run test:speed`, after both parts):**
  - All size-limit checks pass; the product page's own script is 693 B gzipped.
  - Lighthouse, three runs each:
    - product page: performance 100, LCP about 1.2 s, CLS 0, TBT 0, 14.8 KB of JavaScript in 9 files (budget 30 KB);
    - sales page: performance 100, LCP 1.4–1.5 s, CLS 0, TBT 0, 11.3 KB of JavaScript.
  - The cache, warm-up, outage-grace and hard-purge checks pass.

**Goal.** A size × colour product is set up on one screen, and every uploaded picture can be found and reused. Boneek has both.

**Added 2026-11-25** from what phase 55 left out (items 1 and 5 there).

### Build

1. **Variation kinds:**
   - more than one kind per product (for example size × colour), from shared variation kinds kept at store level (Vendure option groups)
   - a matrix editor with bulk price and stock
   - today's single-kind products keep working without changes
   - WooCommerce products with several attributes import into the same shape
2. **Media library:**
   - every uploaded picture in one place, with search
   - reuse across products, pages and sales pages
   - the alt text kept with the picture
   - it reuses phase 09's pipeline; deleting a picture that is in use asks first

### Edge cases

- A combination that doesn't exist (for example XL in red) can be switched off.
- Adding a second kind to a product that already sold: existing variants keep their stock, price and order history.
- Long Bangla option names in the matrix on a phone.

### Done when

- [ ] A size × colour product is created, sold and imported from WooCommerce correctly (phase 55's open item).
- [ ] A picture uploaded once is used on a product and a sales page without uploading it again.

### Not in this phase

Product bundles and kits; digital products.

---

## Phase 30 — Reports and analytics

| | |
|---|---|
| Milestone | M6 |
| Delivers | Reports: sales by day/product, delivery success rate, returns (P1) |
| Depends on | 16, 19, 25 |
| Size | M |

**Built 2026-11-26 (status: Review).** New plugin `bd-reports`, one add-only migration (`reports`: three summary tables, the order's landing page, two indexes), a new store-defaults step (`reports-permission`), a new permission `ReadReports`, and no new environment setting. Decisions are in [decisions.md](../decisions.md) (rows "Phase 30").

- **Built:**
  - Reports (its own menu item) with nine tabs: Sales, Products, Orders, Delivery, Campaigns, Customers, Usage, Speed and Finance. Each has tiles, a chart or ranking, a table and "How this is counted".
  - One period for every tab: 7, 30 or 90 days, this month, last month or custom dates (up to 366 days), in Dhaka time. Weeks start on Saturday.
  - Delivered revenue by campaign, by sales page and by the first page visited (recorded from now on).
  - "Include WooCommerce orders" switch (shown only when the store has imported orders); an imported order turned into a live one counts once.
  - "Update now", figures refreshed every 5 minutes, CSV export of every tab (needs `ExportData`, recorded in the activity log).
  - Staff report: median time to confirm.
  - Marketing sees reports without Finance or export; order staff and packers see none.
- **Changed from the phase text:** one summary row per order instead of daily tables (a late status change rewrites one row; a backfill gives the same numbers by construction).
- **Measured:** on 100,000 orders plus 10,000 imported ones, the first backfill took 16 s and every report answered in under 170 ms for 366 days.
- **Not built:** a chart on the Speed tab (it has tiles and a table); a custom report builder; moving the home dashboard and profit and loss onto the new period bar.

**Goal.** Owners see the numbers that matter for a COD business, instantly, including the one that changes ad spending: **revenue from delivered orders by campaign**.

### Build

1. **Pre-aggregated daily tables**, updated by jobs (and backfilled), so reports stay instant on large stores.
2. **Reports** (Dashboard, Dhaka time, CSV export):
   - **Sales:** by day, week and month; by product, variant and collection; average order value; COD vs prepaid.
   - **Orders:** by status; cancellations by reason (the fake-order rate).
   - **Delivery:** success rate overall, by **district** and by **courier**; return rate and reasons.
   - **Campaigns:** UTM and landing page → orders, delivered orders and **delivered revenue** (true return on ad spend for COD).
   - **Customers:** repeat-customer rate; incomplete-order recovery rate.
   - **Staff:** confirmations per person and time to confirm (owners and managers only).
   - **Usage:** SMS by day and type.
   - **Speed:** the real-user speed data from phase 17 (p75 LCP, INP, CLS) per page type.
   - **Finance:** net COD after courier charges (from phase 25).
3. **Light charts,** loaded only on report pages.
4. **Toggle** to include or exclude imported legacy orders.

**Added after the Boneek check (2026-11-14):** the profit and loss report comes from phase 53, so it needs cost per item (51). If 41 ships first, it shows sales only and adds profit later.

### Edge cases

- **Timezone boundaries:** all aggregation in Dhaka time.
- **Late status changes** altering past days (an order delivered a week later): affected days are recomputed in a rolling window.
- **Adjustments:** refunds, partial deliveries and returns change revenue figures correctly.
- **Scale:** stores with 100,000+ orders still load reports in under a second.

### Security

- Reports need `ReadReports`; the staff report is owner and manager only; exports are recorded.

### Tests

- Aggregation correctness against fixture stores with known answers.
- Backfill after a deploy produces identical numbers.
- Performance on a 100,000-order fixture.

### Done when

- [ ] An owner sees "delivered revenue by campaign, last 30 days" and "delivery success by district" in under a second on a store with 20,000 orders.
- [ ] Every report matches the fixture answers.

### Not in this phase

Custom report builder and data warehouse (later).

---

## Phase 31 — Marketing integrations and product feeds

| | |
|---|---|
| Milestone | M6 |
| Delivers | GA4, TikTok Pixel + Events API, Google Tag Manager (P1); Meta catalog feed (P1) |
| Depends on | 20 |
| Size | M |

**Built 2026-11-26 (status: Review).** New plugin `bd-marketing` (with `meta-capi` refactored to share the Purchase trigger and the `/bd-events` intake), one add-only migration (`marketing`: two tables and four hidden order columns), a new environment setting `FEEDS_DIR`, and no new permission (`ManageTracking` covers it). Decisions are in [decisions.md](../decisions.md) (rows "Phase 31").

- **Decided at start:** Meta's catalog takes JPEG or PNG only, so both feeds link JPEG pictures. Feeds are rebuilt within 10 minutes of a product change and every night, and always served from the last good file.
- **Built:**
  - TikTok Pixel + Events API: every storefront event and Purchase from the server with the same `event_id` as the browser pixel; user data hashed as TikTok specifies; a refused token holds sending and warns the merchant.
  - GA4: the browser tag (optional, loaded after the page is idle or touched) and one `purchase` per order through the Measurement Protocol. The browser tag never sends `purchase`.
  - Google Tag Manager: container ID, loaded after idle or first touch, with a speed warning; ecommerce events are pushed to the `dataLayer`.
  - One Purchase trigger (placed, confirmed or delivered) for Meta, TikTok and GA4.
  - Product feeds: Meta catalog and Google Merchant Center (RSS 2.0 with `g:`), IDs matching `content_ids`, a secret link by default or public, streamed building, products without a picture or price left out and listed.
  - Admin: Marketing → "TikTok and Google" (settings, test events, event log) and Marketing → "Product feeds".
- **Changed from the phase text:** `item_group_id` is `p-<product ID>` (Meta requires group IDs to differ from item IDs); out-of-stock items stay in the feed as "out of stock"; the script hosts are added to the CSP only while that platform's browser script is on, and GTM tags with inline code (Custom HTML) are blocked.
- **Measured:** feeds for 4,002 variations built in under a second (3 MB each). The tracker script grew from 1.7 kB to 2.0 kB; the new platforms' code is its own 1.4 kB file, loaded only by stores that use them.
- **Not built or not verified:**
  - Nothing has been checked against a real TikTok Pixel, GA4 property, GTM container or Meta catalog: all tests use mock servers. Both "Done when" boxes need real accounts.
  - Bangladesh is not a Google Merchant Center country today; the screen says so.
  - Feed links open the product page, not the chosen variation (product addresses have no variation parameter).
  - Sale price comes from the old price only, not from automatic offers. No GTIN or MPN is sent.
  - A saved token or secret can't be deleted, only replaced.
  - Live servers: Nginx must route `/feeds/` to the core and keep the `token` out of access logs (the manual deploy runbook's location list needs `feeds`).

**Goal.** The other ad and analytics platforms merchants use, with the same deduplicated server-side approach as Meta, plus product feeds for dynamic ads.

### Decide at start

- Whether Meta's catalog accepts WebP images today. If not, generate a JPEG size for feeds only.
- Feed refresh method: regenerated on change and cached, or on a schedule.

### Build

1. **GA4:** the gtag script loaded after the page is interactive (optional), plus **Measurement Protocol** server events for purchases, deduplicated, using the same Purchase trigger as Meta.
2. **TikTok Pixel + Events API:** server-side events with `event_id` deduplication and normalization like Meta's; the same trigger setting.
3. **Google Tag Manager:** container ID field, loaded after interaction, with a clear speed warning (GTM often loads many scripts).
4. **Product feeds:**
   - **Meta catalog** (XML or CSV):
     - **Identity:** `id` matching `content_ids` from phase 20, `item_group_id` for variants.
     - **Listing:** title, plain-text description, link, image link, brand.
     - **Stock and price:** availability, condition, price in BDT, sale price.
   - **Google Merchant Center** feed with the required fields.
   - **Feed URLs** contain a secret token (or are public, per merchant choice); regenerated on product changes and cached.
5. **Campaign data** is ready for phase 30's reports.

### Edge cases

- Products without images (excluded, and listed in the Dashboard); Bangla titles (allowed); very large catalogues (streamed generation).
- Out-of-stock items, discounted items, and disabled products (excluded).
- Feed fetches by platforms during a release: always served from the last good copy.

### Security

- Tokens for GA4 and TikTok are encrypted per store.
- Feeds contain no personal data; private feed URLs are unguessable.

### Tests

- Feed validation against each platform's spec (XML schema and required fields).
- Deduplication tests for TikTok and GA4, matching phase 20's.

### Done when

- [ ] Meta's catalog ingests the feed without errors.
- [ ] TikTok and GA4 purchases are deduplicated and respect the Purchase trigger.

### Not in this phase

More ad networks (later, on demand).
