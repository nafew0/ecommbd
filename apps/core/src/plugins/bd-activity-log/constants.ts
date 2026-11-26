import { PermissionDefinition } from '@vendure/core';

export const loggerCtx = 'BdActivityLogPlugin';

/** Reading the activity log. Owners and managers have it. Nobody can change or delete an entry. */
export const readActivityLogPermission = new PermissionDefinition({
    name: 'ReadActivityLog',
    description: 'Read the activity log: who did what, when and from where',
});

/** Entries older than this are removed by the daily task (the only way an entry is ever deleted). */
export const RETENTION_DAYS = 365;
/** An export holds at most this many entries: narrow the dates for more. */
export const EXPORT_LIMIT = 10_000;
/** Before and after are small: anything longer than this (as JSON) is replaced by its field names. */
export const MAX_DATA_LENGTH = 2000;

/**
 * Every kind of entry, as `area.verb`. The list is for the admin's filter; plugins may record
 * others through BdActivityEvent.
 */
export const ACTIVITY_ACTIONS = [
    'order.status',
    'order.picked',
    'order.unpicked',
    'product.created',
    'product.updated',
    'product.deleted',
    'product.price',
    'product.stock',
    'product.bulkEdit',
    'product.bulkUndo',
    'settings.changed',
    'staff.invited',
    'staff.inviteResent',
    'staff.inviteCancelled',
    'staff.joined',
    'staff.roleChanged',
    'staff.deactivated',
    'staff.reactivated',
    'staff.roleSaved',
    'staff.roleDeleted',
    'staff.transferStarted',
    'staff.transferAccepted',
    'staff.transferCancelled',
    'staff.transferCompleted',
    'login.success',
    'login.failed',
    'login.locked',
    'login.unlocked',
    'login.twoFactor',
    'login.twoFactorPolicy',
    'login.sessionsEnded',
    'export.activityLog',
    'export.transactions',
    'export.products',
    'export.customers',
    'export.report',
    'import.products',
] as const;
