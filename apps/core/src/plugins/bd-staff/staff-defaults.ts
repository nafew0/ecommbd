import { Permission, RoleService } from '@vendure/core';
import type { StoreDefaultsStep } from '../bd-core';

/**
 * Store defaults (roadmap phase 24): what the five default roles gain, and the one thing a role
 * loses, now that staff can be given them. Permissions by name: this file is loaded last, after
 * the plugins that define them. docs/decisions/staff-permissions.md has the whole table.
 */
const GRANTS: Record<string, string[]> = {
    owner: ['ExportData', 'ReadCustomerContact', 'ReadActivityLog', 'ReadStaffReport', 'ManageTracking'],
    manager: ['ReadCustomerContact', 'ReadActivityLog', 'ReadStaffReport', 'ManageTracking'],
    'order-staff': ['ReadCustomerContact'],
    marketing: ['ManageTracking'],
};

/** Marketing sees no customer contact details: the customer list goes (orders stay, masked). */
const REMOVALS: Record<string, string[]> = {
    marketing: [Permission.ReadCustomer, Permission.ReadCustomerGroup],
};

const DESCRIPTIONS: Record<string, string> = {
    marketing:
        'Marketing / মার্কেটিং: storefront, pages, landing pages, coupons and tracking; no customer contact details',
};

export const staffRolesStep: StoreDefaultsStep = {
    id: 'staff-roles-v2',
    description:
        'Phase 24 permissions on the default roles: exports, customer contacts, activity log, staff report, tracking',
    async run({ ctx, injector }) {
        const roleService = injector.get(RoleService);
        const roles = await roleService.findAll(ctx, { take: 200 });
        const notes: string[] = [];
        for (const role of roles.items) {
            const add = (GRANTS[role.code] ?? []).filter(name => !role.permissions.includes(name as never));
            const remove = (REMOVALS[role.code] ?? []).filter(name =>
                role.permissions.includes(name as never),
            );
            if (!add.length && !remove.length) continue;
            await roleService.update(ctx, {
                id: role.id,
                description: DESCRIPTIONS[role.code] ?? role.description,
                permissions: [...role.permissions.filter(name => !remove.includes(name)), ...add] as never,
            });
            notes.push(
                `${role.code}: ${[...add.map(name => `+${name}`), ...remove.map(name => `-${name}`)].join(', ')}`,
            );
        }
        return notes;
    },
};
