import { type CustomFieldConfig, LanguageCode } from '@vendure/core';

const text = (en: string, bn: string) => [
    { languageCode: LanguageCode.en, value: en },
    { languageCode: LanguageCode.bn, value: bn },
];

/** The database columns of the two fields, for the hand-written SQL in media.service.ts. */
export const ALT_COLUMNS = { bn: 'customFieldsAltbn', en: 'customFieldsAlten' } as const;

/**
 * A picture's description (alt text) in Bangla and English, kept with the picture (phase 29). The
 * storefront shows it wherever the picture appears, unless that place has a description of its own.
 * Two plain fields rather than Vendure's per-language one: the storefront needs both, to fall back
 * to the other language when one is empty, and the library searches both.
 */
export const assetAltCustomFields: CustomFieldConfig[] = [
    {
        name: 'altBn',
        type: 'string',
        nullable: true,
        public: true,
        label: text('Description (Bangla)', 'বর্ণনা (বাংলা)'),
        description: text(
            'What the picture shows, for screen readers and search engines',
            'ছবিতে কী আছে: স্ক্রিন রিডার ও সার্চ ইঞ্জিনের জন্য',
        ),
    },
    {
        name: 'altEn',
        type: 'string',
        nullable: true,
        public: true,
        label: text('Description (English)', 'বর্ণনা (ইংরেজি)'),
        description: text(
            'What the picture shows, for screen readers and search engines',
            'ছবিতে কী আছে: স্ক্রিন রিডার ও সার্চ ইঞ্জিনের জন্য',
        ),
    },
];

declare module '@vendure/core/dist/entity/custom-entity-fields' {
    interface CustomAssetFields {
        altBn?: string | null;
        altEn?: string | null;
    }
}
