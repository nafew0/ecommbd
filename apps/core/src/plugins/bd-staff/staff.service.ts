import { parseBdMobile } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    Administrator,
    AuthenticatedSession,
    ConfigService,
    EventBus,
    type ID,
    Permission,
    RequestContext,
    RequestContextService,
    Role,
    RoleService,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { In, IsNull } from 'typeorm';
import { BdActivityEvent } from '../bd-core';
import { manageStaffPermission, StaffSessionService } from '../bd-staff-auth';
import { ASSIGNABLE_PERMISSIONS, DEFAULT_ROLE_CODES, HIDDEN_ROLE_CODES, OWNER_ROLE } from './constants';
import { BdOwnershipTransfer } from './entities';

export type StaffError =
    'NO_SUCH_STAFF' | 'ROLE_NOT_FOUND' | 'NOT_ALLOWED' | 'NOT_YOURSELF' | 'LAST_OWNER' | 'TRANSFER_PENDING';

export interface StaffResult {
    ok: boolean;
    error: StaffError | null;
}

export interface StaffRoleRef {
    id: ID;
    code: string;
    /** The role's description: for a custom role, the name the owner gave it. */
    name: string;
    isDefault: boolean;
}

export interface StaffMemberView {
    administratorId: ID;
    firstName: string;
    lastName: string;
    name: string;
    /** What they sign in with: an email address, or a mobile number (E.164). */
    identifier: string;
    identifierType: 'email' | 'phone';
    role: StaffRoleRef | null;
    isOwner: boolean;
    isYou: boolean;
    status: 'active' | 'deactivated';
    deactivatedAt: Date | null;
    lastLoginAt: Date | null;
    createdAt: Date;
}

const OWNER_ONLY = new Set(
    ASSIGNABLE_PERMISSIONS.filter(group => group.ownerOnly).flatMap(g => g.permissions),
);
const ok: StaffResult = { ok: true, error: null };
const fail = (error: StaffError): StaffResult => ({ ok: false, error });

export const nameOf = (administrator: Pick<Administrator, 'firstName' | 'lastName'>) =>
    `${administrator.firstName} ${administrator.lastName}`.trim();

export const roleRef = (role: Role): StaffRoleRef => ({
    id: role.id,
    code: role.code,
    name: role.description,
    isDefault: DEFAULT_ROLE_CODES.includes(role.code),
});

/**
 * The store's staff (roadmap phase 24): the list, changing a role, deactivating and reactivating.
 * Support's own superadmin account is never listed and can't be touched from here. The rules that
 * hold whoever asks: nobody gives a role with more than they have themselves, only an owner makes
 * or unmakes an owner, and the last owner can't be demoted or deactivated.
 */
@Injectable()
export class StaffService {
    constructor(
        private connection: TransactionalConnection,
        private roles: RoleService,
        private sessions: StaffSessionService,
        private configService: ConfigService,
        private requestContextService: RequestContextService,
        private events: EventBus,
    ) {}

    async list(ctx: RequestContext): Promise<StaffMemberView[]> {
        return (await this.members(ctx)).map(member => this.view(ctx, member));
    }

    /** Every staff member that isn't removed, without support's superadmin. */
    async members(ctx: RequestContext): Promise<Administrator[]> {
        const all = await this.connection.getRepository(ctx, Administrator).find({
            where: { deletedAt: IsNull() },
            relations: { user: { roles: true } },
            order: { id: 'ASC' },
        });
        return all.filter(member => member.user && !isSuperAdmin(member.user));
    }

    async member(ctx: RequestContext, administratorId: ID): Promise<Administrator | undefined> {
        return (await this.members(ctx)).find(member => String(member.id) === String(administratorId));
    }

    /** The staff member behind the request, if any. */
    async me(ctx: RequestContext): Promise<Administrator | undefined> {
        if (!ctx.activeUserId) return undefined;
        return (
            (await this.connection.getRepository(ctx, Administrator).findOne({
                where: { user: { id: ctx.activeUserId }, deletedAt: IsNull() },
                relations: { user: { roles: true } },
            })) ?? undefined
        );
    }

