import { graphql } from './core';

/** Shop API documents for the account pages (roadmap phase 32). */

const CodeFields = graphql(`
    fragment CodeFields on BdAccountCodeResult @_unmask {
        success
        errorCode
        message
        retryAfterSeconds
        whatsapp
    }
`);

const ResultFields = graphql(`
    fragment ResultFields on BdAccountResult @_unmask {
        success
        errorCode
        message
    }
`);

export const ACCOUNT = graphql(`
    query Account {
        bdAccount {
            name
            phone
            email
            hasPassword
            historyHidden
            hiddenOrderCount
            needsPhone
            freshCodeLogin
        }
    }
`);

export const REQUEST_LOGIN_CODE = graphql(
    `
        mutation RequestLoginCode($phone: String!) {
            requestBdLoginCode(phone: $phone) {
                ...CodeFields
            }
        }
    `,
    [CodeFields],
);

export const LOGIN_WITH_CODE = graphql(`
    mutation LoginWithCode($phone: String!, $code: String!) {
        authenticate(input: { phoneOtp: { phone: $phone, code: $code } }, rememberMe: true) {
            __typename
            ... on CurrentUser {
                id
            }
            ... on InvalidCredentialsError {
                authenticationError
            }
        }
    }
`);

export const LOGIN_WITH_PASSWORD = graphql(`
    mutation LoginWithPassword($username: String!, $password: String!) {
        login(username: $username, password: $password, rememberMe: true) {
            __typename
            ... on CurrentUser {
                id
            }
            ... on InvalidCredentialsError {
                authenticationError
            }
        }
    }
`);

export const LOGOUT = graphql(`
    mutation Logout {
        logout {
            success
        }
    }
`);

export const LOGOUT_EVERYWHERE = graphql(
    `
        mutation LogoutEverywhere {
            logoutBdEverywhere {
                ...ResultFields
            }
        }
    `,
    [ResultFields],
);

export const ACCOUNT_ORDERS = graphql(`
    query AccountOrders($skip: Int, $take: Int) {
        bdAccountOrders(skip: $skip, take: $take) {
            totalItems
            hiddenCount
            items {
                ref
                orderNumber
                placedAt
                status
                total
                itemCount
                firstItem
                imported
            }
        }
    }
`);

export const ACCOUNT_ORDER = graphql(`
    query AccountOrder($ref: String!) {
        bdAccountOrder(ref: $ref) {
            ref
            orderNumber
            placedAt
            status
            imported
            timeline {
                status
                at
            }
            lines {
                name
                quantity
                unitPrice
                total
            }
            subTotal
            delivery
            discount
            total
            codDue
            payment
            address {
                name
                phone
                district
                thana
                area
                street
                landmark
            }
            note
            trackingUrl
        }
    }
`);

export const VERIFY_HISTORY = graphql(
    `
        mutation VerifyHistory($orderNumber: String!) {
            verifyBdAccountHistory(orderNumber: $orderNumber) {
                ...ResultFields
            }
        }
    `,
    [ResultFields],
);

export const UPDATE_PROFILE = graphql(
    `
        mutation UpdateProfile($name: String!, $email: String) {
            updateBdAccountProfile(name: $name, email: $email) {
                ...ResultFields
            }
        }
    `,
    [ResultFields],
);

export const SET_PASSWORD = graphql(
    `
        mutation SetPassword($password: String!, $currentPassword: String) {
            setBdAccountPassword(password: $password, currentPassword: $currentPassword) {
                ...ResultFields
            }
        }
    `,
    [ResultFields],
);

export const REQUEST_ACCOUNT_CODE = graphql(
    `
        mutation RequestAccountCode($purpose: BdAccountCodePurpose!, $phone: String) {
            requestBdAccountCode(purpose: $purpose, phone: $phone) {
                ...CodeFields
            }
        }
    `,
    [CodeFields],
);

export const ADD_PHONE = graphql(
    `
        mutation AddPhone($phone: String!, $code: String!) {
            addBdAccountPhone(phone: $phone, code: $code) {
                ...ResultFields
            }
        }
    `,
    [ResultFields],
);

export const CHANGE_PHONE = graphql(
    `
        mutation ChangePhone($phone: String!, $oldCode: String!, $newCode: String!) {
            changeBdAccountPhone(phone: $phone, oldCode: $oldCode, newCode: $newCode) {
                ...ResultFields
            }
        }
    `,
    [ResultFields],
);

export const ACCOUNT_DATA = graphql(`
    mutation AccountData {
        bdAccountData
    }
`);

export const DELETE_ACCOUNT = graphql(
    `
        mutation DeleteAccount($code: String, $password: String) {
            deleteBdAccount(code: $code, password: $password) {
                ...ResultFields
            }
        }
    `,
    [ResultFields],
);

export const SavedAddressFields = graphql(`
    fragment SavedAddressFields on Address @_unmask {
        id
        fullName
        phoneNumber
        streetLine1
        defaultShippingAddress
        customFields {
            districtId
            thanaId
            area
            landmark
        }
    }
`);

export const ADDRESSES = graphql(
    `
        query Addresses {
            activeCustomer {
                id
                addresses {
                    ...SavedAddressFields
                }
            }
        }
    `,
    [SavedAddressFields],
);

export const CREATE_ADDRESS = graphql(`
    mutation CreateAddress($input: CreateAddressInput!) {
        createCustomerAddress(input: $input) {
            id
        }
    }
`);

export const UPDATE_ADDRESS = graphql(`
    mutation UpdateAddress($input: UpdateAddressInput!) {
        updateCustomerAddress(input: $input) {
            id
        }
    }
`);

export const DELETE_ADDRESS = graphql(`
    mutation DeleteAddress($id: ID!) {
        deleteCustomerAddress(id: $id) {
            success
        }
    }
`);
