import { PermissionDefinition } from '@vendure/core';

export const loggerCtx = 'BdReconciliationPlugin';

export const RECONCILIATION_SETTINGS_KEY = 'bdReconciliation.settings';

/** See courier payouts, what each order brought in, the discrepancies and the lost-parcel claims. */
export const readFinancePermission = new PermissionDefinition({
    name: 'ReadFinance',
    description: 'See courier payouts and discrepancies',
});

/** Upload payout statements, dispute and resolve discrepancies, keep lost-parcel claims. */
export const manageReconciliationPermission = new PermissionDefinition({
    name: 'ManageReconciliation',
    description: 'Upload courier payout statements and settle discrepancies',
});
