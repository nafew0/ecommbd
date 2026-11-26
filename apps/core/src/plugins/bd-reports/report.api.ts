import gql from 'graphql-tag';

/**
 * Admin API for the reports (roadmap phase 30). Every query needs ReadReports; the finance report
 * also needs ReadFinance, and the CSV export ExportData. Days are Dhaka days (`YYYY-MM-DD`), money
 * is poisha, rates are fractions (0.25 = 25%) and null when there is nothing to divide by.
 */
export const reportAdminApiExtensions = gql`
    enum BdReportGrouping {
        DAY
        "Weeks start on Saturday"
        WEEK
        MONTH
    }

    enum BdReportProductsBy {
        PRODUCT
        VARIANT
        COLLECTION
    }

    enum BdReportCampaignsBy {
        "Source / medium / campaign"
        CAMPAIGN
        SALES_PAGE
        LANDING_PAGE
    }

    enum BdReportKind {
        SALES
        PRODUCTS
        ORDERS
        DELIVERY
        CAMPAIGNS
        CUSTOMERS
        USAGE
        SPEED
        FINANCE
    }

    input BdReportInput {
        "Dhaka days, YYYY-MM-DD, both inclusive, at most 366 days"
        dateFrom: String!
        dateTo: String!
        "Count orders imported from WooCommerce too (default false): in sales, orders by status, overall delivery success and returning customers"
        includeLegacy: Boolean
        "Default: by day up to 31 days, by week up to 120, by month beyond"
        groupBy: BdReportGrouping
    }

    type BdReportPaymentSplit {
        orders: Int!
        value: Money!
    }

    "A day, week or month (cut to the range)"
    type BdReportSalesPoint {
        from: String!
        to: String!
        orders: Int!
        items: Int!
        value: Money!
    }

    type BdReportSales {
        dateFrom: String!
        dateTo: String!
        groupBy: BdReportGrouping!
        "Orders placed in the range, not cancelled"
        orders: Int!
        items: Int!
        "Subtotal + delivery"
        value: Money!
        "Whole taka; null without orders"
        averageOrder: Money
        "By payment method (bd-cod is COD, any other is prepaid), else the shopper's choice"
        cod: BdReportPaymentSplit!
        prepaid: BdReportPaymentSplit!
        series: [BdReportSalesPoint!]!
    }

    type BdReportProductRow {
        "The product, variation or collection"
        id: ID!
        "Null for a collection"
        productId: ID
        name: String!
        "By variation: its name when it differs from the product's"
        variantName: String
        sku: String
        quantity: Int!
        orders: Int!
        "With tax, after order discounts"
        value: Money!
    }

    type BdReportProducts {
        by: BdReportProductsBy!
        "Everything in the range (rows hold the top 200)"
        quantity: Int!
        value: Money!
        rows: [BdReportProductRow!]!
    }

    type BdReportCount {
        "A status (new, confirmed… other), a cancel reason or a return reason (notReceived until the parcel is received)"
        key: String!
        count: Int!
    }

    type BdReportOrders {
        "Orders placed in the range, any status now"
        placed: Int!
        statuses: [BdReportCount!]!
        cancelled: Int!
        "Live orders only: imported ones have no reason"
        cancelReasons: [BdReportCount!]!
        fake: Int!
        "Cancelled as fake ÷ placed (live orders)"
        fakeRate: Float
    }

    type BdReportDeliveryRow {
        "A district ID or a courier (steadfast, pathao, redx, or the name of one booked by hand); null: none"
        key: String
        name: String!
        finished: Int!
        "Delivered, partly delivered included"
        delivered: Int!
        partial: Int!
        returned: Int!
        successRate: Float
    }

    type BdReportDeliveryPoint {
        from: String!
        to: String!
        finished: Int!
        delivered: Int!
        returned: Int!
    }

    type BdReportDelivery {
        "Orders that finished in the range: their first delivery, or their return if never delivered"
        finished: Int!
        delivered: Int!
        partial: Int!
        returned: Int!
        "Delivered ÷ finished"
        successRate: Float
        returnRate: Float
        series: [BdReportDeliveryPoint!]!
        "Live orders only"
        districts: [BdReportDeliveryRow!]!
        couriers: [BdReportDeliveryRow!]!
        "Returns recorded in the range (whole parcels, partial deliveries, after delivery), by reason"
        returnReasons: [BdReportCount!]!
    }

    type BdReportCampaignRow {
        "What the row is, in the request's language (Direct or unknown, Not recorded…)"
        label: String!
        "utm_source, else the site that linked here, else the network of an ad click ID"
        source: String
        medium: String
        campaign: String
        salesPageId: ID
        salesPageTitle: String
        "Path of the page the visit landed on"
        landingPage: String
        orders: Int!
        cancelled: Int!
        finished: Int!
        "Delivered, partly delivered included"
        delivered: Int!
        "Delivered ÷ finished"
        deliveryRate: Float
        "Orders not cancelled"
        value: Money!
        "Delivered orders' value; partly delivered or returned after delivery: what the customer kept"
        deliveredRevenue: Money!
    }

    type BdReportCampaigns {
        by: BdReportCampaignsBy!
        "Everything in the range (rows hold the top 200 by delivered revenue)"
        orders: Int!
        delivered: Int!
        deliveredRevenue: Money!
        rows: [BdReportCampaignRow!]!
    }

    type BdReportCustomers {
        "Customers with an order placed in the range (not cancelled)"
        customers: Int!
        "Of them, those who had ordered before the range"
        returning: Int!
        new: Int!
        repeatRate: Float
        "Incomplete checkouts started in the range"
        incompleteStarted: Int!
        "The shopper came back and ordered"
        incompleteRecovered: Int!
        "Staff turned it into an order"
        incompleteConverted: Int!
        incompleteOpen: Int!
        "(Recovered + converted) ÷ started"
        recoveryRate: Float
    }

    type BdReportUsagePoint {
        from: String!
        to: String!
        messages: Int!
        segments: Int!
    }

    type BdReportUsageType {
        "placed, confirmed, shipped, delivered, cancelled, otp, incomplete, review…"
        event: String!
        messages: Int!
        segments: Int!
    }

    type BdReportUsage {
        "SMS sent in the range (by when they were sent)"
        messages: Int!
        segments: Int!
        series: [BdReportUsagePoint!]!
        types: [BdReportUsageType!]!
    }

    type BdReportVital {
        "home, product, category, sales, page, search, checkout, cart or other"
        route: String!
        "LCP, INP or CLS"
        name: String!
        samples: Int!
        "Milliseconds (LCP, INP) or the layout-shift score (CLS)"
        p75: Float!
        "good, needsWork or poor (Google's limits)"
        rating: String!
    }

    type BdReportVitalDay {
        day: String!
        name: String!
        samples: Int!
        p75: Float!
        rating: String!
    }

    type BdReportSpeed {
        "Per kind of page; a range's p75 is its days' p75 weighted by samples"
        pages: [BdReportVital!]!
        "Per day, all pages"
        days: [BdReportVitalDay!]!
    }

    type BdReportFinanceRow {
        "Null for the totals"
        courier: String
        name: String!
        "Orders sent with a courier that finished in the range"
        orders: Int!
        reconciled: Int!
        "No payout matched yet"
        notReconciled: Int!
        codCollected: Money!
        deliveryCharges: Money!
        codCharges: Money!
        returnCharges: Money!
        "COD collected minus the courier's charges"
        netCod: Money!
    }

    type BdReportFinance {
        totals: BdReportFinanceRow!
        couriers: [BdReportFinanceRow!]!
    }

    type BdReportStatus {
        "Orders whose figures are not up to date yet (they update every 5 minutes)"
        pending: Int!
        lastRefreshAt: DateTime
        "The store has imported WooCommerce orders (show the switch)"
        hasLegacyOrders: Boolean!
    }

    extend type Query {
        "Needs ReadReports"
        bdReportSales(input: BdReportInput!): BdReportSales!
        "Needs ReadReports. Default by: PRODUCT"
        bdReportProducts(input: BdReportInput!, by: BdReportProductsBy): BdReportProducts!
        "Needs ReadReports"
        bdReportOrders(input: BdReportInput!): BdReportOrders!
        "Needs ReadReports"
        bdReportDelivery(input: BdReportInput!): BdReportDelivery!
        "Needs ReadReports. Default by: CAMPAIGN"
        bdReportCampaigns(input: BdReportInput!, by: BdReportCampaignsBy): BdReportCampaigns!
        "Needs ReadReports"
        bdReportCustomers(input: BdReportInput!): BdReportCustomers!
        "Needs ReadReports"
        bdReportUsage(input: BdReportInput!): BdReportUsage!
        "Needs ReadReports"
        bdReportSpeed(input: BdReportInput!): BdReportSpeed!
        "Needs ReadReports and ReadFinance"
        bdReportFinance(input: BdReportInput!): BdReportFinance!
        "Needs ReadReports"
        bdReportStatus: BdReportStatus!
        "Needs ReadReports and ExportData (and ReadFinance for FINANCE). UTF-8 CSV with a BOM, headers in the request's language; recorded in the activity log"
        bdReportCsv(
            report: BdReportKind!
            input: BdReportInput!
            productsBy: BdReportProductsBy
            campaignsBy: BdReportCampaignsBy
        ): String!
    }

    extend type Mutation {
        "Needs ReadReports. Brings the figures up to date now (for up to 20 seconds; the rest follows within 5 minutes)"
        refreshBdReports: BdReportStatus!
    }
`;
