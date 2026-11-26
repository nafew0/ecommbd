import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, EventBus, ForbiddenError, type Permission, RequestContext } from '@vendure/core';
import { BdActivityEvent, exportDataPermission } from '../bd-core';
import { readFinancePermission } from '../bd-reconciliation';
import {
    type CampaignsBy,
    type ProductsBy,
    readReportsPermission,
    type ReportKind,
    UPDATE_NOW_MS,
} from './constants';
import { reportCsv } from './report-csv';
import { ReportFactsService } from './report-facts.service';
import { languageOf, type ReportInput, ReportService } from './report.service';

const READ = readReportsPermission.Permission as Permission;
const FINANCE = readFinancePermission.Permission as Permission;
const EXPORT = exportDataPermission.Permission as Permission;

type Input = { input: ReportInput };

/**
 * The reports (roadmap phase 30). `@Allow` accepts any one of its permissions, so the finance
 * report's ReadFinance and the export's ExportData are checked here, on top of ReadReports.
 */
@Resolver()
export class ReportResolver {
    constructor(
        private reports: ReportService,
        private facts: ReportFactsService,
        private events: EventBus,
    ) {}

    @Query()
    @Allow(READ)
    bdReportSales(@Ctx() ctx: RequestContext, @Args() args: Input) {
        return this.reports.sales(ctx, args.input);
    }

    @Query()
    @Allow(READ)
    bdReportProducts(@Ctx() ctx: RequestContext, @Args() args: Input & { by?: ProductsBy | null }) {
        return this.reports.products(ctx, args.input, args.by ?? undefined);
    }

    @Query()
    @Allow(READ)
    bdReportOrders(@Ctx() ctx: RequestContext, @Args() args: Input) {
        return this.reports.orders(ctx, args.input);
    }

    @Query()
    @Allow(READ)
    bdReportDelivery(@Ctx() ctx: RequestContext, @Args() args: Input) {
        return this.reports.delivery(ctx, args.input);
    }

    @Query()
    @Allow(READ)
    bdReportCampaigns(@Ctx() ctx: RequestContext, @Args() args: Input & { by?: CampaignsBy | null }) {
        return this.reports.campaigns(ctx, args.input, args.by ?? undefined);
    }

    @Query()
    @Allow(READ)
    bdReportCustomers(@Ctx() ctx: RequestContext, @Args() args: Input) {
        return this.reports.customers(ctx, args.input);
    }

    @Query()
    @Allow(READ)
    bdReportUsage(@Ctx() ctx: RequestContext, @Args() args: Input) {
        return this.reports.usage(ctx, args.input);
    }

    @Query()
    @Allow(READ)
    bdReportSpeed(@Ctx() ctx: RequestContext, @Args() args: Input) {
        return this.reports.speed(ctx, args.input);
    }

    @Query()
    @Allow(READ)
    bdReportFinance(@Ctx() ctx: RequestContext, @Args() args: Input) {
        // Both are needed: @Allow would accept either.
        if (!ctx.userHasPermissions([FINANCE])) throw new ForbiddenError();
        return this.reports.finance(ctx, args.input);
    }

    @Query()
    @Allow(READ)
    bdReportStatus() {
        return this.facts.status();
    }

    @Query()
    @Allow(READ)
    async bdReportCsv(
        @Ctx() ctx: RequestContext,
        @Args()
        args: Input & {
            report: ReportKind;
            productsBy?: ProductsBy | null;
            campaignsBy?: CampaignsBy | null;
        },
    ) {
        if (!ctx.userHasPermissions([EXPORT])) throw new ForbiddenError();
        if (args.report === 'FINANCE' && !ctx.userHasPermissions([FINANCE])) throw new ForbiddenError();
        const data = await this.load(ctx, args);
        const { csv, rows } = reportCsv(args.report, data, languageOf(ctx));
        ctx.req?.res?.setHeader('Cache-Control', 'no-store');
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'export.report',
                entityType: 'Export',
                after: {
                    report: args.report,
                    dateFrom: args.input.dateFrom,
                    dateTo: args.input.dateTo,
                    includeLegacy: args.input.includeLegacy === true,
                    rows,
                },
            }),
        );
        return csv;
    }

    /** "Update now": a short catch-up; whatever is left follows with the next scheduled run. */
    @Mutation()
    @Allow(READ)
    async refreshBdReports() {
        await this.facts.catchUp(UPDATE_NOW_MS);
        return this.facts.status();
    }

    private load(
        ctx: RequestContext,
        args: Input & {
            report: ReportKind;
            productsBy?: ProductsBy | null;
            campaignsBy?: CampaignsBy | null;
        },
    ) {
        switch (args.report) {
            case 'SALES':
                return this.reports.sales(ctx, args.input);
            case 'PRODUCTS':
                return this.reports.products(ctx, args.input, args.productsBy ?? undefined);
            case 'ORDERS':
                return this.reports.orders(ctx, args.input);
            case 'DELIVERY':
                return this.reports.delivery(ctx, args.input);
            case 'CAMPAIGNS':
                return this.reports.campaigns(ctx, args.input, args.campaignsBy ?? undefined);
            case 'CUSTOMERS':
                return this.reports.customers(ctx, args.input);
            case 'USAGE':
                return this.reports.usage(ctx, args.input);
            case 'SPEED':
                return this.reports.speed(ctx, args.input);
            case 'FINANCE':
                return this.reports.finance(ctx, args.input);
        }
    }
}
