import gql from 'graphql-tag';

/**
 * Admin API for the activity log (roadmap phase 24). There is no mutation here, and there must
 * never be one: entries can't be changed or deleted by anyone.
 */
export const activityLogAdminApiExtensions = gql`
    type BdActivityEntry {
        id: ID!
        "When it happened"
        at: DateTime!
        "The staff member; null for the system, a shopper, or a sign-in try on a name nobody has"
        administratorId: ID
        "Their name at the time"
        actorName: String!
        "area.verb, e.g. order.status, product.price, staff.invited, login.failed: see bdActivityActions"
        action: String!
        "Order, Product, ProductVariant, Settings, Administrator, Role, User, Export…"
        entityType: String!
        entityId: String!
        "Small JSON objects: no secrets, phones and emails masked. Settings changes list field names only"
        before: JSON
        after: JSON
        ip: String!
        "Browser and system, e.g. Chrome on Windows"
        device: String!
    }

    type BdActivityList {
        items: [BdActivityEntry!]!
        totalItems: Int!
    }

    input BdActivityFilter {
        administratorId: ID
        "A whole action (order.status) or an area (order, product, settings, staff, login, export)"
        action: String
        entityType: String
        entityId: String
        "Dhaka days, YYYY-MM-DD, both inclusive"
        dateFrom: String
        dateTo: String
    }

    type BdActivityVerification {
        "Every entry follows from the one before it: nothing was edited or removed in the database"
        ok: Boolean!
        "Entries checked before stopping"
        checked: Int!
        "The first entry that doesn't fit"
        brokenAtId: ID
    }

    extend type Query {
        "Needs ReadActivityLog. Newest first; take is at most 100"
        bdActivityLog(filter: BdActivityFilter, skip: Int, take: Int): BdActivityList!
        "Every kind of action, for the filter"
        bdActivityActions: [String!]!
        "Needs ReadActivityLog and ExportData. UTF-8 CSV, oldest first, at most 10,000 entries; the export itself is recorded"
        bdActivityLogCsv(filter: BdActivityFilter): String!
        "Needs ReadActivityLog. Checks the chain of hashes from the oldest entry"
        bdVerifyActivityLog: BdActivityVerification!
    }
`;
