import gql from 'graphql-tag';

export const reconciliationAdminApiExtensions = gql`
    type BdPayoutRow {
        id: ID!
        "The line in the file (the title row is 1)"
        line: Int!
        consignmentId: String!
        invoice: String!
        "matched, unknown (no parcel of ours has this consignment) or duplicate (counted before)"
        match: String!
        orderId: ID
        orderNumber: String
        collected: Money!
        deliveryFee: Money!
        codFee: Money!
        returnFee: Money!
        paidOut: Money!
        payoutDate: String!
        payoutRef: String!
    }

    "A courier's payout statement file"
    type BdPayoutStatement {
        id: ID!
        "steadfast, pathao, redx or generic"
        format: String!
        fileName: String!
        createdAt: DateTime!
        importedBy: String
        rowCount: Int!
        matchedCount: Int!
        unknownCount: Int!
        duplicateCount: Int!
        collected: Money!
        charges: Money!
        paidOut: Money!
        "The account the payout was posted into (phase 53), once posted"
        postedAccountId: ID
        postedAt: DateTime
        rows: [BdPayoutRow!]
    }

    type BdPayoutStatementList {
        items: [BdPayoutStatement!]!
        totalItems: Int!
    }

    type BdStatementError {
        "NOT_CSV, TOO_LARGE, EMPTY, BAD_ENCODING, TOO_MANY_ROWS, MISSING_COLUMNS, FORMULA, BAD_NUMBER, BAD_ROW or UNKNOWN_FORMAT"
        code: String!
        line: Int
        "For MISSING_COLUMNS: which ones"
        detail: String
    }

    type BdStatementImportResult {
        statement: BdPayoutStatement
        "True when this exact file was imported before: nothing was counted again"
        alreadyImported: Boolean!
        error: BdStatementError
    }

    "What an order's parcel brought in, from the payout lines matched to it"
    type BdOrderReconciliation {
        orderId: ID!
        courier: String!
        consignmentId: String!
        "The COD we expected the courier to collect"
        expected: Money!
        collected: Money!
        deliveryFee: Money!
        codFee: Money!
        returnFee: Money!
        paidOut: Money!
        "Paid out plus charges, minus expected. Negative: money is missing"
        difference: Money!
        "Collected minus the courier's charges"
        netRevenue: Money!
        "unpaid, matched, short or over"
        status: String!
        "'', disputed, resolved or writtenOff"
        decision: String!
        decisionNote: String!
        decisionBy: String
        decisionAt: DateTime
        lastPayoutDate: String!
    }

    type BdDiscrepancy {
        key: String!
        "missing, short, over, unknown, duplicate or disputed"
        kind: String!
        orderId: ID
        orderNumber: String
        courier: String!
        consignmentId: String!
        expected: Money
        collected: Money!
        charges: Money!
        paidOut: Money!
        difference: Money
        date: String!
        note: String!
        "For unknown and duplicate lines: the statement line"
        rowId: ID
        statementId: ID
    }

    type BdDiscrepancyCounts {
        total: Int!
        missing: Int!
        short: Int!
        over: Int!
        unknown: Int!
        duplicate: Int!
        disputed: Int!
        openClaims: Int!
    }

    type BdDiscrepancyList {
        items: [BdDiscrepancy!]!
        counts: BdDiscrepancyCounts!
    }

    "A claim against a courier for a lost or damaged parcel"
    type BdCourierClaim {
        id: ID!
        orderId: ID!
        orderNumber: String
        courier: String!
        consignmentId: String!
        "open, claimed, paid or rejected"
        status: String!
        amount: Money!
        notes: String!
        updatedBy: String
        createdAt: DateTime!
        updatedAt: DateTime!
    }

    type BdReconciliationSettingsResult {
        settings: JSON
        errors: [BdSettingsFieldError!]!
    }

    "One CSV file from the courier's panel"
    input BdStatementFileInput {
        file: Upload!
    }

    input BdReconciliationDecisionInput {
        orderId: ID!
        "disputed, resolved, writtenOff, or '' to reopen"
        decision: String!
        note: String
    }

    input BdCourierClaimInput {
        "Omitted: a new claim"
        id: ID
        orderId: ID
        "For a new claim without orderId: an order number or consignment ID"
        code: String
        status: String!
        amount: Money!
        notes: String
    }

    extend type Query {
        bdPayoutStatements(skip: Int, take: Int): BdPayoutStatementList!
        bdPayoutStatement(id: ID!): BdPayoutStatement
        bdDiscrepancies(kind: String): BdDiscrepancyList!
        "An order's payout numbers; null when no statement names it"
        bdOrderReconciliation(orderId: ID!): BdOrderReconciliation
        bdCourierClaims(status: String): [BdCourierClaim!]!
        bdReconciliationSettings: JSON!
    }

    extend type Mutation {
        "Imports a payout statement (CSV). With accountId it is posted to the accounts at once (needs ManageAccounts)"
        importBdPayoutStatement(
            input: [BdStatementFileInput!]!
            format: String!
            accountId: ID
        ): BdStatementImportResult!
        "Posts a statement to the ledger: the payout moves from the courier's balance to this account. Needs ManageAccounts too"
        postBdPayoutStatement(id: ID!, accountId: ID!): BdPayoutStatement!
        setBdReconciliationDecision(input: BdReconciliationDecisionInput!): BdOrderReconciliation!
        "Takes an unknown or duplicate statement line off the queue"
        dismissBdPayoutRow(rowId: ID!, note: String!): Boolean!
        saveBdCourierClaim(input: BdCourierClaimInput!): BdCourierClaim!
        updateBdReconciliationSettings(input: JSON!): BdReconciliationSettingsResult!
    }
`;
