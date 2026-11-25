import gql from 'graphql-tag';

/**
 * Admin API for staff management (roadmap phase 24). Everything about someone else needs
 * ManageStaff; accepting an invitation is open to anyone holding the link; an ownership transfer
 * is answered by the person it was offered to. Results carry `error` codes rather than throwing,
 * so the admin can show its own Bangla and English messages.
 */
export const staffAdminApiExtensions = gql`
    type BdStaffRoleRef {
        id: ID!
        "owner, manager, order-staff, packer, marketing, or custom-…"
        code: String!
        "The role's description; for a custom role, the name the owner gave it"
        name: String!
        isDefault: Boolean!
    }

    type BdStaffMember {
        administratorId: ID!
        firstName: String!
        lastName: String!
        name: String!
        "What they sign in with: an email address or a mobile number"
        identifier: String!
        "email or phone"
        identifierType: String!
        role: BdStaffRoleRef
        isOwner: Boolean!
        isYou: Boolean!
        "active or deactivated"
        status: String!
        deactivatedAt: DateTime
        lastLoginAt: DateTime
        createdAt: DateTime!
    }

    type BdStaffInvite {
        id: ID!
        "The email address or mobile number it was sent to"
        contact: String!
        "email or sms"
        channel: String!
        role: BdStaffRoleRef
        invitedBy: String!
        createdAt: DateTime!
        expiresAt: DateTime!
        expired: Boolean!
    }

    type BdStaffInviteResult {
        invite: BdStaffInvite
        "The invitation link, given this once so it can also be passed on by hand. Never shown again"
        link: String
        "The email or SMS went out"
        sent: Boolean!
        "EMAIL_NOT_CONFIGURED or SEND_FAILED: the invitation exists, pass the link on by hand"
        sendError: String
        "INVALID_CONTACT, PLACEHOLDER_EMAIL, ALREADY_STAFF, ROLE_NOT_FOUND, NOT_ALLOWED or NOT_FOUND"
        error: String
    }

    "What the join page shows for a link that works"
    type BdStaffInvitePreview {
        "Masked"
        contact: String!
        channel: String!
        role: BdStaffRoleRef
        "{ bn, en }"
        storeName: JSON!
        expiresAt: DateTime!
    }

    input BdAcceptStaffInviteInput {
        token: String!
        firstName: String!
        lastName: String
        "At least 8 characters"
        password: String!
    }

    type BdAcceptStaffInviteResult {
        ok: Boolean!
        "INVALID_INVITE (wrong, used, cancelled or out of time: always the same answer), INVALID_NAME, WEAK_PASSWORD or TOO_MANY_ATTEMPTS"
        error: String
        "What to sign in with"
        identifier: String
    }

    type BdStaffResult {
        ok: Boolean!
        "NO_SUCH_STAFF, ROLE_NOT_FOUND, NOT_ALLOWED, NOT_YOURSELF, LAST_OWNER, TRANSFER_PENDING, DEFAULT_ROLE, ROLE_IN_USE or NOT_FOUND"
        error: String
    }

    type BdStaffRole {
        id: ID!
        code: String!
        name: String!
        isDefault: Boolean!
        isCustom: Boolean!
        permissions: [String!]!
        "Staff members who hold it"
        staffCount: Int!
        "The caller may give this role to someone (and edit it, when it is a custom one)"
        canAssign: Boolean!
    }

    type BdAssignablePermission {
        name: String!
        "The caller holds it (and, for the owner group, is an owner), so may put it in a role"
        canGrant: Boolean!
    }

    type BdPermissionGroup {
        "orders, customers, products, marketing, reports, settings or owner"
        group: String!
        ownerOnly: Boolean!
        permissions: [BdAssignablePermission!]!
    }

    input BdSaveStaffRoleInput {
        "Omit to make a new custom role"
        id: ID
        name: String!
        permissions: [String!]!
    }

    type BdSaveStaffRoleResult {
        role: BdStaffRole
        "INVALID_NAME, NAME_TAKEN, UNKNOWN_PERMISSION, NOT_ALLOWED, DEFAULT_ROLE or ROLE_NOT_FOUND"
        error: String
    }

    type BdTransferPerson {
        administratorId: ID!
        name: String!
    }

    type BdOwnershipTransfer {
        id: ID!
        "offered (waiting for the new owner), accepted (the 24 hours are running), completed or cancelled"
        status: String!
        from: BdTransferPerson!
        to: BdTransferPerson!
        createdAt: DateTime!
        "An offer nobody accepted by then lapses (7 days)"
        offerExpiresAt: DateTime!
        acceptedAt: DateTime
        "When the roles change, unless it is cancelled before: 24 hours after it was accepted"
        completeAfter: DateTime
        canAccept: Boolean!
        canCancel: Boolean!
    }

    input BdStartOwnershipTransferInput {
        "An active staff member"
        administratorId: ID!
        "The owner's own password"
        password: String!
        "The owner's authenticator code, when they have two-factor"
        code: String
    }

    type BdOwnershipTransferResult {
        transfer: BdOwnershipTransfer
        "NOT_OWNER, INVALID_PASSWORD, INVALID_CODE, TOO_MANY_ATTEMPTS, INVALID_TARGET, TRANSFER_PENDING, NOT_FOUND or NOT_ALLOWED"
        error: String
    }

    extend type Query {
        "Needs ManageStaff. Everyone on the staff (support's own account is never listed)"
        bdStaff: [BdStaffMember!]!
        "Needs ManageStaff. Invitations not yet accepted or cancelled, newest first"
        bdStaffInvites: [BdStaffInvite!]!
        "Open to anyone holding a link (rate-limited). Null for a link that won't work, whatever the reason"
        bdStaffInvite(token: String!): BdStaffInvitePreview
        "Needs ManageStaff. The five default roles and the custom ones"
        bdStaffRoles: [BdStaffRole!]!
        "Needs ManageStaff. What a custom role can be made of"
        bdAssignablePermissions: [BdPermissionGroup!]!
        "The ownership transfer in progress: for the two people in it and for owners. Null otherwise"
        bdOwnershipTransfer: BdOwnershipTransfer
    }

    extend type Mutation {
        "Needs ManageStaff. contact: an email address or a Bangladeshi mobile number. The link works once, for 48 hours"
        inviteBdStaff(contact: String!, roleId: ID!): BdStaffInviteResult!
        "Needs ManageStaff. A new link (the old one stops working) and 48 more hours"
        resendBdStaffInvite(id: ID!): BdStaffInviteResult!
        "Needs ManageStaff"
        cancelBdStaffInvite(id: ID!): Boolean!
        "Open to anyone holding a link (rate-limited): creates the staff account"
        acceptBdStaffInvite(input: BdAcceptStaffInviteInput!): BdAcceptStaffInviteResult!
        "Needs ManageStaff. The change applies on the staff member's next request"
        setBdStaffRole(administratorId: ID!, roleId: ID!): BdStaffResult!
        "Needs ManageStaff. They can't sign in, and every session they have ends at once"
        deactivateBdStaff(administratorId: ID!): BdStaffResult!
        "Needs ManageStaff"
        reactivateBdStaff(administratorId: ID!): BdStaffResult!
        "Needs ManageStaff. Makes or edits a custom role"
        saveBdStaffRole(input: BdSaveStaffRoleInput!): BdSaveStaffRoleResult!
        "Needs ManageStaff. A custom role nobody holds"
        deleteBdStaffRole(id: ID!): BdStaffResult!
        "The owner offers the store to a staff member, proving it is them"
        startBdOwnershipTransfer(input: BdStartOwnershipTransferInput!): BdOwnershipTransferResult!
        "The staff member it was offered to accepts: the roles change 24 hours later"
        acceptBdOwnershipTransfer(id: ID!): BdOwnershipTransferResult!
        "The owner (any time before it is carried out) or the person it was offered to"
        cancelBdOwnershipTransfer(id: ID!): BdStaffResult!
    }
`;
