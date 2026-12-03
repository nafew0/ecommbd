# Staff roles and what each may do

> Accepted 2026-11-25 · Roadmap phase 24 · Tested cell by cell: `apps/core/test/e2e/staff-permissions.e2e-spec.ts` (the table there and the table here must say the same)

## Decision

Every store starts with five roles. A staff member has one role. The server checks every call; the admin only hides what a role can't do.

| Action | Owner | Manager | Order staff | Packer | Marketing |
|---|---|---|---|---|---|
| Confirm an order | yes | yes | yes | no | no |
| Cancel an order | yes | yes | yes | no | no |
| Pack an order | yes | yes | no | yes | no |
| Mark an order shipped | yes | yes | yes | yes | no |
| Print slips and stickers | yes | yes | yes | yes | no |
| Book a courier | yes | yes | yes | yes | no |
| Pick orders to call | yes | yes | yes | no | no |
| See sales totals | yes | yes | no | no | yes |
| A customer's phone on an order | full | full | full | masked | masked |
| List customers | yes | yes | yes | no | no |
| Export the activity log | yes | no | no | no | no |
| Export transactions | yes | no | no | no | no |
| Export products | yes | no | no | no | no |
| Export customers | yes | no | no | no | no |
| Import products | yes | yes | no | no | no |
| Bulk edit prices and stock | yes | yes | no | no | no |
| Undo the last bulk edit | yes | yes | no | no | no |
| Edit a product or its price | yes | yes | no | no | no |
| Adjust stock | yes | yes | no | no | no |
| Read cost and profit | yes | yes | no | no | no |
| Change store settings | yes | no | no | no | no |
| Change tracking settings | yes | yes | no | no | yes |
| Change TikTok, GA4, GTM and feed settings | yes | yes | no | no | yes |
| Save a TikTok or GA4 secret | yes | yes | no | no | yes |
| Send a TikTok or GA4 test event | yes | yes | no | no | yes |
| See the product feed addresses | yes | yes | no | no | yes |
| Rebuild the product feeds | yes | yes | no | no | yes |
| Make a new feed token | yes | yes | no | no | yes |
| Change custom scripts | yes | yes | no | no | yes |
| Allow custom scripts on the checkout | yes | no | no | no | no |
| Change the stock alert settings | yes | yes | no | no | no |
| Edit pages and menus | yes | yes | no | no | yes |
| Edit the storefront design | yes | yes | no | no | yes |
| Manage coupons | yes | yes | no | no | yes |
| Create or change a coupon | yes | yes | no | no | yes |
| See the coupon list | yes | yes | yes | no | yes |
| Manage quantity offers | yes | yes | no | no | yes |
| See the quantity offers | yes | yes | yes | no | yes |
| Moderate reviews | yes | yes | no | no | yes |
| A reviewer's phone in the review queue | full | full | no | no | masked |
| Tag a customer | yes | yes | yes | no | no |
| Tag an order | yes | yes | yes | yes | no |
| Save and list draft orders | yes | yes | yes | no | no |
| Duplicate an order | yes | yes | yes | no | no |
| Manage staff | yes | no | no | no | no |
| Invite staff | yes | no | no | no | no |
| Read the activity log | yes | yes | no | no | no |
| Read the staff report | yes | yes | no | no | no |
| Read accounts and transactions | yes | no | no | no | no |
| Receive a returned parcel | yes | yes | yes | yes | no |
| See courier payouts and discrepancies | yes | yes | no | no | no |
| Settle a payout discrepancy | yes | yes | no | no | no |
| Post a courier payout to the accounts | yes | no | no | no | no |
| See the media library | yes | yes | yes | yes | yes |
| Upload a picture | yes | yes | no | no | yes |
| Change a picture's description | yes | yes | no | no | yes |
| Delete a picture | yes | yes | no | no | no |
| See reports | yes | yes | no | no | yes |
| See the finance report | yes | yes | no | no | no |
| Export a report | yes | no | no | no | no |
| Create staff with Vendure's own call | no | no | no | no | no |

"Masked" is `01******678` for a phone and `r***@example.com` for an email, in every Admin API field that carries one. Staff who see masked numbers also can't find an order or a customer by typing part of a number.

The last row is "no" for the owner too: staff and roles are managed only through our own calls (`bd-staff`), which know the rules below. Vendure's own calls are left to support.

## Our permissions on each role

