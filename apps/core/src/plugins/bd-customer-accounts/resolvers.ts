import { isPlaceholderEmail, parseBdMobile } from '@ecommbd/shared';
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import {
    Allow,
    Ctx,
    Customer,
    CustomerService,
    type ID,
    NativeAuthenticationMethod,
    OrderService,
    PasswordCipher,
    Permission,
    RequestContext,
    Transaction,
    TransactionalConnection,
} from '@vendure/core';
import { exportDataPermission } from '../bd-core';
import { AccountOrdersService } from './account-orders.service';
import { AccountService } from './account.service';
import type { AccountErrorCode } from './constants';
import { LoginCodeService } from './login-code.service';
import { PrivacyService } from './privacy.service';

type Done = { ok: true } | { ok: false; error: AccountErrorCode };

const PURPOSES = {
    DELETE: 'delete',
    PHONE_OLD: 'phoneOld',
    PHONE_NEW: 'phoneNew',
    ADD_PHONE: 'addPhone',
} as const;

function answer(ctx: RequestContext, result: Done) {
    return result.ok
        ? { success: true, errorCode: null, message: null }
        : {
              success: false,
              errorCode: result.error,
              message: ctx.translate(`message.bd-customer-accounts.${result.error}`),
          };
}

const ipOf = (ctx: RequestContext) => String(ctx.req?.ip ?? '').slice(0, 45) || undefined;

@Resolver()
export class AccountShopResolver {
    constructor(
        private accounts: AccountService,
        private orders: AccountOrdersService,
        private codes: LoginCodeService,
        private privacy: PrivacyService,
        private connection: TransactionalConnection,
        private cipher: PasswordCipher,
    ) {}

    @Query()
    @Allow(Permission.Public)
    async bdAccount(@Ctx() ctx: RequestContext) {
        const customer = await this.accounts.activeCustomer(ctx);
        if (!customer?.user) return null;
        const { hiddenBefore } = this.accounts.gateOf(customer);
        const list = hiddenBefore ? await this.orders.list(ctx, 0, 1) : null;
        const phone = (customer.customFields as { phone?: string | null }).phone ?? null;
        return {
            name: `${customer.firstName} ${customer.lastName}`.trim(),
            phone,
            email: isPlaceholderEmail(customer.emailAddress) ? null : customer.emailAddress,
            hasPassword: await this.accounts.hasPassword(ctx, customer.user.id),
            historyHidden: !!hiddenBefore,
            hiddenOrderCount: list?.hiddenCount ?? 0,
            needsPhone: !phone,
            freshCodeLogin: await this.accounts.freshCodeLogin(ctx),
        };
    }

    @Query()
    @Allow(Permission.Public)
    bdAccountOrders(@Ctx() ctx: RequestContext, @Args() args: { skip?: number; take?: number }) {
        return this.orders.list(ctx, args.skip ?? 0, args.take ?? 20);
    }

    @Query()
    @Allow(Permission.Public)
    bdAccountOrder(@Ctx() ctx: RequestContext, @Args() args: { ref: string }) {
        return this.orders.detail(ctx, args.ref);
    }

