import { parseBdMobile } from '@ecommbd/shared';
import {
    Administrator,
    type Injector,
    NativeAuthenticationStrategy,
    RequestContext,
    TransactionalConnection,
    type User,
} from '@vendure/core';
import type { DocumentNode } from 'graphql';
import gql from 'graphql-tag';
import { IsNull } from 'typeorm';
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
 */
export class ShopNativeAuthenticationStrategy extends NativeAuthenticationStrategy {
    private connection_: TransactionalConnection;

    override async init(injector: Injector) {
        await super.init(injector);
        this.connection_ = injector.get(TransactionalConnection);
    }

    override async authenticate(
        ctx: RequestContext,
        data: { username: string; password: string },
    ): Promise<User | false> {
        const user = await super.authenticate(ctx, data);
        if (!user) return false;
        const staff = await this.connection_
            .getRepository(ctx, Administrator)
            .findOne({ where: { user: { id: user.id }, deletedAt: IsNull() }, select: { id: true } });
        return staff ? false : user;
    }
}
