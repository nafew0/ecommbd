import { Injectable } from '@nestjs/common';
import {
    Administrator,
    AuthService,
    EventBus,
    type ID,
    isGraphQlErrorResult,
    LanguageCode,
    Logger,
    Permission,
    RequestContext,
    Role,
    TransactionalConnection,
} from '@vendure/core';
import { In, LessThanOrEqual } from 'typeorm';
import { BdActivityEvent, StoreSettingsService } from '../bd-core';
import { LoginGuardService, StaffClock, TwoFactorService } from '../bd-staff-auth';
import { SmsService } from '../notifications';
import { loggerCtx, MANAGER_ROLE, OWNER_ROLE, TRANSFER_OFFER_TTL_MS, TRANSFER_WINDOW_MS } from './constants';
import { BdOwnershipTransfer } from './entities';
import { TRANSFER_SMS } from './i18n';
import { isOwnerUser, nameOf, StaffService } from './staff.service';

export type TransferError =
    | 'NOT_OWNER'
    | 'INVALID_PASSWORD'
    | 'INVALID_CODE'
    | 'TOO_MANY_ATTEMPTS'
    | 'INVALID_TARGET'
    | 'TRANSFER_PENDING'
    | 'NOT_FOUND'
    | 'NOT_ALLOWED';

export interface TransferView {
    id: ID;
    status: BdOwnershipTransfer['status'];
    from: { administratorId: string; name: string };
    to: { administratorId: string; name: string };
    createdAt: Date;
    offerExpiresAt: Date;
    acceptedAt: Date | null;
    /** When the roles change, unless it is cancelled before. */
    completeAfter: Date | null;
    /** The caller is the one it was offered to, and hasn't answered yet. */
    canAccept: boolean;
    canCancel: boolean;
}

const OPEN = ['offered', 'accepted'] as const;

/**
 * Handing the store to a new owner (roadmap phase 24). The owner proves it is them (password, and
 * a two-factor code when they have two-factor), the new owner (already on the staff) accepts, and
 * 24 hours after that a scheduled task swaps the roles: the new owner gets Owner, the old one
 * Manager. Until then the owner who offered can cancel. Each step sends an SMS to the store's
 * owner mobile and is written to the activity log.
 */
@Injectable()
export class TransferService {
    constructor(
        private connection: TransactionalConnection,
        private staff: StaffService,
        private authService: AuthService,
        private twoFactor: TwoFactorService,
        private guard: LoginGuardService,
        private clock: StaffClock,
        private sms: SmsService,
        private storeSettings: StoreSettingsService,
        private events: EventBus,
    ) {}

    /** The transfer in progress, for the two people in it and for whoever manages staff. */
    async current(ctx: RequestContext): Promise<TransferView | null> {
        const transfer = await this.connection
            .getRepository(ctx, BdOwnershipTransfer)
            .findOne({ where: { status: In([...OPEN]) }, order: { id: 'DESC' } });
        if (!transfer) return null;
        const me = await this.staff.me(ctx);
        const involved =
            !!me && [transfer.fromAdministratorId, transfer.toAdministratorId].includes(String(me.id));
        if (!involved && !(await this.staff.isOwner(ctx))) return null;
        return this.view(ctx, transfer, me);
    }

    async start(
        ctx: RequestContext,
        input: { administratorId: ID; password: string; code?: string | null },
    ): Promise<{ transfer: TransferView | null; error: TransferError | null }> {
        const no = (error: TransferError) => ({ transfer: null, error });
        const me = await this.staff.me(ctx);
        // Support doesn't own the store: only someone holding the Owner role can hand it over.
        if (!me || !isOwnerUser(me.user) || me.customFields.deactivatedAt) return no('NOT_OWNER');
        // Ten tries per 15 minutes: the password and the code are checked here.
        if (!(await this.guard.allow(`transfer:user:${me.user.id}`, 10, 15 * 60_000))) {
            return no('TOO_MANY_ATTEMPTS');
        }
        const password = await this.authService.verifyUserPassword(
            ctx,
            me.user.id,
            String(input.password ?? ''),
        );
        if (password !== true || isGraphQlErrorResult(password)) return no('INVALID_PASSWORD');
        if (await this.twoFactor.isEnabled(ctx, me.user.id)) {
            const kind = await this.twoFactor.verify(ctx, me.user.id, String(input.code ?? ''), false);
            if (!kind) return no('INVALID_CODE');
        }
        const target = await this.staff.member(ctx, input.administratorId);
        if (!target || String(target.id) === String(me.id) || target.customFields.deactivatedAt) {
            return no('INVALID_TARGET');
        }
        const repository = this.connection.getRepository(ctx, BdOwnershipTransfer);
        if (await repository.findOne({ where: { status: In([...OPEN]) } })) return no('TRANSFER_PENDING');
        const now = this.clock.now();
        const transfer = await repository.save(
            new BdOwnershipTransfer({
                fromAdministratorId: String(me.id),
                toAdministratorId: String(target.id),
                status: 'offered',
                offerExpiresAt: new Date(now.getTime() + TRANSFER_OFFER_TTL_MS),
                acceptedAt: null,
                completeAfter: null,
                endedAt: null,
                endReason: '',
            }),
        );
        await this.announce(ctx, transfer, 'started', nameOf(target));
        await this.record(ctx, 'staff.transferStarted', transfer, { to: nameOf(target) });
        return { transfer: await this.view(ctx, transfer, me), error: null };
    }

