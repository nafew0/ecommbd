import gql from 'graphql-tag';
import { ORDER_ACTION_ERROR_CODES } from './errors';

/** Admin API for the BD order workflow (roadmap phase 04). Status values are those of @ecommbd/shared. */
export const ordersAdminApiExtensions = gql`
    extend enum HistoryEntryType {
        BD_CALL_ATTEMPT
    }

    type BdOrderClaim {
        name: String
        until: DateTime!
        "Claimed by the person asking"
        mine: Boolean!
    }

    type BdOrderPick {
        name: String
        at: DateTime
        "Picked by the person asking"
        mine: Boolean!
    }

    "A call staff member's work: the new orders they picked, and those nobody has picked yet"
    type BdMyTasks {
        "Picked by me, oldest first (at most 100)"
        picked: OrderList!
        "New orders to call that nobody has picked, oldest first; skip and take apply here"
        unpicked: OrderList!
        "How many I may hold at a time (the order setting callQueue.pickLimit)"
        pickLimit: Int!
        "I may put a picked order back (callQueue.allowUnpick, or I am a manager)"
        canUnpick: Boolean!
    }

    type BdStaffReportRow {
        administratorId: ID!
        name: String!
        "Orders confirmed in the period"
        confirmed: Int!
        "Orders cancelled in the period"
        cancelled: Int!
        "Calls recorded in the period (no answer, call later)"
        callAttempts: Int!
        "New orders they picked and still hold, now"
        pending: Int!
        "No longer on the staff"
        removed: Boolean!
        "Median minutes from a shopper's (web) order being placed to its first Confirmed, over those they confirmed in the period; null for none"
        medianConfirmMinutes: Int
    }

    type BdOrderInfo {
        "new, confirmed, packed, shipped, partiallyDelivered, delivered, returned or cancelled; null for carts and drafts"
        status: String
        "cod, advance or prepaid"
        paymentType: String!
        "Money received (settled payments)"
        paidAmount: Money!
        "What is still to be collected on delivery"
        codDue: Money!
        cancelReason: String
        cancelNote: String
        "Unanswered calls"
        callAttempts: Int!
        lastCallAt: DateTime
        "The order's place in the confirmation queue; null outside it, in the future when snoozed"
        queueAt: DateTime
        "Someone is calling the customer (claims last 5 minutes)"
        claim: BdOrderClaim
        "The staff member who picked this new order to call (call queues)"
        pick: BdOrderPick
        "Order number of an earlier order from this customer with the same items, within 30 minutes"
        possibleDuplicateOf: String
        "The store's auto-cancel rule says this order looks unreachable"
        suggestCancel: Boolean!
        imported: Boolean!
    }

    extend type Order {
        bd: BdOrderInfo!
    }

    type BdOrderStatusCount {
        status: String!
        count: Int!
    }

    type BdOrderStats {
        "00:00 Dhaka time of the day shown"
        dayStart: DateTime!
        todayOrders: Int!
        "Value of orders placed during this Dhaka day, including delivery charges, excluding cancelled orders. Includes undelivered and returned orders; not money received. Null without ReadSalesFigures."
        todayOrderValue: Money
        "Compatibility alias for todayOrderValue, with the same permission check"
        todaySales: Money @deprecated(reason: "Use todayOrderValue. This is placed order value, not money received.")
        waitingConfirmation: Int!
        confirmedNotPacked: Int!
    }

    type BdDashboardDay {
        "A Dhaka calendar day, YYYY-MM-DD"
        date: String!
        orders: Int!
        "Null without the ReadSalesFigures permission"
        sales: Money
    }

    "Orders placed in the range, cancelled ones left out of the totals. Order value, not money received."
    type BdDashboard {
        dateFrom: String!
        dateTo: String!
        orders: Int!
        items: Int!
        "Null without the ReadSalesFigures permission"
        sales: Money
        "Null without the ReadSalesFigures permission, or with no orders"
        averageOrder: Money
        days: [BdDashboardDay!]!
        "Orders per status in the range (cancelled included)"
        statuses: [BdOrderStatusCount!]!
    }

    type BdOrderNeighbours {
        "The order placed just after this one (above it in the list)"
        newerId: ID
        "The order placed just before this one (below it in the list)"
        olderId: ID
    }

    enum BdOrderActionErrorCode {
        ${ORDER_ACTION_ERROR_CODES.join('\n')}
    }

    "An order action was refused. message is in the request's language (?languageCode=bn)."
    type BdOrderActionError implements ErrorResult {
        errorCode: ErrorCode!
        message: String!
        reason: BdOrderActionErrorCode!
        "The order's status now"
        currentStatus: String
        "Who made the last status change, and when"
        changedBy: String
        changedAt: DateTime
        "Products short of stock, or Vendure's reason"
        details: [String!]!
    }

    union BdOrderActionResult = Order | BdOrderActionError

    input BdOrderActionInput {
        orderId: ID!
        "The status the staff member saw; if the order has moved on, nothing is done"
        expectedStatus: String
    }

    input BdConfirmOrderInput {
        orderId: ID!
        expectedStatus: String
        "Confirm although some items are short of stock"
        ignoreStockWarning: Boolean
    }

    input BdCancelOrderInput {
        orderId: ID!
        expectedStatus: String
        "fake, customerCancelled, unreachable, duplicate, outOfStock, priceIssue or other"
        reason: String!
        "Required with other"
        note: String
    }

    input BdReturnOrderInput {
        orderId: ID!
        expectedStatus: String
        note: String
    }

    input BdCallAttemptInput {
        orderId: ID!
        "noAnswer or callLater"
        outcome: String!
        "With callLater"
        callBackAt: DateTime
        note: String
    }

    type BdUpdateOrderSettingsResult {
        "The saved settings, or null when there are errors"
        settings: JSON
        errors: [BdSettingsFieldError!]!
    }

    extend type Query {
        "Placed orders, newest first. Dates are Dhaka days (YYYY-MM-DD). search: phone digits, an order number or a name."
        bdOrders(
            status: String
            search: String
            dateFrom: String
            dateTo: String
            districtId: String
            paymentType: String
            "utm_campaign, exactly"
            campaign: String
            "The sales page the orders came from"
            salesPageId: ID
            "An order tag, exactly"
            tag: String
            "A tag of the order's customer (fraud, new, regular, vip or a custom one)"
            customerTag: String
            "Only orders whose address isn't on the district/thana lists and wasn't checked yet (phase 28)"
            addressCheck: Boolean
            "newest (default), oldest, totalHigh or totalLow"
            sort: String
            skip: Int
            take: Int
        ): OrderList!
        "Orders per status, with the same filters"
        bdOrderCounts(
            search: String
            dateFrom: String
            dateTo: String
            districtId: String
            paymentType: String
            campaign: String
            salesPageId: ID
            tag: String
            customerTag: String
            addressCheck: Boolean
        ): [BdOrderStatusCount!]!
        "New orders to call, oldest first; snoozed: only those set to call later. Orders other staff picked are left out, except for managers (ReadStaffReport)"
        bdConfirmationQueue(snoozed: Boolean, skip: Int, take: Int): OrderList!
        "Home widgets for a Dhaka day (YYYY-MM-DD, default today)"
        bdOrderStats(date: String): BdOrderStats!
        "OrderSettings from @ecommbd/shared"
        bdOrderSettings: JSON!
        "The dashboard for a range of Dhaka days (YYYY-MM-DD, both inclusive, at most 366 days)"
        bdDashboard(dateFrom: String!, dateTo: String!): BdDashboard!
        "The orders placed just after and just before this one, for the order page's arrows"
        bdOrderNeighbours(orderId: ID!): BdOrderNeighbours!
        "Needs ConfirmOrder. My picked orders and the new orders nobody picked"
        bdMyTasks(skip: Int, take: Int): BdMyTasks!
        "Needs ReadStaffReport (owner, manager). Dhaka days, YYYY-MM-DD, both inclusive, at most 366"
        bdStaffReport(dateFrom: String!, dateTo: String!): [BdStaffReportRow!]!
    }

    extend type Mutation {
        confirmBdOrder(input: BdConfirmOrderInput!): BdOrderActionResult!
        "Confirms orders staff have already checked, each on its own"
        confirmBdOrders(orderIds: [ID!]!): [BdOrderActionResult!]!
        cancelBdOrder(input: BdCancelOrderInput!): BdOrderActionResult!
        packBdOrder(input: BdOrderActionInput!): BdOrderActionResult!
        markBdOrderShipped(input: BdOrderActionInput!): BdOrderActionResult!
        markBdOrderDelivered(input: BdOrderActionInput!): BdOrderActionResult!
        "Records delivery status only; does not record per-line returned quantities, restock items or issue refunds."
        markBdOrderReturned(input: BdReturnOrderInput!): BdOrderActionResult!
        recordBdCallAttempt(input: BdCallAttemptInput!): BdOrderActionResult!
        "Opening a New order claims it for 5 minutes"
        claimBdOrder(orderId: ID!): BdOrderActionResult!
        releaseBdOrderClaim(orderId: ID!): Boolean!
        "Needs ConfirmOrder. Takes new orders to call, each on its own: PICKED_BY_OTHER, PICK_LIMIT or NOT_IN_QUEUE"
        pickBdOrders(orderIds: [ID!]!): [BdOrderActionResult!]!
        "Needs ConfirmOrder. Puts a picked order back: UNPICK_OFF, NOT_PICKED or PICKED_BY_OTHER (managers may release anyone's)"
        unpickBdOrder(orderId: ID!): BdOrderActionResult!
        "Needs the UpdateStoreSettings permission."
        updateBdOrderSettings(input: JSON!): BdUpdateOrderSettingsResult!
    }
`;
