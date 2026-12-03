import type { AuthenticationStrategy, Injector, RequestContext, User } from '@vendure/core';
import type { DocumentNode } from 'graphql';
import gql from 'graphql-tag';
import { AccountService } from './account.service';
import { PHONE_OTP_STRATEGY } from './constants';

export interface PhoneOtpAuthData {
    phone: string;
    code: string;
}

/**
 * Shopper sign-in with a code sent by SMS (roadmap phase 32), on the Shop API only:
 * `authenticate(input: { phoneOtp: { phone, code } })` after `requestBdLoginCode(phone)`.
 * A refusal comes back as `InvalidCredentialsError` whose `authenticationError` is one of
 * BdAccountErrorCode (WRONG_CODE, EXPIRED, TOO_MANY_ATTEMPTS, NO_CODE, INVALID_PHONE…).
 * Vendure starts a new session for the user (a new token: no session fixation) and moves the
 * guest cart into it.
 */
export class PhoneOtpAuthenticationStrategy implements AuthenticationStrategy<PhoneOtpAuthData> {
    readonly name = PHONE_OTP_STRATEGY;
    private accounts: AccountService;

    init(injector: Injector) {
        this.accounts = injector.get(AccountService);
    }

    defineInputType(): DocumentNode {
        return gql`
            input PhoneOtpAuthInput {
                "A Bangladeshi mobile number in any common form; Bangla digits are fine"
                phone: String!
                "The 6-digit code from the SMS"
                code: String!
            }
        `;
    }

    async authenticate(ctx: RequestContext, data: PhoneOtpAuthData): Promise<User | false | string> {
        return this.accounts.loginWithCode(ctx, data.phone, data.code);
    }
}