    /** The new owner says yes: the 24 hours start now. */
    async accept(
        ctx: RequestContext,
        id: ID,
    ): Promise<{ transfer: TransferView | null; error: TransferError | null }> {
        const me = await this.staff.me(ctx);
        const repository = this.connection.getRepository(ctx, BdOwnershipTransfer);
        const transfer = await repository.findOne({ where: { id, status: 'offered' } });
        const now = this.clock.now();
        if (
            !me ||
            !transfer ||
            transfer.toAdministratorId !== String(me.id) ||
            transfer.offerExpiresAt <= now
        ) {
            return { transfer: null, error: 'NOT_FOUND' };
        }
        transfer.status = 'accepted';
        transfer.acceptedAt = now;
        transfer.completeAfter = new Date(now.getTime() + TRANSFER_WINDOW_MS);
        await repository.save(transfer);
        await this.announce(ctx, transfer, 'accepted', nameOf(me));
        await this.record(ctx, 'staff.transferAccepted', transfer, {
            completeAfter: transfer.completeAfter.toISOString(),
        });
        return { transfer: await this.view(ctx, transfer, me), error: null };
    }

    /**
     * Stops a transfer that hasn't been carried out: the owner who offered it (any time in the
     * window), another owner, support, or the person it was offered to (declining).
     */
    async cancel(ctx: RequestContext, id: ID): Promise<{ ok: boolean; error: TransferError | null }> {
        const me = await this.staff.me(ctx);
        const repository = this.connection.getRepository(ctx, BdOwnershipTransfer);
        const transfer = await repository.findOne({ where: { id, status: In([...OPEN]) } });
        if (!transfer) return { ok: false, error: 'NOT_FOUND' };
        const declining = !!me && transfer.toAdministratorId === String(me.id);
        const owner =
            ctx.userHasPermissions([Permission.SuperAdmin]) ||
            (!!me && isOwnerUser(me.user) && !me.customFields.deactivatedAt);
        if (!declining && !owner) return { ok: false, error: 'NOT_ALLOWED' };
        await this.end(ctx, transfer, 'cancelled', owner ? 'cancelled' : 'declined');
        return { ok: true, error: null };
    }

    /**
     * The scheduled task: carries out transfers whose 24 hours are over, and lets offers nobody
     * accepted lapse. Returns how many were completed.
     */
    async completeDue(): Promise<number> {
        const ctx = await this.staff.systemContext();
        const repository = this.connection.getRepository(ctx, BdOwnershipTransfer);
        const now = this.clock.now();
        for (const stale of await repository.find({
            where: { status: 'offered', offerExpiresAt: LessThanOrEqual(now) },
        })) {
            await this.end(RequestContext.empty(), stale, 'cancelled', 'expired', ctx);
        }
        let completed = 0;
        for (const due of await repository.find({
            where: { status: 'accepted', completeAfter: LessThanOrEqual(now) },
            order: { id: 'ASC' },
        })) {
            try {
                if (await this.complete(ctx, due)) completed += 1;
            } catch (error) {
                Logger.error(
                    `Ownership transfer ${due.id} could not be completed: ${String(error)}`,
                    loggerCtx,
                );
            }
        }
        return completed;
    }

