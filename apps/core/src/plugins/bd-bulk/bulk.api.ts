import gql from 'graphql-tag';

/** Admin API for bulk edit and the product CSV export and import (roadmap phase 26). */
export const bulkAdminApiExtensions = gql`
    type BdBulkRow {
        variantId: ID!
        productId: ID!
        productName: String!
        "The variation's options, e.g. XL or M / Red (phase 29); empty without variations"
        option: String!
        sku: String!
        price: Money!
        oldPrice: Money
        "On hand at the store's original branch, as on the product form"
        stock: Int!
        "published, draft or archived (the product's)"
        status: String!
    }

    type BdBulkRowList {
        items: [BdBulkRow!]!
        totalItems: Int!
    }

    input BdBulkChangeInput {
        variantId: ID!
        price: Money
        oldPrice: Money
        "Removes the old price"
        clearOldPrice: Boolean
        stock: Int
        status: String
    }

    type BdBulkEditError {
        variantId: ID!
        "price, oldPrice, stock, status or row"
        field: String!
        code: String!
    }

    type BdBulkEditCell {
        variantId: ID!
        sku: String!
        field: String!
    }

    type BdBulkEditBatch {
        id: ID!
        createdAt: DateTime!
        staffName: String!
        cellCount: Int!
        undoneAt: DateTime
    }

    type BdBulkEditResult {
        "Null when there are errors (nothing was saved) or when nothing differed"
        batch: BdBulkEditBatch
        errors: [BdBulkEditError!]!
    }

    type BdBulkUndoResult {
        restored: Int!
        "Cells left alone because they had changed since"
        skipped: [BdBulkEditCell!]!
    }

    input BdCsvFileInput {
        file: Upload!
    }

    type BdProductImportLine {
        line: Int!
        sku: String!
        name: String!
        "create, update, skip or error"
        action: String!
        "column:code, e.g. price:required"
        errors: [String!]!
    }

    type BdProductImport {
        id: ID!
        createdAt: DateTime!
        fileName: String!
        staffName: String!
        "preview, queued, running, done or failed"
        status: String!
        total: Int!
        processed: Int!
        created: Int!
        updated: Int!
        skipped: Int!
        failed: Int!
        "The first lines, those with problems first"
        lines(take: Int): [BdProductImportLine!]!
        ignoredColumns: [String!]!
        finishedAt: DateTime
    }

    type BdProductImportPreview {
        import: BdProductImport
        "Why the file was refused: NOT_CSV, EMPTY, TOO_LARGE, BAD_ENCODING, BAD_ROW, TOO_MANY_ROWS, MISSING_COLUMNS"
        error: String
        line: Int
    }

    extend type Query {
        bdBulkRows(search: String, categoryId: ID, skip: Int, take: Int): BdBulkRowList!
        bdLastBulkEdit: BdBulkEditBatch
        "Every product as CSV (UTF-8 with a byte-order mark). Needs ExportData as well."
        bdProductsCsv: String!
        "Customers as CSV. Needs ExportData and ReadCustomerContact as well."
        bdCustomersCsv: String!
        bdProductImport(id: ID!): BdProductImport
        "An import's preview or result as CSV"
        bdProductImportReportCsv(id: ID!): String!
    }

    extend type Mutation {
        "Checks every change, then saves them all or none"
        applyBdBulkEdit(changes: [BdBulkChangeInput!]!): BdBulkEditResult!
        "Undoes the last bulk change"
        undoBdBulkEdit(id: ID!): BdBulkUndoResult!
        "The dry run: reads the file and says what each line would do. Nothing is written."
        previewBdProductImport(input: [BdCsvFileInput!]!): BdProductImportPreview!
        "Runs a previewed import in the background"
        startBdProductImport(id: ID!): BdProductImport!
    }
`;
