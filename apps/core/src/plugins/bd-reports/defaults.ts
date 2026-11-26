import { RoleService } from '@vendure/core';
import type { StoreDefaultsStep } from '../bd-core';
import { readReportsPermission } from './constants';

/** Marketing already sees sales totals (ReadSalesFigures), so it sees the reports too. */
const REPORT_ROLES = ['owner', 'manager', 'marketing'];

/**
 * Store defaults (phase 30): ReadReports on the owner, manager and marketing. A new step, so
 * stores that already ran the roles steps get it too.
 */
export const reportsPermissionStep: StoreDefaultsStep = {
    id: 'reports-permission',
    description: 'ReadReports on the owner, manager and marketing roles',
    async run({ ctx, injector }) {
        const roleService = injector.get(RoleService);
        const roles = await roleService.findAll(ctx, { take: 200 });
        const permission = readReportsPermission.Permission;
        const notes: string[] = [];
        for (const role of roles.items) {
            if (!REPORT_ROLES.includes(role.code) || role.permissions.includes(permission as never)) continue;
            await roleService.update(ctx, {
                id: role.id,
                permissions: [...role.permissions, permission] as never,
            });
            notes.push(`${role.code}: ${permission}`);
        }
        return notes;
    },
};
