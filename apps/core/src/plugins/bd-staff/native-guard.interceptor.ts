import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { GqlExecutionContext, type GqlContextType } from '@nestjs/graphql';
import { internal_getRequestContext, Permission, type RequestContext, UserInputError } from '@vendure/core';
import { type Observable } from 'rxjs';

/**
 * Vendure's own calls that create, change or remove staff and roles. They know nothing of our
 * rules (the last owner stays, invitations, deactivation ending sessions, owner-level permissions),
 * so in the Admin API they are left to support (the superadmin, in Vendure's Dashboard). Everyone
 * else uses the bd-staff calls.
 */
const SUPPORT_ONLY = new Set([
    'createAdministrator',
    'updateAdministrator',
    'deleteAdministrator',
    'deleteAdministrators',
    'assignRoleToAdministrator',
    'createRole',
    'updateRole',
    'deleteRole',
    'deleteRoles',
]);

@Injectable()
export class NativeStaffGuardInterceptor implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        if (context.getType<GqlContextType>() !== 'graphql') return next.handle();
        const gql = GqlExecutionContext.create(context);
        const info = gql.getInfo<{
            fieldName: string;
            path: { prev?: unknown };
            parentType: { name: string };
        }>();
        if (info.path.prev || info.parentType.name !== 'Mutation' || !SUPPORT_ONLY.has(info.fieldName)) {
            return next.handle();
        }
        let ctx: RequestContext | undefined;
        try {
            ctx = internal_getRequestContext(gql.getContext<{ req: never }>().req, context);
        } catch {
            ctx = undefined;
        }
        if (ctx && ctx.apiType === 'admin' && !ctx.userHasPermissions([Permission.SuperAdmin])) {
            throw new UserInputError('error.bd-staff.use-staff-screen');
        }
        return next.handle();
    }
}