    view(ctx: RequestContext, member: Administrator): StaffMemberView {
        const role = visibleRole(member.user);
        const identifier = member.user.identifier;
        return {
            administratorId: member.id,
            firstName: member.firstName,
            lastName: member.lastName,
            name: nameOf(member),
            identifier,
            identifierType: !identifier.includes('@') && parseBdMobile(identifier).ok ? 'phone' : 'email',
            role: role ? roleRef(role) : null,
            isOwner: isOwnerUser(member.user),
            isYou: String(member.user.id) === String(ctx.activeUserId),
            status: member.customFields.deactivatedAt ? 'deactivated' : 'active',
            deactivatedAt: member.customFields.deactivatedAt ?? null,
            lastLoginAt: member.user.lastLogin ?? null,
            createdAt: member.createdAt,
        };
    }

    /** Owners who can sign in. */
    async activeOwners(ctx: RequestContext): Promise<Administrator[]> {
        return (await this.members(ctx)).filter(
            member => isOwnerUser(member.user) && !member.customFields.deactivatedAt,
        );
    }

    /** An owner, or support. */
    async isOwner(ctx: RequestContext): Promise<boolean> {
        if (ctx.userHasPermissions([Permission.SuperAdmin])) return true;
        const me = await this.me(ctx);
        return !!me && isOwnerUser(me.user);
    }

    /**
     * May the caller hand out (or take away, or change) a role with these permissions? Not more
     * than they hold themselves; and the Owner role, or anything owner-level, only by an owner.
     */
    async canGrant(ctx: RequestContext, role: Pick<Role, 'code' | 'permissions'>): Promise<boolean> {
        if (HIDDEN_ROLE_CODES.includes(role.code)) return false;
        if (ctx.userHasPermissions([Permission.SuperAdmin])) return true;
        const needed = role.permissions.filter(permission => permission !== Permission.Authenticated);
        if (needed.length && !ctx.userHasAllPermissions(needed)) return false;
        const ownerLevel = role.code === OWNER_ROLE || needed.some(permission => OWNER_ONLY.has(permission));
        return ownerLevel ? this.isOwner(ctx) : true;
    }

    async findRole(ctx: RequestContext, roleId: ID): Promise<Role | undefined> {
        const role = await this.connection.getRepository(ctx, Role).findOne({ where: { id: roleId } });
        return role && !HIDDEN_ROLE_CODES.includes(role.code) ? role : undefined;
    }

