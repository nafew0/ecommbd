import gql from 'graphql-tag';

export const marketingShopApiExtensions = gql`
    type BdGa4Config {
        measurementId: String!
        "Load Google's gtag in the browser (it never sends the purchase: the server does)"
        browserTag: Boolean!
    }

    type BdTiktokConfig {
        pixelCode: String!
        "Load TikTok's own script in the browser too"
        browserPixel: Boolean!
    }

    type BdGtmConfig {
        containerId: String!
    }

    "What the storefront needs for each integration that is on (null: off). No secrets."
    type BdMarketingConfig {
        ga4: BdGa4Config
        tiktok: BdTiktokConfig
        gtm: BdGtmConfig
    }

    extend input BdMetaBrowserInput {
        "TikTok's _ttp cookie"
        ttp: String
        "TikTok's click ID (the ttclid cookie or URL parameter)"
        ttclid: String
        "Google Analytics' client ID, or the whole _ga cookie"
        gaClientId: String
        "Google Analytics' session ID, or the whole _ga_<measurement ID> cookie"
        gaSessionId: String
    }

    extend type Query {
        bdMarketingConfig: BdMarketingConfig!
    }
`;

export const marketingAdminApiExtensions = gql`
    "A platform whose events are held until a new token is saved (or a test event works)"
    type BdMarketingHold {
        "tiktok or ga4"
        platform: String!
        "The Pixel code or measurement ID that was refused"
        target: String!
        "token: the platform refused the token; pixel: it refused the Pixel (wrong code or no permission)"
        kind: String!
        "The platform's own message"
        message: String!
        at: DateTime!
    }

    type BdMarketingSetup {
        "MarketingSettings from @ecommbd/shared: tiktok, ga4, gtm and feeds"
        settings: JSON!
        "Whether TikTok's access token is saved for the Pixel code in the settings (never the token)"
        tiktokTokenSaved: Boolean!
        "Whether GA4's API secret is saved for the measurement ID in the settings (never the secret)"
        ga4SecretSaved: Boolean!
        holds: [BdMarketingHold!]!
        keyringConfigured: Boolean!
        tiktokApiVersion: String!
    }

    type BdUpdateMarketingSettingsResult {
        settings: JSON
        errors: [BdSettingsFieldError!]!
    }

    type BdGa4ValidationMessage {
        fieldPath: String!
        description: String!
        validationCode: String!
    }

    type BdMarketingTestResult {
        ok: Boolean!
        "Why it didn't work: off (no ID saved), noSecret, noTestCode (TikTok's test event needs one) or refused"
        code: String
        "The platform's own message"
        message: String
        "GA4: what Google's validation endpoint said; empty when the event is well formed"
        validationMessages: [BdGa4ValidationMessage!]!
    }

    type BdMarketingEvent {
        id: ID!
        createdAt: DateTime!
        "tiktok or ga4"
        platform: String!
        "The Pixel code or measurement ID"
        target: String!
        "PageView, ViewContent, AddToCart, InitiateCheckout or Purchase"
        eventName: String!
        eventId: String!
        "browser, server or test"
        source: String!
        orderId: ID
        "queued, sent, failed or skipped"
        status: String!
        eventTime: DateTime!
        "What was sent: hashed customer data only"
        payload: JSON!
        "The platform's answer"
        response: JSON
        "The platform's message, or ours: tooOld, backlog"
        error: String
        attempts: Int!
        sentAt: DateTime
    }

    type BdMarketingEventList {
        items: [BdMarketingEvent!]!
        totalItems: Int!
    }

    type BdFeedExcludedProduct {
        productId: ID!
        name: String!
        "noImage or noPrice"
        reason: String!
    }

    type BdProductFeed {
        "meta or google"
        kind: String!
        "The address to give the platform (with the token when feeds are private). Null: feeds are off, or the store has no public address"
        url: String
        "When the file now served was built. Null: not built yet"
        builtAt: DateTime
        itemCount: Int!
        "Variations left out: no picture or no price"
        excludedCount: Int!
        "The first 50 products left out"
        excluded: [BdFeedExcludedProduct!]!
        "The file's size in bytes"
        bytes: Int!
        buildMs: Int!
        "Why the last build failed (the last good file is still served)"
        error: String
        errorAt: DateTime
        "The catalogue changed since the last build: the next run (every 10 minutes) rebuilds"
        dirty: Boolean!
        building: Boolean!
    }

    type BdProductFeeds {
        enabled: Boolean!
        "private or public"
        access: String!
        "The secret in a private feed's address. Null until feeds are first turned on"
        token: String
        feeds: [BdProductFeed!]!
    }

    type BdFeedRebuildResult {
        "built, off (feeds are off), busy (a build is already running), failed, or running (still building after 20 seconds: look again)"
        outcome: String!
        feeds: BdProductFeeds!
    }

    extend type Query {
        bdMarketingSetup: BdMarketingSetup!
        "Newest first. platform: tiktok or ga4; order: an order code or number"
        bdMarketingEvents(
            platform: String
            eventName: String
            status: String
            order: String
            skip: Int
            take: Int
        ): BdMarketingEventList!
        "The product feeds' addresses (with the token), last build and what was left out"
        bdProductFeeds: BdProductFeeds!
    }

    extend type Mutation {
        updateBdMarketingSettings(input: JSON!): BdUpdateMarketingSettingsResult!
        "TikTok's access token or GA4's API secret, for the ID saved in the settings; never sent back. platform: tiktok or ga4"
        saveBdMarketingSecret(platform: String!, secret: String!): [BdSettingsFieldError!]!
        "platform: tiktok or ga4"
        sendBdMarketingTestEvent(platform: String!): BdMarketingTestResult!
        rebuildBdProductFeeds: BdFeedRebuildResult!
        "A new feed token: the old feed addresses stop working at once"
        newBdFeedToken: BdProductFeeds!
    }
`;
