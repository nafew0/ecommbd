import gql from 'graphql-tag';

/**
 * Shop API (roadmap phase 26): a product's approved reviews, and the review form behind the SMS
 * link. No type here has the reviewer's phone.
 */
export const reviewShopApiExtensions = gql`
    type BdReview {
        id: ID!
        rating: Int!
        "Plain text: show it as text, never as HTML"
        text: String!
        name: String!
        "Written from the link of a delivered order that has this product"
        verified: Boolean!
        "False for a review staff typed in: left out of structured data"
        real: Boolean!
        reviewedAt: DateTime!
        photos: [Asset!]!
    }

    type BdReviewList {
        items: [BdReview!]!
        totalItems: Int!
    }

    type BdReviewSummary {
        count: Int!
        "One decimal; 0 without reviews"
        average: Float!
        "Without the reviews staff typed in: what structured data may use"
        realCount: Int!
        realAverage: Float!
    }

    extend type Product {
        bdReviewSummary: BdReviewSummary!
        "Approved reviews, newest first (take: at most 50)"
        bdReviews(skip: Int, take: Int): BdReviewList!
    }

    type BdReviewRequest {
        "ok, used or expired"
        status: String!
        "The name on the order, as a suggestion for the display name"
        name: String!
        "The order's products (empty unless status is ok)"
        products: [Product!]!
    }

    input BdReviewInput {
        productId: ID!
        "1 to 5"
        rating: Int!
        text: String
        "At most 3, 5 MB each: JPG, PNG or WebP"
        photos: [Upload!]
    }

    type BdSubmitReviewsResult {
        "Null when saved. invalid, used, expired, rating (no product was rated) or photo"
        error: String
        saved: Int!
        "How many showed at once (the rest wait for the shop to read them)"
        published: Int!
    }

    extend type Query {
        "What the review form shows for the link in the SMS; null for an unknown link"
        bdReviewRequest(token: String!): BdReviewRequest
    }

    extend type Mutation {
        submitBdReviews(token: String!, name: String, reviews: [BdReviewInput!]!): BdSubmitReviewsResult!
    }
`;

/** Admin API: the moderation queue and the settings. Needs ManageContent. */
export const reviewAdminApiExtensions = gql`
    type BdReview {
        id: ID!
        productId: ID!
        productName: String!
        orderId: ID
        orderNumber: String
        rating: Int!
        text: String!
        name: String!
        "Masked for staff without ReadCustomerContact"
        phone: String
        verified: Boolean!
        "pending, approved, rejected or spam"
        status: String!
        "Why it was held: link, phone, profanity"
        holdReasons: [String!]!
        "sms, staff or import"
        source: String!
        reviewedAt: DateTime!
        photos: [Asset!]!
    }

    type BdReviewList {
        items: [BdReview!]!
        totalItems: Int!
    }

    type BdReviewCounts {
        pending: Int!
        approved: Int!
        rejected: Int!
        spam: Int!
    }

    type BdReviewSettings {
        autoPublishVerified: Boolean!
        blockedWords: [String!]!
        "The built-in lists, for the settings screen to show"
        builtInWords: [String!]!
    }

    input BdReviewSettingsInput {
        autoPublishVerified: Boolean!
        blockedWords: [String!]!
    }

    type BdReviewSettingsResult {
        settings: BdReviewSettings
        errors: [BdSettingsFieldError!]!
    }

    input BdStaffReviewInput {
        productId: ID!
        rating: Int!
        text: String
        name: String!
        "Dhaka date and time, 2026-11-25T23:59; empty: now"
        reviewedAtDhaka: String
    }

    type BdStaffReviewResult {
        review: BdReview
        errors: [BdSettingsFieldError!]!
    }

    extend type Query {
        bdReviews(status: String, productId: ID, skip: Int, take: Int): BdReviewList!
        bdReviewCounts: BdReviewCounts!
        bdReviewSettings: BdReviewSettings!
    }

    extend type Mutation {
        "status: approved, rejected, spam or pending. Returns how many changed."
        setBdReviewStatus(ids: [ID!]!, status: String!): Int!
        createBdReview(input: BdStaffReviewInput!): BdStaffReviewResult!
        updateBdReviewSettings(input: BdReviewSettingsInput!): BdReviewSettingsResult!
    }
`;
