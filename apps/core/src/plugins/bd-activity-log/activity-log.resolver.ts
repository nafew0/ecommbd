import { Args, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, EventBus, ForbiddenError, type Permission, RequestContext } from '@vendure/core';
import { BdActivityEvent, exportDataPermission } from '../bd-core';
import { type ActivityFilter, ActivityLogService } from './activity-log.service';
import { ACTIVITY_ACTIONS, readActivityLogPermission } from './constants';

const READ = readActivityLogPermission.Permission as Permission;

/** Reading only. No mutation belongs here: the log is append-only for every role. */
@Resolver()
export class ActivityLogResolver {
    constructor(
        private log: ActivityLogService,
        private events: EventBus,
    ) {}

    @Query()
    @Allow(READ)
    bdActivityLog(
        @Args() args: { filter?: ActivityFilter | null; skip?: number | null; take?: number | null },
    ) {
        return this.log.list(args.filter ?? {}, args);
    }

    @Query()
    @Allow(READ)
    bdActivityActions() {
        return ACTIVITY_ACTIONS;
    }

    @Query()
    @Allow(READ)
    async bdActivityLogCsv(@Ctx() ctx: RequestContext, @Args() args: { filter?: ActivityFilter | null }) {
        // Both are needed: @Allow would accept either.
        if (!ctx.userHasPermissions([exportDataPermission.Permission as Permission])) {
            throw new ForbiddenError();
        }
        const filter = args.filter ?? {};
        const { csv, rows } = await this.log.csv(filter, ctx.languageCode === 'bn' ? 'bn' : 'en');
        ctx.req?.res?.setHeader('Cache-Control', 'no-store');
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'export.activityLog',
                entityType: 'Export',
                after: { rows, ...filter },
            }),
        );
        return csv;
    }

    @Query()
    @Allow(READ)
    bdVerifyActivityLog() {
        return this.log.verify();
    }
}
