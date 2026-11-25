import { RoleService } from '@vendure/core';
import type { StoreDefaultsStep } from '../bd-core';
import { manageReconciliationPermission, readFinancePermission } from './constants';

/** The phase text: "financial screens need ReadFinance (owner and manager by default)". */
const FINANCE_ROLES = ['owner', 'manager'];

/**
 * Store defaults (phase 25): ReadFinance and ManageReconciliation on the owner and manager.
 * A new step, so stores that already ran the roles steps get it too.
 */
export const reconciliationPermissionsStep: StoreDefaultsStep = {
    id: 'reconciliation-permissions',
    description: 'ReadFinance and ManageReconciliation on the owner and manager roles',
    async run({ ctx, injector }) {
        const roleService = injector.get(RoleService);
        const roles = await roleService.findAll(ctx, { take: 200 });
        const permissions = [readFinancePermission.Permission, manageReconciliationPermission.Permission];
        const notes: string[] = [];
        for (const role of roles.items) {
            if (!FINANCE_ROLES.includes(role.code)) continue;
            const missing = permissions.filter(permission => !role.permissions.includes(permission as never));
            if (missing.length === 0) continue;
            await roleService.update(ctx, {
                id: role.id,
                permissions: [...role.permissions, ...missing] as never,
            });
            notes.push(`${role.code}: ${missing.join(', ')}`);
        }
        return notes;
    },
};
