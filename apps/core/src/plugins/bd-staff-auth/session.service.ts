import { Inject, Injectable } from '@nestjs/common';
import {
    AuthenticatedSession,
    ConfigService,
    EventBus,
    ForbiddenError,
    type ID,
    LogLevel,
    NATIVE_AUTH_STRATEGY_NAME,
    Permission,
    RequestContext,
    SettingsStoreService,
    TransactionalConnection,
} from '@vendure/core';
import { In, LessThan, MoreThan } from 'typeorm';
import { StaffClock } from './clock';
import {
    BD_STAFF_AUTH_PLUGIN_OPTIONS,
    type BdStaffAuthPluginOptions,
    CHECK_EVERY_MS,
    manageStaffPermission,
    SESSION_ABSOLUTE_MS,
    SESSION_IDLE_MS,
    STAFF_AUTH_SETTINGS_KEY,
    TOUCH_EVERY_MS,
} from './constants';
import { DeviceService, ipOf, userAgentOf } from './device.service';
import { BdStaffSession } from './entities';
import { StaffSessionRevokedEvent } from './events';
import { describeDevice } from './totp';
import { TwoFactorService } from './two-factor.service';

export interface StaffAuthSettings {
    requireTwoFactorForAll: boolean;
}

export interface StaffSessionView {
    id: ID;
    current: boolean;
    device: string;
    userAgent: string;
    ip: string;
    createdAt: Date;
    lastActiveAt: Date;
    expiresAt: Date;
}

type RevokeReason = StaffSessionRevokedEvent['input']['reason'];

/**
 * Admin sessions: where each was opened, when it was last used, ending them, and the two rules
 * Vendure has no setting for: a session ends after 12 hours without a request and 7 days after
 * sign-in. Vendure keeps the session itself (its `session` table and cache); our table adds the
 * rest, keyed by the session.
 *
 * Also answers "must this user set up two-factor before doing anything else?".
 */
@Injectable()
export class StaffSessionService {
    /** Sessions checked a moment ago (and free to go on), so a burst of requests costs one lookup. */
    private readonly checked = new Map<string, number>();
    private settingsCache: { value: StaffAuthSettings; at: number } | undefined;

    constructor(
        @Inject(BD_STAFF_AUTH_PLUGIN_OPTIONS) private options: BdStaffAuthPluginOptions,
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private settingsStore: SettingsStoreService,
        private twoFactor: TwoFactorService,
        private devices: DeviceService,
        private events: EventBus,
        private clock: StaffClock,
    ) {}

    /** Is two-factor enforced at all on this server (STAFF_2FA_ENFORCE, and a key to encrypt secrets)? */
    get enforced(): boolean {
        return this.options.enforceTwoFactor && this.twoFactor.available;
    }

    async settings(ctx: RequestContext): Promise<StaffAuthSettings> {
        const now = Date.now();
        if (!this.settingsCache || now - this.settingsCache.at > 30_000) {
            const stored = await this.settingsStore.get<StaffAuthSettings>(ctx, STAFF_AUTH_SETTINGS_KEY);
            this.settingsCache = {
                value: { requireTwoFactorForAll: !!stored?.requireTwoFactorForAll },
                at: now,
            };
        }
        return this.settingsCache.value;
    }

    async saveSettings(ctx: RequestContext, settings: StaffAuthSettings): Promise<void> {
        const result = await this.settingsStore.set(ctx, STAFF_AUTH_SETTINGS_KEY, settings);
        if (!result.result) throw new Error(`Could not save the staff sign-in settings: ${result.error}`);
        this.settingsCache = undefined;
        this.checked.clear();
    }

    /**
     * Owners (whoever may manage staff, and the superadmin) must have two-factor; so must everyone
     * when the store says so. The rule itself, whether or not this server enforces it.
     */
    async twoFactorRequired(ctx: RequestContext): Promise<boolean> {
        if (ctx.userHasPermissions([manageStaffPermission.Permission as Permission])) return true;
        return (await this.settings(ctx)).requireTwoFactorForAll;
    }

    /** Signed in, but confined to setting up two-factor. */
    async mustEnrol(ctx: RequestContext): Promise<boolean> {
        if (!this.enforced || !ctx.activeUserId) return false;
        if (!(await this.twoFactorRequired(ctx))) return false;
        return !(await this.twoFactor.isEnabled(ctx, ctx.activeUserId));
    }

    /** Something about this user changed (two-factor on or off): decide again on their next request. */
    forgetChecks() {
        this.checked.clear();
    }

