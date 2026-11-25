import { cleanText } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    EventBus,
    type ID,
    Permission,
    RequestContext,
    Role,
    RoleService,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { randomBytes } from 'node:crypto';
import { IsNull } from 'typeorm';
import { BdActivityEvent } from '../bd-core';
import { ASSIGNABLE_PERMISSIONS, CUSTOM_ROLE_PREFIX, HIDDEN_ROLE_CODES } from './constants';
import { BdStaffInvite } from './entities';
import { roleRef, StaffService } from './staff.service';

export type RoleError =
    | 'INVALID_NAME'
    | 'NAME_TAKEN'
    | 'UNKNOWN_PERMISSION'
    | 'NOT_ALLOWED'
    | 'DEFAULT_ROLE'
    | 'ROLE_NOT_FOUND'
    | 'ROLE_IN_USE';

const CURATED = new Set(ASSIGNABLE_PERMISSIONS.flatMap(group => group.permissions));
/** What every role needs for the admin to open at all (every default role has it too). */
const ALWAYS = [Permission.ReadSettings];

/**
 * Staff roles (roadmap phase 24): the five the store starts with, and custom ones an owner makes
 * from a fixed list of permissions (constants.ts). A custom role can't hold anything outside that
 * list, anything its maker doesn't hold, or (unless an owner makes it) anything owner-level.
 */
@Injectable()
export class StaffRoleService {
    constructor(
        private connection: TransactionalConnection,
        private roles: RoleService,
        private staff: StaffService,
        private events: EventBus,
    ) {}

    async list(ctx: RequestContext) {
        const roles = (await this.connection.getRepository(ctx, Role).find({ order: { id: 'ASC' } })).filter(
            role => !HIDDEN_ROLE_CODES.includes(role.code),
        );
        const members = await this.staff.members(ctx);
        return Promise.all(
            roles.map(async role => ({
                ...roleRef(role),
                isCustom: role.code.startsWith(CUSTOM_ROLE_PREFIX),
                permissions: role.permissions.filter(permission => permission !== Permission.Authenticated),
                staffCount: members.filter(member =>
                    member.user.roles.some(candidate => String(candidate.id) === String(role.id)),
                ).length,
                /** The caller may give this role to someone (and edit it, when it is a custom one). */
                canAssign: await this.staff.canGrant(ctx, role),
            })),
        );
    }

    /** The permissions a custom role can be made of, and which of them the caller may give. */
    async assignable(ctx: RequestContext) {
        const owner = await this.staff.isOwner(ctx);
        return ASSIGNABLE_PERMISSIONS.map(group => ({
            group: group.group,
            ownerOnly: !!group.ownerOnly,
            permissions: group.permissions.map(name => ({
                name,
                canGrant: (owner || !group.ownerOnly) && this.holds(ctx, [name]),
            })),
        }));
    }

    async save(
        ctx: RequestContext,
        input: { id?: ID | null; name: string; permissions: string[] },
    ): Promise<{
        role: Awaited<ReturnType<StaffRoleService['list']>>[number] | null;
        error: RoleError | null;
    }> {
        const no = (error: RoleError) => ({ role: null, error });
        const name = cleanText(String(input.name ?? ''));
        if (name.length < 2 || name.length > 60) return no('INVALID_NAME');
        const permissions = [...new Set([...ALWAYS, ...(input.permissions ?? [])])] as Permission[];
        if (permissions.some(permission => !CURATED.has(permission))) return no('UNKNOWN_PERMISSION');
        const repository = this.connection.getRepository(ctx, Role);
        const existing = input.id ? await repository.findOne({ where: { id: input.id } }) : null;
        if (input.id && !existing) return no('ROLE_NOT_FOUND');
        if (existing && !existing.code.startsWith(CUSTOM_ROLE_PREFIX)) return no('DEFAULT_ROLE');
        // Not more than the maker holds; owner-level only from an owner; and nobody edits a role
        // that already holds more than they do.
        const wanted = { code: existing?.code ?? CUSTOM_ROLE_PREFIX, permissions };
        if (
            !(await this.staff.canGrant(ctx, wanted)) ||
            (existing && !(await this.staff.canGrant(ctx, existing)))
        ) {
            return no('NOT_ALLOWED');
        }
        const others = await repository.find();
        if (
            others.some(
                role =>
                    String(role.id) !== String(existing?.id ?? '') &&
                    role.description.trim().toLowerCase() === name.toLowerCase(),
            )
        ) {
            return no('NAME_TAKEN');
        }
        // Our checks are stricter than Vendure's, so the write itself is done with support's rights.
        const system = await this.staff.systemContext(ctx);
        const saved = existing
            ? await this.roles.update(system, { id: existing.id, description: name, permissions })
            : await this.roles.create(system, {
                  code: `${CUSTOM_ROLE_PREFIX}${randomBytes(4).toString('hex')}`,
                  description: name,
                  permissions,
              });
        if (existing) {
            // Whoever holds the role gets its new permissions on their next request.
            const holders = await this.connection
                .getRepository(ctx, User)
                .find({ where: { roles: { id: existing.id }, deletedAt: IsNull() }, select: { id: true } });
            await this.staff.refreshSessions(holders.map(user => user.id));
        }
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'staff.roleSaved',
                entityType: 'Role',
                entityId: saved.id,
                before: existing ? { name: existing.description, permissions: existing.permissions } : null,
                after: { name, permissions },
            }),
        );
        const role = (await this.list(ctx)).find(candidate => String(candidate.id) === String(saved.id));
        return { role: role ?? null, error: null };
    }

    /** A custom role nobody holds and no open invitation offers. */
    async delete(ctx: RequestContext, id: ID): Promise<{ ok: boolean; error: RoleError | null }> {
        const role = await this.connection.getRepository(ctx, Role).findOne({ where: { id } });
        if (!role || HIDDEN_ROLE_CODES.includes(role.code)) return { ok: false, error: 'ROLE_NOT_FOUND' };
        if (!role.code.startsWith(CUSTOM_ROLE_PREFIX)) return { ok: false, error: 'DEFAULT_ROLE' };
        if (!(await this.staff.canGrant(ctx, role))) return { ok: false, error: 'NOT_ALLOWED' };
        const holders = await this.connection.getRepository(ctx, User).count({ where: { roles: { id } } });
        const invited = await this.connection.getRepository(ctx, BdStaffInvite).count({
            where: { roleId: String(id), acceptedAt: IsNull(), cancelledAt: IsNull() },
        });
        if (holders > 0 || invited > 0) return { ok: false, error: 'ROLE_IN_USE' };
        await this.roles.delete(await this.staff.systemContext(ctx), id);
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'staff.roleDeleted',
                entityType: 'Role',
                entityId: id,
                before: { name: role.description },
            }),
        );
        return { ok: true, error: null };
    }

    private holds(ctx: RequestContext, permissions: string[]): boolean {
        return (
            ctx.userHasPermissions([Permission.SuperAdmin]) ||
            ctx.userHasAllPermissions(permissions as Permission[])
        );
    }
}
