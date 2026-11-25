import { normalizeTags } from '@ecommbd/shared';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    Allow,
    Ctx,
    Customer,
    type CustomFieldConfig,
    EventBus,
    I18nService,
    type ID,
    LanguageCode,
    Order,
    Permission,
    PluginCommonModule,
    RequestContext,
    Transaction,
    TransactionalConnection,
    UserInputError,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { BdActivityEvent } from '../bd-core';

declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomCustomerFields {
        tags?: string[] | null;
    }
    interface CustomOrderFields {
        tags?: string[] | null;
    }
}

const tagsField = (en: string, bn: string): CustomFieldConfig => ({
    name: 'tags',
    type: 'string',
    list: true,
    // Staff only, and written only by our own mutations (which clean them).
    public: false,
    readonly: true,
    label: [
        { languageCode: LanguageCode.en, value: en },
        { languageCode: LanguageCode.bn, value: bn },
    ],
});

@Injectable()
export class TagService {
    constructor(
        private connection: TransactionalConnection,
        private events: EventBus,
    ) {}

    async setCustomerTags(ctx: RequestContext, customerId: ID, input: string[]): Promise<Customer> {
        const tags = normalizeTags(input);
        if (!tags) throw new UserInputError('error.bd-tags.invalid');
        const repository = this.connection.getRepository(ctx, Customer);
        const customer = await this.connection.getEntityOrThrow(ctx, Customer, customerId, {
            channelId: ctx.channelId,
        });
        const before = customer.customFields.tags ?? [];
        await repository.update(customer.id, { customFields: { tags } });
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'customer.tags',
                entityType: 'Customer',
                entityId: customer.id,
                before: { tags: before },
                after: { tags },
            }),
        );
        customer.customFields.tags = tags;
        return customer;
    }

    async setOrderTags(ctx: RequestContext, orderId: ID, input: string[]): Promise<Order> {
        const tags = normalizeTags(input);
        if (!tags) throw new UserInputError('error.bd-tags.invalid');
        const order = await this.connection.getEntityOrThrow(ctx, Order, orderId, {
            channelId: ctx.channelId,
        });
        await this.connection.getRepository(ctx, Order).update(order.id, { customFields: { tags } });
        order.customFields.tags = tags;
        return order;
    }

    /** Every tag in use, for the filters and for suggestions while typing. */
    async used(ctx: RequestContext) {
        const column = async (table: 'customer' | 'order') => {
            const rows = (await this.connection.getRepository(ctx, Customer).query(
                `SELECT DISTINCT jsonb_array_elements_text(t."customFieldsTags"::jsonb) AS tag
                 FROM "${table}" t
                 WHERE t."customFieldsTags" IS NOT NULL AND t."customFieldsTags" LIKE '[%'
                 ORDER BY 1 LIMIT 200`,
            )) as Array<{ tag: string }>;
            return rows.map(row => row.tag);
        };
        return { customer: await column('customer'), order: await column('order') };
    }
}

const adminApi = gql`
    type BdTags {
        "Tags in use on customers (fraud, new, regular and vip are built in)"
        customer: [String!]!
        "Tags in use on orders"
        order: [String!]!
    }

    extend type Query {
        bdTags: BdTags!
    }

    extend type Mutation {
        "Replaces the customer's tags. Up to 10, 30 characters each."
        setBdCustomerTags(customerId: ID!, tags: [String!]!): Customer!
        "Replaces the order's tags"
        setBdOrderTags(orderId: ID!, tags: [String!]!): Order!
    }
`;

@Resolver()
export class TagsAdminResolver {
    constructor(private tags: TagService) {}

    @Query()
    @Allow(Permission.ReadOrder, Permission.ReadCustomer)
    bdTags(@Ctx() ctx: RequestContext) {
        return this.tags.used(ctx);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.UpdateCustomer)
    setBdCustomerTags(@Ctx() ctx: RequestContext, @Args() args: { customerId: ID; tags: string[] }) {
        return this.tags.setCustomerTags(ctx, args.customerId, args.tags);
    }

    @Mutation()
    @Transaction()
    @Allow(Permission.UpdateOrder)
    setBdOrderTags(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID; tags: string[] }) {
        return this.tags.setOrderTags(ctx, args.orderId, args.tags);
    }
}

/**
 * Customer tags and order tags (roadmap phase 26): a short list of words on each, kept in a
 * custom field. Fraud, New, Regular and VIP are built in for customers (stored as `fraud`, `new`,
 * `regular`, `vip`); anything else is a custom tag. The order and customer lists filter by them
 * (bd-orders, bd-checkout).
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    providers: [TagService],
    adminApiExtensions: { schema: adminApi, resolvers: [TagsAdminResolver] },
    configuration: config => {
        config.customFields.Customer = [...(config.customFields.Customer ?? []), tagsField('Tags', 'ট্যাগ')];
        config.customFields.Order = [...(config.customFields.Order ?? []), tagsField('Tags', 'ট্যাগ')];
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdTagsPlugin implements OnApplicationBootstrap {
    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', {
            error: {
                'bd-tags': { invalid: 'A tag can be up to 30 characters, and there can be up to 10 tags.' },
            },
        });
        this.i18n.addTranslation('bn', {
            error: {
                'bd-tags': { invalid: 'একটি ট্যাগ সর্বোচ্চ ৩০ অক্ষরের, আর সর্বোচ্চ ১০টি ট্যাগ দেওয়া যায়।' },
            },
        });
    }
}
