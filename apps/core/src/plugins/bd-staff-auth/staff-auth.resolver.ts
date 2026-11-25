import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    AdministratorService,
    Allow,
    AuthService,
    Ctx,
    EventBus,
    ForbiddenError,
    type ID,
    isGraphQlErrorResult,
    Permission,
    RequestContext,
    Transaction,
    User,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
import { StoreSettingsService } from '../bd-core';
import { manageStaffPermission } from './constants';
import { DeviceService } from './device.service';
import { StaffTwoFactorEvent, StaffTwoFactorPolicyEvent, StaffUnlockedEvent } from './events';
import { LoginGuardService } from './login-guard.service';
import { StaffSessionService } from './session.service';
import { TwoFactorService } from './two-factor.service';

const MANAGE_STAFF = manageStaffPermission.Permission as Permission;
const fail = (error: string) => ({ ok: false, error, recoveryCodes: null });

/**
 * Two-factor, sessions and locks for staff. The "my" calls need only a signed-in admin session;
 * anything about someone else needs ManageStaff, and only the superadmin may touch the superadmin.
 */
@Resolver()
export class StaffAuthResolver {
    constructor(
        private twoFactor: TwoFactorService,
        private sessions: StaffSessionService,
        private devices: DeviceService,
        private guard: LoginGuardService,
        private authService: AuthService,
        private administrators: AdministratorService,
        private storeSettings: StoreSettingsService,
        private connection: TransactionalConnection,
        private events: EventBus,
    ) {}

    @Query()
    @Allow(Permission.Authenticated)
    async bdMyTwoFactor(@Ctx() ctx: RequestContext) {
        const userId = me(ctx);
        const status = await this.twoFactor.status(ctx, userId);
        const required = await this.sessions.twoFactorRequired(ctx);
        return {
            enabled: !!status.enabledAt,
            enabledAt: status.enabledAt,
            required,
            mustEnrol: this.sessions.enforced && required && !status.enabledAt,
            recoveryCodesLeft: status.recoveryCodesLeft,
            available: this.twoFactor.available,
        };
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Authenticated)
    async beginBdTwoFactor(@Ctx() ctx: RequestContext) {
        // The name the authenticator app shows: the English one when there is one (every app shows it right).
        const store = (await this.storeSettings.get(ctx)).profile.storeName;
        const issuer = store.en || store.bn || 'Ecomm BD';
        const result = await this.twoFactor.begin(
            ctx,
            me(ctx),
            ctx.session?.user?.identifier ?? 'staff',
            issuer.slice(0, 60),
        );
        return typeof result === 'string' ? { error: result } : result;
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Authenticated)
    async confirmBdTwoFactor(@Ctx() ctx: RequestContext, @Args() args: { code: string }) {
        const userId = me(ctx);
        if (!(await this.allowCodeTry(userId))) return fail('TOO_MANY_ATTEMPTS');
        const result = await this.twoFactor.confirm(ctx, userId, args.code);
        if (typeof result === 'string') return fail(result);
        this.sessions.forgetChecks();
        await this.events.publish(
            new StaffTwoFactorEvent(ctx, { userId, action: 'enabled', byUserId: userId }),
        );
        return { ok: true, error: null, recoveryCodes: result };
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Authenticated)
    async disableBdTwoFactor(@Ctx() ctx: RequestContext, @Args() args: { password: string; code: string }) {
        const userId = me(ctx);
        const error = await this.confirmIdentity(ctx, userId, args, true);
        if (error) return fail(error.code);
        await this.twoFactor.remove(ctx, userId);
        await this.devices.forgetTrust(ctx, userId);
        this.sessions.forgetChecks();
        await this.events.publish(
            new StaffTwoFactorEvent(ctx, { userId, action: 'disabled', byUserId: userId }),
        );
        return { ok: true, error: null, recoveryCodes: null };
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.Authenticated)
    async regenerateBdRecoveryCodes(
        @Ctx() ctx: RequestContext,
        @Args() args: { password: string; code: string },
    ) {
        const userId = me(ctx);
        const error = await this.confirmIdentity(ctx, userId, args, false);
        if (error) return fail(error.code);
        const recoveryCodes = await this.twoFactor.newRecoveryCodes(ctx, userId);
        await this.events.publish(
            new StaffTwoFactorEvent(ctx, { userId, action: 'recoveryRegenerated', byUserId: userId }),
        );
        return { ok: true, error: null, recoveryCodes };
    }

