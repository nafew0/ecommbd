declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomOrderFields {
        /** Phase 28: `fixed` (a suggestion confirmed) or `dismissed` (staff said the address is fine). */
        addressCheck?: 'fixed' | 'dismissed' | null;
    }
}

/** An address as the history keeps it: parts only, never a phone or email. */
export interface AddressParts {
    street: string;
    area: string | null;
    districtId: string | null;
    thanaId: string | null;
}

declare module '@vendure/core/dist/service/services/history.service' {
    interface OrderHistoryEntryData {
        BD_ADDRESS_FIX: {
            action: 'fixed' | 'dismissed';
            /** Where the confirmed address came from: rules, ai, or staff (edited before confirming). */
            source?: string;
            before?: AddressParts;
            after?: AddressParts;
        };
    }
}
