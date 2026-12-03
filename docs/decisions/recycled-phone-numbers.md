# ADR: Recycled phone numbers and shopper accounts

> Accepted 2026-12-04 · Roadmap phase 32 · Code: `apps/core/src/plugins/bd-customer-accounts/account.service.ts` (`applyRecycledRule`, `verifyHistory`, `restoreHistory`), `packages/shared/src/customer-accounts.ts` (`RECYCLED_NUMBER_RULES`, `isStaleHistory`)

## Context

A customer is their phone number (phase 03): every guest order placed with a number belongs to that number's customer, and signing in with a code sent to the number (phase 32) opens that customer's account. Bangladeshi operators give numbers that have been inactive for a while to new subscribers. Without a rule, the new holder of a recycled number would sign in and see the old holder's orders, delivery addresses, name and email.

The roadmap offered two choices: ask for an extra proof (the last order number, or the name on it) before showing old orders, or show only orders placed after this sign-in.

## Decision

Both, in that order: **a stale history is hidden until the shopper proves it is theirs.**

1. **When it applies.** On a sign-in **by SMS code** to a number whose newest activity here (the last sign-in, the last order, or the last imported WooCommerce order, whichever is newest) is more than **12 months** old, and which has history. A password sign-in proves the person, so it never triggers the rule. A number used within the year (for example an order 11 months ago) is trusted.
2. **What is hidden.** Orders and imported orders placed before the sign-in, saved addresses created before it, and the profile's name and email (moved aside into an internal field, `customer.historyGate`). The account then shows only what happens from now on. This holds for our account pages and for Vendure's own `activeCustomer { orders addresses }` (a field resolver filters them), so the Shop API can't be used to read around it.
3. **The old holder's ways in end.** Their sessions end, their password is removed, and an email sign-in name (accounts migrated from WordPress) becomes the phone's own sign-in name, so the old email and password no longer open the account. Whoever holds the number now owns the account.
4. **Proving it is theirs.** The account page says earlier orders are hidden and asks for **the number of any one of them** (as on that order's SMS, with or without `#`, Bangla digits accepted; with a store prefix, the digits alone work too). The right number brings everything back: orders, addresses, and the name and email where the shopper hasn't entered new ones. **5 wrong numbers a day** (Dhaka time), then "contact the store".
5. **Staff can lift it.** The customer's page in the admin shows "Earlier orders are hidden" with **Show earlier orders** (`UpdateCustomer`), for a shopper who calls the store.

We chose the order number over the name: the name on an order is often known to people who would try (family, a neighbour, whoever targets the number after a SIM swap), while order numbers arrive only by SMS to the number's holder at the time. The 12 months follows the operators' practice of recycling numbers after long inactivity, rounded to a year that is easy to explain.

## Consequences

- A returning customer who hasn't bought in over a year types one old order number once, or calls the store. Recent customers notice nothing.
- If the old holder still knew the number's recent order numbers, they could prove a history that is theirs; they still can't reach the new holder's orders (those are placed after the sign-in, under the same account, and the old holder no longer has a way in).
- **SIM swap:** the rule protects only stale histories. A fraudulent SIM swap on an active number gets a working account, as it would get the SMS codes for COD orders; changing the account's number needs a code to the old number and one to the new number, or the store's support.
- **Shared family phone:** one account per number. The help text on the sign-in page says every order placed with the number appears in its account.
- The gate is per customer (`customer.historyHiddenBefore`, a date). A legacy email-only account that adds a phone whose guest orders are stale gets the same gate, which also hides that account's own older orders until one number is typed.
