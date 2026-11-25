import { BD_CANCEL_REASONS, CHECKOUT_LIMITS } from '@ecommbd/shared';
import { type CustomFieldConfig, LanguageCode } from '@vendure/core';

const text = (en: string, bn: string) => [
    { languageCode: LanguageCode.en, value: en },
    { languageCode: LanguageCode.bn, value: bn },
];

/** Queue bookkeeping: not in the GraphQL API at all; our `Order.bd` field shows what staff need. */
const internal = (config: CustomFieldConfig): CustomFieldConfig => ({
    nullable: true,
    ...config,
    internal: true,
});

/** Our fields on Vendure's Order for the BD workflow (roadmap phase 04). */
export const orderWorkflowCustomFields: CustomFieldConfig[] = [
    {
        name: 'orderNumber',
        type: 'string',
        length: 32,
        nullable: true,
        unique: true,
        public: true,
        readonly: true,
        label: text('Order number', 'অর্ডার নম্বর'),
        description: text(
            'Given when the order is placed, e.g. 1001 or MF-1001',
            'অর্ডার হলে দেওয়া হয়, যেমন ১০০১',
        ),
    },
    {
        name: 'imported',
        type: 'boolean',
        defaultValue: false,
        nullable: false,
        public: false,
        readonly: true,
        label: text('Imported', 'ইমপোর্ট করা'),
        description: text(
            'Brought from WooCommerce: never enters the confirmation queue or fires order events',
            'WooCommerce থেকে আনা',
        ),
    },
    {
        name: 'cancelReason',
        type: 'string',
        length: 32,
        nullable: true,
        public: false,
        options: BD_CANCEL_REASONS.map(value => ({ value })),
        label: text('Cancel reason', 'বাতিলের কারণ'),
        description: text('Needed to cancel a placed order', 'অর্ডার বাতিল করতে লাগবে'),
    },
    {
        name: 'cancelNote',
        type: 'string',
        length: CHECKOUT_LIMITS.note,
        nullable: true,
        public: false,
        label: text('Cancel note', 'বাতিলের নোট'),
    },
    internal({ name: 'confirmQueueAt', type: 'datetime', index: true }),
    internal({ name: 'callAttempts', type: 'int', defaultValue: 0, nullable: false }),
    internal({ name: 'lastCallAt', type: 'datetime' }),
    internal({ name: 'claimedByUserId', type: 'string', length: 40 }),
    internal({ name: 'claimedByName', type: 'string', length: 120 }),
    internal({ name: 'claimedUntil', type: 'datetime' }),
    internal({ name: 'possibleDuplicateOf', type: 'string', length: 32 }),
    // Call queues (phase 24): who picked this new order to call. Cleared when it stops being new.
    internal({ name: 'pickedByUserId', type: 'string', length: 40, index: true }),
    internal({ name: 'pickedByName', type: 'string', length: 120 }),
    internal({ name: 'pickedAt', type: 'datetime' }),
    // Returns and exchanges (phase 25). A replacement order points at the order it replaces, and
    // the original at its latest replacement.
    internal({ name: 'replacementOfId', type: 'int', index: true }),
    internal({ name: 'replacedById', type: 'int' }),
    // Poisha: what the customer kept and owes for (goods, delivery, COD fee) after a partial
    // delivery or a return of some items. Null: the whole order.
    internal({ name: 'keptTotal', type: 'int' }),
    // Poisha: the courier's charge for bringing the parcel back, and the COD charge its payout
    // statement shows. Null: not known. Profit (phase 51) reads both.
    internal({ name: 'courierReturnFee', type: 'int' }),
    internal({ name: 'courierCodFee', type: 'int' }),
];

export const orderLineWorkflowCustomFields: CustomFieldConfig[] = [
    {
        name: 'returnedQuantity',
        type: 'int',
        defaultValue: 0,
        nullable: false,
        public: false,
        readonly: true,
        label: text('Returned quantity', 'ফেরত আসা পরিমাণ'),
        description: text(
            'For partial deliveries: how many came back (returns workflow in phase 25)',
            'আংশিক ডেলিভারিতে কতগুলো ফেরত এসেছে',
        ),
    },
    {
        name: 'damagedQuantity',
        type: 'int',
        defaultValue: 0,
        nullable: false,
        public: false,
        readonly: true,
        label: text('Damaged quantity', 'নষ্ট পরিমাণ'),
        description: text(
            'Of the returned units, how many were written off as damaged',
            'ফেরত আসা পণ্যের মধ্যে কতগুলো নষ্ট',
        ),
    },
];
