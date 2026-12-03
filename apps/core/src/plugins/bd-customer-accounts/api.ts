import gql from 'graphql-tag';
import { ACCOUNT_ERROR_CODES } from './constants';

/** Shop API: the shopper's own account (roadmap phase 32). Sign-in itself is `authenticate`. */
export const accountShopApiExtensions = gql`
    enum BdAccountErrorCode {
        ${ACCOUNT_ERROR_CODES.join('\n')}
    }

    enum BdAccountCodePurpose {
        "Confirms deleting the account (sent to the account's number)"
        DELETE
        "Changing the number: a code to the current number"
        PHONE_OLD
        "Changing the number: a code to the new number"
        PHONE_NEW
        "An account without a number adds one"
        ADD_PHONE
    }

    type BdAccountCodeResult {
        success: Boolean!
        errorCode: BdAccountErrorCode
        "In the request's language"
        message: String
        "Seconds before another code may be asked for"
        retryAfterSeconds: Int
        "The store's WhatsApp number, when codes can't be sent: the shopper's fallback"
        whatsapp: String
    }

    type BdAccountResult {
        success: Boolean!
        errorCode: BdAccountErrorCode
        message: String
    }

    type BdAccount {
        name: String!
        "E.164; null for an account migrated without a number"
        phone: String
        "A real email (never a placeholder)"
        email: String
        hasPassword: Boolean!
        "Orders from before an unused number was signed in to are hidden until one of their numbers is typed"
        historyHidden: Boolean!
        hiddenOrderCount: Int!
        "An account migrated without a mobile number: ask the shopper to add one"
        needsPhone: Boolean!
        "Signed in with a code in the last 15 minutes: a new password needs no current one"
        freshCodeLogin: Boolean!
    }

    type BdAccountOrder {
        "The order's code, or old-<id> for an order imported from the old store"
        ref: String!
        orderNumber: String!
        placedAt: DateTime
        "A BD order status (packages/shared order-status)"
        status: String!
        total: Money!
        itemCount: Int!
        firstItem: String!
        imported: Boolean!
    }

    type BdAccountOrderList {
        items: [BdAccountOrder!]!
        totalItems: Int!
        "Earlier orders hidden by the recycled-number rule"
        hiddenCount: Int!
    }

    type BdAccountOrderLine {
        name: String!
        quantity: Int!
        unitPrice: Money!
        total: Money!
    }

    type BdAccountStatusStep {
        status: String!
        at: DateTime!
    }

    type BdAccountDeliveryAddress {
        name: String!
        phone: String!
        district: String!
        thana: String!
        area: String!
        street: String!
        landmark: String!
    }

    type BdAccountOrderDetail {
        ref: String!
        orderNumber: String!
        placedAt: DateTime
        status: String!
        imported: Boolean!
        timeline: [BdAccountStatusStep!]!
        lines: [BdAccountOrderLine!]!
        subTotal: Money!
        delivery: Money!
        discount: Money!
        total: Money!
        codDue: Money!
        payment: String!
        address: BdAccountDeliveryAddress!
        note: String!
        trackingUrl: String
    }

    extend type Query {
        "The signed-in shopper's account, or null for a guest"
        bdAccount: BdAccount
        bdAccountOrders(skip: Int, take: Int): BdAccountOrderList
        "ref from bdAccountOrders"
        bdAccountOrder(ref: String!): BdAccountOrderDetail
    }

    extend type Mutation {
        "Sends a sign-in code by SMS. Answers the same whether or not the number has an account."
        requestBdLoginCode(phone: String!): BdAccountCodeResult!
        "Signed in: sends a confirmation code (to the account's number, or to the new one for PHONE_NEW and ADD_PHONE)."
        requestBdAccountCode(purpose: BdAccountCodePurpose!, phone: String): BdAccountCodeResult!
        "Brings back hidden earlier orders: the number of one of them, as on its SMS."
        verifyBdAccountHistory(orderNumber: String!): BdAccountResult!
        updateBdAccountProfile(name: String!, email: String): BdAccountResult!
        "Changing a password needs the current one, or a sign-in by code in the last 15 minutes. Other sessions end."
        setBdAccountPassword(password: String!, currentPassword: String): BdAccountResult!
        addBdAccountPhone(phone: String!, code: String!): BdAccountResult!
        changeBdAccountPhone(phone: String!, oldCode: String!, newCode: String!): BdAccountResult!
        "Ends every session of this account, this one too."
        logoutBdEverywhere: BdAccountResult!
        "Everything the store keeps about the shopper (recorded for the merchant)."
        bdAccountData: JSON
        "Anonymizes the account. code: from requestBdAccountCode(DELETE); an account without a number gives its password."
        deleteBdAccount(code: String, password: String): BdAccountResult!
    }
`;

/** Admin API: accounts on the customer page and the privacy requests list. */
export const accountAdminApiExtensions = gql`
    type BdCustomerAccountInfo {
        hasAccount: Boolean!
        lastLoginAt: DateTime
        hasPassword: Boolean!
        "Set when the recycled-number rule hides this customer's earlier orders from their account"
        historyHiddenBefore: DateTime
    }

    type BdPrivacyRequest {
        id: ID!
        createdAt: DateTime!
        customerId: ID!
        "export or delete"
        kind: String!
        "shopper or staff"
        requestedBy: String!
        staffName: String
        summary: JSON!
    }

    type BdPrivacyRequestList {
        items: [BdPrivacyRequest!]!
        totalItems: Int!
    }

    extend type Query {
        bdCustomerAccount(customerId: ID!): BdCustomerAccountInfo
        bdPrivacyRequests(skip: Int, take: Int): BdPrivacyRequestList!
    }

    extend type Mutation {
        "Shows the customer's hidden earlier orders in their account again (they proved it is them)."
        showBdCustomerHistory(customerId: ID!): Boolean!
        "Everything the store keeps about the customer, as JSON, for their data request."
        exportBdCustomerData(customerId: ID!): JSON
        "Anonymizes the customer at their request. Orders keep their amounts; personal details go."
        deleteBdCustomerData(customerId: ID!): JSON
    }
`;
