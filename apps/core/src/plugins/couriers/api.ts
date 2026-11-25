import gql from 'graphql-tag';

export const courierAdminApiExtensions = gql`
    extend enum HistoryEntryType {
        BD_COURIER
    }

    type BdCourierCredentialField {
        name: String!
        saved: Boolean!
        value: String
    }

    type BdCourierCredentials {
        courier: String!
        mode: String!
        complete: Boolean!
        fields: [BdCourierCredentialField!]!
    }

    type BdCourierWebhook {
        courier: String!
        "Paste into the courier's panel. Shown only to staff who can change settings."
        url: String
        "Steadfast: the Bearer token. Pathao: the webhook secret."
        secret: String
    }

    type BdCourierSetup {
        "CourierSettings from @ecommbd/shared"
        settings: JSON!
        credentials: [BdCourierCredentials!]!
        webhooks: [BdCourierWebhook!]!
        keyringConfigured: Boolean!
        "Pathao cities in the local copy (0: sync first)"
        pathaoCities: Int!
        "Districts with RedX areas in the local copy (0: sync first)"
        redxDistricts: Int!
    }

    type BdUpdateCourierSettingsResult {
        settings: JSON
        errors: [BdSettingsFieldError!]!
    }

    type BdSaveCourierCredentialsResult {
        credentials: BdCourierCredentials
        errors: [BdSettingsFieldError!]!
    }

    type BdCourierTestResult {
        ok: Boolean!
        message: String
    }

    type BdCourierEvent {
        at: DateTime!
        source: String!
        status: String!
    }

    type BdCourierBooking {
        id: ID!
        createdAt: DateTime!
        orderId: ID!
        "steadfast, pathao or redx; own or forces for the store's own courier and Forces Courier, and manual for any other courier, all booked by hand (see courierName); empty when bulk booking found no courier"
        courier: String!
        "The courier's name typed for a booking made by hand"
        courierName: String
        mode: String!
        "Our order number as the courier knows it"
        invoice: String
        "booking, unconfirmed (no clear answer from the courier: tried again, or staff check its panel), booked, failed, cancelled or manual"
        status: String!
        consignmentId: String
        trackingCode: String
        trackingUrl: String
        codAmount: Money!
        "What the courier should collect now, when it changed after booking: change it in the courier's panel, then confirm"
        newCodAmount: Money
        "Calls to this courier are paused after repeated failures: the booking waits for it"
        waitingForCourier: Boolean!
        weightGrams: Int
        deliveryFee: Money
        "booked, pickedUp, delivered, partiallyDelivered, returned, cancelled or note"
        outcome: String!
        courierStatus: String
        statusAt: DateTime
        errorCode: String
        errorMessage: String
        bookedBy: String
        events: [BdCourierEvent!]!
        "The branch address copied onto the booking. Later branch edits do not change it."
        pickupAddress: String
        pickupBranchId: ID
    }

    "A courier action was refused. message is in the request's language."
    type BdCourierError implements ErrorResult {
        errorCode: ErrorCode!
        message: String!
        "ORDER_NOT_FOUND, NOT_READY, NO_COURIER, COURIER_OFF, UNMAPPED_ADDRESS, NO_PHONE, NO_PATHAO_STORE, COURIER_REFUSED, COURIER_UNAVAILABLE, COURIER_BUSY, CHECK_COURIER_PANEL, ALREADY_BOOKED, NOT_BOOKED, ALREADY_PICKED_UP, BOOKED_BY_HAND or INVALID_INPUT"
        reason: String!
        "The courier's own words"
        detail: String
    }

    union BdCourierBookingResult = BdCourierBooking | BdCourierError

    type BdCourierPlace {
        id: Int!
        name: String!
    }

    type BdUnmappedAddress {
        "pathao or redx"
        courier: String!
        districtId: String!
        thanaId: String!
        "In the request's language"
        districtName: String!
        thanaName: String!
        orderIds: [ID!]!
    }

    type BdCourierCounts {
        inTransit: Int!
        deliveredToday: Int!
        returnedThisWeek: Int!
    }

    type BdPathaoStore {
        id: String!
        name: String!
    }

    type BdSyncLocationsResult {
        cities: Int!
        zones: Int!
    }

    type BdCourierOption {
        "steadfast, pathao, redx, own or forces"
        code: String!
        "The store's own name for its courier; null for the others (the admin has their names)"
        name: String
        "Booked by hand: staff type the reference number"
        manual: Boolean!
    }

    type BdCourierOptions {
        couriers: [BdCourierOption!]!
        defaultCourier: String
    }

    "This phone's earlier orders in this store"
    type BdOwnDeliveryHistory {
        total: Int!
        delivered: Int!
        returned: Int!
        cancelled: Int!
        "Delivered out of delivered and returned, in percent; null without any"
        rate: Int
    }

    "What one courier says about the phone, across all its merchants"
    type BdCourierHistory {
        courier: String!
        "ok, notFound (no parcels with this courier), rateLimited, error (couldn't check) or pending (still asking: look again shortly)"
        status: String!
        total: Int!
        delivered: Int!
        "Cancelled or returned"
        cancelled: Int!
        rate: Int
        fetchedAt: DateTime
    }

    "The courier score card: an order's phone in this store and at the couriers. Staff only."
    type BdCourierScore {
        own: BdOwnDeliveryHistory!
        "Only couriers that are on with their lookup turned on"
        couriers: [BdCourierHistory!]!
        "The store's finished parcels and the couriers' together"
        total: Int!
        delivered: Int!
        rate: Int
        "A courier is still being asked"
        pending: Boolean!
        "The order's own-store risk score with courier history on top; null for orders placed before the score existed"
        risk: BdOrderRisk
    }

    extend type Query {
        bdCourierSetup: BdCourierSetup!
        "The order's live booking, else its latest one"
        bdCourierBooking(orderId: ID!): BdCourierBooking
        "Each order's live booking, else its latest one (bulk booking's progress); at most 100"
        bdCourierBookings(orderIds: [ID!]!): [BdCourierBooking!]!
        bdPathaoCities: [BdCourierPlace!]!
        bdPathaoZones(cityId: Int!): [BdCourierPlace!]!
        bdPathaoStores: [BdPathaoStore!]!
        "Thanas Pathao couldn't place, with the orders waiting"
        bdUnmappedAddresses: [BdUnmappedAddress!]!
        bdCourierCounts: BdCourierCounts!
        "courier: pathao (its cities) or redx (districts with areas)"
        bdCourierCities(courier: String!): [BdCourierPlace!]!
        "Pathao's zones in a city, RedX's areas in a district"
        bdCourierZones(courier: String!, cityId: Int!): [BdCourierPlace!]!
        "The courier Book would pick for this order (the default courier rules), or null"
        bdDefaultCourier(orderId: ID!): String
        "For the booking dialogs: the couriers that are on, and the one Book would pick for the order"
        bdCourierOptions(orderId: ID): BdCourierOptions!
        "Needs ReadRisk. Couriers are asked in the background and cached for 24 hours per phone."
        bdCourierScore(orderId: ID!): BdCourierScore
    }

    extend type Mutation {
        updateBdCourierSettings(input: JSON!): BdUpdateCourierSettingsResult!
        saveBdCourierCredentials(
            courier: String!
            mode: String!
            input: JSON!
        ): BdSaveCourierCredentialsResult!
        testBdCourierConnection(courier: String!, mode: String!): BdCourierTestResult!
        syncBdPathaoLocations: BdSyncLocationsResult!
        "courier: pathao or redx"
        syncBdCourierLocations(courier: String!): BdSyncLocationsResult!
        "courier: steadfast, pathao or redx; default: the store's courier for the district or delivery zone. An unconfirmed booking is tried again (looked up at the courier first)."
        bookBdCourier(orderId: ID!, courier: String): BdCourierBookingResult!
        "Books in the background (one job per order); returns how many were queued. An order that can't be booked gets a failed booking saying why."
        bookBdCouriers(orderIds: [ID!]!, courier: String): Int!
        "Booked by hand. Any courier by name (courierName), or courier own / forces (the store's own courier, Forces Courier) with service regular or express."
        markBdCourierBooked(
            orderId: ID!
            courierName: String
            trackingCode: String!
            courier: String
            service: String
        ): BdCourierBookingResult!
        "A parcel booked by hand moves on: outcome pickedUp, delivered or returned. The order follows."
        setBdCourierManualStatus(orderId: ID!, outcome: String!): BdCourierBookingResult!
        "Only before pickup. RedX is told through its API; for Steadfast and Pathao, cancel in the courier's panel first"
        cancelBdCourierBooking(orderId: ID!): BdCourierBookingResult!
        "An unconfirmed booking, after checking the courier's panel: its consignment ID if the parcel is there, none if it isn't"
        resolveBdCourierBooking(orderId: ID!, consignmentId: String): BdCourierBookingResult!
        "The parcel's COD was changed in the courier's panel to newCodAmount"
        confirmBdCourierCodUpdated(orderId: ID!): BdCourierBookingResult!
        checkBdCourierStatus(orderId: ID!): BdCourierBooking
        setBdPathaoMapping(districtId: String!, thanaId: String!, cityId: Int!, zoneId: Int!): Boolean!
        setBdCourierMapping(
            courier: String!
            districtId: String!
            thanaId: String!
            cityId: Int!
            zoneId: Int!
        ): Boolean!
    }
`;
