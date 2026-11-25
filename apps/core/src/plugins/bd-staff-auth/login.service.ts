import { Injectable } from '@nestjs/common';
import {
    Administrator,
    AdministratorService,
    EventBus,
    type ID,
    RequestContext,
    TransactionalConnection,
    type User,
} from '@vendure/core';
import { IsNull } from 'typeorm';
import { LOGIN_ERRORS } from './constants';
import { DeviceService, ipOf, userAgentOf } from './device.service';
import {
    StaffLockedEvent,
    StaffLoginEvent,
    StaffLoginFailedEvent,
    type StaffLoginMethod,
    StaffTwoFactorEvent,
} from './events';
import { LoginGuardService } from './login-guard.service';
import { detach } from './session.service';
import { TwoFactorService } from './two-factor.service';

export interface StaffLoginInput {
    username: string;
    password: string;
    /** The 6-digit code from the authenticator app. */
    code?: string | null;
    /** One of the recovery codes, instead of `code`. */
    recoveryCode?: string | null;
    /** "Remember this device for 30 days": no code is asked on this browser until then. */
    rememberDevice?: boolean | null;
}

/**
 * Staff sign-in, step by step: the limits first (so a locked name is refused before its password is
 * even looked at), then the password, then the second factor, then the device. What the caller
 * learns: nothing about a wrong name or password beyond "wrong"; "code required" only once the
 * password was right.
 */
@Injectable()
export class StaffLoginService {
    constructor(
        private guard: LoginGuardService,
        private twoFactor: TwoFactorService,
        private devices: DeviceService,
        private administrators: AdministratorService,
        private connection: TransactionalConnection,
        private events: EventBus,
    ) {}

    async authenticate(
        ctx: RequestContext,
        input: StaffLoginInput,
        checkPassword: () => Promise<User | false | string>,
    ): Promise<User | false | string> {
        const identifier = String(input.username ?? '').slice(0, 100);
        const ip = ipOf(ctx.req);
        const gate = await this.guard.check(identifier, ip);
        if (gate !== 'ok') {
            // The password is not checked at all, so a refusal says nothing about it.
            await this.refused(ctx, identifier, null, gate);
            return gate === 'locked' ? LOGIN_ERRORS.locked : LOGIN_ERRORS.throttled;
        }

        const user = await checkPassword();
        // A customer's password is not a way into the admin: the same answer as a wrong one.
        // So is a deactivated staff member's (phase 24, staff management).
        const administrator =
            typeof user === 'object' ? await this.administrators.findOneByUserId(ctx, user.id) : undefined;
        const staff =
            typeof user === 'object' && administrator && !administrator.customFields.deactivatedAt
                ? user
                : null;
        if (!staff) {
            await this.failed(ctx, identifier, null, 'credentials');
            return false;
        }

        let method: StaffLoginMethod = 'password';
        if (await this.twoFactor.isEnabled(ctx, staff.id)) {
            const code = (input.code ?? '').trim() || (input.recoveryCode ?? '').trim();
            if (code) {
                const kind = await this.twoFactor.verify(ctx, staff.id, code);
                if (!kind) {
                    await this.failed(ctx, identifier, staff.id, 'code');
                    return LOGIN_ERRORS.codeInvalid;
                }
                method = kind;
            } else if (await this.devices.isTrusted(ctx, staff.id)) {
                method = 'trustedDevice';
            } else {
                return LOGIN_ERRORS.codeRequired;
            }
        }

        await this.guard.succeed(identifier);
        const trust = !!input.rememberDevice && (method === 'totp' || method === 'recovery');
        const device = await this.devices.seen(ctx, staff.id, trust);
        if (method === 'recovery') {
            await this.events.publish(
                new StaffTwoFactorEvent(ctx, {
                    userId: staff.id,
                    action: 'recoveryUsed',
                    byUserId: staff.id,
                }),
            );
        }
        // Delivered once the sign-in has committed; a sign-in refused later on never sends it.
        await this.events.publish(
            new StaffLoginEvent(ctx, {
                userId: staff.id,
                identifier: staff.identifier,
                method,
                newDevice: device.newDevice,
                deviceKey: device.deviceKey,
                ip,
                userAgent: userAgentOf(ctx.req),
            }),
        );
        return staff;
    }

    /** A wrong password or code: counted, and the name is locked when that was one too many. */
    private async failed(
        ctx: RequestContext,
        identifier: string,
        userId: ID | null,
        reason: 'credentials' | 'code',
    ) {
        const ip = ipOf(ctx.req);
        const lockedUntil = await this.guard.fail(identifier, ip);
        // Which account a wrong password was meant for is only looked up for the record.
        const knownUserId = userId ?? (await this.userIdOf(ctx, identifier));
        await this.refused(ctx, identifier, knownUserId, reason);
        if (lockedUntil) {
            await this.events.publish(
                new StaffLockedEvent(detach(ctx), {
                    identifier,
                    userId: knownUserId,
                    until: lockedUntil,
                    ip,
                }),
            );
        }
    }

    private async refused(
        ctx: RequestContext,
        identifier: string,
        userId: ID | null,
        reason: StaffLoginFailedEvent['input']['reason'],
    ) {
        await this.events.publish(
            new StaffLoginFailedEvent(detach(ctx), {
                identifier,
                userId,
                reason,
                ip: ipOf(ctx.req),
                userAgent: userAgentOf(ctx.req),
            }),
        );
    }

    private async userIdOf(ctx: RequestContext, identifier: string): Promise<ID | null> {
        const administrator = await this.connection.getRepository(ctx, Administrator).findOne({
            where: { emailAddress: identifier.trim(), deletedAt: IsNull() },
            relations: { user: true },
        });
        return administrator?.user?.id ?? null;
    }
}
