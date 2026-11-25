import { RoleService } from '@vendure/core';
import type { StoreDefaultsStep } from '../bd-core';
import { importProductsPermission } from './constants';

const IMPORT_ROLES = ['owner', 'manager'];

/**
 * Store defaults (phase 26): ImportProducts on the owner and manager. A new step, so stores that
 * already ran the roles steps get it too.
 */
export const importProductsPermissionStep: StoreDefaultsStep = {
    id: 'import-products-permission',
    description: 'ImportProducts on the owner and manager roles',
    async run({ ctx, injector }) {
        const roleService = injector.get(RoleService);
        const roles = await roleService.findAll(ctx, { take: 200 });
        const permission = importProductsPermission.Permission;
        const notes: string[] = [];
        for (const role of roles.items) {
            if (!IMPORT_ROLES.includes(role.code) || role.permissions.includes(permission as never)) continue;
            await roleService.update(ctx, {
                id: role.id,
                permissions: [...role.permissions, permission] as never,
            });
            notes.push(`${role.code}: ${permission}`);
        }
        return notes;
    },
};
