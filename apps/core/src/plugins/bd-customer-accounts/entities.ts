import type { DeepPartial } from '@vendure/common/lib/shared-types';
import { VendureEntity } from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/**
 * A sign-in (or confirmation) code sent by SMS (roadmap phase 32). Only an HMAC of the phone,
 * purpose and code is kept; rows are removed after a day, and at once when the customer is deleted.
 */
@Entity('bd_login_code')
@Index(['phone', 'createdAt'])
export class BdLoginCode extends VendureEntity {
    constructor(input?: DeepPartial<BdLoginCode>) {
        super(input);
    }

    /** E.164 */
    @Column({ type: 'varchar', length: 20 })
    phone: string;

    /** login, delete, phoneOld, phoneNew, addPhone */
    @Column({ type: 'varchar', length: 16 })
    purpose: string;

    /** The signed-in customer a confirmation code belongs to (not for sign-in codes). */
    @Column({ type: 'int', nullable: true })
    customerId: number | null;

    /** HMAC-SHA256 (keyed with COOKIE_SECRET) of phone, purpose and code, hex. */
    @Column({ type: 'varchar', length: 64 })
    codeHash: string;

    @Column({ type: 'timestamp' })
    expiresAt: Date;

    @Column({ type: 'int', default: 0 })
    attempts: number;

    @Column({ type: 'timestamp', nullable: true })
    usedAt: Date | null;
}

/**
 * A shopper's "download my data" or "delete my account", or the same done by staff for them.
 * Shown to the merchant; holds no personal data (the customer's number only).
 */
@Entity('bd_privacy_request')
@Index(['createdAt'])
export class BdPrivacyRequest extends VendureEntity {
    constructor(input?: DeepPartial<BdPrivacyRequest>) {
        super(input);
    }

    @Column({ type: 'int' })
    customerId: number;

    /** export | delete */
    @Column({ type: 'varchar', length: 16 })
    kind: string;

    /** shopper | staff */
    @Column({ type: 'varchar', length: 16 })
    requestedBy: string;

    /** The staff member's name when staff did it. */
    @Column({ type: 'varchar', length: 120, nullable: true })
    staffName: string | null;

    /** What was done: counts of orders anonymized, addresses deleted and so on. */
    @Column({ type: 'jsonb', default: {} })
    summary: Record<string, number>;
}
