import { type OnApplicationBootstrap, type Type } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { I18nService, LanguageCode, PluginCommonModule, ScheduledTask, VendurePlugin } from '@vendure/core';
import { BdCorePlugin } from '../bd-core';
import { NotificationsPlugin } from '../notifications';
import { AccountOrdersService } from './account-orders.service';
import { AccountService } from './account.service';
import { accountAdminApiExtensions, accountShopApiExtensions } from './api';
import { BD_CUSTOMER_ACCOUNTS_OPTIONS, type BdCustomerAccountsOptions } from './constants';
import { BdLoginCode, BdPrivacyRequest } from './entities';
import { accountTranslations } from './i18n';
import { LoginCodeService } from './login-code.service';
import { PhoneOtpAuthenticationStrategy } from './phone-otp.strategy';
import { PrivacyService } from './privacy.service';
import { AccountAdminResolver, AccountCustomerShopResolver, AccountShopResolver } from './resolvers';
import { ShopAccountGuardInterceptor } from './shop-guard.interceptor';

const text = (en: string, bn: string) => [
    { languageCode: LanguageCode.en, value: en },
    { languageCode: LanguageCode.bn, value: bn },
];

const cleanUpTask = new ScheduledTask({
    id: 'bd-customer-accounts-clean-up',
    description: 'Remove sign-in codes older than two days',
    schedule: '35 21 * * *',
    async execute({ injector }) {
        return { codes: await injector.get(LoginCodeService).prune() };
    },
});

/**
 * Shopper accounts (roadmap phase 32): sign-in with a code sent to the phone (strategy `phoneOtp`)
 * or a password (Vendure's `native`, which bd-staff-auth's shop strategy extends with phone
 * numbers and limits; migrated WordPress hashes work through woo-import's hashing strategy), the
 * account's orders and addresses, the recycled-number rule, and the shopper's data requests:
 * "download my data" and "delete my account" (anonymization), recorded for the merchant.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, NotificationsPlugin],
    entities: [BdLoginCode, BdPrivacyRequest],
    providers: [
        { provide: BD_CUSTOMER_ACCOUNTS_OPTIONS, useFactory: () => BdCustomerAccountsPlugin.options },
        { provide: APP_INTERCEPTOR, useClass: ShopAccountGuardInterceptor },
        LoginCodeService,
        AccountService,
        AccountOrdersService,
        PrivacyService,
    ],
    exports: [AccountService, PrivacyService],
    shopApiExtensions: {
        schema: accountShopApiExtensions,
        resolvers: [AccountShopResolver, AccountCustomerShopResolver],
    },
    adminApiExtensions: { schema: accountAdminApiExtensions, resolvers: [AccountAdminResolver] },
    configuration: config => {
        config.authOptions.shopAuthenticationStrategy = [
            ...config.authOptions.shopAuthenticationStrategy,
            new PhoneOtpAuthenticationStrategy(),
        ];
        config.customFields.Customer = [
            ...(config.customFields.Customer ?? []),
            {
                // The recycled-number rule (docs/decisions/recycled-phone-numbers.md).
                name: 'historyHiddenBefore',
                type: 'datetime',
                nullable: true,
                readonly: true,
                public: false,
                label: text(
                    'Earlier orders hidden from the account before',
                    'অ্যাকাউন্টে আগের অর্ডার লুকানো, এর আগের',
                ),
            },
            // What the rule moved aside (name, email) and the wrong tries: never in the API.
            { name: 'historyGate', type: 'text', nullable: true, internal: true },
        ];
        config.schedulerOptions.tasks = [...(config.schedulerOptions.tasks ?? []), cleanUpTask];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdCustomerAccountsPlugin implements OnApplicationBootstrap {
    static options: BdCustomerAccountsOptions;

    static init(options: BdCustomerAccountsOptions): Type<BdCustomerAccountsPlugin> {
        BdCustomerAccountsPlugin.options = options;
        return BdCustomerAccountsPlugin;
    }

    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', accountTranslations.en);
        this.i18n.addTranslation('bn', accountTranslations.bn);
    }
}