    /** Replaces a staff member's role. */
    async setRole(ctx: RequestContext, administratorId: ID, roleId: ID): Promise<StaffResult> {
        const target = await this.member(ctx, administratorId);
        if (!target) return fail('NO_SUCH_STAFF');
        const role = await this.findRole(ctx, roleId);
        if (!role) return fail('ROLE_NOT_FOUND');
        const current = visibleRole(target.user);
        if (current && String(current.id) === String(role.id)) return ok;
        if (!(await this.canGrant(ctx, role)) || (current && !(await this.canGrant(ctx, current)))) {
            return fail('NOT_ALLOWED');
        }
        if (isOwnerUser(target.user) && role.code !== OWNER_ROLE) {
            const blocked = await this.ownerMustStay(ctx, target);
            if (blocked) return fail(blocked);
        }
        await this.writeRoles(ctx, target.user, [role]);
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'staff.roleChanged',
                entityType: 'Administrator',
                entityId: target.id,
                before: { role: current?.code ?? null },
                after: { role: role.code, name: nameOf(target) },
            }),
        );
        return ok;
    }

    /** Stops a staff member signing in, and ends every session they have, at once. */
    async deactivate(ctx: RequestContext, administratorId: ID): Promise<StaffResult> {
        const target = await this.member(ctx, administratorId);
        if (!target) return fail('NO_SUCH_STAFF');
        if (String(target.user.id) === String(ctx.activeUserId)) return fail('NOT_YOURSELF');
        const role = visibleRole(target.user);
        if (role && !(await this.canGrant(ctx, role))) return fail('NOT_ALLOWED');
        if (target.customFields.deactivatedAt) return ok;
        if (isOwnerUser(target.user)) {
            const blocked = await this.ownerMustStay(ctx, target);
            if (blocked) return fail(blocked);
        } else if (await this.openTransferOf(ctx, target.id)) {
            return fail('TRANSFER_PENDING');
        }
        await this.setDeactivated(ctx, target.id, new Date());
        const sessions = await this.sessions.revokeAll(ctx, target.user.id, 'manager');
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'staff.deactivated',
                entityType: 'Administrator',
                entityId: target.id,
                after: { name: nameOf(target), signedOutOf: sessions },
            }),
        );
        return ok;
    }

    async reactivate(ctx: RequestContext, administratorId: ID): Promise<StaffResult> {
        const target = await this.member(ctx, administratorId);
        if (!target) return fail('NO_SUCH_STAFF');
        const role = visibleRole(target.user);
        if (role && !(await this.canGrant(ctx, role))) return fail('NOT_ALLOWED');
        if (!target.customFields.deactivatedAt) return ok;
        await this.setDeactivated(ctx, target.id, null);
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'staff.reactivated',
                entityType: 'Administrator',
                entityId: target.id,
                after: { name: nameOf(target) },
            }),
        );
        return ok;
    }

    /**
     * Sets a user's roles. Vendure keeps a signed-in user's permissions in its session cache for a
     * few minutes; the cached copies are dropped, so the change applies on their very next request.
     */
    async writeRoles(ctx: RequestContext, user: User, roles: Role[]): Promise<void> {
        user.roles = roles;
        await this.connection.getRepository(ctx, User).save(user, { reload: false });
        await this.refreshSessions([user.id]);
    }

    async refreshSessions(userIds: ID[]): Promise<void> {
        if (!userIds.length) return;
        const sessions = await this.connection.rawConnection
            .getRepository(AuthenticatedSession)
            .find({ where: { user: { id: In(userIds) } }, select: { id: true, token: true } });
        for (const session of sessions) {
            await this.configService.authOptions.sessionCacheStrategy.delete(session.token);
        }
        this.sessions.forgetChecks();
    }

    /** An open ownership transfer this staff member is part of. */
    openTransferOf(ctx: RequestContext, administratorId: ID): Promise<BdOwnershipTransfer | null> {
        const id = String(administratorId);
        return this.connection.getRepository(ctx, BdOwnershipTransfer).findOne({
            where: [
                { status: In(['offered', 'accepted']), fromAdministratorId: id },
                { status: In(['offered', 'accepted']), toAdministratorId: id },
            ],
        });
    }

    /** A request context with support's rights, for writes our own checks have already allowed. */
    async systemContext(ctx?: RequestContext): Promise<RequestContext> {
        const superRole = await this.roles.getSuperAdminRole();
        const users = await this.connection.rawConnection.getRepository(User).find({
            where: { roles: { id: superRole.id } },
            relations: { roles: { channels: true } },
        });
        const user = users.find(candidate => !candidate.deletedAt);
        if (!user) throw new Error('The superadmin user does not exist');
        return this.requestContextService.create({ apiType: 'admin', user, languageCode: ctx?.languageCode });
    }

    /** Why this owner can't be demoted or deactivated now, if they can't. */
    private async ownerMustStay(ctx: RequestContext, owner: Administrator): Promise<StaffError | null> {
        if (!(await this.isOwner(ctx))) return 'NOT_ALLOWED';
        const others = (await this.activeOwners(ctx)).filter(other => String(other.id) !== String(owner.id));
        // Deactivated owners don't count: the store must be left with an owner who can sign in.
        if (!others.length) return 'LAST_OWNER';
        return (await this.openTransferOf(ctx, owner.id)) ? 'TRANSFER_PENDING' : null;
    }

    private async setDeactivated(ctx: RequestContext, administratorId: ID, at: Date | null) {
        await this.connection
            .getRepository(ctx, Administrator)
            .createQueryBuilder()
            .update(Administrator)
            .set({ customFields: { deactivatedAt: at } } as never)
            .where('id = :id', { id: administratorId })
            .execute();
    }
}

export function isSuperAdmin(user: User): boolean {
    return (user.roles ?? []).some(role => role.code === '__super_admin_role__');
}

export function isOwnerUser(user: User): boolean {
    return (user.roles ?? []).some(role => role.code === OWNER_ROLE);
}

/** A staff member has one role here; anything Vendure-internal doesn't count. */
export function visibleRole(user: User): Role | undefined {
    return (user.roles ?? []).find(role => !HIDDEN_ROLE_CODES.includes(role.code));
}

export const MANAGE_STAFF = manageStaffPermission.Permission as Permission;
