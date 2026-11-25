import { maskPhone } from '@ecommbd/shared';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    Allow,
    type CustomFieldConfig,
    Ctx,
    type ID,
    LanguageCode,
    Permission,
    PluginCommonModule,
    RequestContext,
    ScheduledTask,
    type Type,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { hidePhone, updateStoreSettingsPermission } from '../bd-core';
import { NOTIFICATIONS_PLUGIN_OPTIONS } from './constants';
import { OrderSmsService } from './order-sms.service';
import { BdSmsMessage } from './sms-message.entity';
import { SmsProviderService } from './sms-provider.service';
import { SmsSettingsService } from './sms-settings.service';
import { SmsWebhookController } from './sms-webhook.controller';
import { SmsService } from './sms.service';
import { TestEmailService } from './test-email.service';
import type { NotificationsPluginOptions } from './types';

const text = (en: string, bn: string) => [
    { languageCode: LanguageCode.en, value: en },
    { languageCode: LanguageCode.bn, value: bn },
];

const customerFields: CustomFieldConfig[] = [
    {
        name: 'smsOptOut',
        type: 'boolean',
        defaultValue: false,
        nullable: false,
        public: false,
        label: text('No marketing or optional SMS', 'ঐচ্ছিক SMS পাঠাবেন না'),
        description: text(
            'Only the SMS the store marks as required (e.g. order confirmed) are sent',
            'শুধু দোকানের জরুরি SMS (যেমন অর্ডার কনফার্ম) যাবে',
        ),
    },
];

const orderFields: CustomFieldConfig[] = [
    {
        name: 'trackingToken',
        type: 'string',
        length: 32,
        nullable: true,
        unique: true,
        public: false,
        readonly: true,
        label: text('Tracking link key', 'ট্র্যাকিং লিংকের কী'),
    },
];

const adminApiExtensions = gql`
    type BdSmsCount {
        messages: Int!
        "SMS parts (what the provider charges for)"
        segments: Int!
    }

    type BdSmsUsage {
        today: BdSmsCount!
        month: BdSmsCount!
        "The SMS driver: log (recorded, not sent), none (no provider yet), or the provider's code"
        provider: String!
    }

    type BdSmsMessage {
        id: ID!
        createdAt: DateTime!
        event: String!
        to: String!
        body: String!
        segments: Int!
        "queued, scheduled, sent, delivered, failed or skipped"
        status: String!
        reason: String!
        sendAfter: DateTime
        sentAt: DateTime
    }

    type BdUpdateSmsSettingsResult {
        settings: JSON
        errors: [BdSettingsFieldError!]!
    }

    "The store's account with the SMS provider. The API key itself is never returned."
    type BdSmsProvider {
        "log, none or the provider's code (alpha)"
        code: String!
        needsKey: Boolean!
        keySet: Boolean!
        "False when SECRETS_KEYRING is not set: a key can't be saved"
        canStoreKey: Boolean!
        "Poisha; null when there is no account to ask or the provider did not answer"
        balance: Int
        balanceFailed: Boolean!
        checkedAt: DateTime
        "The store's warning level, in poisha"
        lowBalance: Int!
        low: Boolean!
        "Set while the provider refuses the sender name: SMS go out from its own number"
        unmaskedAt: DateTime
        "Whether SMTP is set up (SMTP_HOST)"
        emailConfigured: Boolean!
    }

    type BdSmsKeyResult {
        ok: Boolean!
        "keyring, invalid or notNeeded"
        error: String
    }

    type BdTestSmsResult {
        message: BdSmsMessage
        "invalidPhone or limit"
        error: String
    }

    type BdTestEmailResult {
        ok: Boolean!
        "invalid, placeholder, notConfigured or failed"
        error: String
    }

    extend type Query {
        bdSmsSettings: JSON!
        bdSmsUsage: BdSmsUsage!
        "The SMS of one order, newest first"
        bdSmsMessages(orderId: ID!): [BdSmsMessage!]!
        bdSmsProvider: BdSmsProvider!
        "The latest test SMS (phone masked), newest first"
        bdSmsTestMessages: [BdSmsMessage!]!
    }

    extend type Mutation {
        updateBdSmsSettings(input: JSON!): BdUpdateSmsSettingsResult!
        "Saves the provider's API key, encrypted; an empty key removes it"
        setBdSmsProviderKey(apiKey: String!): BdSmsKeyResult!
        sendBdTestSms(to: String!, language: String): BdTestSmsResult!
        sendBdTestEmail(to: String!, language: String): BdTestEmailResult!
    }
`;

@Resolver()
class SmsAdminResolver {
    constructor(
        private settings: SmsSettingsService,
        private sms: SmsService,
        private provider: SmsProviderService,
        private testEmail: TestEmailService,
    ) {}

    @Query()
    @Allow(Permission.ReadSettings)
    bdSmsSettings(@Ctx() ctx: RequestContext) {
        return this.settings.get(ctx);
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission)
    updateBdSmsSettings(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        return this.settings.update(ctx, args.input);
    }

