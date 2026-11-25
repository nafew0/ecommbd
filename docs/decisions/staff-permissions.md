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
| Edit a product or its price | yes | yes | no | no | no |
| Adjust stock | yes | yes | no | no | no |
| Read cost and profit | yes | yes | no | no | no |
| Change store settings | yes | no | no | no | no |
| Change tracking settings | yes | yes | no | no | yes |
| Edit pages and menus | yes | yes | no | no | yes |
| Edit the storefront design | yes | yes | no | no | yes |
| Manage coupons | yes | yes | no | no | yes |
| Manage staff | yes | no | no | no | no |
| Invite staff | yes | no | no | no | no |
| Read the activity log | yes | yes | no | no | no |
| Read the staff report | yes | yes | no | no | no |
| Read accounts and transactions | yes | no | no | no | no |
| Receive a returned parcel | yes | yes | yes | yes | no |
| See courier payouts and discrepancies | yes | yes | no | no | no |
| Settle a payout discrepancy | yes | yes | no | no | no |
| Post a courier payout to the accounts | yes | no | no | no | no |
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
| `UpdateStoreSettings`, `ManagePayments`, `ManageAccounts`, `RunMigration` | yes | | | | |
| **`ManageStaff`**, **`ExportData`** | yes | | | | |

Phase 24 also took `ReadCustomer` and `ReadCustomerGroup` away from Marketing.

Phase 25 added `ReadFinance` (see courier payout statements, each order's payout, the discrepancies and the lost-parcel claims) and `ManageReconciliation` (upload a statement, dispute, resolve, write off, keep claims), both through the new store-defaults step `reconciliation-permissions`. Posting a payout into the accounts also needs `ManageAccounts`, so it stays with the owner. Receiving a returned parcel, recording a partial delivery and returning items after delivery use Vendure's `UpdateOrder`, the same permission as "mark delivered or returned": order staff and packers both hold it. An exchange order needs `CreateManualOrder`.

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
- There is no customer or order export yet (phase 26). When one is built it must check `ExportData` and publish a `BdActivityEvent`, like the two exports that exist.
