# ADR: Coupons and automatic promotions

> Accepted 2026-11-25 · Roadmap phase 26 · Code: `packages/shared/src/promotions.ts` and `quantity-offers.ts` (the maths), `apps/core/src/plugins/bd-coupons/` and `bd-quantity-offers/` (the rules on Vendure promotions) · Tested: `packages/shared/src/promotions.spec.ts`, `quantity-offers.spec.ts`, `apps/core/test/e2e/bd-coupons.e2e-spec.ts`, `quantity-offers.e2e-spec.ts`

## Decision

A coupon or an automatic promotion is a Vendure promotion with **one condition of ours** (`bd_promotion_rules`) that holds every rule, and one of two actions of ours (`bd_promotion_discount`, `bd_promotion_free_delivery`). Vendure's promotion engine is untouched: it still decides when promotions run, links them to orders and re-runs them on every change to an order. A promotion with a coupon code is a coupon; one without is automatic.

Vendure's own "uses per customer" and "uses in total" are left empty on these promotions. Ours are in the condition, because they count differently (below).

## What a promotion gives

| Type | What it takes off |
|---|---|
| Amount off (`fixed`) | A whole-taka amount, never more than the eligible products cost |
| Percent off (`percent`) | A percentage (up to two decimals) of each eligible line |
| Free delivery (`freeDelivery`) | The whole delivery charge. Nothing off the products |
| Buy X, get ৳Y off (`buyX`) | The amount, once per order, when the order has at least X of the eligible products |

"Eligible" means every product, or only the chosen products and categories when some are chosen.

## Rounding

Every discount is whole taka, so totals and COD amounts stay whole taka.

- **Percent:** each line's own discount is rounded half-up to whole taka (the product standard: percentages round at line level). 15% of three ৳111 lines is ৳17 + ৳17 + ৳17 = ৳51, not 15% of ৳333 (৳49.95). The difference from the order-level figure is at most 50 poisha a line.
- **Amount off and buy X:** the amount is split over the eligible lines in proportion to their price, each share in whole taka. The taka left after rounding down go, one each, to the lines that lost the largest fraction (the earlier line on a tie). ৳50 over three ৳111 lines is ৳17 + ৳17 + ৳16.
- Vendure spreads a line's discount over its units for refunds; a unit's share can have poisha, the line's never does.

## Conditions

- **Minimum order:** the products' total **before any discount** (and before delivery). A coupon never disqualifies itself, or another promotion, by lowering the total.
- **Specific products or categories:** the order needs at least one of them, and only those lines are discounted. Other products still count toward the minimum order.
- **First order only:** the customer's phone number has no earlier order that is placed and not cancelled.
- **Uses per customer:** counted by the customer's **phone number**, over placed orders that are not cancelled. A cancelled order gives the use back.
- **Uses in total:** placed orders that are not cancelled.
- **Dates:** typed in Bangladesh time, stored in UTC. A promotion runs from its start up to, not including, its end.

At the storefront's checkout the phone number is typed last. A coupon limited by phone is therefore accepted on a cart whose customer isn't known yet, checked at once against the phone typed in the form (if any), and checked again when the order gets its customer: if it no longer qualifies the discount goes, the checkout takes the code off, shows the new total and asks the shopper to place the order again.

## Stacking and priority

1. **At most one coupon per order.** Applying a second code replaces the first. A refused code leaves the one on the order alone.
2. **Automatic promotions that take money off the products don't add up: only the largest one applies** (worked out on the order as it is; when two are equal, the one made first). The merchant never has to think about which "wins"; the shopper gets the best one.
3. **The coupon comes on top** of that automatic promotion.
4. **Free delivery (automatic or a coupon) applies beside the others.**
   - **Quantity offers count as one automatic offer** (rule 2): what all the order's quantity offers take off together is compared with each automatic promotion, and the larger applies. On a tie the quantity offer stays, because the product page showed its price. The coupon comes on top of whichever applied (rule 3).
5. Every discount is worked out from the **original prices**, not from what the one before it left. 10% automatic and a 15% coupon on ৳333 are ৳33 and ৳51, whichever runs first.
6. **A line never goes below ৳0.** When discounts together are more than a line costs, the later one is cut to what's left.
7. **Sales page orders take none of these.** A sales page prices its own packs and add-on (phase 16); coupons and automatic promotions don't apply to an order made by a sales page's form, and that form has no coupon field.
8. **A staff discount** on a manual order (phase 05) is separate and comes after: its 10% cap is of the products' total after the coupon.

