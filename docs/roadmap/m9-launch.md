# M9 · Public launch

> Phases 45–50 · [Roadmap overview](README.md)
> **Exit criteria:** every P1 feature in the spec is done, a new merchant goes from signup to first order without our help, and the launch decision (phase 50) passes.

The pilot (phase 44) will reshuffle priorities. Re-read each phase against the pilot retrospective before starting it.

**Renumbered 2026-11-25:** this was M8. The merchant-facing phases of the old M8 moved to M6 and M7; what is left here is what self-serve signup and a public launch need.

---

## Phase 45 — Simple admin: Bangla review, mobile and onboarding

| | |
|---|---|
| Milestone | M9 |
| Delivers | Admin in Bangla, reviewed by real merchants (P1); onboarding for new merchants; mobile polish |
| Depends on | 24 |
| Size | M |

**Goal.** A merchant who reads only Bangla, and has never used WooCommerce, runs the whole business from the admin on a phone without training.

**Change of plan (2026-10-21).** This phase used to reskin Vendure's Dashboard to look like WooCommerce. Our partner asked for a simpler admin instead. So we build our own from phase 02b, modelled on [reference-bd-admin.md](../research/reference-bd-admin.md), and each phase adds its own screens. This phase reviews and polishes the whole admin before public launch.

### Decide at start

- **Who tests:** 5 merchants, at least 2 who read only Bangla and at least 2 coming from WooCommerce.
- **Which words change** after a native-speaker merchant reviews [glossary.md](../glossary.md).

### Build

1. **Simplicity pass** over every screen:
   - remove or fold away fields nobody used during the pilot (phase 44 notes)
   - keep advanced fields under a collapsed "More"
   - one main action per screen