    @Mutation()
    @Allow(Permission.Public)
    async requestBdLoginCode(@Ctx() ctx: RequestContext, @Args() args: { phone: string }) {
        const parsed = parseBdMobile(String(args.phone ?? '').slice(0, 40));
        if (!parsed.ok) return this.codes.fail(ctx, 'INVALID_PHONE');
        return this.codes.send(ctx, parsed.phone.e164, 'login', null, ipOf(ctx));
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    requestBdAccountCode(
        @Ctx() ctx: RequestContext,
        @Args() args: { purpose: keyof typeof PURPOSES; phone?: string | null },
    ) {
        const purpose = PURPOSES[args.purpose];
        if (!purpose) return this.codes.fail(ctx, 'NOT_AVAILABLE');
        return this.accounts.sendConfirmationCode(ctx, purpose, args.phone ?? null, ipOf(ctx));
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    async verifyBdAccountHistory(@Ctx() ctx: RequestContext, @Args() args: { orderNumber: string }) {
        return answer(ctx, await this.accounts.verifyHistory(ctx, String(args.orderNumber ?? '')));
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    async updateBdAccountProfile(
        @Ctx() ctx: RequestContext,
        @Args() args: { name: string; email?: string | null },
    ) {
        return answer(ctx, await this.accounts.updateProfile(ctx, args));
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    async setBdAccountPassword(
        @Ctx() ctx: RequestContext,
        @Args() args: { password: string; currentPassword?: string | null },
    ) {
        return answer(ctx, await this.accounts.setPassword(ctx, args.password, args.currentPassword));
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    async addBdAccountPhone(@Ctx() ctx: RequestContext, @Args() args: { phone: string; code: string }) {
        return answer(ctx, await this.accounts.addPhone(ctx, args.phone, args.code));
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    async changeBdAccountPhone(
        @Ctx() ctx: RequestContext,
        @Args() args: { phone: string; oldCode: string; newCode: string },
    ) {
        return answer(ctx, await this.accounts.changePhone(ctx, args.phone, args.oldCode, args.newCode));
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    async logoutBdEverywhere(@Ctx() ctx: RequestContext) {
        return answer(ctx, await this.accounts.logoutEverywhere(ctx));
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    async bdAccountData(@Ctx() ctx: RequestContext) {
        const customer = await this.accounts.activeCustomer(ctx);
        if (!customer) return null;
        const wait = await this.codes.hit(
            `account-export:${customer.id}`,
            this.codes.limits.exportsPerCustomer,
        );
        if (wait) return null;
        return this.privacy.exportData(ctx, customer.id, 'shopper');
    }

    @Mutation()
    @Allow(Permission.Authenticated)
    async deleteBdAccount(
        @Ctx() ctx: RequestContext,
        @Args() args: { code?: string | null; password?: string | null },
    ) {
        const customer = await this.accounts.activeCustomer(ctx);
        if (!customer?.user) return answer(ctx, { ok: false, error: 'NOT_SIGNED_IN' });
        const phone = (customer.customFields as { phone?: string | null }).phone;
        if (phone) {
            const checked = await this.codes.check(
                ctx,
                phone,
                'delete',
                String(args.code ?? ''),
                Number(customer.id),
            );
            if (!checked.ok) return answer(ctx, checked);
        } else {
            const native = await this.connection
                .getRepository(ctx, NativeAuthenticationMethod)
                .createQueryBuilder('n')
                .addSelect('n.passwordHash')
                .where('n.userId = :id', { id: customer.user.id })
                .getOne();
            const password = String(args.password ?? '').slice(0, 4096);
            if (
                !native?.passwordHash ||
                !password ||
                !(await this.cipher.check(password, native.passwordHash))
            )
                return answer(ctx, { ok: false, error: 'WRONG_PASSWORD' });
        }
        await this.privacy.anonymize(ctx, customer.id, 'shopper');
        return answer(ctx, { ok: true });
    }
}

/**
 * Vendure's own `activeCustomer { orders addresses }` follow the recycled-number rule too: a
 * shopper who signed in to an unused number sees nothing from before (phase 32).
 */
@Resolver('Customer')
export class AccountCustomerShopResolver {
    constructor(
        private accounts: AccountService,
        private orderService: OrderService,
        private customerService: CustomerService,
    ) {}

    @ResolveField()
    async orders(
        @Ctx() ctx: RequestContext,
        @Parent() customer: Customer,
        @Args() args: { options?: Record<string, unknown> },
    ) {
        // As Vendure's own: a guest sees none (their order's customer is a stand-in, bd-checkout).
        if (!ctx.activeUserId) return { items: [], totalItems: 0 };
        const hidden = await this.accounts.hiddenBefore(ctx, customer.id);
        const options = { ...(args.options ?? {}) } as { filter?: Record<string, unknown> };
        if (hidden) options.filter = { ...(options.filter ?? {}), orderPlacedAt: { after: hidden } };
        return this.orderService.findByCustomerId(ctx, customer.id, options as never);
    }

    @ResolveField()
    async addresses(@Ctx() ctx: RequestContext, @Parent() customer: Customer) {
        if (!ctx.activeUserId) return [];
        const hidden = await this.accounts.hiddenBefore(ctx, customer.id);
        const all = await this.customerService.findAddressesByCustomerId(ctx, customer.id);
        return hidden ? all.filter(address => address.createdAt >= hidden) : all;
    }
}

@Resolver()
export class AccountAdminResolver {
    constructor(
        private accounts: AccountService,
        private privacy: PrivacyService,
        private connection: TransactionalConnection,
    ) {}

    @Query()
    @Allow(Permission.ReadCustomer)
    bdCustomerAccount(@Ctx() ctx: RequestContext, @Args() args: { customerId: ID }) {
        return this.accounts.accountInfo(ctx, args.customerId);
    }

    @Query()
    @Allow(Permission.ReadCustomer)
    bdPrivacyRequests(@Ctx() ctx: RequestContext, @Args() args: { skip?: number; take?: number }) {
        return this.privacy.list(ctx, args.skip ?? 0, args.take ?? 50);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.UpdateCustomer)
    async showBdCustomerHistory(@Ctx() ctx: RequestContext, @Args() args: { customerId: ID }) {
        const customer = await this.connection
            .getRepository(ctx, Customer)
            .findOne({ where: { id: args.customerId } });
        if (!customer || !this.accounts.gateOf(customer).hiddenBefore) return false;
        await this.accounts.restoreHistory(ctx, customer);
        return true;
    }

    @Mutation()
    @Allow(exportDataPermission.Permission)
    exportBdCustomerData(@Ctx() ctx: RequestContext, @Args() args: { customerId: ID }) {
        return this.privacy.exportData(ctx, args.customerId, 'staff');
    }

    @Mutation()
    @Allow(Permission.DeleteCustomer)
    deleteBdCustomerData(@Ctx() ctx: RequestContext, @Args() args: { customerId: ID }) {
        return this.privacy.anonymize(ctx, args.customerId, 'staff');
    }
}