## Quantity offers

A quantity offer is the product page's "1 piece / 2 pieces / 4 pieces", each with its price. It is a Vendure promotion too, with its own condition (`bd_quantity_offer`) and line action, made under Marketing → Quantity offers. Like a sales page pack (phase 16) it is a price rule: the order holds the pieces at their normal price and the promotion takes off the difference, so nothing in the browser decides a price.

- **Who it is for:** one product, some categories, or every product. When several fit a product, it gets one: its own offer first, then one for a category it is in, then the one for every product; the newest of the same kind.
- **Options:** up to six, each a number of pieces with either
  - **a price for the pieces together** (only for an offer on one product), the same whichever variations are chosen; or
  - **a percent off** those pieces.
- **Counting:** every piece of the product in the order counts, all variations together. The pieces are covered by the largest option that fits, again and again, then the next. With options for 2 and 4: three pieces are a "2" and one at the normal price; five are a "4" and one; six are a "4" and a "2".
- **Mixed variations** are priced at their average, so it never matters which piece is "in" which option.
- **Rounding:** whole taka. A pack price is exact, so part of a taka (only possible with mixed variations) stays with the shop; a percentage rounds half up, once for the product. The amount is then split over the product's lines in whole taka like a fixed amount (above).
- **Dates** are the promotion's own, typed in Bangladesh time.
- **Where it sits:** see "Stacking and priority". With a coupon: 2 pieces of ৳1,250 for ৳2,300 and a 10% coupon are ৳2,500 − ৳200 − ৳250 = ৳2,050. With an automatic ৳300 off: ৳2,200 (the larger one only).
- **Not on sales pages** (rule 7), and never for an order's delivery charge.

Sales page packs apply only to exactly the pack's quantity, because that page's form offers nothing else. A cart can hold any number, so quantity offers cover what they can and charge the rest normally.

## Trying codes

- `applyBdCoupon` (and Vendure's `applyCouponCode`, which now goes through the same code) is limited per shopper session (10 tries in 10 minutes), per phone number (10 an hour) and per address (60 in 10 minutes, generous for shared mobile addresses). Every try counts, right or wrong.
- **One answer, `NOT_VALID`, for anything about the code itself:** unknown, switched off, not started, ended, used up, already used by this customer, not a first order. Only when the code is valid for this shopper does the answer say what the cart is missing: the minimum order, the products, or the quantity.
- The Shop API has no list or lookup of coupons. Vendure's own mutation answers "invalid" for every refusal.

## Order edits

Editing an order (phase 05) re-runs promotions as of now. If the order's coupon no longer gives anything (the order fell below the minimum, its product was removed, the coupon has ended or been switched off), the edit dialog says so before saving (`bdOrderEditQuote`), and saving takes the code off with a note in the order's history. The same holds for automatic promotions: an edited order gets the automatic promotions that apply today.

For an order that is already placed, "first order" and the use limits look only at orders placed **before** it, so an edit never takes a coupon away because the customer has ordered again since.

## WooCommerce coupons

- Coupons the import could copy (phase 22: a percentage or a fixed amount off the cart, with at most a minimum, an end date and use limits) are saved with these rules. Those imported before phase 26 are rewritten once by the store-defaults step `coupons-own-rules`.
- Coupons it could not copy are listed in the coupon screen as **Needs review**, filled in as far as their rules map, with what could not be copied named. Saving one makes it a coupon here; a later import never changes a reviewed coupon.

## Known limits

- A pack price on a product whose variations cost differently makes every variation cost the same in that pack ("1 piece ৳1,250" gives the ৳1,350 size for ৳1,250). The form says so and suggests percent off.
- The quantity offer and the automatic promotions are compared on the whole order, like the automatic promotions among themselves: a quantity offer on one product and a larger automatic promotion on another don't both apply.

- Two carts of the same customer checked out at the same moment can both use a once-per-customer coupon: the use is counted when an order is placed, and there is no lock across carts. The same holds for the last use of a total limit.
- "Buy X" takes its amount off once per order, not once per X bought.
- A promotion made in Vendure's Dashboard with other conditions shows in the list (when it has a code) but can't be edited in the form; it can be switched off or deleted.
- Vendure's Dashboard can still put several codes on a draft order; the merchant admin and the storefront can't.
