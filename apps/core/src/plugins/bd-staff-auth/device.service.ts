import { Inject, Injectable } from '@nestjs/common';
import { ConfigService, type ID, RequestContext, TransactionalConnection } from '@vendure/core';
import { createHash } from 'node:crypto';
import { LessThan, MoreThan } from 'typeorm';
import { StaffClock } from './clock';
import {
    BD_STAFF_AUTH_PLUGIN_OPTIONS,
    type BdStaffAuthPluginOptions,
    DEVICE_COOKIE,
    DEVICE_COOKIE_MS,
    TRUSTED_DEVICE_MS,
} from './constants';
import { BdStaffDevice } from './entities';
import { newDeviceToken, readDeviceToken } from './totp';

type Req = NonNullable<RequestContext['req']>;

/**
 * The browsers staff sign in on. A signed, HttpOnly cookie gives each browser a random ID; what we
 * know about it (which users signed in on it, and until when it may skip the code) is kept here on
 * the server, per user. So "remember this device" belongs to one user on one browser, and taking
 * it back is a database update: no cookie has to be reached.
 */
@Injectable()
export class DeviceService {
    constructor(
        @Inject(BD_STAFF_AUTH_PLUGIN_OPTIONS) private options: BdStaffAuthPluginOptions,
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private clock: StaffClock,
    ) {}

    /** Has this user ticked "remember this device" on this browser in the last 30 days? */
    async isTrusted(ctx: RequestContext, userId: ID): Promise<boolean> {
        const deviceHash = this.read(ctx.req);
        if (!deviceHash) return false;
        const row = await this.connection
            .getRepository(ctx, BdStaffDevice)
            .findOne({ where: { userId, deviceHash, trustedUntil: MoreThan(this.clock.now()) } });
        return !!row;
    }

    /**
     * Notes a sign-in on this browser (giving it a cookie if it has none) and, with `trust`,
     * remembers it for 30 days. Says whether the user was never seen on it before.
     */
    async seen(
        ctx: RequestContext,
        userId: ID,
        trust: boolean,
    ): Promise<{ newDevice: boolean; deviceKey: string }> {
        const deviceHash = this.read(ctx.req) ?? this.issue(ctx.req);
        const repository = this.connection.getRepository(ctx, BdStaffDevice);
        const now = this.clock.now();
        const existing = await repository.findOne({ where: { userId, deviceHash } });
        const row = existing ?? new BdStaffDevice({ userId, deviceHash, trustedUntil: null });
        row.lastSeenAt = now;
        row.userAgent = userAgentOf(ctx.req);
        if (trust) row.trustedUntil = new Date(now.getTime() + TRUSTED_DEVICE_MS);
        await repository.save(row);
        return { newDevice: !existing, deviceKey: deviceHash.slice(0, 16) };
    }

    /** No browser skips the code for this user any more (two-factor reset, all sessions ended). */
    async forgetTrust(ctx: RequestContext, userId: ID): Promise<void> {
        await this.connection.getRepository(ctx, BdStaffDevice).update({ userId }, { trustedUntil: null });
    }

    /** Daily: browsers nobody signed in on for a year. */
    async prune(): Promise<number> {
        const before = new Date(this.clock.now().getTime() - DEVICE_COOKIE_MS);
        const result = await this.connection.rawConnection
            .getRepository(BdStaffDevice)
            .delete({ lastSeenAt: LessThan(before) });
        return result.affected ?? 0;
    }

    private read(req: Req | undefined): string | null {
        const device = readDeviceToken(cookie(req, DEVICE_COOKIE), this.options.secret);
        return device ? hash(device) : null;
    }

    private issue(req: Req | undefined): string {
        const { token, device } = newDeviceToken(this.options.secret);
        // Only the Admin API reads it, so only the Admin API is sent it.
        req?.res?.cookie(DEVICE_COOKIE, token, {
            httpOnly: true,
            sameSite: 'lax',
            secure: this.options.secureCookies,
            maxAge: DEVICE_COOKIE_MS,
            path: `/${this.configService.apiOptions.adminApiPath}`,
        });
        return hash(device);
    }
}

const hash = (device: string) => createHash('sha256').update(device).digest('hex');

function cookie(req: Req | undefined, name: string): string | undefined {
    for (const part of (req?.headers.cookie ?? '').split(';')) {
        const separator = part.indexOf('=');
        if (separator > 0 && part.slice(0, separator).trim() === name) {
            return decodeURIComponent(part.slice(separator + 1).trim());
        }
    }
    return undefined;
}

export function userAgentOf(req: Req | undefined): string {
    return String(req?.headers['user-agent'] ?? '').slice(0, 300);
}

export function ipOf(req: Req | undefined): string {
    return String(req?.ip ?? '').slice(0, 45);
}
