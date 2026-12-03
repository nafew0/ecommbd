import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { GqlExecutionContext, type GqlContextType } from '@nestjs/graphql';
import { I18nError, internal_getRequestContext, LogLevel } from '@vendure/core';
import type { Observable } from 'rxjs';

/**
 * Vendure's own email-based shopper account mutations. Our accounts are phone-first (phase 32):
 * sign-in by SMS code or password, a forgotten password replaced after a sign-in by code. These
 * would create email accounts that skip the phone, or send emails with links to pages we don't
 * have, so the Shop API refuses them.
 */
const REFUSED = new Set([
    'registerCustomerAccount',
    'refreshCustomerVerification',
    'verifyCustomerAccount',
    'requestPasswordReset',
    'resetPassword',
    'updateCustomerPassword',
    'requestUpdateCustomerEmailAddress',
    'updateCustomerEmailAddress',
]);

export class AccountFlowNotAvailableError extends I18nError {
    constructor() {
        super('message.bd-customer-accounts.NOT_AVAILABLE', {}, 'NOT_AVAILABLE', LogLevel.Verbose);
    }
}

@Injectable()
export class ShopAccountGuardInterceptor implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        if (context.getType<GqlContextType>() !== 'graphql') return next.handle();
        const gql = GqlExecutionContext.create(context);
        const info = gql.getInfo<{
            fieldName: string;
            parentType: { name: string };
            path: { prev?: unknown };
        }>();
        if (info.path.prev || info.parentType.name !== 'Mutation' || !REFUSED.has(info.fieldName))
            return next.handle();
        const req = gql.getContext<{ req: Record<PropertyKey, unknown> }>().req;
        let apiType: string | undefined;
        try {
            apiType = internal_getRequestContext(req as never, context)?.apiType;
        } catch {
            apiType = undefined;
        }
        if (apiType === 'shop') throw new AccountFlowNotAvailableError();
        return next.handle();
    }
}
