import { type RequestContext, VendureEvent } from '@vendure/core';

export interface BdActivityInput {
    /** What happened, as `area.verb`: `staff.invited`, `product.price`, `export.transactions`. */
    action: string;
    /** What it happened to: `Order`, `ProductVariant`, `Administrator`, `Settings`… */
    entityType: string;
    entityId?: string | number | null;
    /**
     * The values before and after, small. Never secrets, passwords, tokens or codes; phone numbers
     * and emails are masked again when the entry is written, whatever is passed here.
     */
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    /**
     * Who did it, when that isn't the request's own user: someone accepting an invitation has no
     * session yet. Without it (and without a signed-in user) the entry says "System".
     */
    actorUserId?: string | number | null;
}

/**
 * Something the activity log should record (roadmap phase 24). Any plugin publishes it; the
 * bd-activity-log plugin writes the entry with who did it (from `ctx`), when and from where.
 * Published inside a transaction it is delivered once that has committed.
 */
export class BdActivityEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public input: BdActivityInput,
    ) {
        super();
    }
}
