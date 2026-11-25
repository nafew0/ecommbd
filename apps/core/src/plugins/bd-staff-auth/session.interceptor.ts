import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { GqlExecutionContext, type GqlContextType } from '@nestjs/graphql';
import {
    API_KEY_AUTH_STRATEGY_NAME,
    ConfigService,
    ForbiddenError,
    internal_getRequestContext,
    Logger,
    LogLevel,
    Permission,
    type RequestContext,
} from '@vendure/core';
import { from, mergeMap, type Observable, switchMap } from 'rxjs';
import { loggerCtx } from './constants';
import { TwoFactorSetupRequiredError } from './errors';
import { StaffSessionService } from './session.service';

type Args = Record<string, unknown>;
const ALWAYS = () => true;
const languageKey = (key: unknown) => key === 'bdAdmin.language';

/** Signing in and out: never held up by the state of the session the browser still carries. */
const SIGN_IN_FIELDS = new Set(['login', 'authenticate', 'logout', 'requestPasswordReset', 'resetPassword']);

/**
 * What an account that still has to set up two-factor may call: who am I, the setup itself, the
 * admin's language, and signing out. Everything else is refused on the server.
 */
const SETUP_FIELDS: Record<string, (args: Args) => boolean> = {
    me: ALWAYS,
    activeAdministrator: ALWAYS,
    bdMyTwoFactor: ALWAYS,
    beginBdTwoFactor: ALWAYS,
    confirmBdTwoFactor: ALWAYS,
    getSettingsStoreValue: args => languageKey(args.key),
    setSettingsStoreValue: args => languageKey((args.input as Args | undefined)?.key),
};

const CHECKED = Symbol('bdStaffSessionChecked');

/**
 * Every request of a signed-in admin session passes here after Vendure's own permission check:
 * - a session past its idle or absolute time is ended and refused;
 * - an account that must have two-factor and hasn't set it up reaches only the setup calls;
 * - outside GraphQL (print pages, files, exports), a staff session opened on the Shop API is
 *   refused: Vendure only ties sessions to their API for GraphQL.
 */
@Injectable()
export class StaffSessionInterceptor implements NestInterceptor {
    constructor(
        private sessions: StaffSessionService,
        private configService: ConfigService,
    ) {}

    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        let req: Record<PropertyKey, unknown>;
        let field: string | null = null;
        let args: Args = {};
        if (context.getType<GqlContextType>() === 'graphql') {
            const gql = GqlExecutionContext.create(context);
            const info = gql.getInfo<{ fieldName: string; path: { prev?: unknown } }>();
            // Only the operation's own fields: what hangs below them was let through with them.
            if (info.path.prev) return next.handle();
            field = info.fieldName;
            req = gql.getContext<{ req: Record<PropertyKey, unknown> }>().req;
            if (SIGN_IN_FIELDS.has(field)) {
                return field === 'logout' || field === 'requestPasswordReset'
                    ? next.handle()
                    : next.handle().pipe(
                          // Vendure's transaction wrapper hands on a promise: wait for the answer itself.
                          mergeMap(async (pending: unknown) => {
                              const result = await pending;
                              await this.noteNewSession(req);
                              return result;
                          }),
                      );
            }
            args = gql.getArgs<Args>();
        } else {
            req = context.switchToHttp().getRequest();
        }
        let ctx: RequestContext | undefined;
        try {
            ctx = internal_getRequestContext(req as never, context);
        } catch {
            ctx = undefined;
        }
        const session = ctx?.session;
        // The Shop API has its own rules; a staff session carries no extra rights there.
        if (!ctx || !session?.user || ctx.apiType === 'shop') return next.handle();
        if (session.apiType !== 'admin') {
            if (field === null && isStaff(ctx)) throw new ForbiddenError(LogLevel.Verbose);
            return next.handle();
        }
        // API keys are their own kind of sign-in: no browser, no second factor, no idle time.
        if (session.authenticationStrategy === API_KEY_AUTH_STRATEGY_NAME) return next.handle();

        // One check per request, however many fields the operation has.
        const check = (req[CHECKED] ??= this.sessions.check(ctx)) as Promise<{ mustEnrol: boolean }>;
        return from(check).pipe(
            switchMap(({ mustEnrol }) => {
                if (mustEnrol && !(field && SETUP_FIELDS[field]?.(args))) {
                    throw new TwoFactorSetupRequiredError();
                }
                return next.handle();
            }),
        );
    }

    /**
     * After `login`, `authenticate` or `resetPassword` answered (their transaction is done): if a
     * session was opened, its token is in the answer's header or the session cookie.
     */
    private async noteNewSession(req: Record<PropertyKey, unknown>): Promise<void> {
        try {
            const request = req as unknown as NonNullable<RequestContext['req']> & {
                session?: { token?: string };
            };
            const header = request.res?.getHeader(this.configService.authOptions.authTokenHeaderKey);
            const token = (typeof header === 'string' && header) || request.session?.token;
            if (token) await this.sessions.opened(token, request);
        } catch (error) {
            // The session works without its row: the first request writes it.
            Logger.warn(`Could not note a new staff session: ${String(error)}`, loggerCtx);
        }
    }
}

/** Customers hold `Authenticated` and nothing else. */
function isStaff(ctx: RequestContext): boolean {
    return (ctx.session?.user?.channelPermissions ?? []).some(channel =>
        channel.permissions.some(permission => permission !== Permission.Authenticated),
    );
}
