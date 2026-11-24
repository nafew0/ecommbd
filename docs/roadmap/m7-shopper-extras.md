# M7 · Storefront and shopper extras

> Phases 32–35 · [Roadmap overview](README.md)
> **Exit criteria:** shoppers log in with their phone and migrated customers keep their passwords; merchants have one-click upsell, abandoned checkout SMS and a blog; Nagad, aamarPay and ShurjoPay work; the product page and cart drawer are designable.

**Added 2026-11-25.** These phases were in the old M8 and M9. They come before the platform work because a migrated WooCommerce store loses customer logins, and often a payment gateway, without them. The [storefront design standard](../../CLAUDE.md) and the speed budget apply to all of them.

---

## Phase 32 — Customer accounts: phone OTP login and shopper privacy

| | |
|---|---|
| Milestone | M7 |
| Delivers | Customer login with phone OTP or password (P1); migrated customers keep passwords (P1) |
| Depends on | 10, 14, 22 |
| Size | M |

**Goal.** Shoppers log in with their phone number, or their old WordPress password, to see their orders and reuse addresses, and can delete their data.

### Decide at start

- **Recycled phone numbers:** Bangladeshi operators reassign inactive numbers. When a phone's account has history but hasn't logged in for a long time (for example 12 months), require an extra check before showing old orders (the last order number, or the name on it), or show only orders placed after this login. Record the choice in an ADR.

### Build

1. **Authentication strategy `phone-otp`** (Shop API):
   - request an OTP (phase 10's SMS with phase 11's limits)
   - verify it, which starts a session (rotated after login)
   - optionally set a password
2. **Password login,** including migrated WordPress hashes (phase 22), which are re-hashed on first use.
3. **Guest records are claimed by phone:** past guest orders with that phone appear in the new account's history, following the recycled-number rule.
4. **Account pages** (storefront):
   - **Orders**, including legacy imported orders, each with status and tracking.
   - **Saved addresses** with the district/thana picker. **Checkout prefills them only after login**, the privacy rule from phase 03.
   - **Profile,** logout, and "log out everywhere".
5. **Data requests:**
   - **"Delete my account":** confirmed by OTP. It anonymizes personal fields on orders (name, phone, address and email replaced, financial records kept) and deletes saved addresses.
   - **"Download my data"** as JSON.

   Both are recorded and shown to the merchant.
6. **Legacy email-only accounts** (migrated without a phone): email + password login, with a prompt to add a phone.

### Edge cases

