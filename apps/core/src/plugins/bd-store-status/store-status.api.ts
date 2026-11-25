import gql from 'graphql-tag';

/** Admin API (roadmap phase 27): the store status as JSON (StoreStatus in @ecommbd/shared). */
export const storeStatusAdminApiExtensions = gql`
    type BdStoreStatusPayload {
        "StoreStatus from @ecommbd/shared: { maintenance: { enabled, message, backBy }, hideFromSearch }"
        settings: JSON!
        "The link that lets a browser see the store while it is closed. Null without UpdateStoreSettings or EditStorefront, or before one is made"
        previewUrl: String
    }

    type BdUpdateStoreStatusResult {
        "The saved settings, or null when there are errors"
        settings: JSON
        errors: [BdSettingsFieldError!]!
    }

    extend type Query {
        bdStoreStatus: BdStoreStatusPayload!
    }

    extend type Mutation {
        "Needs UpdateStoreSettings. Removes every stored page (a hard purge)."
        updateBdStoreStatus(input: JSON!): BdUpdateStoreStatusResult!
        "Needs UpdateStoreSettings. A new preview link: the old one stops working. Returns the link."
        renewBdStorePreviewLink: String!
    }
`;

/** Shop API: what the storefront needs to open, close or hide the store. */
export const storeStatusShopApiExtensions = gql`
    type BdStorefrontStatus {
        "Maintenance mode: shoppers see the 'back soon' page"
        maintenance: Boolean!
        "The merchant's message for that page in both languages; empty: the standard sentence"
        maintenanceMessage: BdBilingualText!
        "When the store expects to be back (UTC), or null"
        backBy: DateTime
        "noindex, nofollow on every page and Disallow: / in robots.txt"
        hideFromSearch: Boolean!
    }

    extend type Query {
        bdStorefrontStatus: BdStorefrontStatus!
        "Whether a staff preview token is the store's current one (the storefront asks while the store is closed)"
        bdStorePreviewValid(token: String!): Boolean!
    }
`;