    /**
     * Run on every request of a signed-in admin session: ends a session that ran out of time, notes
     * that it is in use, and says whether the user is confined to two-factor setup.
     */
    async check(ctx: RequestContext): Promise<{ mustEnrol: boolean }> {
        const session = ctx.session;
        if (!session?.user) return { mustEnrol: false };
        const key = String(session.id);
        const now = this.clock.now().getTime();
        const last = this.checked.get(key);
        if (last !== undefined && now >= last && now - last < CHECK_EVERY_MS) return { mustEnrol: false };

        const repository = this.connection.rawConnection.getRepository(BdStaffSession);
        let row = await repository.findOne({ where: { sessionId: session.id } });
        if (!row) {
            // A session made some other way than our sign-in (or before this was built).
            row = await this.start(session.id, session.user.id, ctx.req);
            if (!row) return { mustEnrol: false };
        }
        const idle = now - row.lastActiveAt.getTime() > SESSION_IDLE_MS;
        if (idle || now - row.startedAt.getTime() > SESSION_ABSOLUTE_MS) {
            await this.revoke(ctx, [session.id], idle ? 'idle' : 'absolute', null);
            throw new ForbiddenError(LogLevel.Verbose);
        }
        if (now - row.lastActiveAt.getTime() > TOUCH_EVERY_MS) {
            await repository.update(
                { id: row.id },
                { lastActiveAt: new Date(now), ip: ipOf(ctx.req) || row.ip },
            );
        }
        const mustEnrol = await this.mustEnrol(ctx);
        if (mustEnrol) {
            this.checked.delete(key);
        } else {
            if (this.checked.size > 5000) this.checked.clear();
            this.checked.set(key, now);
        }
        return { mustEnrol };
    }

    /** The user's open admin sessions, the one asking first. */
    async list(ctx: RequestContext, userId: ID): Promise<StaffSessionView[]> {
        const now = this.clock.now();
        const sessions = await this.openSessions(ctx, userId);
        const rows = sessions.length
            ? await this.connection
                  .getRepository(ctx, BdStaffSession)
                  .find({ where: { sessionId: In(sessions.map(session => session.id)) } })
            : [];
        const byId = new Map(rows.map(row => [String(row.sessionId), row]));
        return (
            sessions
                .map(session => {
                    const row = byId.get(String(session.id));
                    // No row yet: signed in but not used since (or from before this was built). Its
                    // clock starts with its first request.
                    const createdAt = row?.startedAt ?? session.createdAt;
                    const lastActiveAt = row?.lastActiveAt ?? session.createdAt;
                    const expiresAt = row
                        ? Math.min(
                              createdAt.getTime() + SESSION_ABSOLUTE_MS,
                              lastActiveAt.getTime() + SESSION_IDLE_MS,
                          )
                        : now.getTime() + SESSION_IDLE_MS;
                    return {
                        id: session.id,
                        current: String(session.id) === String(ctx.session?.id),
                        device: describeDevice(row?.userAgent),
                        userAgent: row?.userAgent ?? '',
                        ip: row?.ip ?? '',
                        createdAt,
                        lastActiveAt,
                        expiresAt: new Date(expiresAt),
                    };
                })
                // Out of time but not asked for since: as good as ended (the daily clean-up removes it).
                .filter(view => view.expiresAt > now)
                .sort(
                    (a, b) =>
                        Number(b.current) - Number(a.current) ||
                        b.lastActiveAt.getTime() - a.lastActiveAt.getTime(),
                )
        );
    }

    /** Whose session is it? Null when there is no such admin session. */
    async ownerOf(ctx: RequestContext, sessionId: ID): Promise<ID | null> {
        const session = await this.connection
            .getRepository(ctx, AuthenticatedSession)
            .findOne({ where: { id: sessionId, apiType: 'admin' }, relations: { user: true } });
        return session?.user?.id ?? null;
    }

    /** Ends every admin session of the user, except `keepSessionId`. Returns how many. */
    async revokeAll(
        ctx: RequestContext,
        userId: ID,
        reason: RevokeReason,
        keepSessionId?: ID,
    ): Promise<number> {
        const sessions = (await this.openSessions(ctx, userId)).filter(
            session => String(session.id) !== String(keepSessionId),
        );
        // Whoever held one of those sessions may also hold a "remembered" browser.
        await this.devices.forgetTrust(ctx, userId);
        return this.revoke(
            ctx,
            sessions.map(session => session.id),
            reason,
            ctx.activeUserId ?? null,
        );
    }

