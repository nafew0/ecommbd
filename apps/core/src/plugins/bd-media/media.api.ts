import gql from 'graphql-tag';

/** The media library (roadmap phase 29). Uploading is Vendure's own `createAssets`. */
export const mediaAdminApiExtensions = gql`
    type BdMediaAlt {
        bn: String!
        en: String!
    }

    type BdMediaItem {
        id: ID!
        "The file name it was uploaded with"
        name: String!
        "Vendure's preview address, for the admin's thumbnails"
        preview: String!
        mimeType: String!
        width: Int!
        height: Int!
        "Bytes of the stored (cleaned) file"
        fileSize: Int!
        createdAt: DateTime!
        "The description (alt text) the storefront shows wherever the place has none of its own"
        alt: BdMediaAlt!
        "pending, ready or failed: phase 09's WebP sizes"
        status: String
        "How many places show it"
        usageCount: Int!
    }

    type BdMediaUse {
        "product, category, brand, review, home, page, salesPage, systemPage, savedSection, storeLogo, favicon or invoiceLogo"
        kind: String!
        "The product, category, brand, review, page, sales page or saved section; null for the others"
        ref: ID
        "Its name in the admin's language; for a system page, its type (header, footer, product…)"
        name: String!
    }

    type BdMediaList {
        items: [BdMediaItem!]!
        totalItems: Int!
    }

    type BdMediaDetails {
        item: BdMediaItem!
        uses: [BdMediaUse!]!
    }

    type BdMediaDeleteResult {
        deleted: Boolean!
        "IN_USE (ask, then send confirm: true), LOGO (change the logo in the settings first) or NOT_FOUND"
        error: String
        "Where it was used (and, once deleted, was removed from)"
        uses: [BdMediaUse!]!
    }

    input BdMediaAltInput {
        bn: String!
        en: String!
    }

    extend type Query {
        "Every uploaded picture, newest first. Search covers file names and descriptions."
        bdMediaLibrary(search: String, unused: Boolean, skip: Int, take: Int): BdMediaList!
        bdMedia(id: ID!): BdMediaDetails
    }

    extend type Mutation {
        updateBdMediaAlt(id: ID!, alt: BdMediaAltInput!): BdMediaItem
        "A picture in use is deleted only with confirm: true, and is then removed from every place first"
        deleteBdMedia(id: ID!, confirm: Boolean): BdMediaDeleteResult!
    }
`;
