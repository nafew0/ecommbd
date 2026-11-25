import { RETURN_REASONS } from '@ecommbd/shared';
import gql from 'graphql-tag';

export const returnsAdminApiExtensions = gql`
    type BdReturnOrderRef {
        orderId: ID!
        orderNumber: String!
        "shipped, partiallyDelivered, delivered, returned…"
        status: String
        customerName: String!
        courier: String
        consignmentId: String
        shippingBranchId: ID
    }

    type BdReturnLine {
        orderLineId: ID!
        variantId: ID!
        name: String!
        sku: String!
        "How many units are coming back"
        quantity: Int!
        restocked: Int!
        damaged: Int!
        "The branch staff chose; null: where each sale came out of"
        branchId: ID
    }

    "Goods on their way back to the shop, or received"
    type BdOrderReturn {
        id: ID!
        returnNumber: String!
        "returned (the whole parcel), partial (the customer kept some) or afterDelivery"
        kind: String!
        "awaiting or received"
        status: String!
        "${RETURN_REASONS.join(', ')}"
        reason: String
        note: String!
        "What the courier charged to bring it back"
        returnCharge: Money
        "The refund recorded as due to the customer"
        refundDue: Money!
        createdAt: DateTime!
        receivedAt: DateTime
        receivedBy: String
        order: BdReturnOrderRef!
        lines: [BdReturnLine!]!
    }

    type BdReturnLookup {
        "awaiting (receive it), received (already done), notReturned (the order is not marked returned) or unknown"
        state: String!
        order: BdReturnOrderRef
        returns: [BdOrderReturn!]!
    }

    type BdLinkedOrder {
        orderId: ID!
        orderNumber: String!
        status: String
    }

    type BdOrderReturnInfo {
        returns: [BdOrderReturn!]!
        "The order this one replaces (an exchange)"
        replacementOf: BdLinkedOrder
        "Exchange orders made for this one"
        replacements: [BdLinkedOrder!]!
        deliveredAt: DateTime
        returnWindowDays: Int!
        returnWindowPassed: Boolean!
        "What the customer kept and owes for, after a partial delivery or an item return; null: the whole order"
        keptTotal: Money
    }

    type BdReceiveReturnResult {
        return: BdOrderReturn!
        "True when this return was received before: nothing changed"
        alreadyReceived: Boolean!
    }

    type BdExchangeResult {
        order: Order
        "A manual order refusal (INSUFFICIENT_STOCK, NO_DELIVERY…), or null"
        error: String
        "The refusal as a sentence, in the request's language"
        message: String
        details: [String!]!
    }

    input BdReceiveReturnLineInput {
        orderLineId: ID!
        restock: Int!
        damaged: Int!
        "Restock at this branch instead of where the sale came out of"
        branchId: ID
    }

    input BdReceiveReturnInput {
        returnId: ID!
        lines: [BdReceiveReturnLineInput!]!
        reason: String!
        returnCharge: Money
        note: String
    }

    input BdDeliveredLineInput {
        orderLineId: ID!
        "How many the customer kept"
        delivered: Int!
    }

    input BdPartialDeliveryInput {
        orderId: ID!
        lines: [BdDeliveredLineInput!]!
        "What the courier collected for what was kept"
        collected: Money!
        note: String
    }

    input BdReturnItemLineInput {
        orderLineId: ID!
        quantity: Int!
    }

    input BdReturnItemsInput {
        orderId: ID!
        lines: [BdReturnItemLineInput!]!
        "Owed back to the customer: recorded as a pending refund"
        refundAmount: Money!
        reason: String!
        note: String
        "Staff confirm the goods came back"
        confirm: Boolean!
        "Accept a return after the return window"
        confirmLate: Boolean
        "Why a late return is accepted (phase 27): required after the return window, at most 200 characters; written in the order's timeline"
        lateReason: String
    }

    input BdExchangeLineInput {
        variantId: ID!
        quantity: Int!
        "A price staff set (needs OverridePrice); omitted: the product's price"
        unitPrice: Money
    }

    input BdExchangeInput {
        orderId: ID!
        lines: [BdExchangeLineInput!]!
        note: String
    }

    extend type Query {
        "Parcels on their way back (status awaiting, the default) or the latest received ones"
        bdReturnedParcels(status: String, take: Int): [BdOrderReturn!]!
        "What a scanned or typed code (consignment ID, order number, return number) points at"
        bdReturnLookup(code: String!): BdReturnLookup!
        bdOrderReturnInfo(orderId: ID!): BdOrderReturnInfo!
    }

    extend type Mutation {
        "Receives a returned parcel: restocked and damaged per item. Receiving twice changes nothing"
        receiveBdReturn(input: BdReceiveReturnInput!): BdReceiveReturnResult!
        "The customer kept some items: what was delivered and the amount collected"
        recordBdPartialDelivery(input: BdPartialDeliveryInput!): Order!
        "Goods returned after delivery: all of them (the order becomes Returned) or some items"
        returnBdOrderItems(input: BdReturnItemsInput!): Order!
        "A replacement order for the same customer and address, linked to the original"
        createBdExchangeOrder(input: BdExchangeInput!): BdExchangeResult!
    }
`;