2. **Home dashboard** (finishing phase 04's widgets):
   - orders and revenue for today, 7 days and 30 days (Dhaka days)
   - waiting for confirmation, incomplete orders, low stock, the latest 5 orders
   - shortcuts: Add product, Phone order, New sales page
3. **Words:** every label checked against the reviewed glossary, in both languages. Merchant words, not Vendure's: Categories (not collections), Coupons (not promotions), Staff (not administrators).
4. **Mobile pass** for what owners do on phones: confirm orders, order detail, phone order, incomplete orders, verify payments, add a product, home dashboard.
5. **Onboarding checklist** on the home page, with progress:
   - add logo
   - add first product
   - set delivery charges
   - choose payment methods
   - connect a courier
   - connect the Pixel
   - make a sales page
   - connect a domain
   - place a test order
6. **Help links** on each screen (pointing to the Bangla help center, phase 50), and "What's new" from phase 39.
7. **Bangla digits** option for numbers, money and dates in tables and charts.
8. **"Coming from WooCommerce?"** help page that maps WooCommerce menus and words to ours.

**Added after the Boneek check (2026-11-14):** a learning centre of short Bangla tutorial videos, and a "How to" video slot on empty screens (orders, products, couriers, sales pages).

### Edge cases

- Missing translations fall back to English, never to a blank or a raw key.
- Bangla digits shown in tables, while inputs still accept both.
- Long Bangla strings checked at phone and desktop widths.
- A later phase adds strings: a CI report lists any string missing in either language.

### Security

- Hiding a menu isn't security. The server's permission checks (phase 24) block hidden areas for each role, and tests confirm it.
- Our admin doesn't link to Vendure's Dashboard. A merchant who opens it anyway sees only what their role allows.

### Tests

- Translation coverage: every admin string exists in both languages, enforced in CI.
- Playwright at phone width for the key screens, in Bangla.
- Layout overflow checks with long strings.
- **Merchant test:** 5 merchants each complete 10 common tasks without training, timed:
  - add a product with variations
  - confirm an order
  - enter a phone order
  - recover an incomplete order
  - book a courier
  - print invoices
  - make a sales page
  - change delivery charges
  - find an order by phone
  - add a staff member

### Done when

- [ ] In the merchant test, each merchant completes at least 9 of 10 tasks without help.
- [ ] A Bangla-only tester completes a day of operations from a phone without English: confirm, print, book, verify payment and recover incomplete orders.
- [ ] Every admin string exists in Bangla and English.

### Not in this phase

The help center content (50), the native mobile app (67), translating Vendure's own Dashboard (not needed: only our team uses it).

---

## Phase 46 — Central SMS gateway and fraud network

| | |
|---|---|
| Milestone | M9 |
| Delivers | SMS through the platform with per-store credits (P0 note and P1); cross-store COD fraud score (P1) |
| Depends on | 10, 11, 23, 38 |
| Size | L |

**Goal.** SMS go through the platform with accurate per-store credits and a failover provider. Merchants also benefit from a privacy-preserving shared signal about phones that repeatedly refuse COD deliveries.

### Build

1. **Central SMS service:**
   - a primary and a **failover** provider
   - sender ID management (each store's own masking ID if approved, otherwise the platform's)
   - delivery reports, plus a **credit ledger** per store (purchase through phase 47; consumption by segment)
   - an "SMS log" page per store in the Dashboard
2. **Store driver switch:** phase 10's interface gets a "central" driver. Stores move to it with a setting, and no caller changes.
3. **Fraud network:**
   - **Reporting:** stores report outcomes (delivered, returned, cancelled as fake) with the phone over the signed store API (phase 38).
   - **Central never stores raw phones.** It stores an **HMAC-SHA256 of the phone with a secret key ("pepper")** held only by central. Plain hashes wouldn't be enough: Bangladesh's phone-number space is small enough to brute-force every number.
   - **Aggregation:** counts with time decay (recent behaviour matters more).
   - **Anti-poisoning:** outcomes confirmed by a courier count fully; manual "fake" flags count less; stores reporting unusually high return rates are down-weighted and reviewed.
   - **Score API:** a 0–100 score with counts (delivered, returned, refused) and **no store names**.
   - **Data retention** (for example 24 months), plus a dispute process so a shopper can ask for review or removal.
4. **Risk panel:** the confirmation queue (phase 04) and phase 25's panel show the network score alongside the own-store and courier data.
5. **Privacy assessment** documented, and terms updated (phase 49) to describe the network to merchants and shoppers.

### Edge cases

- **Central is down:** SMS waits in each store's outbox; fraud scores are skipped, with "network score unavailable" shown, and never block an order.
- **Failover duplicates:** idempotency keys stop the same SMS going through both providers.
- **Pepper rotation:** hashes can't be recomputed without raw phones, so peppers are versioned. New reports use the new pepper while lookups check both during a transition window.
- **Recycled numbers:** time decay limits the effect of an old owner's history.
- **Malicious store poisoning a competitor's customers:** anti-poisoning weighting and anomaly review.

### Security

- No raw phones in central's database or logs.
- Score responses reveal no store identities and no order details.
- Strict per-store authentication, rate limits and quotas on both services.
- Credit ledger changes are append-only and audited.

### Tests

- Credit ledger accounting under concurrency (no negative balances, no double spending).
- Score aggregation with time decay; a poisoning simulation stays within bounds.
- SMS failover with duplicate suppression.
- A test confirming central never stores a raw phone.

### Done when

- [ ] Stores send SMS through central with accurate per-store credits, and failover works.
- [ ] A phone with returns at other stores shows a network score in the confirmation queue.
- [ ] The privacy assessment is written.

### Not in this phase

Buying credits with real money (47).

---

## Phase 47 — Plans, billing and limits

| | |
|---|---|
| Milestone | M9 |
| Delivers | Subscription billing with bKash or card (P1); SMS credit purchase |
| Depends on | 38, 46 |
| Size | L |
| Needs | Accountant advice on VAT and invoicing (lead-time item); your pricing decision (spec section 8) |

**Goal.** Merchants subscribe, pay and buy SMS credits in Bangladeshi ways. Limits are enforced gently (never blocking a shopper's checkout), and unpaid stores are suspended without losing data.

### Decide at start

- **Plans and limits** (spec section 8): products, orders per month, staff, storage, features (custom domain, two Pixels…).
- **Recurring payments:** check whether bKash's agreement-based tokenized payments can charge automatically. If not, send a payment link each cycle.
- **Proration policy:** keep it simple, for example charging the difference immediately on upgrade.

### Build

1. **Plans and entitlements** (central): plan definitions, entitlements sent to stores (cached for 7 days), plus soft-limit behaviour:
   - **Never block checkout.**
   - Over a limit, the merchant gets a warning, then a grace period, then an upgrade prompt. Adding products is blocked when over the product limit; orders always flow.
2. **Billing** (central):
   - **Invoices:** monthly or annual, in BDT, with VAT handled per the accountant's advice, as HTML/PDF in Bangla and English, plus receipts.
   - **Payment:** **bKash** (automatic where possible, otherwise a link) and **SSLCommerz cards**, with the platform's own gateway accounts.
   - **Trials, launch coupons**, and a "free migration" flag.
3. **SMS credit purchase:** packs bought through the same payment flow, credited to phase 46's ledger.
4. **Dunning:**
   - reminders by SMS and email at 7 and 3 days before, on the day, and 3 and 7 days after
   - a **14-day grace period**
   - then **suspension** (phase 37: storefront shows the suspended page, and the Dashboard keeps billing and export)
   - **instant reactivation** on payment
   - **never deletes data** because of non-payment, except after a long, clearly communicated period (stated in the terms)
5. **Merchant billing page** (Dashboard): current plan, usage against limits, invoices, payment methods, buy SMS credits, change plan.
6. **Finance admin** (central): revenue, MRR, failed payments, refunds, and manual adjustments (two-person approval for large ones, all audited).

### Edge cases

- **Payment confirmation:** succeeded but the webhook was lost (reconcile, as in phase 18); double charge (refund).
- **Plan changes:** a downgrade while over the new limits is refused with what to reduce, or allowed read-only for the extras (decide); a mid-cycle upgrade follows the proration rule.
- **Store lifecycle:** a store deleted with unpaid invoices; a suspension during an active sale (warnings well ahead, never a surprise).
- **Rounding and dates:** BDT whole amounts; billing day boundaries in Dhaka time.

### Security

- The platform's own gateway credentials live in central's secret store.
- Only the finance role sees billing data. Invoices can't be changed after issue; corrections are credit notes.
- No card data on our servers (hosted gateway pages).

### Tests

- Billing state machine (trial, active, past due, suspended, reactivated, cancelled) with every transition.
- Dunning schedule timing in Dhaka time.
- Entitlement enforcement in a store: soft limits behave; checkout is never blocked.
- Payment reconciliation and duplicate-payment refunds.

### Done when

- [ ] A store subscribes by bKash, receives invoices, buys SMS credits, gets suspended after the grace period, and reactivates instantly on payment.
- [ ] Hitting a plan limit never blocks a shopper's checkout.

### Not in this phase

Platform-level payments for merchants' own sales (68).

---

## Phase 48 — Self-serve signup, custom domains and onboarding

| | |
|---|---|
| Milestone | M9 |
| Delivers | Sign up and free subdomain (self-serve), custom domains (self-serve), self-serve migration wizard (P1); the public launch criterion |
| Depends on | 22, 37, 38, 39, 45, 47 |
| Size | XL (split into 48a signup + domains and 48b migration wizard if needed) |

**Goal.** A merchant finds Ecomm BD, signs up, connects a domain (or migrates from WooCommerce), and takes a first order **without talking to us**.

### Build

1. **Marketing site** at `ecomm.bd` (Astro, static, Bangla first, very fast):
   - features, pricing, the published speed comparison, the migration offer, the pilot case study
   - help and docs links, and signup
2. **Signup:**
   - phone OTP, email, store name and slug
   - slug availability with the reserved list, an offensive-words list (Bangla and English) and a homoglyph check
   - plan choice, and terms acceptance (recorded with version and time)
   - **Then:**
     - central triggers provisioning (phase 37) through the agent
     - the owner lands in the Dashboard with the onboarding checklist (phase 45)
     - a welcome SMS and email are sent
   - **Bot protection** only when signals suggest abuse.
3. **Custom domain connection:**
   - step-by-step instructions per common registrar (including BTCL for `.bd` domains)
   - **DNS verification:** CNAME for `www` and subdomains; an A record (or ALIAS) for the apex domain; plus a **TXT ownership token**
   - automatic SSL issuance and renewal monitoring
   - the choice of `www` or apex as primary (the other redirects)
   - domain removal with certificate cleanup
4. **Self-serve migration wizard**, the merchant-facing version of phases 21–22:
   - plugin installation guide with a video
   - pairing, then the dry-run report explained in plain Bangla
   - review of open orders, and the cutover scheduled with the checklist
   - a "Talk to us" escape hatch at every step
5. **Abuse prevention:**
   - signup rate limits, a disposable-email blocklist
   - a **review queue** for suspicious stores (names or content mimicking banks, bKash or Nagad login pages)
   - a takedown process and ToS enforcement tools in central

### Edge cases

- **Signup:**
  - slug taken, reserved or offensive (suggest alternatives)
  - provisioning fails (retry automatically; tell the merchant honestly what's happening)
  - duplicate signups with the same phone (resume the existing one)
- **Custom domains:**
  - the domain is already connected to another store (TXT ownership proof decides)
  - **DNS propagation delays:** polling with backoff for up to 48 hours, with status shown
  - **CAA records** blocking Let's Encrypt (detected and explained)
  - **domain behind Cloudflare's proxy** (the HTTP check fails; explain, or switch to a DNS challenge)
  - international domain names (punycode)
  - apex domains at registrars without ALIAS records (A record to our IP)

### Security

- **Signup flood protection:** phone OTP, rate limits, and bot checks on suspicion.
- **Phishing store detection** and a fast takedown process: our reputation depends on it.
- **Subdomain takeover prevention:** custom domains are re-verified periodically; deleted stores' domain mappings are removed immediately.
- **Terms acceptance** recorded for every merchant.

### Tests

- Playwright: signup → store live → first product → test order, with no manual steps.
- Domain connection on staging with real test domains (subdomain, apex, `www`).
- Abuse rules: a phishing-style name goes to review.

### Done when

- [ ] A new merchant goes from signup to first order with no help (the public launch criterion).
- [ ] Custom domains connect with automatic SSL.
- [ ] A WooCommerce merchant migrates through the wizard without our team.

### Not in this phase

Paid ads and growth marketing (outside the product), a partner/agency programme (later).

---

## Phase 49 — Security hardening II: penetration test, legal and disaster recovery

| | |
|---|---|
| Milestone | M9 |
| Delivers | Launch-grade security and compliance |
| Depends on | Everything built for the launch: 24–35 and 45–48 |
| Size | L |
| Needs | A penetration testing firm; a Bangladeshi lawyer (lead-time items) |

**Goal.** An independent security test, the legal documents a platform needs in Bangladesh, and proof that we can survive losing a whole server.

### Build

1. **External penetration test** covering:
   - storefront, Shop and Admin APIs, Dashboard
   - central, agent and the WordPress plugin
   - the signup flow

   Fix every high and critical finding, then get a retest.
2. **Bug bounty or disclosure programme:** private first, public later.
3. **Legal documents** (drafted with the lawyer, in Bangla and English):
   - Terms of Service and Acceptable Use Policy for merchants
   - a merchant data processing agreement
   - the platform privacy policy
   - a **privacy policy template** for each store
   - cookie and tracking notice
   - fraud network disclosure (phase 46)
4. **Compliance review** with the lawyer:
   - Bangladesh's data protection and cyber security laws in force at the time
   - the **Digital Commerce Operation Guidelines 2021**, which contain rules about advance payments, delivery times and refunds that may require product features
   - consumer protection, and SMS sending rules

   Required product changes go into the backlog with priorities.
5. **Disaster recovery exercise:**
   - "lose" a staging server completely and restore all its stores onto a new one from backups
   - measure against the RTO and RPO targets
6. **Data retention enforcement** jobs verified: incomplete checkouts, IPs, logs, legacy password hashes.
7. **Secret rotation drill** in production, during a maintenance window.
8. **Security runbooks** updated after the penetration test.

### Edge cases

- **Legal requirements that conflict with product design** (for example advance-payment rules): handled through feature flags and settings, not one-off code.
- **Penetration findings in third-party code** (Vendure or its dependencies): reported upstream, with patch-package used only if urgent (setup guide in the root `README.md`, section 9).

### Security

This whole phase is security and compliance.

### Done when

- [ ] Penetration test high and critical findings are fixed and retested.
- [ ] Legal documents are published, and the store privacy template is available to merchants.
- [ ] The disaster recovery exercise meets the RTO and RPO targets.
- [ ] The compliance review is written, with required changes scheduled.

### Not in this phase

Formal certifications (for example ISO 27001; later, if customers require them).

---

## Phase 50 — Launch readiness: help center, support and launch decision

| | |
|---|---|
| Milestone | M9 |
| Delivers | The public launch |
| Depends on | 49 |
| Size | M |

**Goal.** Everything a merchant needs when we're not in the room, a support operation that can handle many merchants at once, and an explicit decision on whether to launch.

### Build

1. **Bangla help center** (`help.ecomm.bd`, static and fast), linked from the Dashboard (phase 45):
   - an article per feature, from the help drafts written in each phase, with screenshots
   - short videos for the top 10 tasks
   - searchable, in Bangla and English
2. **Support tooling** (central):
   - **Support view per store:** health, recent errors, recent failed jobs, version, plan.
   - **Time-limited, audited support access** to a store's Dashboard:
     - needs merchant consent (a setting, or a one-time approval) and expires automatically
     - every action is recorded in both the store's activity log and central's audit log
   - **Ticketing:** a shared inbox or helpdesk, with a WhatsApp Business connection; canned replies in Bangla.
3. **Support levels per plan** (response times), and an escalation path to engineering.
4. **Runbooks:** incidents, restores, gateway outages, courier outages, mass SMS failure, a suspicious store, and a merchant locked out of their account.
5. **On-call rota** and a weekly operations review.
6. **Status page** in use (phase 41) with templates for common incidents.
7. **Launch decision checklist:**
   - all P1 features done; penetration test clean
   - backups and disaster recovery proven; capacity for the first N merchants confirmed
   - support staffed and trained
   - pricing final; legal documents live
   - help center complete for every feature
8. **Launch communication:** the marketing site, the pilot case study, and announcement channels.

### Edge cases

- A launch spike in signups beyond provisioning capacity: a waitlist with automatic invites as capacity frees up (central controls the rate).
- Support access requested by someone impersonating our team: merchants can see every active support session and revoke it.

### Security

- Support access is the most sensitive operation we perform on a merchant's store: consent, time limits, full recording, visible to the merchant.

### Done when

- [ ] The launch decision checklist passes.
- [ ] The first 10 public merchants onboard with a small, measured number of support tickets each, used as the baseline for improvement.

### Not in this phase

Growth features (M13).