Vendure's own permissions (read orders, edit products…) are in `bd-core/store-defaults/roles.ts`. These are ours, added by store-defaults steps; phase 24's are in **bold**.

| Permission | Owner | Manager | Order staff | Packer | Marketing |
|---|---|---|---|---|---|
| `ConfirmOrder`, `CancelOrder` | yes | yes | yes | | |
| `PackOrder` | yes | yes | | yes | |
| `PrintOrders`, `BookCourier`, `ReadBranch` | yes | yes | yes | yes | |
| `CreateManualOrder`, `EditOrder`, `ApplyManualDiscount` | yes | yes | yes | | |
| `OverridePrice`, `VerifyPayment` | yes | yes | | | |
| `UnlimitedDiscount` | yes | | | | |
| `ReadRisk` | yes | yes | yes | | |
| `ReadSalesFigures` | yes | yes | | | yes |
| `ReadCost`, `ReadPurchase`, `ManagePurchase`, `ManageBranch` | yes | yes | | | |
| `ManageContent`, `EditStorefront` | yes | yes | | | yes |
| **`ManageTracking`** | yes | yes | | | yes |
| **`ReadCustomerContact`** | yes | yes | yes | | |
| **`ReadActivityLog`**, **`ReadStaffReport`** | yes | yes | | | |
| `ReadFinance`, `ManageReconciliation` (phase 25) | yes | yes | | | |
| `ImportProducts` (phase 26) | yes | yes | | | |
| `ReadReports` (phase 30) | yes | yes | | | yes |
| `UpdateStoreSettings`, `ManagePayments`, `ManageAccounts`, `RunMigration` | yes | | | | |
| **`ManageStaff`**, **`ExportData`** | yes | | | | |

Phase 24 also took `ReadCustomer` and `ReadCustomerGroup` away from Marketing.

