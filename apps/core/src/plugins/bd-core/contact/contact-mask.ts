import { isPlaceholderEmail, maskEmail, maskPhone } from '@ecommbd/shared';
import { type Permission, type RequestContext } from '@vendure/core';
import { readCustomerContactPermission } from '../constants';

/**
 * Who sees customers' full phone numbers and emails in the Admin API (roadmap phase 24): staff
 * with ReadCustomerContact (owner, manager, order staff). Everyone else (packers, marketing) gets
 * masked ones. The Shop API is not affected: a shopper sees only their own.
 */
export function canSeeContacts(ctx: RequestContext): boolean {
    return (
        ctx.apiType !== 'admin' ||
        ctx.userHasPermissions([readCustomerContactPermission.Permission as Permission])
    );
}

/** `+8801712345678` → `01******678` for staff without ReadCustomerContact. */
export function hidePhone(ctx: RequestContext, phone: string | null | undefined): string | null {
    if (phone == null || phone === '') return phone ?? null;
    return canSeeContacts(ctx) ? phone : maskPhone(phone);
}

/** A placeholder address (`…@phone.invalid`) carries the phone number, so it is hidden whole. */
export function hideEmail(ctx: RequestContext, email: string | null | undefined): string | null {
    if (email == null || email === '') return email ?? null;
    if (canSeeContacts(ctx)) return email;
    return isPlaceholderEmail(email) ? '***' : maskEmail(email);
}