    private async complete(ctx: RequestContext, transfer: BdOwnershipTransfer): Promise<boolean> {
        const from = await this.staff.member(ctx, transfer.fromAdministratorId);
        const to = await this.staff.member(ctx, transfer.toAdministratorId);
        const roles = await this.connection
            .getRepository(ctx, Role)
            .find({ where: { code: In([OWNER_ROLE, MANAGER_ROLE]) } });
        const ownerRole = roles.find(role => role.code === OWNER_ROLE);
        const managerRole = roles.find(role => role.code === MANAGER_ROLE);
        // Someone left, or was deactivated, during the 24 hours: nothing changes hands.
        if (!from || !to || to.customFields.deactivatedAt || !ownerRole || !managerRole) {
            await this.end(RequestContext.empty(), transfer, 'cancelled', 'no-longer-possible', ctx);
            return false;
        }
        await this.connection
            .withTransaction(ctx, async txCtx => {
                const done = await this.connection
                    .getRepository(txCtx, BdOwnershipTransfer)
                    .update(
                        { id: transfer.id, status: 'accepted' },
                        { status: 'completed', endedAt: this.clock.now(), endReason: 'completed' },
                    );
                // Cancelled a moment ago, or another process got there first.
                if (!done.affected) throw new Skipped();
                to.user.roles = [ownerRole];
                from.user.roles = [managerRole];
                await this.connection.getRepository(txCtx, Administrator).manager.save([to.user, from.user]);
            })
            .catch(error => {
                if (!(error instanceof Skipped)) throw error;
            });
        const after = await this.connection.rawConnection
            .getRepository(BdOwnershipTransfer)
            .findOne({ where: { id: transfer.id } });
        if (after?.status !== 'completed') return false;
        await this.staff.refreshSessions([to.user.id, from.user.id]);
        await this.announce(ctx, transfer, 'completed', nameOf(to));
        // Nobody is behind this step: the entry says "System".
        await this.record(RequestContext.empty(), 'staff.transferCompleted', transfer, {
            newOwner: nameOf(to),
            previousOwner: nameOf(from),
            previousOwnerRole: MANAGER_ROLE,
        });
        return true;
    }

    private async end(
        ctx: RequestContext,
        transfer: BdOwnershipTransfer,
        status: 'cancelled',
        reason: string,
        dbCtx: RequestContext = ctx,
    ) {
        const done = await this.connection
            .getRepository(dbCtx, BdOwnershipTransfer)
            .update(
                { id: transfer.id, status: In([...OPEN]) },
                { status, endedAt: this.clock.now(), endReason: reason },
            );
        if (!done.affected) return;
        const to = await this.connection
            .getRepository(dbCtx, Administrator)
            .findOne({ where: { id: transfer.toAdministratorId }, withDeleted: true });
        await this.announce(dbCtx, transfer, 'cancelled', to ? nameOf(to) : '');
        await this.record(ctx, 'staff.transferCancelled', transfer, { reason });
    }

    /** One SMS per step to the store's owner mobile (Store settings). Without one, nothing is sent. */
    private async announce(
        ctx: RequestContext,
        transfer: BdOwnershipTransfer,
        step: keyof typeof TRANSFER_SMS,
        name: string,
    ) {
        try {
            const to = (await this.storeSettings.get(ctx)).profile.ownerPhone;
            if (!to) return;
            const language = ctx.channel.defaultLanguageCode === LanguageCode.en ? 'en' : 'bn';
            await this.sms.queueSecuritySms(ctx, {
                to,
                text: TRANSFER_SMS[step][language](name.slice(0, 40) || 'staff'),
                language,
                key: `staff-transfer:${transfer.id}:${step}`,
            });
        } catch (error) {
            Logger.error(`Could not send an ownership transfer SMS: ${String(error)}`, loggerCtx);
        }
    }

    private record(
        ctx: RequestContext,
        action: string,
        transfer: BdOwnershipTransfer,
        after: Record<string, unknown>,
    ) {
        return this.events.publish(
            new BdActivityEvent(ctx, {
                action,
                entityType: 'OwnershipTransfer',
                entityId: transfer.id,
                after: {
                    fromAdministratorId: transfer.fromAdministratorId,
                    toAdministratorId: transfer.toAdministratorId,
                    ...after,
                },
            }),
        );
    }

    private async view(
        ctx: RequestContext,
        transfer: BdOwnershipTransfer,
        me: Administrator | undefined,
    ): Promise<TransferView> {
        const people = await this.connection.getRepository(ctx, Administrator).find({
            where: { id: In([transfer.fromAdministratorId, transfer.toAdministratorId]) },
            withDeleted: true,
        });
        const person = (id: string) => {
            const found = people.find(candidate => String(candidate.id) === id);
            return { administratorId: id, name: found ? nameOf(found) : '' };
        };
        const mine = (id: string) => !!me && String(me.id) === id;
        const owner = ctx.userHasPermissions([Permission.SuperAdmin]) || (!!me && isOwnerUser(me.user));
        return {
            id: transfer.id,
            status: transfer.status,
            from: person(transfer.fromAdministratorId),
            to: person(transfer.toAdministratorId),
            createdAt: transfer.createdAt,
            offerExpiresAt: transfer.offerExpiresAt,
            acceptedAt: transfer.acceptedAt,
            completeAfter: transfer.completeAfter,
            canAccept: transfer.status === 'offered' && mine(transfer.toAdministratorId),
            canCancel: owner || mine(transfer.toAdministratorId),
        };
    }
}

class Skipped extends Error {}