- **OTP problems:** delays (resend after cooldown), wrong code limits, the daily cap reached (a clear message with the store's WhatsApp as a fallback).
- **Account takeover risks:**
  - **SIM swap or recycled number:** the recycled-number rule; sensitive changes (phone change) need the old phone, or support.
  - **Shared family phone:** one account per phone; the help text explains it.
- **Duplicate customers from migration** with the same phone: merged by phase 21's rules before login is enabled.
- **Session security:** a fresh session after login (no session fixation); logout everywhere revokes all tokens.

### Security

- **OTP handling:** stored hashed, limited attempts, generic responses that never reveal whether an account exists.
- **SMS pumping limits:** Bangladeshi numbers only, per phone and per IP, with a daily cap per store.
- **Passwords:** minimum length, a check against common-password lists, no maximum below 64 characters.
- **Anonymization** really removes the data, and is tested.

### Tests

- End-to-end: OTP login, password login, a migrated login for each WordPress hash format, claiming guest history, the recycled-number rule.
- Rate limits and enumeration resistance.
- Anonymization: after deletion, no personal data about that customer remains anywhere in the store's database.

### Done when

- [ ] A migrated customer logs in with their old WordPress password or by phone OTP and sees their full order history.
- [ ] Checkout prefills saved addresses only after login.
- [ ] A deletion request anonymizes the customer completely while keeping financial records.

### Not in this phase

Social login (later), wishlists and loyalty (later).

---

## Phase 33 — Conversion boosters: upsell, abandoned checkout SMS and blog

| | |
|---|---|
| Milestone | M7 |
| Delivers | One-click post-purchase upsell (P2), abandoned checkout SMS (P2), blog (P2) |
| Depends on | 14, 16, 23 |
| Size | M |

**Goal.** More revenue from the traffic merchants already pay for.

### Build

1. **One-click post-purchase upsell:**
   - After a COD order is placed, the thank-you page offers one discounted add-on product ("Add for ৳250").
   - Accepting adds it **to the same order** before confirmation: same delivery, no new checkout. COD makes this simple, because nothing is charged yet.
   - **Merchant setup:** offer rules by product or collection, discount, and a time limit (for example 10 minutes).
   - Prepaid orders get the same offer with an additional payment through phase 18's gateways.
2. **Abandoned checkout SMS automation** (builds on phase 11):
   - an automatic SMS 30–60 minutes after abandonment with a cart link, optionally with a coupon
   - **frequency caps:** at most 1 per phone per 7 days
   - quiet hours respected, **consent text** at capture, and opt-out
   - recovery tracking in reports
3. **Blog:**
   - posts built with sections (phase 15), with categories and tags
   - SEO (Article JSON-LD), RSS feed, sitemap entries, and Bangla typography
   - product embeds inside posts

### Edge cases

- **Upsell:**
  - The upsell product goes out of stock or its price changes: the offer is hidden or updated.
  - The order is already confirmed: no upsell.
  - The shopper accepts twice: idempotent.
- **Abandoned SMS:**
  - The shopper ordered through another channel meanwhile: cancelled through the recovered check.
  - Sent at night: queued until the morning.
- **Blog:** slugs that clash with pages or products are rejected; long Bangla posts still meet the performance budget.

### Security and privacy

- Abandoned SMS go only to phones captured with the consent notice, with caps against harassment and SMS cost abuse.
- Blog content is sanitized like pages.

### Done when

- [ ] Upsell acceptance adds to the same order with correct COD.
- [ ] Abandoned SMS recover carts within caps.
- [ ] Blog posts rank-ready (valid structured data) and within budget.

---

## Phase 34 — More payment gateways and refunds

| | |
|---|---|
| Milestone | M7 |
| Delivers | Nagad direct, aamarPay, ShurjoPay (P2); refunds through gateway APIs (P2) |
| Depends on | 18 |
| Size | M |

**Goal.** Every common Bangladeshi payment method, plus refunds without leaving the Dashboard.

### Build

1. **Gateway drivers** following phase 18's pattern:
   - **Nagad direct:** its signed and encrypted request scheme with public/private keys, the callback, then verify.
   - **aamarPay** and **ShurjoPay:** session, redirect, IPN, verification API.
   - Each with "Test connection", reconciliation, expiry, circuit breakers, contract tests and nightly sandbox runs.
2. **Refunds from the Dashboard:**
   - full and partial refunds through each gateway's refund API, with status tracking
   - manual-refund fallback records, plus refund SMS to the customer
   - refund permission and limits per role
3. **Refund reasons and reporting** feed phase 30.

### Edge cases

- **Refund API limits:** partial refunds not supported by a gateway (manual fallback); refund windows expired (manual).
- **Refund lifecycle:** a refund pending for days (status polling); double refund attempts (idempotent).

### Security

- Each gateway's keys are encrypted (including Nagad's private key); never logged.
- Refunds need `RefundPayment`, follow role limits, and are recorded.

### Done when

- [ ] Sandbox payments and refunds work for each new gateway, with all phase 18 edge cases covered.

---

## Phase 35 — Page builder leftovers: product parts and the cart drawer

| | |
|---|---|
| Milestone | M7 |
| Delivers | The product page built from separate parts; a designable cart drawer; a choice of preview product |
| Depends on | 60, 61 |
| Size | M |

**Goal.** The product page and the cart drawer can be designed as freely as the other pages, within the speed budget.

**Added 2026-11-25** from what phase 60 left out.

### Build

1. **Product parts as separate elements:** gallery, title, price, variation picker, quantity, Buy now, add to cart, WhatsApp button, description, specs and delivery info, placed freely. The product page's script is reworked so the parts work wherever they are.
2. **Cart drawer:** a layout around the live items, totals and checkout button.
3. **Preview product:** the editor previews a product the merchant picks, single or variable, instead of the newest one.
4. **Theme settings:** the header layout and announcement bar choices move into the header layout, so there is one place to edit them.

### Edge cases

- A merchant removes the price or the buy buttons: the publish checklist blocks it.
- A variable product with no variation picker on the page: publishing is blocked.
- The single product block of phase 60 keeps working for stores that don't switch.

### Done when

- [ ] A product page made of parts passes the checkout and payment browser tests.
- [ ] The product page still ships at most 30 KB of our own JavaScript.

### Not in this phase

A checkout made of several steps.