Phase 25 added `ReadFinance` (see courier payout statements, each order's payout, the discrepancies and the lost-parcel claims) and `ManageReconciliation` (upload a statement, dispute, resolve, write off, keep claims), both through the new store-defaults step `reconciliation-permissions`. Posting a payout into the accounts also needs `ManageAccounts`, so it stays with the owner. Receiving a returned parcel, recording a partial delivery and returning items after delivery use Vendure's `UpdateOrder`, the same permission as "mark delivered or returned": order staff and packers both hold it. An exchange order needs `CreateManualOrder`.

Phase 26 (coupons, tags, drafts) added no permission of its own. The coupon screens check Vendure's promotion permissions (`ReadPromotion` to see the list, `CreatePromotion`, `UpdatePromotion` and `DeletePromotion` to change it): the owner, manager and marketing hold all four, and order staff hold `ReadPromotion` only (since phase 02), so they see the list read-only. Tagging a customer is Vendure's `UpdateCustomer`; tagging an order is `UpdateOrder` (so packers can, see the known limit below); draft orders and "duplicate" are `CreateManualOrder`; the coupon in a manual order needs nothing extra. Marketing sees customer tags on orders but can't set them, and phones stay masked.

Phase 26 (reviews, quantity offers) added no permission either. The review queue, "add a review" and the review settings need `ManageContent` (owner, manager, marketing); the reviewer's phone there is masked for marketing like every other phone. Quantity offers are promotions: the same four Vendure permissions as coupons.

Phase 26 (bulk edit, CSV, alerts, custom scripts) added one permission, **`ImportProducts`** (the product CSV import: upload, dry run, start, report), to the owner and manager through the new store-defaults step `import-products-permission`; it is on the list for custom roles. The rest reuse what exists:

- **Bulk edit** (the grid, saving, undo) is Vendure's `UpdateProduct`, the same as the product form and the stock screen, so one role can't change a price in the grid that it couldn't change on the form.
- **Product export** needs `ExportData` and `ReadProduct`; **customer export** needs `ExportData`, `ReadCustomer` and `ReadCustomerContact`. Both are written to the activity log.
- **Stock alert settings** (the store's alert quantity, where the digest goes) are `UpdateProduct`, like the product settings; the home page's low-stock list is `ReadProduct`.
- **Custom scripts** are `ManageTracking` or `UpdateStoreSettings`: the people who install tracking tags (owner, manager, marketing). **Turning them on for the cart and checkout pages needs `UpdateStoreSettings`** (the owner): those pages hold the customer's phone and address.

Phase 27 (store controls) added no permission. Store status (maintenance mode, hide from search engines) is visible to every role (`ReadSettings`) and changed only with `UpdateStoreSettings` (the owner). The staff preview link is shown to holders of `UpdateStoreSettings` or `EditStorefront` (owner, manager, marketing), and only the owner can make a new one. VAT and the invoice logo are print settings (`ReadSettings` to see, `UpdateStoreSettings` to change); the storefront switches are theme settings (`EditStorefront`).

Phase 28 (order confirmation I) added no permission. The device limit settings are part of the fake-order protection settings, with their existing permissions. The address check on an order is `ReadOrder` to see the suggestion (address parts only: no name, phone or email, so packers and marketing see nothing more than elsewhere) and `EditOrder` to apply or dismiss it, the same as Edit order; masked roles can see a suggestion but not apply it.

Phase 29 (variation matrix and media library) added no permission. Kinds of variation (Products → More) are seen with `ReadProduct` or `ReadCatalog` and changed with `UpdateProduct` or `UpdateCatalog`, like the product form. The media library uses Vendure's asset permissions, which the default roles have held since phase 02:

- **Seeing the library** (every picture, its description and where it is used) is `ReadAsset` or `ReadCatalog`, like Vendure's own asset list: every role. Receipts and supplier bills are not in the library.
- **Uploading** is Vendure's `createAssets` (`CreateAsset` or `CreateCatalog`): the owner, the manager and marketing.
- **A picture's description** (alt text) is `UpdateAsset` or `UpdateCatalog`, or `EditStorefront`, so marketing, who builds the pages and sales pages, writes descriptions too.
- **Deleting** is `DeleteAsset` or `DeleteCatalog`: the owner and the manager. Deleting a picture that is in use also takes it off the products, categories, brands, reviews, pages and sales pages that show it, without checking the permission of each of those screens (as Vendure's own forced delete does). A store logo, favicon or invoice logo is never deleted from the library: it is changed in the settings first.

Phase 30 (reports and analytics) added one permission, **`ReadReports`**: the reports page (sales, products, orders, delivery, campaigns, customers, SMS usage, speed), money figures included, and "Update now". The owner, manager and marketing get it through the new store-defaults step `reports-permission` (marketing already sees sales totals); it is on the list for custom roles. The **finance report** also needs `ReadFinance` (owner, manager), and a **report's CSV export** also needs `ExportData` (owner) and is written to the activity log as `export.report`. The staff report keeps `ReadStaffReport`, and profit and loss `ManageAccounts`. Order staff and packers see no reports.

Phase 32 (customer accounts) added no permission. The customer page's **Online account** card and **Customers → Privacy requests** need `ReadCustomer`; **Show earlier orders** (the recycled-number rule) needs `UpdateCustomer`; **Download customer data** needs `ExportData` (the owner) and is recorded as `customer.dataExported`; **Delete customer data** needs Vendure's `DeleteCustomer` (the owner and the manager) and is recorded as `customer.anonymized`.

## Rules that hold for everyone

- **The last owner stays.** The only active holder of the Owner role can't be demoted or deactivated. A deactivated owner doesn't count as another owner.
- **Nobody gives more than they hold.** A role can be given (by invitation or by changing someone's role), and a custom role made or edited, only by someone who holds every permission in it.
- **Owner-level things come from an owner.** The Owner role, and `ManageStaff`, `ExportData`, `ManageAccounts` and `ReadAdministrator` in a custom role, can be given only by a holder of the Owner role (or support).
- **A custom role is made from a fixed list** (`ASSIGNABLE_PERMISSIONS` in `bd-staff/constants.ts`). `SuperAdmin` and Vendure's administrator, channel and global-settings permissions are not on it.
- **Exports need `ExportData`** as well as the screen's own permission.
- **Support's superadmin account** is never listed and can't be changed from the merchant's side.
- **A change applies on the next request:** a new role, an edited custom role, a deactivation (which also ends every session).

## Known limits

- The Packer still holds Vendure's `UpdateOrder` (phases 02 and 04): it is what "mark shipped, delivered, returned" checks, and it also opens Vendure's own order calls (add a note, for example). The phase text says "packed state, slips and stickers only". Taking it away would stop packers marking parcels shipped and change phase 04's tested behaviour, so it is left for a decision.
- The Manager can't change store settings (phase 02's decision), though the phase text says "all operations except billing, staff and exports".
- Names and street addresses are not masked: only phone numbers and emails are.
- There is no order export yet. When one is built it must check `ExportData` and publish a `BdActivityEvent`, like the four exports that exist (activity log, transactions, products, customers).
