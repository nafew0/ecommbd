import gql from 'graphql-tag';

/** Shop API: published layouts, previews and the theme for the storefront (roadmap phase 15). */
export const sectionsShopApiExtensions = gql`
    type BdLayout {
        id: ID!
        "home, page or product"
        type: String!
        pageId: ID
        "The published version, or the draft's revision in a preview"
        version: Int!
        "LayoutDocument from @ecommbd/sections; links carry href in the request's language"
        document: JSON!
        "The images the sections show (deleted ones are missing: show a placeholder)"
        assets: [Asset!]!
    }

    type BdLayoutPreview {
        layout: BdLayout!
        "editor (the page editor's frame) or share (a link sent to someone)"
        mode: String!
        expiresAt: DateTime!
        "For a page's layout: the page, even while it is hidden from shoppers"
        page: BdPage
    }

    extend type Query {
        "The published sections of the home page, the product page template or a page; null when none are published"
        bdLayout(type: String!, pageId: ID): BdLayout
        "A layout's draft, for a valid preview token; null when the token is wrong or expired"
        bdLayoutPreview(token: String!): BdLayoutPreview
        "ThemeSettings from @ecommbd/sections"
        bdTheme: JSON!
    }

    input BdContactMessageInput {
        name: String!
        "A Bangladeshi mobile number, as typed"
        phone: String!
        message: String
        "The path of the page the form is on"
        page: String
    }

    type BdContactMessageResult {
        ok: Boolean!
        "name or phone (fix that field), or tooMany"
        error: String
    }

    extend type Mutation {
        "A contact form element's message, saved for the merchant"
        submitBdContactMessage(input: BdContactMessageInput!): BdContactMessageResult!
    }
`;

/** Admin API: the page editor and the theme screen (EditStorefront). */
export const sectionsAdminApiExtensions = gql`
    type BdLayoutWarning {
        sectionId: String!
        blockId: String
        "A field name, style.anchor or sections"
        field: String!
        "invalidUrl, invalidAnchor, invalidVideo, duplicateAnchor, tooManySections (errors); productMissing, collectionMissing, pageMissing, imageMissing, noProducts, noProduct, manySections (warnings)"
        code: String!
    }

    type BdPageLayout {
        id: ID!
        "home, page or product"
        type: String!
        pageId: ID
        "The page's title, for pages"
        title: String!
        "LayoutDocument from @ecommbd/sections"
        draft: JSON!
        draftRevision: Int!
        draftSavedAt: DateTime
        draftSavedBy: String!
        "0 until first published"
        publishedVersion: Int!
        publishedAt: DateTime
        publishedBy: String!
        "The draft differs from what's live"
        hasChanges: Boolean!
        "Missing products, images and the like, shown on their sections"
        warnings: [BdLayoutWarning!]!
    }

    type BdLayoutConflict {
        "Who saved or published the newer version"
        by: String!
        at: DateTime
        publishedVersion: Int!
        draftRevision: Int!
    }

    type BdLayoutResult {
        "The layout after the change; null when nothing changed"
        layout: BdPageLayout
        "What stops publishing or saving"
        errors: [BdLayoutWarning!]!
        "Someone else saved or published since this editor loaded"
        conflict: BdLayoutConflict
    }

    type BdLayoutVersion {
        version: Int!
        publishedAt: DateTime!
        publishedBy: String!
        sectionCount: Int!
    }

    type BdPreviewLink {
        "The storefront page with the token"
        url: String!
        token: String!
        expiresAt: DateTime!
    }

    type BdSavedSection {
        id: ID!
        name: String!
        "SectionData from @ecommbd/sections"
        section: JSON!
        createdAt: DateTime!
        createdBy: String!
        "section (a copy), global (linked: pages show this entry) or page (a whole page's sections)"
        kind: String!
        favourite: Boolean!
        "LayoutDocument, for a page template"
        document: JSON
    }

    type BdContactMessage {
        id: ID!
        createdAt: DateTime!
        name: String!
        "E.164"
        phone: String!
        message: String!
        "The path of the page the form was on"
        page: String!
        handled: Boolean!
    }

    type BdContactMessageList {
        items: [BdContactMessage!]!
        totalItems: Int!
    }

    type BdThemeProblem {
        "colours.text, colours.accent…"
        path: String!
        "invalidColour or lowContrast"
        code: String!
        ratio: Float
    }

    type BdThemeResult {
        "The saved settings, or null when there are errors"
        settings: JSON
        errors: [BdThemeProblem!]!
        warnings: [BdThemeProblem!]!
    }

    extend type Query {
        "The layout of the home page (home), the product page template (product) or a page (page with pageId); made on first use"
        bdPageLayout(type: String!, pageId: ID): BdPageLayout
        "Newest first, at most 20"
        bdLayoutVersions(layoutId: ID!): [BdLayoutVersion!]!
        bdSavedSections: [BdSavedSection!]!
        "Messages from contact forms, newest first. handled: only those answered (true) or waiting (false)"
        bdContactMessages(skip: Int, take: Int, handled: Boolean): BdContactMessageList!
        "How many messages are waiting for an answer"
        bdContactMessagesWaiting: Int!
        "ThemeSettings from @ecommbd/sections"
        bdThemeSettings: JSON!
    }

    extend type Mutation {
        "Autosave. baseRevision: the draftRevision this editor last saw; force overwrites a newer draft"
        saveBdLayoutDraft(layoutId: ID!, document: JSON!, baseRevision: Int!, force: Boolean): BdLayoutResult!
        "baseVersion: the publishedVersion this editor last saw; force publishes over a newer one"
        publishBdLayout(layoutId: ID!, baseVersion: Int!, force: Boolean): BdLayoutResult!
        "Puts a published version back into the draft (publish to make it live)"
        restoreBdLayoutVersion(layoutId: ID!, version: Int!): BdLayoutResult!
        "Puts the live version back into the draft"
        discardBdLayoutDraft(layoutId: ID!): BdLayoutResult!
        "language: bn or en; share: a link for someone else (30 minutes) instead of the editor's frame (15)"
        createBdPreviewLink(layoutId: ID!, language: String!, share: Boolean): BdPreviewLink!
        "linked: pages that use it show the library's copy, so one edit reaches all of them"
        saveBdSection(name: String!, section: JSON!, linked: Boolean): BdSavedSection!
        "A whole page's sections, to start other pages from"
        saveBdPageTemplate(name: String!, document: JSON!): BdSavedSection!
        updateBdSavedSection(id: ID!, name: String, favourite: Boolean): Boolean!
        deleteBdSavedSection(id: ID!): Boolean!
        setBdContactMessageHandled(id: ID!, handled: Boolean!): Boolean!
        deleteBdContactMessage(id: ID!): Boolean!
        "A copy of a page (disabled, with \\"copy\\" slugs) and its sections as a draft"
        duplicateBdPage(id: ID!): BdPage
        updateBdThemeSettings(input: JSON!): BdThemeResult!
    }
`;
