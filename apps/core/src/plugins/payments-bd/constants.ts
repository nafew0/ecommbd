import type { MfsProvider } from '@ecommbd/shared';
import { PermissionDefinition } from '@vendure/core';

export const loggerCtx = 'PaymentsBdPlugin';

/** Key in Vendure's settings store. */
export const PAYMENT_SETTINGS_KEY = 'paymentsBd.settings';

export const COD_HANDLER_CODE = 'bd-cod';
export const MFS_HANDLER_CODE = 'bd-manual-mfs';
export const COD_CHECKER_CODE = 'bd-cod-eligibility';
export const MFS_CHECKER_CODE = 'bd-mfs-eligibility';

/** The payment methods every store gets (store defaults), by code. */
export const COD_METHOD_CODE = 'bd-cod';
export const MFS_METHOD_CODES: Record<MfsProvider, string> = {
    bkash: 'bd-bkash',
    nagad: 'bd-nagad',
    rocket: 'bd-rocket',
};

/**
 * Money staff record themselves (cash, bank transfer) on manual orders (phase 05): never offered to
 * shoppers, but a real payment method so it can take refunds.
 */
export const STAFF_HANDLER_CODE = 'bd-staff-payment';
export const STAFF_CHECKER_CODE = 'bd-staff-eligibility';
export const STAFF_METHOD_CODE = 'bd-staff';

/**
 * The refund reason of a price drop from an order edit (phase 05): on money received it's a
 * pending refund ("refund due") staff complete; on money not collected yet it's only less to collect.
 */
export const EDIT_REFUND_REASON = 'bd-order-edit';

/**
 * The refund reason of goods that came back after the customer paid (phase 25): a pending refund
 * ("refund due") on the money received, which staff complete when they have paid the customer back.
 */
export const RETURN_REFUND_REASON = 'bd-order-return';

/** Refunds made by the system as "due": staff settle them, the system never claims money went back. */
export function isRefundDueReason(reason: string | null | undefined): boolean {
    return reason === EDIT_REFUND_REASON || reason === RETURN_REFUND_REASON;
}

/** The COD fee is an order surcharge with this SKU (phase 07's setting). */
export const COD_FEE_SKU = 'BD-COD-FEE';

/** Order history entry when staff verify or reject a mobile banking payment. */
export const PAYMENT_CHECK_HISTORY_TYPE = 'BD_PAYMENT_CHECK' as const;

export const verifyPaymentPermission = new PermissionDefinition({
    name: 'VerifyPayment',
    description: 'Verify or reject mobile banking payments, and record refunds',
});
