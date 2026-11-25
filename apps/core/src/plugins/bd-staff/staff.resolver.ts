import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, type ID, Permission, RequestContext } from '@vendure/core';
import { InviteService } from './invite.service';
import { StaffRoleService } from './staff-role.service';
import { MANAGE_STAFF, StaffService } from './staff.service';
import { TransferService } from './transfer.service';

@Resolver()
export class StaffResolver {
    constructor(
        private staff: StaffService,
        private invites: InviteService,
        private roles: StaffRoleService,
        private transfers: TransferService,
    ) {}

    @Query()
    @Allow(MANAGE_STAFF)
    bdStaff(@Ctx() ctx: RequestContext) {
        return this.staff.list(ctx);
    }

    @Query()
    @Allow(MANAGE_STAFF)
    bdStaffInvites(@Ctx() ctx: RequestContext) {
        return this.invites.pending(ctx);
    }

    @Query()
    @Allow(Permission.Public)
    bdStaffInvite(@Ctx() ctx: RequestContext, @Args() args: { token: string }) {
        return this.invites.preview(ctx, args.token);
    }

    @Query()
    @Allow(MANAGE_STAFF)
    bdStaffRoles(@Ctx() ctx: RequestContext) {
        return this.roles.list(ctx);
    }

    @Query()
    @Allow(MANAGE_STAFF)
    bdAssignablePermissions(@Ctx() ctx: RequestContext) {
        return this.roles.assignable(ctx);
    }

    @Query()
    @Allow(Permission.Authenticated)
    bdOwnershipTransfer(@Ctx() ctx: RequestContext) {
        return this.transfers.current(ctx);
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    inviteBdStaff(@Ctx() ctx: RequestContext, @Args() args: { contact: string; roleId: ID }) {
        return this.invites.invite(ctx, args);
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    resendBdStaffInvite(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.invites.resend(ctx, args.id);
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    cancelBdStaffInvite(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.invites.cancel(ctx, args.id);
    }

    /** Public: the link is the proof. Rate-limited per address in the service. */
    @Mutation()
    @Allow(Permission.Public)
    acceptBdStaffInvite(
        @Ctx() ctx: RequestContext,
        @Args()
        args: { input: { token: string; firstName: string; lastName?: string | null; password: string } },
    ) {
        return this.invites.accept(ctx, args.input);
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    setBdStaffRole(@Ctx() ctx: RequestContext, @Args() args: { administratorId: ID; roleId: ID }) {
        return this.staff.setRole(ctx, args.administratorId, args.roleId);
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    deactivateBdStaff(@Ctx() ctx: RequestContext, @Args() args: { administratorId: ID }) {
        return this.staff.deactivate(ctx, args.administratorId);
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    reactivateBdStaff(@Ctx() ctx: RequestContext, @Args() args: { administratorId: ID }) {
        return this.staff.reactivate(ctx, args.administratorId);
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    saveBdStaffRole(
        @Ctx() ctx: RequestContext,
        @Args() args: { input: { id?: ID | null; name: string; permissions: string[] } },
    ) {
        return this.roles.save(ctx, args.input);
    }

    @Mutation()
    @Allow(MANAGE_STAFF)
    deleteBdStaffRole(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.roles.delete(ctx, args.id);
    }

    /** Only someone holding the Owner role gets past the service's first check. */
    @Mutation()
    @Allow(MANAGE_STAFF)
    startBdOwnershipTransfer(
        @Ctx() ctx: RequestContext,
        @Args() args: { input: { administratorId: ID; password: string; code?: string | null } },
    ) {
        return this.transfers.start(ctx, args.input);
    }

    /** Any signed-in staff member may be offered the store; the service checks it is this one. */
    @Mutation()
    @Allow(Permission.Authenticated)
    acceptBdOwnershipTransfer(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.transfers.accept(ctx, args.id);
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    cancelBdOwnershipTransfer(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.transfers.cancel(ctx, args.id);
    }
}
