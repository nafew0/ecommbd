import { parseBdMobile } from '@ecommbd/shared';
import {
    Administrator,
    Customer,
    type Injector,
    NativeAuthenticationStrategy,
    RequestContext,
    TransactionalConnection,
    type User,
} from '@vendure/core';
import type { DocumentNode } from 'graphql';
import gql from 'graphql-tag';
import { IsNull } from 'typeorm';
import { ipOf } from './device.service';
import { LoginGuardService } from './login-guard.service';
import { type StaffLoginInput, StaffLoginService } from './login.service';

/**
 * The Admin API's name-and-password sign-in, with our steps around Vendure's password check:
 * limits, two-factor and the device (StaffLoginService). It keeps the name `native`, so Vendure's
 * `login` mutation, password reset and the Dashboard all go through it; the code travels in
 * `authenticate(input: { native: { username, password, code } })`.
 */
export class StaffNativeAuthenticationStrategy extends NativeAuthenticationStrategy {
    private login: StaffLoginService;

    override async init(injector: Injector) {
        await super.init(injector);
        this.login = injector.get(StaffLoginService);
    }

    override defineInputType(): DocumentNode {
        return gql`
            input NativeAuthInput {
                username: String!
                password: String!
                "The 6-digit code from the authenticator app"
                code: String
                "A recovery code, instead of the code"
                recoveryCode: String
                "Remember this device for 30 days: no code is asked on it until then"
                rememberDevice: Boolean
            }
        `;
    }

    /**
     * Besides the user or `false`, this answers with a string (TWO_FACTOR_REQUIRED and the like),
     * which Vendure returns as `authenticationError`. The strategy interface allows that; the class
     * we extend only declares the first two, hence the cast.
     */
    override authenticate(ctx: RequestContext, input: StaffLoginInput): Promise<User | false> {
        const data = { ...input, username: normalizeStaffUsername(input.username) };
        return this.login.authenticate(ctx, data, () => super.authenticate(ctx, data)) as Promise<
            User | false
        >;
    }
}

/**
 * Staff invited by phone sign in with their mobile number, typed any common way ("017…",
 * "+88017…", Bangla digits): it is kept, and looked up, as E.164. Anything else is left as typed.
 */
export function normalizeStaffUsername(username: string): string {
    const typed = String(username ?? '');
    if (typed.includes('@')) return typed;
    const parsed = parseBdMobile(typed);
    return parsed.ok ? parsed.phone.e164 : typed;
}

/**
 * The Shop API's sign-in never accepts a staff account: its password could otherwise be guessed
 * there without our limits, and the session used on routes outside the Admin API without the
 * second factor. A staff account gets the same answer as a wrong password.
 *
 * Shoppers (phase 32) sign in with their mobile number (any common form) or, for accounts
 * migrated from WordPress, their email. A number is looked up through the customer it belongs to,
 * so an account whose sign-in name is an email still answers to its phone. Wrong tries count per
 * name and IP as for staff (prefixed, so they never lock a staff name).
 */
export class ShopNativeAuthenticationStrategy extends NativeAuthenticationStrategy {
    private connection_: TransactionalConnection;
    private guard: LoginGuardService;

    override async init(injector: Injector) {
        await super.init(injector);
        this.connection_ = injector.get(TransactionalConnection);
        this.guard = injector.get(LoginGuardService);
    }

    override async authenticate(
        ctx: RequestContext,
        data: { username: string; password: string },
    ): Promise<User | false> {
        const typed = String(data.username ?? '')
            .trim()
            .slice(0, 254);
        const name = `shop:${typed.toLowerCase()}`;
        const ip = ipOf(ctx.req);
        const gate = await this.guard.check(name, ip);
        if (gate !== 'ok') return (gate === 'locked' ? 'ACCOUNT_LOCKED' : 'TOO_MANY_ATTEMPTS') as never;
        const username = await this.identifierFor(ctx, typed);
        const user = username ? await super.authenticate(ctx, { username, password: data.password }) : false;
        const staff = user
            ? await this.connection_
                  .getRepository(ctx, Administrator)
                  .findOne({ where: { user: { id: user.id }, deletedAt: IsNull() }, select: { id: true } })
            : null;
        if (!user || staff) {
            await this.guard.fail(name, ip);
            return false;
        }
        await this.guard.succeed(name);
        return user;
    }

    /** The user's sign-in name for what was typed: a number goes through its customer. */
    private async identifierFor(ctx: RequestContext, typed: string): Promise<string | null> {
        if (typed.includes('@')) return typed.toLowerCase();
        const parsed = parseBdMobile(typed);
        if (!parsed.ok) return null;
        const customer = await this.connection_.getRepository(ctx, Customer).findOne({
            where: { customFields: { phone: parsed.phone.e164 }, deletedAt: IsNull() },
            relations: { user: true },
        });
        return customer?.user && !customer.user.deletedAt ? customer.user.identifier : null;
    }
}
