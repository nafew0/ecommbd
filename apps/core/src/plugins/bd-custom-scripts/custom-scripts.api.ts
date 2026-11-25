import gql from 'graphql-tag';

/** Admin API (roadmap phase 26): the settings as JSON (CustomScriptsSettings in @ecommbd/shared). */
export const customScriptsAdminApiExtensions = gql`
    type BdCustomScriptError {
        "domains.N, add.N or entries"
        path: String!
        code: String!
        "The tag or attribute a refused paste is about"
        detail: String
    }

    type BdSaveCustomScriptsResult {
        settings: JSON
        errors: [BdCustomScriptError!]!
    }

    type BdCustomScriptSize {
        url: String!
        "Null: it could not be fetched, so the size is unknown"
        bytes: Int
        gzipBytes: Int
    }

    type BdCustomScriptsCost {
        scripts: Int!
        inlineBytes: Int!
        external: [BdCustomScriptSize!]!
        hosts: [String!]!
        "Hosts the code loads from that no listed domain covers: the storefront will block them"
        uncovered: [String!]!
    }

    extend type Query {
        bdCustomScriptsSettings: JSON!
        "The estimated speed cost; fetches each outside script once to measure it"
        bdCustomScriptsCost: BdCustomScriptsCost!
    }

    extend type Mutation {
        "input: { safeMode, allowCheckout, domains: [host], keep: [uid], add: [{ position, html }] }"
        saveBdCustomScripts(input: JSON!): BdSaveCustomScriptsResult!
    }
`;

/** Shop API: what the storefront puts on its pages and in its Content Security Policy. */
export const customScriptsShopApiExtensions = gql`
    type BdCustomScripts {
        "False in safe mode or with nothing saved: the storefront adds nothing at all"
        active: Boolean!
        "The merchant allowed them on the cart, checkout, tracking and review-form pages too"
        checkout: Boolean!
        "Host names for the Content Security Policy (https only)"
        domains: [String!]!
        "Checked entries: { uid, position, kind, attrs, body | items }"
        entries: JSON!
    }

    extend type Query {
        bdCustomScripts: BdCustomScripts!
    }
`;
