import gql from 'graphql-tag';

/** Shop API (roadmap phase 26): the offer a product page shows. Prices are worked out from these in whole taka. */
export const quantityOfferShopApiExtensions = gql`
    type BdProductQuantityOption {
        quantity: Int!
        "total: poisha for that many pieces. percent: the percentage off."
        value: Float!
        "A short label in the request's language; empty: none"
        label: String!
        isDefault: Boolean!
    }

    type BdProductQuantityOffer {
        "total or percent"
        priceType: String!
        options: [BdProductQuantityOption!]!
    }

    extend type Product {
        "The quantity offer that is on for this product right now, or null"
        bdQuantityOffer: BdProductQuantityOffer
    }
`;

/** Admin API: quantity offers as the merchant admin shows them. Amounts are poisha. */
export const quantityOfferAdminApiExtensions = gql`
    type BdQuantityOfferOption {
        quantity: Int!
        "total: poisha for that many pieces. percent: the percentage off."
        value: Float!
        labelBn: String!
        labelEn: String!
        isDefault: Boolean!
    }

    type BdQuantityOfferTarget {
        id: ID!
        name: String!
    }

    type BdQuantityOffer {
        id: ID!
        name: String!
        "product, categories or all"
        scope: String!
        "total (one product only) or percent"
        priceType: String!
        productIds: [ID!]!
        collectionIds: [ID!]!
        targets: [BdQuantityOfferTarget!]!
        options: [BdQuantityOfferOption!]!
        enabled: Boolean!
        startsAt: DateTime
        endsAt: DateTime
        "The same moments as Dhaka date and time (2026-11-25T23:59); empty: none"
        startsAtDhaka: String!
        endsAtDhaka: String!
        "active, scheduled, expired or off"
        status: String!
    }

    input BdQuantityOfferOptionInput {
        quantity: Int!
        value: Float!
        labelBn: String
        labelEn: String
        isDefault: Boolean
    }

    input BdQuantityOfferInput {
        id: ID
        "Shoppers see it beside the discount at checkout"
        name: String!
        scope: String!
        priceType: String!
        productIds: [ID!]
        collectionIds: [ID!]
        options: [BdQuantityOfferOptionInput!]!
        enabled: Boolean
        "Dhaka date and time, 2026-11-25T23:59"
        startsAtDhaka: String
        endsAtDhaka: String
    }

    type BdSaveQuantityOfferResult {
        offer: BdQuantityOffer
        "code: required, invalid, duplicate, tooLong, tooMany, notFound, beforeStart, totalNeedsProduct, chooseProduct, chooseCategory"
        errors: [BdQuantityOfferFieldError!]!
    }

    type BdQuantityOfferFieldError {
        path: String!
        code: String!
    }

    extend type Query {
        bdQuantityOffers: [BdQuantityOffer!]!
        bdQuantityOffer(id: ID!): BdQuantityOffer
    }

    extend type Mutation {
        saveBdQuantityOffer(input: BdQuantityOfferInput!): BdSaveQuantityOfferResult!
        setBdQuantityOfferEnabled(id: ID!, enabled: Boolean!): BdQuantityOffer
        deleteBdQuantityOffer(id: ID!): Boolean!
    }
`;
