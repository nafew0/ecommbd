import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { Ctx, RequestContext } from '@vendure/core';
import { canSeeContacts, hideEmail, hidePhone } from './contact-mask';

type Row = Record<string, string | null | undefined>;

/** The custom fields as they are for staff who may see contacts; otherwise a copy with the named ones masked. */
function maskFields(ctx: RequestContext, fields: Row | null | undefined, names: string[]): Row | null {
    if (!fields || canSeeContacts(ctx)) return fields ?? null;
    const copy = { ...fields };
    for (const name of names) {
        if (copy[name]) copy[name] = hidePhone(ctx, copy[name]);
    }
    return copy;
}

/**
 * The Admin API's customer contact fields, masked for staff without ReadCustomerContact. These
 * are field resolvers on Vendure's own types, so every query that returns a customer, an address
 * or an order's address is covered, Vendure's and ours alike. The phone custom fields of a
 * customer and of an address book entry are done in contact-mask.apollo.ts.
 */
@Resolver('Customer')
export class CustomerContactResolver {
    @ResolveField()
    phoneNumber(@Ctx() ctx: RequestContext, @Parent() customer: Row) {
        return hidePhone(ctx, customer.phoneNumber);
    }

    @ResolveField()
    emailAddress(@Ctx() ctx: RequestContext, @Parent() customer: Row) {
        // Non-null in the schema.
        return hideEmail(ctx, customer.emailAddress) ?? '';
    }
}

@Resolver('Address')
export class AddressContactResolver {
    @ResolveField()
    phoneNumber(@Ctx() ctx: RequestContext, @Parent() address: Row) {
        return hidePhone(ctx, address.phoneNumber);
    }
}

@Resolver('OrderAddress')
export class OrderAddressContactResolver {
    @ResolveField()
    phoneNumber(@Ctx() ctx: RequestContext, @Parent() address: Row) {
        return hidePhone(ctx, address.phoneNumber);
    }

    /** An order's address is kept as JSON, custom fields and all. */
    @ResolveField()
    customFields(@Ctx() ctx: RequestContext, @Parent() address: { customFields?: Row | null }) {
        return maskFields(ctx, address.customFields, ['alternatePhone']);
    }
}

/**
 * A customer's sign-in name is their email (a placeholder with the phone in it for phone-only
 * customers). Staff see their own, and with ReadCustomerContact everyone's.
 */
@Resolver('User')
export class UserContactResolver {
    @ResolveField()
    identifier(@Ctx() ctx: RequestContext, @Parent() user: { id: string | number; identifier: string }) {
        if (String(user.id) === String(ctx.activeUserId)) return user.identifier;
        return hideEmail(ctx, user.identifier) ?? '';
    }
}

export const CONTACT_MASK_RESOLVERS = [
    CustomerContactResolver,
    AddressContactResolver,
    OrderAddressContactResolver,
    UserContactResolver,
];