    /**
     * Ends sessions now: the row and Vendure's cached copy are both removed, so the very next
     * request with that session is refused.
     */
    async revoke(
        ctx: RequestContext,
        sessionIds: ID[],
        reason: RevokeReason,
        byUserId: ID | null,
    ): Promise<number> {
        if (!sessionIds.length) return 0;
        // Not in the request's transaction: an ended session stays ended even if the request fails.
        const sessions = await this.connection.rawConnection
            .getRepository(AuthenticatedSession)
            .find({ where: { id: In(sessionIds) }, relations: { user: true } });
        if (!sessions.length) return 0;
        const users = new Map<string, { userId: ID; sessions: number }>();
        for (const session of sessions) {
            const entry = users.get(String(session.user.id)) ?? { userId: session.user.id, sessions: 0 };
            entry.sessions += 1;
            users.set(String(session.user.id), entry);
        }
        const ids = sessions.map(session => session.id);
        const tokens = sessions.map(session => session.token);
        await this.connection.rawConnection.getRepository(BdStaffSession).delete({ sessionId: In(ids) });
        await this.connection.rawConnection.getRepository(AuthenticatedSession).delete({ id: In(ids) });
        for (const token of tokens) {
            await this.configService.authOptions.sessionCacheStrategy.delete(token);
        }
        for (const id of ids) this.checked.delete(String(id));
        for (const entry of users.values()) {
            await this.events.publish(
                new StaffSessionRevokedEvent(detach(ctx), { ...entry, byUserId, reason }),
            );
        }
        return sessions.length;
    }

    /**
     * Daily: ends the sessions that ran out of time without ever being asked for again, and removes
     * our rows whose session Vendure has already removed (signed out, or expired).
     */
    async prune(): Promise<number> {
        const now = this.clock.now().getTime();
        const repository = this.connection.rawConnection.getRepository(BdStaffSession);
        const idle = await repository.find({
            where: { lastActiveAt: LessThan(new Date(now - SESSION_IDLE_MS)) },
            take: 1000,
        });
        const old = await repository.find({
            where: { startedAt: LessThan(new Date(now - SESSION_ABSOLUTE_MS)) },
            take: 1000,
        });
        const ctx = RequestContext.empty();
        const ended =
            (await this.revoke(
                ctx,
                idle.map(row => row.sessionId),
                'idle',
                null,
            )) +
            (await this.revoke(
                ctx,
                old.map(row => row.sessionId),
                'absolute',
                null,
            ));
        await this.connection.rawConnection.query(
            'DELETE FROM bd_staff_session WHERE "sessionId" NOT IN (SELECT id FROM session)',
        );
        return ended;
    }

    private openSessions(ctx: RequestContext, userId: ID) {
        return this.connection.getRepository(ctx, AuthenticatedSession).find({
            where: {
                user: { id: userId },
                apiType: 'admin',
                authenticationStrategy: NATIVE_AUTH_STRATEGY_NAME,
                invalidated: false,
                expires: MoreThan(new Date()),
            },
        });
    }

    /**
     * Right after a sign-in: note where the new session came from and start its clock. `token` is
     * what the sign-in just handed the browser.
     */
    async opened(token: string, req: RequestContext['req']): Promise<void> {
        const session = await this.connection.rawConnection
            .getRepository(AuthenticatedSession)
            .findOne({ where: { token, apiType: 'admin' }, relations: { user: true } });
        if (!session?.user) return;
        const repository = this.connection.rawConnection.getRepository(BdStaffSession);
        if (await repository.findOne({ where: { sessionId: session.id } })) return;
        await this.start(session.id, session.user.id, req);
    }

    /** Note where a session came from, and start its clock. */
    private async start(
        sessionId: ID,
        userId: ID,
        req: RequestContext['req'],
    ): Promise<BdStaffSession | null> {
        const repository = this.connection.rawConnection.getRepository(BdStaffSession);
        const now = this.clock.now();
        try {
            return await repository.save(
                new BdStaffSession({
                    sessionId,
                    userId,
                    ip: ipOf(req),
                    userAgent: userAgentOf(req),
                    startedAt: now,
                    lastActiveAt: now,
                }),
            );
        } catch {
            // Two first requests at once: the other one wrote it.
            return repository.findOne({ where: { sessionId } });
        }
    }
}

/**
 * The same request, without its transaction: for events published where the transaction is about
 * to be rolled back (a refused sign-in) or isn't the point (a session ended).
 */
export function detach(ctx: RequestContext): RequestContext {
    return new RequestContext({
        req: ctx.req,
        apiType: ctx.apiType,
        channel: ctx.channel,
        session: ctx.session,
        languageCode: ctx.languageCode,
        isAuthorized: ctx.isAuthorized,
        authorizedAsOwnerOnly: ctx.authorizedAsOwnerOnly,
    });
}
