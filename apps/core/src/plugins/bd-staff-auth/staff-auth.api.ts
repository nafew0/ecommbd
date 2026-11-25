import gql from 'graphql-tag';

/**
 * Sign-in itself is Vendure's `authenticate` mutation with our `native` input (username,
 * password, code, recoveryCode, rememberDevice): see staff-auth.strategy.ts.
 */
export const staffAuthAdminApiExtensions = gql`
    "The signed-in staff member's own two-factor state"
    type BdTwoFactorStatus {
        enabled: Boolean!
        enabledAt: DateTime
        "This account must have two-factor: an owner, or the store asks it of all staff"
        required: Boolean!
        "Required, not set up yet, and enforced: only the setup calls work until it is"
        mustEnrol: Boolean!
        recoveryCodesLeft: Int!
        "False when the server has no SECRETS_KEYRING: two-factor can't be set up"
        available: Boolean!
    }

    "Shown once, while setting up: the key for the authenticator app"
    type BdTwoFactorEnrolment {
        "Base32, for typing by hand"
        secret: String
        "otpauth://totp/… for a QR code"
        otpauthUri: String
        "ALREADY_ENABLED or NO_KEYRING"
        error: String
    }

    type BdTwoFactorResult {
        ok: Boolean!
        "INVALID_CODE, INVALID_PASSWORD, NOT_STARTED, NOT_ENABLED or TOO_MANY_ATTEMPTS"
        error: String
        "New recovery codes, shown this once: after turning two-factor on, or asking for new ones"
        recoveryCodes: [String!]
    }

    type BdStaffSession {
        id: ID!
        "The session this request came with"
        current: Boolean!
        "Browser and system, e.g. Chrome on Windows"
        device: String!
        userAgent: String!
        "The address it was last used from. There is no location lookup: the address is all we know"
        ip: String!
        createdAt: DateTime!
        lastActiveAt: DateTime!
        "When it ends if it isn't used again: 12 hours after the last request, 7 days after sign-in at most"
        expiresAt: DateTime!
    }

    "One staff member's sign-in state, for whoever manages staff"
    type BdStaffSecurity {
        administratorId: ID!
        name: String!
        identifier: String!
        twoFactorEnabled: Boolean!
        "Set while sign-in is locked after too many wrong tries"
        lockedUntil: DateTime
        sessions: Int!
    }

    type BdStaffAuthSettings {
        "Every staff member must have two-factor, not only owners"
        requireTwoFactorForAll: Boolean!
        "False when this server doesn't enforce two-factor (STAFF_2FA_ENFORCE off, or no SECRETS_KEYRING)"
        enforced: Boolean!
    }

    extend type Query {
        bdMyTwoFactor: BdTwoFactorStatus!
        bdMySessions: [BdStaffSession!]!
        bdStaffAuthSettings: BdStaffAuthSettings!
        "Needs ManageStaff"
        bdStaffSecurity: [BdStaffSecurity!]!
        "Needs ManageStaff"
        bdStaffSessions(administratorId: ID!): [BdStaffSession!]!
    }

    extend type Mutation {
        "Starts (or restarts) two-factor setup and returns the key for the authenticator app"
        beginBdTwoFactor: BdTwoFactorEnrolment!
        "The first code from the app turns two-factor on and returns the recovery codes"
        confirmBdTwoFactor(code: String!): BdTwoFactorResult!
        "Turns two-factor off: the password and a code (from the app, or a recovery code)"
        disableBdTwoFactor(password: String!, code: String!): BdTwoFactorResult!
        "Ten new recovery codes (the old ones stop working): the password and a code from the app"
        regenerateBdRecoveryCodes(password: String!, code: String!): BdTwoFactorResult!
        "Ends one session: your own, or with ManageStaff anyone's"
        revokeBdSession(id: ID!): Boolean!
        "Ends all your sessions except this one, and forgets remembered devices. Returns how many ended"
        revokeBdOtherSessions: Int!
        "Needs ManageStaff: ends all of a staff member's sessions and forgets their remembered devices"
        revokeBdStaffSessions(administratorId: ID!): Int!
        "Needs ManageStaff: lifts a sign-in lock"
        unlockBdStaffLogin(administratorId: ID!): Boolean!
        "Needs ManageStaff: removes a staff member's two-factor (lost phone) and ends their sessions"
        resetBdStaffTwoFactor(administratorId: ID!): Boolean!
        "Needs ManageStaff"
        setBdRequireTwoFactor(required: Boolean!): BdStaffAuthSettings!
    }
`;
