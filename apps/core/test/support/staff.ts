import type { SimpleGraphQLClient } from '@vendure/testing';
import gql from 'graphql-tag';

/**
 * Staff users for end-to-end tests (roadmap phase 24): one per role, each signed in with a plain
 * request like a browser's, so every call is checked by the server as that staff member.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON in tests.
type Json = any;

export interface Answer {
    data: Json;
    errors?: Array<{ message: string; extensions?: { code?: string } }>;
    token: string | null;
}

export const STAFF_PASSWORD = 'staff-password-123';
export const DEFAULT_ROLES = ['owner', 'manager', 'order-staff', 'packer', 'marketing'] as const;
export type DefaultRole = (typeof DEFAULT_ROLES)[number];

export function staffApi(port: number) {
    const url = `http://localhost:${port}/admin-api`;

    async function call(
        query: string,
        variables: Record<string, unknown> = {},
        token?: string | null,
        language?: 'bn' | 'en',
    ): Promise<Answer> {
        const response = await fetch(language ? `${url}?languageCode=${language}` : url, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'user-agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ query, variables }),
        });
        const body = (await response.json()) as { data: Json; errors?: Answer['errors'] };
        return { data: body.data, errors: body.errors, token: response.headers.get('vendure-auth-token') };
    }

    /** Signs in and returns the session token, or null when sign-in is refused. */
    async function signIn(username: string, password = STAFF_PASSWORD): Promise<string | null> {
        const answer = await call(
            `mutation ($input: AuthenticationInput!) {
                authenticate(input: $input, rememberMe: true) { __typename }
            }`,
            { input: { native: { username, password } } },
        );
        return answer.data?.authenticate?.__typename === 'CurrentUser' ? answer.token : null;
    }

    return { call, signIn, url };
}

/** The server refused the call for lack of permission (or of a session). */
export const forbidden = (answer: Answer) =>
    !!answer.errors?.some(error => error.extensions?.code === 'FORBIDDEN');

export async function roleIds(adminClient: SimpleGraphQLClient): Promise<Record<string, string>> {
    const { roles } = await adminClient.query(gql`
        {
            roles(options: { take: 100 }) {
                items {
                    id
                    code
                }
            }
        }
    `);
    return Object.fromEntries(roles.items.map((role: { id: string; code: string }) => [role.code, role.id]));
}

/** Creates a staff member as the superadmin (support), the one caller Vendure's own call is left to. */
export async function createStaff(
    adminClient: SimpleGraphQLClient,
    input: { name: string; email: string; roleId: string },
): Promise<string> {
    const { createAdministrator } = await adminClient.query(
        gql`
            mutation ($input: CreateAdministratorInput!) {
                createAdministrator(input: $input) {
                    id
                }
            }
        `,
        {
            input: {
                firstName: input.name,
                lastName: 'Test',
                emailAddress: input.email,
                password: STAFF_PASSWORD,
                roleIds: [input.roleId],
            },
        },
    );
    return createAdministrator.id;
}

export async function waitFor<T>(
    read: () => Promise<T>,
    done: (value: T) => boolean,
    tries = 60,
): Promise<T> {
    for (let attempt = 0; attempt < tries; attempt++) {
        const value = await read();
        if (done(value)) return value;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return read();
}