    @Query()
    @Allow(Permission.ReadSettings)
    bdSmsUsage(@Ctx() ctx: RequestContext) {
        return this.sms.usage(ctx);
    }

    @Query()
    @Allow(Permission.ReadOrder)
    async bdSmsMessages(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        // The customer's number, masked for staff without ReadCustomerContact (phase 24).
        const messages = await this.sms.forOrder(ctx, args.orderId);
        return messages.map(message => ({ ...message, to: hidePhone(ctx, message.to) }));
    }

    @Query()
    @Allow(Permission.ReadSettings)
    bdSmsProvider(@Ctx() ctx: RequestContext) {
        return this.provider.overview(ctx);
    }

    @Query()
    @Allow(Permission.ReadSettings)
    async bdSmsTestMessages(@Ctx() ctx: RequestContext) {
        return (await this.sms.testMessages(ctx)).map(masked);
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission)
    async setBdSmsProviderKey(@Ctx() ctx: RequestContext, @Args() args: { apiKey: string }) {
        const error = await this.provider.saveKey(ctx, args.apiKey);
        return { ok: !error, error };
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission)
    async sendBdTestSms(@Ctx() ctx: RequestContext, @Args() args: { to: string; language?: string | null }) {
        const result = await this.sms.sendTest(ctx, args.to, language(args.language));
        return { message: result.message && masked(result.message), error: result.error };
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission)
    async sendBdTestEmail(@Args() args: { to: string; language?: string | null }) {
        const error = await this.testEmail.send(args.to, language(args.language));
        return { ok: !error, error };
    }
}

const language = (value: unknown) => (value === 'en' ? 'en' : 'bn');
/** A test SMS for the settings screen: the number staff typed is shown masked. */
const masked = (message: BdSmsMessage) => ({ ...message, to: maskPhone(message.to) });

const deliveryTask = new ScheduledTask({
    id: 'bd-check-sms-delivery',
    description: 'Ask the SMS provider whether sent SMS were delivered',
    schedule: '*/5 * * * *',
    async execute({ injector }) {
        return { checked: await injector.get(SmsService).pollDelivery() };
    },
});

const releaseTask = new ScheduledTask({
    id: 'bd-release-scheduled-sms',
    description: 'Send SMS held back by quiet hours once their time has come',
    schedule: '*/5 * * * *',
    async execute({ injector }) {
        return { released: await injector.get(SmsService).releaseScheduled() };
    },
});

/**
 * Notifications (roadmap phase 10): order SMS in the customer's language, through a driver, with an
 * outbox and retries, templates the merchant edits, quiet hours, SMS pumping caps and a usage counter.
 * Phase 23 adds the provider (Alpha SMS, `SMS_DRIVER=alpha`; `log` records instead of sending): the
 * store's API key, delivery status (a check every few minutes, and a webhook), the balance, and the
 * test SMS and test email buttons.
 * Email hygiene (no placeholder addresses, no dev mailbox in production) is in vendure-config.ts.
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [BdSmsMessage],
    providers: [
        { provide: NOTIFICATIONS_PLUGIN_OPTIONS, useFactory: () => NotificationsPlugin.options },
        SmsSettingsService,
        SmsProviderService,
        SmsService,
        OrderSmsService,
        TestEmailService,
    ],
    controllers: [SmsWebhookController],
    exports: [SmsService, TestEmailService],
    adminApiExtensions: { schema: adminApiExtensions, resolvers: [SmsAdminResolver] },
    configuration: config => {
        config.customFields.Customer = [...(config.customFields.Customer ?? []), ...customerFields];
        config.customFields.Order = [...(config.customFields.Order ?? []), ...orderFields];
        config.schedulerOptions.tasks = [...(config.schedulerOptions.tasks ?? []), releaseTask, deliveryTask];
        config.settingsStoreFields = {
            ...config.settingsStoreFields,
            notifications: [
                {
                    name: 'sms',
                    readonly: true,
                    requiresPermission: {
                        read: Permission.ReadSettings,
                        write: updateStoreSettingsPermission.Permission,
                    },
                },
                {
                    // The provider's API key, encrypted, and readable only by our own service: never through an API.
                    name: 'smsSecrets',
                    readonly: true,
                    requiresPermission: { read: Permission.SuperAdmin, write: Permission.SuperAdmin },
                },
                {
                    name: 'smsStatus',
                    readonly: true,
                    requiresPermission: { read: Permission.ReadSettings, write: Permission.SuperAdmin },
                },
            ],
        };
        return config;
    },
    compatibility: '^3.8.0',
})
export class NotificationsPlugin {
    static options: NotificationsPluginOptions;

    static init(options: NotificationsPluginOptions): Type<NotificationsPlugin> {
        NotificationsPlugin.options = options;
        return NotificationsPlugin;
    }
}
