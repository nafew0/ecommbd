import { STATEMENT_LIMITS } from '@ecommbd/shared';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, EventBus, ForbiddenError, type ID, RequestContext, UserInputError } from '@vendure/core';
import type { Readable } from 'node:stream';
import { manageAccountsPermission } from '../bd-accounts';
import { BdActivityEvent } from '../bd-core';
import { manageReconciliationPermission, readFinancePermission } from './constants';
import { ReconciliationService } from './reconciliation.service';
import { ReconciliationSettingsService } from './settings.service';

interface Upload {
    filename?: string;
    mimetype?: string;
    createReadStream: () => Readable;
}

/**
 * Financial screens: reading needs ReadFinance, every change ManageReconciliation (owner and
 * manager by default). Putting a payout into the accounts also needs ManageAccounts (the owner).
 */
@Resolver()
export class ReconciliationAdminResolver {
    constructor(
        private reconciliation: ReconciliationService,
        private settings: ReconciliationSettingsService,
        private events: EventBus,
    ) {}

    @Query()
    @Allow(readFinancePermission.Permission)
    bdPayoutStatements(
        @Ctx() ctx: RequestContext,
        @Args() args: { skip?: number | null; take?: number | null },
    ) {
        return this.reconciliation.statements(ctx, args);
    }

    @Query()
    @Allow(readFinancePermission.Permission)
    bdPayoutStatement(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        return this.reconciliation.statement(ctx, args.id);
    }

    @Query()
    @Allow(readFinancePermission.Permission)
    bdDiscrepancies(@Ctx() ctx: RequestContext, @Args() args: { kind?: string | null }) {
        return this.reconciliation.discrepancies(ctx, args);
    }

    @Query()
    @Allow(readFinancePermission.Permission)
    bdOrderReconciliation(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        return this.reconciliation.forOrder(ctx, args.orderId);
    }

    @Query()
    @Allow(readFinancePermission.Permission)
    bdCourierClaims(@Ctx() ctx: RequestContext, @Args() args: { status?: string | null }) {
        return this.reconciliation.claims(ctx, args);
    }

    @Query()
    @Allow(readFinancePermission.Permission)
    bdReconciliationSettings(@Ctx() ctx: RequestContext) {
        return this.settings.get(ctx);
    }

    @Mutation()
    @Allow(manageReconciliationPermission.Permission)
    async importBdPayoutStatement(
        @Ctx() ctx: RequestContext,
        @Args() args: { input: Array<{ file: Promise<Upload> }>; format: string; accountId?: ID | null },
    ) {
        if (!Array.isArray(args.input) || args.input.length !== 1) {
            throw new UserInputError('message.bd-reconciliation.no-file');
        }
        // Checked before the file is read: posting touches the accounts.
        if (args.accountId && !ctx.userHasPermissions([manageAccountsPermission.Permission as never])) {
            throw new ForbiddenError();
        }
        const upload = await args.input[0]!.file;
        return this.reconciliation.importStatement(ctx, {
            format: args.format,
            fileName: upload.filename ?? '',
            mimeType: upload.mimetype ?? null,
            bytes: await readCapped(upload.createReadStream()),
            accountId: args.accountId ?? null,
        });
    }

    @Mutation()
    @Allow(manageReconciliationPermission.Permission)
    postBdPayoutStatement(@Ctx() ctx: RequestContext, @Args() args: { id: ID; accountId: ID }) {
        return this.reconciliation.post(ctx, args.id, args.accountId);
    }

    @Mutation()
    @Allow(manageReconciliationPermission.Permission)
    setBdReconciliationDecision(
        @Ctx() ctx: RequestContext,
        @Args() args: { input: { orderId: ID; decision: string; note?: string | null } },
    ) {
        return this.reconciliation.decide(ctx, args.input);
    }

    @Mutation()
    @Allow(manageReconciliationPermission.Permission)
    dismissBdPayoutRow(@Ctx() ctx: RequestContext, @Args() args: { rowId: ID; note: string }) {
        return this.reconciliation.dismissRow(ctx, args);
    }

    @Mutation()
    @Allow(manageReconciliationPermission.Permission)
    saveBdCourierClaim(
        @Ctx() ctx: RequestContext,
        @Args()
        args: {
            input: {
                id?: ID | null;
                orderId?: ID | null;
                code?: string | null;
                status: string;
                amount: number;
                notes?: string | null;
            };
        },
    ) {
        return this.reconciliation.saveClaim(ctx, args.input);
    }

    @Mutation()
    @Allow(manageReconciliationPermission.Permission)
    async updateBdReconciliationSettings(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        const before = await this.settings.get(ctx);
        const result = await this.settings.update(ctx, args.input);
        if (!result.ok) return { settings: null, errors: result.errors };
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'settings.reconciliation',
                entityType: 'Settings',
                before: { missingAfterDays: before.missingAfterDays },
                after: { missingAfterDays: result.settings.missingAfterDays },
            }),
        );
        return { settings: result.settings, errors: [] };
    }
}

/** Reads the upload, stopping just past the size limit: the parser then refuses it as too large. */
async function readCapped(stream: Readable): Promise<Uint8Array> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
        const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += part.length;
        parts.push(part);
        if (size > STATEMENT_LIMITS.maxBytes) {
            stream.destroy();
            break;
        }
    }
    return new Uint8Array(Buffer.concat(parts));
}
