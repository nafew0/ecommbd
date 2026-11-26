import type { CustomFieldConfig } from '@vendure/core';

/** Our field on Vendure's Order for the address clean-up (roadmap phase 28); not in the GraphQL API. */
export const addressCheckCustomFields: CustomFieldConfig[] = [
    { name: 'addressCheck', type: 'string', length: 12, nullable: true, internal: true },
];
