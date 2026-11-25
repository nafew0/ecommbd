import { type ID, type RequestContext, VendureEvent } from '@vendure/core';

/**
 * What happens around staff sign-in. The activity log (phase 24, part B) records these; this
 * plugin itself listens to two of them to SMS the owner. `ctx` never carries an open transaction
 * for the "refused" events (the sign-in was rolled back), so subscribers can write with it.
 * IP addresses and user agents are personal data: store them, never log them.
 */

export type StaffLoginMethod = 'password' | 'totp' | 'recovery' | 'trustedDevice';

/** A staff member signed in to the admin. */
export class StaffLoginEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public input: {
            userId: ID;
            identifier: string;
            /** `password`: no two-factor on the account. `trustedDevice`: the code was skipped ("remember this device"). */
            method: StaffLoginMethod;
            /** First sign-in on this browser: the owner is sent an SMS. */
            newDevice: boolean;
            /** A short key of the device, for "once per device" (not the cookie's value). */
            deviceKey: string;
            ip: string;
            userAgent: string;
        },
    ) {
        super();
    }
}

/** A sign-in was refused. `userId` is null when no staff account has that name. */
export class StaffLoginFailedEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public input: {
            /** As typed (at most 100 characters). May be an email: treat as personal data. */
            identifier: string;
            userId: ID | null;
            /** Wrong name or password; wrong two-factor code; refused while locked; refused while made to wait. */
            reason: 'credentials' | 'code' | 'locked' | 'throttled';
            ip: string;
            userAgent: string;
        },
    ) {
        super();
    }
}

/** Too many wrong tries: the name is locked until `until`. `userId` is null when no account has it. */
export class StaffLockedEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public input: { identifier: string; userId: ID | null; until: Date; ip: string },
    ) {
        super();
    }
}

/** An owner (or support) unlocked an account. */
export class StaffUnlockedEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public input: { userId: ID; byUserId: ID },
    ) {
        super();
    }
}

export type StaffTwoFactorAction =
    /** Set up and confirmed with a first code. */
    | 'enabled'
    /** Turned off by the user (password and a code). */
    | 'disabled'
    /** Removed by an owner or support for someone who lost their phone. */
    | 'reset'
    /** A recovery code was used to sign in (or to turn two-factor off). */
    | 'recoveryUsed'
    | 'recoveryRegenerated';

export class StaffTwoFactorEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public input: { userId: ID; action: StaffTwoFactorAction; byUserId: ID },
    ) {
        super();
    }
}

/** Sessions were ended, by the user, by an owner, or because they ran out of time. */
export class StaffSessionRevokedEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public input: {
            userId: ID;
            /** How many sessions ended. */
            sessions: number;
            /** Null when a timeout ended it. */
            byUserId: ID | null;
            reason: 'user' | 'manager' | 'idle' | 'absolute' | 'twoFactorReset';
        },
    ) {
        super();
    }
}

/** The store turned "two-factor for all staff" on or off. */
export class StaffTwoFactorPolicyEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public input: { requireForAll: boolean; byUserId: ID },
    ) {
        super();
    }
}
