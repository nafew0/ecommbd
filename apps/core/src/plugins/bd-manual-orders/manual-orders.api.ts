import { MANUAL_ORDER_ERROR_CODES } from '@ecommbd/shared';
import gql from 'graphql-tag';

/** Admin API for manual orders and order edits (roadmap phase 05). Amounts are poisha. */
export const manualOrdersAdminApiExtensions = gql`
    extend enum HistoryEntryType {
        BD_ORDER_EDIT
    }

    enum BdManualOrderErrorCode {
        ${MANUAL_ORDER_ERROR_CODES.join('\n')}
    }

    "A manual order or edit was refused. message is in the request's language."
    type BdManualOrderError implements ErrorResult {
        errorCode: ErrorCode!
        message: String!
        reason: BdManualOrderErrorCode!
        "Products short of stock, the address problem, or the payment's own message"
        details: [String!]!
    }

    union BdManualOrderResult = Order | BdManualOrderError

    input BdManualCustomerInput {
        name: String!
        phone: String!
        alternatePhone: String
    }

    input BdManualAddressInput {
        districtId: String!
        thanaId: String!
        area: String
        streetLine1: String!
        landmark: String
    }

    input BdManualLineInput {
        variantId: ID!
        quantity: Int!
        "A price staff set (OverridePrice)"
        unitPrice: Money
    }

    input BdManualPaymentInput {
        "cod, paid or advance"
        type: String!
        "bkash, nagad, rocket, cash or bank (paid and advance)"
        method: String
        transactionId: String
        "The advance received (advance)"
        amount: Money
    }

    input BdManualOrderInput {
        customer: BdManualCustomerInput!
        address: BdManualAddressInput!
        saveAddress: Boolean
        lines: [BdManualLineInput!]!
        discount: Money
        "A coupon code, checked like the shop's (by this customer's phone)"
        couponCode: String
        "The saved draft this order is made from: deleted once the order is placed"
        draftId: ID
        deliveryCharge: Money
        shippingMethodId: ID
        payment: BdManualPaymentInput!
        "messenger, facebookComment, phone, whatsapp, walkIn or other"
        source: String!
        note: String
        sendSms: Boolean
        confirm: Boolean
    }

    type BdDeliveryOption {
        id: ID!
        name: String!
        price: Money!
    }

    type BdQuotePromotion {
        name: String!
        "Negative"
        amount: Money!
    }

    type BdManualOrderQuote {
        subTotal: Money!
        "The items at their own prices, before coupons, offers and the staff discount"
        itemsTotal: Money!
        "The coupon and automatic promotions on the order"
        promotions: [BdQuotePromotion!]!
        couponCode: String
        delivery: Money!
        discount: Money!
        codFee: Money!
        total: Money!
        paidNow: Money!
        codDue: Money!
        deliveryOptions: [BdDeliveryOption!]!
        shippingMethodId: ID
    }

    union BdManualOrderQuoteResult = BdManualOrderQuote | BdManualOrderError

    input BdEditLineInput {
        "An existing line (quantity 0 removes it)"
        orderLineId: ID
        "A new product"
        variantId: ID
        quantity: Int!
        unitPrice: Money
    }

    input BdEditOrderInput {
        orderId: ID!
        expectedStatus: String
        "Every line the order should have; lines left out are removed"
        lines: [BdEditLineInput!]!
        address: BdManualAddressInput
        "Leave out to keep; null for the delivery rules"
        deliveryCharge: Money
        "Leave out to keep; 0 for no discount"
        discount: Money
        note: String
    }

    type BdOrderEditQuote {
        previousTotal: Money!
        total: Money!
        "Coupon codes the edit takes off, because they no longer qualify on the changed order"
        couponsRemoved: [String!]!
    }

    union BdOrderEditQuoteResult = BdOrderEditQuote | BdManualOrderError

    type BdPrefillLine {
        variantId: ID!
        name: String!
        quantity: Int!
        unitPrice: Money
    }

    "What the phone-order form starts with: a saved draft, or an order being duplicated"
    type BdOrderPrefill {
        name: String
        phone: String
        alternatePhone: String
        districtId: String
        thanaId: String
        area: String
        streetLine1: String
        landmark: String
        lines: [BdPrefillLine!]!
    }

    "A phone order saved before it was finished. Deleted 7 days after it was last saved."
    type BdManualDraft {
        id: ID!
        updatedAt: DateTime!
        expiresAt: DateTime!
        itemCount: Int!
        "The items at today's prices"
        subTotal: Money!
        prefill: BdOrderPrefill!
        "The rest of the form: discount, couponCode, deliveryCharge, payment, source, note, sendSms, confirm, saveAddress"
        rest: JSON!
    }

    type BdManualDraftList {
        items: [BdManualDraft!]!
        totalItems: Int!
    }

    union BdManualDraftResult = BdManualDraft | BdManualOrderError

    extend type Query {
        "What a manual order will cost (nothing is saved)"
        bdManualOrderQuote(input: BdManualOrderInput!): BdManualOrderQuoteResult!
        "What an edit would cost, and whether the order's coupon survives it (nothing is saved)"
        bdOrderEditQuote(input: BdEditOrderInput!): BdOrderEditQuoteResult!
        bdManualDrafts(skip: Int, take: Int): BdManualDraftList!
        bdManualDraft(id: ID!): BdManualDraft
        "A placed order's customer, address and items, to start a new phone order from"
        bdOrderDuplicate(orderId: ID!): BdOrderPrefill
    }

    extend type Mutation {
        createBdManualOrder(input: BdManualOrderInput!): BdManualOrderResult!
        editBdOrder(input: BdEditOrderInput!): BdManualOrderResult!
        "Saves the form as a draft (nothing is checked yet). draftId: the draft it replaces."
        saveBdManualDraft(input: BdManualOrderInput!, draftId: ID): BdManualDraftResult!
        deleteBdManualDraft(id: ID!): Boolean!
    }
`;