    @Query()
    @Allow(Permission.Authenticated)
    bdMySessions(@Ctx() ctx: RequestContext) {
        return this.sessions.list(ctx, me(ctx));
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    async revokeBdSession(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const userId = me(ctx);
        const owner = await this.sessions.ownerOf(ctx, args.id);
        if (owner === null) return false;
        const own = String(owner) === String(userId);
        if (!own) {
            if (!ctx.userHasPermissions([MANAGE_STAFF])) throw new ForbiddenError();
            await this.mayManage(ctx, owner);
        }
        return (await this.sessions.revoke(ctx, [args.id], own ? 'user' : 'manager', userId)) > 0;
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    revokeBdOtherSessions(@Ctx() ctx: RequestContext) {
        return this.sessions.revokeAll(ctx, me(ctx), 'user', ctx.session?.id);
    }

    @Query()
    @Allow(Permission.Authenticated)
    async bdStaffAuthSettings(@Ctx() ctx: RequestContext) {
        return { ...(await this.sessions.settings(ctx)), enforced: this.sessions.enforced };
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    async setBdRequireTwoFactor(@Ctx() ctx: RequestContext, @Args() args: { required: boolean }) {
        const before = await this.sessions.settings(ctx);
        if (before.requireTwoFactorForAll !== args.required) {
            await this.sessions.saveSettings(ctx, { requireTwoFactorForAll: args.required });
            await this.events.publish(
                new StaffTwoFactorPolicyEvent(ctx, { requireForAll: args.required, byUserId: me(ctx) }),
            );
        }
        return { requireTwoFactorForAll: args.required, enforced: this.sessions.enforced };
    }

    @Query()
    @Allow(MANAGE_STAFF)
    async bdStaffSecurity(@Ctx() ctx: RequestContext) {
        const staff = await this.administrators.findAll(ctx, { take: 500 }, ['user']);
        return Promise.all(
            staff.items.map(async administrator => ({
                administratorId: administrator.id,
                name: `${administrator.firstName} ${administrator.lastName}`.trim(),
                identifier: administrator.user.identifier,
                twoFactorEnabled: await this.twoFactor.isEnabled(ctx, administrator.user.id),
                lockedUntil: await this.guard.lockedUntil(administrator.user.identifier),
                sessions: (await this.sessions.list(ctx, administrator.user.id)).length,
            })),
        );
    }

    @Query()
    @Allow(MANAGE_STAFF)
    async bdStaffSessions(@Ctx() ctx: RequestContext, @Args() args: { administratorId: ID }) {
        return this.sessions.list(ctx, (await this.target(ctx, args.administratorId)).id);
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    async revokeBdStaffSessions(@Ctx() ctx: RequestContext, @Args() args: { administratorId: ID }) {
        const user = await this.target(ctx, args.administratorId);
        const own = String(user.id) === String(me(ctx));
        return this.sessions.revokeAll(
            ctx,
            user.id,
            own ? 'user' : 'manager',
            own ? ctx.session?.id : undefined,
        );
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    async unlockBdStaffLogin(@Ctx() ctx: RequestContext, @Args() args: { administratorId: ID }) {
        const user = await this.target(ctx, args.administratorId);
        const unlocked = await this.guard.unlock(user.identifier);
        if (unlocked) {
            await this.events.publish(new StaffUnlockedEvent(ctx, { userId: user.id, byUserId: me(ctx) }));
        }
        return unlocked;
    }

    @Transaction()
    @Mutation()
    @Allow(MANAGE_STAFF)
    async resetBdStaffTwoFactor(@Ctx() ctx: RequestContext, @Args() args: { administratorId: ID }) {
        const user = await this.target(ctx, args.administratorId);
        // Your own two-factor goes off with your password and a code, not through here.
        if (String(user.id) === String(me(ctx))) throw new UserInputError('error.bd-staff-auth.not-yourself');
        const removed = await this.twoFactor.remove(ctx, user.id);
        if (!removed) return false;
        await this.sessions.revokeAll(ctx, user.id, 'twoFactorReset');
        this.sessions.forgetChecks();
        await this.events.publish(
            new StaffTwoFactorEvent(ctx, { userId: user.id, action: 'reset', byUserId: me(ctx) }),
        );
        return true;
    }

    /** The password, then a code. A recovery code counts only where `allowRecovery` says so. */
    private async confirmIdentity(
        ctx: RequestContext,
        userId: ID,
        args: { password: string; code: string },
        allowRecovery: boolean,
    ): Promise<{ code: string } | null> {
        if (!(await this.twoFactor.isEnabled(ctx, userId))) return { code: 'NOT_ENABLED' };
        if (!(await this.allowCodeTry(userId))) return { code: 'TOO_MANY_ATTEMPTS' };
        const password = await this.authService.verifyUserPassword(ctx, userId, args.password);
        if (isGraphQlErrorResult(password)) return { code: 'INVALID_PASSWORD' };
        const kind = await this.twoFactor.verify(ctx, userId, args.code, allowRecovery);
        if (!kind) return { code: 'INVALID_CODE' };
        if (kind === 'recovery') {
            await this.events.publish(
                new StaffTwoFactorEvent(ctx, { userId, action: 'recoveryUsed', byUserId: userId }),
            );
        }
        return null;
    }

    /** Ten tries per 15 minutes at the signed-in calls that check a code. */
    private allowCodeTry(userId: ID) {
        return this.guard.allow(`code:user:${userId}`, 10, 15 * 60_000);
    }

    /** The user behind a staff member, if the caller may manage them. */
    private async target(ctx: RequestContext, administratorId: ID): Promise<User> {
        const administrator = await this.administrators.findOne(ctx, administratorId, ['user']);
        if (!administrator) throw new UserInputError('error.bd-staff-auth.no-such-staff');
        await this.mayManage(ctx, administrator.user.id);
        return administrator.user;
    }

    /** Only the superadmin (support) manages a superadmin's sign-in; owners manage everyone else's. */
    private async mayManage(ctx: RequestContext, userId: ID) {
        if (String(userId) === String(ctx.activeUserId)) return;
        if (ctx.userHasPermissions([Permission.SuperAdmin])) return;
        const user = await this.connection
            .getRepository(ctx, User)
            .findOne({ where: { id: userId }, relations: { roles: true } });
        if (user?.roles.some(role => role.permissions.includes(Permission.SuperAdmin))) {
            throw new ForbiddenError();
        }
    }
}

function me(ctx: RequestContext): ID {
    if (!ctx.activeUserId) throw new ForbiddenError();
    return ctx.activeUserId;
}
