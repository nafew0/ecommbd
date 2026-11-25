import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    Allow,
    Ctx,
    EventBus,
    ForbiddenError,
    type ID,
    type Permission,
    RequestContext,
} from '@vendure/core';
import { BdActivityEvent, exportDataPermission } from '../bd-core';
import { AccountService } from './account.service';
import { AccountSettingsService } from './account-settings.service';
import { manageAccountsPermission } from './constants';
import { ReportService } from './report.service';

/** Every method checks ManageAccounts. A class-level @Allow is ignored by Vendure. */
@Resolver()
export class AccountAdminResolver {
    constructor(
        private accounts: AccountService,
        private settings: AccountSettingsService,
        private reports: ReportService,
        private events: EventBus,
    ) {}

    @Query()
    @Allow(manageAccountsPermission.Permission)
    bdAccounts(
        @Ctx() ctx: RequestContext,
        @Args() args: { search?: string | null; skip?: number | null; take?: number | null },
    ) {
        return this.accounts.accounts(ctx, args);
    }

    @Query()
    @Allow(manageAccountsPermission.Permission)
    bdAccount(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.accounts.account(ctx, args.id);
    }

    @Query()
    @Allow(manageAccountsPermission.Permission)
    bdTransactions(
        @Ctx() ctx: RequestContext,
        @Args()
        args: {
            accountId?: ID | null;
            source?: string | null;
            dateFrom?: string | null;
            dateTo?: string | null;
            skip?: number | null;
            take?: number | null;
        },
    ) {
        return this.accounts.transactions(ctx, args);
    }

    @Query()
    @Allow(manageAccountsPermission.Permission)
    async bdTransactionsCsv(
        @Ctx() ctx: RequestContext,
        @Args()
        args: {
            accountId?: ID | null;
            source?: string | null;
            dateFrom?: string | null;
            dateTo?: string | null;
        },
    ) {
        // An export (phase 24): ExportData as well as ManageAccounts (@Allow would accept either).
        if (!ctx.userHasPermissions([exportDataPermission.Permission as Permission])) {
            throw new ForbiddenError();
        }
        const csv = await this.accounts.transactionsCsv(ctx, args);
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'export.transactions',
                entityType: 'Export',
                after: { ...args, rows: Math.max(0, csv.split('\n').length - 2) },
            }),
        );
        return csv;
    }

    @Query()
    @Allow(manageAccountsPermission.Permission)
    bdExpenseHeads(@Ctx() ctx: RequestContext) {
        return this.accounts.heads(ctx);
    }

    @Query()
    @Allow(manageAccountsPermission.Permission)
    bdExpenses(
        @Ctx() ctx: RequestContext,
        @Args()
        args: {
            headId?: ID | null;
            dateFrom?: string | null;
            dateTo?: string | null;
            skip?: number | null;
            take?: number | null;
        },
    ) {
        return this.accounts.expenses(ctx, args);
    }

    @Query()
    @Allow(manageAccountsPermission.Permission)
    bdExpense(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.accounts.expense(ctx, args.id);
    }

    @Query()
    @Allow(manageAccountsPermission.Permission)
    bdProfitAndLoss(@Ctx() ctx: RequestContext, @Args() args: { dateFrom: string; dateTo: string }) {
        return this.reports.profitAndLoss(ctx, args.dateFrom, args.dateTo);
    }

    @Query()
    @Allow(manageAccountsPermission.Permission)
    bdAccountSettings(@Ctx() ctx: RequestContext) {
        return this.settings.get(ctx);
    }

    @Mutation()
    @Allow(manageAccountsPermission.Permission)
    async saveBdAccount(@Ctx() ctx: RequestContext, @Args() args: { id?: ID | null; input: unknown }) {
        const saved = await this.accounts.saveAccount(ctx, args.id ?? null, args.input);
        return { account: saved.value, errors: saved.errors };
    }

    @Mutation()
    @Allow(manageAccountsPermission.Permission)
    async saveBdExpense(@Ctx() ctx: RequestContext, @Args() args: { id?: ID | null; input: unknown }) {
        const saved = await this.accounts.saveExpense(ctx, args.id ?? null, args.input);
        return { expense: saved.value, errors: saved.errors };
    }

    @Mutation()
    @Allow(manageAccountsPermission.Permission)
    async saveBdExpenseHead(@Ctx() ctx: RequestContext, @Args() args: { id?: ID | null; input: unknown }) {
        const saved = await this.accounts.saveHead(ctx, args.id ?? null, args.input);
        return { head: saved.value, errors: saved.errors };
    }

    @Mutation()
    @Allow(manageAccountsPermission.Permission)
    transferBdMoney(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        return this.accounts.transfer(ctx, args.input);
    }

    @Mutation()
    @Allow(manageAccountsPermission.Permission)
    recordBdManualEntry(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        return this.accounts.manual(ctx, args.input);
    }

    @Mutation()
    @Allow(manageAccountsPermission.Permission)
    async updateBdAccountSettings(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        const saved = await this.settings.update(ctx, args.input);
        return saved.ok ? { settings: saved.settings, errors: [] } : { settings: null, errors: saved.errors };
    }
}
