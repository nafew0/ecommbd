import { sha256 } from './meta-hash';
import { isPlaceholderEmail } from './placeholder-email';
import { tiktokEmail, tiktokPhone } from './tiktok';

export interface TiktokCustomer {
    /** E.164. */
    phone?: string | null;
    email?: string | null;
    /** A stable customer key (our customer ID). */
    externalId?: string | null;
}

/**
 * TikTok's hashed `user` fields (Node only): SHA-256, hex, of the email (trimmed, lower-case), the
 * phone (E.164 with the plus) and the external ID (trimmed). Placeholder emails of phone-only
 * customers are never sent; empty fields are left out.
 */
export function tiktokUserData(customer: TiktokCustomer): Record<string, string> {
    const data: Record<string, string> = {};
    if (customer.email && !isPlaceholderEmail(customer.email))
        data.email = sha256(tiktokEmail(customer.email));
    if (customer.phone) data.phone = sha256(tiktokPhone(customer.phone));
    const externalId = customer.externalId?.trim();
    if (externalId) data.external_id = sha256(externalId);
    return data;
}
