import gql from 'graphql-tag';

/** Admin API for the product screens (roadmap phase 05). The product form is JSON (@ecommbd/shared catalog). */
export const catalogAdminApiExtensions = gql`
    type BdProductRow {
        id: ID!
        name: String!
        "No Bangla name: the English one is used everywhere"
        banglaMissing: Boolean!
        preview: String
        categoryName: String
        "The cheapest variant's price and old price"
        price: Money!
        oldPrice: Money
        "Available (on hand minus allocated) across variants"
        stock: Int!
        variantCount: Int!
        featured: Boolean!
        isNew: Boolean!
        enabled: Boolean!
        "published, draft, archived or trash (phase 55)"
        status: String!
        "When a product in the trash is deleted for good"
        trashExpiresAt: DateTime
        "The cheapest variant's cost. Null without ReadCost, or when that variant has no cost."
        cost: Money
        "Margin percent of that variant. Null without ReadCost, or when the cost is missing."
        margin: Int
        "True when any variation has no cost. Null without ReadCost."
        costMissing: Boolean
    }

    type BdProductList {
        items: [BdProductRow!]!
        totalItems: Int!
    }

    type BdSaveProductResult {
        "The saved product as the form's JSON, or null when there are errors"
        product: JSON
        errors: [BdSettingsFieldError!]!
    }

    type BdCategoryName {
        bn: String!
        en: String!
    }

    type BdCategory {
        id: ID!
        name: BdCategoryName!
        preview: String
        assetId: ID
        parentId: ID
        position: Int!
        productCount: Int!
        freeDelivery: Boolean!
    }

    input BdCategoryNameInput {
        bn: String!
        en: String!
    }

    input BdSaveCategoryInput {
        id: ID
        name: BdCategoryNameInput!
        assetId: ID
        parentId: ID
        freeDelivery: Boolean
    }

    type BdStockRow {
        variantId: ID!
        productId: ID!
        name: String!
        sku: String!
        preview: String
        stockOnHand: Int!
        allocated: Int!
        available: Int!
        price: Money!
        "Keeps selling when out of stock (pre-orders)"
        backorder: Boolean!
        low: Boolean!
        "Low at this many or fewer: the variation's own alert quantity, or the store's"
        alertQuantity: Int!
    }

    type BdLowStockItem {
        variantId: ID!
        productId: ID!
        name: String!
        sku: String!
        available: Int!
        alertQuantity: Int!
    }

    type BdLowStock {
        "Every variation on sale that is low"
        total: Int!
        "The store's alert quantity"
        threshold: Int!
        "The lowest ones"
        items: [BdLowStockItem!]!
    }

    type BdSaveLowStockSettingsResult {
        settings: JSON
        errors: [BdSettingsFieldError!]!
    }

    type BdStockAdjustment {
        id: ID!
        createdAt: DateTime!
        change: Int!
        stockAfter: Int!
        "recount, received, damaged, gift, returned or other"
        reason: String!
        note: String!
        staffName: String!
    }

    input BdAdjustStockInput {
        variantId: ID!
        "Units added (positive) or removed (negative)"
        change: Int!
        reason: String!
        note: String
        "Which branch the change applies to. Empty means the original location."
        stockLocationId: ID
    }

    type BdVariationKindOption {
        id: ID!
        code: String!
        name: BdCategoryName!
        "Variations (not deleted) that use the option: it can't be removed while any do"
        variantCount: Int!
    }

    "A kind of variation kept at store level and shared by products (phase 29)"
    type BdVariationKind {
        id: ID!
        code: String!
        name: BdCategoryName!
        "Products (not deleted) that use the kind: it can't be deleted while any do"
        productCount: Int!
        "Size and Colour, which every store starts with"
        builtIn: Boolean!
        "In the order the matrix and the storefront show them"
        options: [BdVariationKindOption!]!
    }

    input BdVariationKindOptionInput {
        "Empty for a new option"
        id: ID
        name: BdCategoryNameInput!
    }

    input BdVariationKindInput {
        "Empty for a new kind"
        id: ID
        name: BdCategoryNameInput!
        "Every option, in order; one left out is deleted (refused while a variation uses it)"
        options: [BdVariationKindOptionInput!]!
    }

    type BdSaveVariationKindResult {
        kind: BdVariationKind
        errors: [BdSettingsFieldError!]!
    }

    type BdDeleteVariationKindResult {
        deleted: Boolean!
        "When refused: how many products use the kind"
        productCount: Int!
    }

    extend type Query {
        "The store's kinds of variation (phase 29)"
        bdVariationKinds: [BdVariationKind!]!
        """
        costMissing limits the list to products with a variation that has no cost (ignored without ReadCost).
        status: published, draft, archived or trash; without it, every product not in the trash.
        """
        bdProducts(search: String, skip: Int, take: Int, costMissing: Boolean, status: String): BdProductList!
        "Units, shipping classes and the SKU prefix (phase 55)"
        bdProductSettings: JSON!
        "The product form's JSON; null when the product doesn't exist"
        bdProductForm(id: ID!): JSON
        bdCategories: [BdCategory!]!
        "includeArchived also lists soft-deleted products, so a purchase can receive into one."
        bdStock(
            search: String
            lowOnly: Boolean
            take: Int
            includeArchived: Boolean
            branchId: ID
        ): [BdStockRow!]!
        bdStockHistory(variantId: ID!): [BdStockAdjustment!]!
        "Low stock (phase 26): for the home widget"
        bdLowStock(take: Int): BdLowStock!
        "The store's stock alert quantity and where the daily digest goes: { threshold, digest }"
        bdLowStockSettings: JSON!
    }

    extend type Mutation {
        "Creates or updates a product with its variations, from the form's JSON"
        saveBdProduct(input: JSON!): BdSaveProductResult!
        saveBdCategory(input: BdSaveCategoryInput!): BdCategory!
        moveBdCategory(id: ID!, index: Int!): BdCategory!
        deleteBdCategory(id: ID!): Boolean!
        adjustBdStock(input: BdAdjustStockInput!): BdStockAdjustment!
        "Takes a product off the store into the trash; restorable for 30 days"
        trashBdProduct(id: ID!): Boolean!
        "Brings a product back from the trash, as a draft"
        restoreBdProduct(id: ID!): Boolean!
        "Deletes a product in the trash now"
        deleteBdProductForever(id: ID!): Boolean!
        updateBdProductSettings(input: JSON!): BdSaveProductSettingsResult!
        updateBdLowStockSettings(input: JSON!): BdSaveLowStockSettingsResult!
        "Creates or updates a store kind of variation with its options in order (phase 29)"
        saveBdVariationKind(input: BdVariationKindInput!): BdSaveVariationKindResult!
        "Deletes a store kind no product uses"
        deleteBdVariationKind(id: ID!): BdDeleteVariationKindResult!
    }

    type BdSaveProductSettingsResult {
        settings: JSON
        errors: [BdSettingsFieldError!]!
    }
`;

/** Shop API (phase 55): the product's unit, named in the shopper's language. */
export const catalogShopApiExtensions = gql`
    extend type Product {
        "The unit shown next to the price, in the shopper's language, or null"
        bdUnit: String
    }

    extend type ProductVariant {
        """
        True when the variation keeps selling when out of stock and none is in stock now: an order
        for it is made to order (phase 26). The storefront says so instead of "In stock".
        """
        bdOnOrder: Boolean!
    }
`;
