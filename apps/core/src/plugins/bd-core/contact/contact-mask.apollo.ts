import { internal_getRequestContext, type VendureConfig } from '@vendure/core';
import { hidePhone } from './contact-mask';

type ApolloPlugin = NonNullable<VendureConfig['apiOptions']['apolloServerPlugins']>[number];
type Resolve = (
    source: Record<string, unknown>,
    args: unknown,
    context: { req: never },
    info: unknown,
) => unknown;
interface SchemaLike {
    getType(name: string): unknown;
}

/** Custom fields that hold a customer's phone number: `Type.field`. */
const PHONE_FIELDS: Array<[type: string, field: string]> = [
    ['CustomerCustomFields', 'phone'],
    ['CustomerCustomFields', 'alternatePhone'],
    ['AddressCustomFields', 'alternatePhone'],
];

/**
 * Vendure writes its own resolver for every custom field, and that one wins over a resolver class
 * of ours. So for the phone custom fields the finished schema's resolver is wrapped when the
 * server starts: the value passes through `hidePhone` like the fields in contact-mask.resolver.ts.
 * In the Shop API `hidePhone` changes nothing (a shopper sees only their own number).
 */
export function wrapPhoneCustomFields(schema: SchemaLike): void {
    for (const [typeName, fieldName] of PHONE_FIELDS) {
        const type = schema.getType(typeName) as
            { getFields?: () => Record<string, { resolve?: Resolve }> } | undefined;
        const field = type?.getFields?.()[fieldName];
        if (!field) continue;
        const original: Resolve = field.resolve ?? (source => source?.[fieldName]);
        field.resolve = async (source, args, context, info) => {
            const value = await original(source, args, context, info);
            if (typeof value !== 'string' || !value) return value;
            return hidePhone(internal_getRequestContext(context.req), value);
        };
    }
}

export const contactMaskApolloPlugin: ApolloPlugin = {
    async serverWillStart(service) {
        wrapPhoneCustomFields(service.schema);
    },
};
