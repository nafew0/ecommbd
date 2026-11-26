import gql from 'graphql-tag';

/** Admin API for the address clean-up (roadmap phase 28). Address parts only: never a phone or email. */
export const addressCheckAdminApiExtensions = gql`
    extend enum HistoryEntryType {
        BD_ADDRESS_FIX
    }

    type BdAddressParts {
        street: String!
        area: String
        districtId: String
        thanaId: String
    }

    type BdAddressSuggestion {
        districtId: String!
        "Null when only the district is clear: staff choose the thana"
        thanaId: String
        "The address line without the district and thana words at its end"
        street: String!
        "high, medium or low"
        confidence: String!
        "Why: districtGiven, districtNamed, districtSpelling, districtFromThana, thanaNamed, thanaSpelling, thanaInSeveralDistricts, severalThanas, noThana, districtConflict, aiSuggestion"
        reasons: [String!]!
        "rules (bd-geo's names) or ai (an AI model's guess, checked against bd-geo)"
        source: String!
    }

    type BdAddressCheck {
        "The order's shipping address now"
        current: BdAddressParts!
        "Null when no place in the address was recognized"
        suggestion: BdAddressSuggestion
    }

    input BdAddressFixFieldsInput {
        districtId: String!
        "A thana of the district, or other (then area is required)"
        thanaId: String!
        area: String
    }

    input BdAddressFixInput {
        streetLine1: String!
        customFields: BdAddressFixFieldsInput!
    }

    type BdAddressFixResult {
        order: Order
        "NOT_FOUND, NOT_EDITABLE, COURIER_BOOKED, INVALID_ADDRESS or NOTHING_CHANGED"
        error: String
    }

    extend type Query {
        "Null when there is nothing to check: the address is on the lists, staff dismissed it, or the order is past Packed"
        bdAddressCheck(orderId: ID!): BdAddressCheck
    }

    extend type Mutation {
        "Puts the confirmed address on the order (the address checks apply; the delivery charge stays). source: rules, ai or staff"
        applyBdAddressFix(orderId: ID!, input: BdAddressFixInput!, source: String): BdAddressFixResult!
        "The address is fine as it is: the check goes away for this order"
        dismissBdAddressCheck(orderId: ID!): BdAddressFixResult!
    }
`;
