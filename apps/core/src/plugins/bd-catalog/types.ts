import type { Asset, Collection } from '@vendure/core';

declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomProductFields {
        featured?: boolean;
        isNew?: boolean;
        youtubeUrl?: string | null;
        feedbackAssets?: Asset[];
        category?: Collection | null;
        /** Phase 55: why a product that is off is off ('draft' or 'archived'). */
        status?: string | null;
        trashedAt?: Date | null;
        unit?: string | null;
        shippingClass?: string | null;
    }
    interface CustomProductVariantFields {
        oldPrice?: number | null;
        isDefault?: boolean;
        lengthCm?: number | null;
        widthCm?: number | null;
        heightCm?: number | null;
        /** Phase 26: low at this many or fewer available. Null uses the store's alert quantity. */
        stockAlertQuantity?: number | null;
    }
    interface CustomCollectionFields {
        bdCategory?: boolean;
    }
    interface CustomProductOptionFields {
        /** Phase 29: the option's place in its kind. */
        position?: number;
    }
}

export {};
