/**
 * The words reports and their CSV files use, in Bangla and English (docs/glossary.md). Codes not
 * listed here (a WooCommerce status, a new SMS type) are shown as they are.
 */
export type ReportLanguage = 'bn' | 'en';

type Words = Record<ReportLanguage, Record<string, string>>;

export const STATUS_WORDS: Words = {
    en: {
        awaitingPayment: 'Awaiting payment',
        new: 'New',
        confirmed: 'Confirmed',
        packed: 'Packed',
        shipped: 'Shipped',
        partiallyDelivered: 'Partly delivered',
        delivered: 'Delivered',
        returned: 'Returned',
        cancelled: 'Cancelled',
        other: 'Other (imported)',
    },
    bn: {
        awaitingPayment: 'পেমেন্টের অপেক্ষায়',
        new: 'নতুন',
        confirmed: 'কনফার্মড',
        packed: 'প্যাকড',
        shipped: 'পাঠানো হয়েছে',
        partiallyDelivered: 'আংশিক ডেলিভারি',
        delivered: 'ডেলিভারি হয়েছে',
        returned: 'ফেরত এসেছে',
        cancelled: 'বাতিল',
        other: 'অন্যান্য (ইমপোর্ট করা)',
    },
};

export const CANCEL_REASON_WORDS: Words = {
    en: {
        fake: 'Fake order',
        customerCancelled: 'Customer cancelled',
        unreachable: 'Customer could not be reached',
        duplicate: 'Same order twice',
        outOfStock: 'Out of stock',
        priceIssue: 'Price issue',
        paymentNotReceived: 'Online payment not received',
        other: 'Other',
    },
    bn: {
        fake: 'ভুয়া অর্ডার',
        customerCancelled: 'কাস্টমার বাতিল করেছেন',
        unreachable: 'কাস্টমারকে ফোনে পাওয়া যায়নি',
        duplicate: 'একই অর্ডার দুইবার',
        outOfStock: 'স্টকে নেই',
        priceIssue: 'দাম নিয়ে সমস্যা',
        paymentNotReceived: 'অনলাইন পেমেন্ট আসেনি',
        other: 'অন্যান্য',
    },
};

export const RETURN_REASON_WORDS: Words = {
    en: {
        refused: 'Customer refused it',
        unreachable: 'Customer could not be reached',
        wrongItem: 'Wrong item sent',
        damaged: 'Arrived damaged',
        sizeIssue: 'Size or fit',
        changedMind: 'Customer changed their mind',
        other: 'Other',
        notReceived: 'Not received yet',
    },
    bn: {
        refused: 'কাস্টমার নেননি',
        unreachable: 'কাস্টমারকে পাওয়া যায়নি',
        wrongItem: 'ভুল পণ্য গেছে',
        damaged: 'নষ্ট অবস্থায় পৌঁছেছে',
        sizeIssue: 'সাইজ বা ফিটিং',
        changedMind: 'কাস্টমার মত বদলেছেন',
        other: 'অন্যান্য',
        notReceived: 'এখনো গ্রহণ করা হয়নি',
    },
};

export const SMS_EVENT_WORDS: Words = {
    en: {
        placed: 'Order received',
        confirmed: 'Order confirmed',
        shipped: 'Order shipped',
        delivered: 'Order delivered',
        cancelled: 'Order cancelled',
        paymentVerified: 'Payment verified',
        paymentRejected: 'Payment not matched',
        otp: 'Verification code',
        incomplete: 'Incomplete order reminder',
        review: 'Review request',
    },
    bn: {
        placed: 'অর্ডার পাওয়া গেছে',
        confirmed: 'অর্ডার কনফার্ম',
        shipped: 'অর্ডার পাঠানো হয়েছে',
        delivered: 'অর্ডার ডেলিভারি হয়েছে',
        cancelled: 'অর্ডার বাতিল',
        paymentVerified: 'পেমেন্ট যাচাই হয়েছে',
        paymentRejected: 'পেমেন্ট মেলেনি',
        otp: 'যাচাই কোড',
        incomplete: 'অসম্পূর্ণ অর্ডারের রিমাইন্ডার',
        review: 'রিভিউ চাওয়া',
    },
};

export const ROUTE_WORDS: Words = {
    en: {
        home: 'Home page',
        product: 'Product',
        category: 'Category',
        sales: 'Sales page',
        page: 'Page',
        search: 'Search',
        checkout: 'Checkout',
        cart: 'Cart',
        other: 'Other',
    },
    bn: {
        home: 'হোম পেজ',
        product: 'পণ্য',
        category: 'ক্যাটাগরি',
        sales: 'সেলস পেজ',
        page: 'পেজ',
        search: 'সার্চ',
        checkout: 'চেকআউট',
        cart: 'কার্ট',
        other: 'অন্যান্য',
    },
};

export const RATING_WORDS: Words = {
    en: { good: 'Good', needsWork: 'Needs work', poor: 'Poor' },
    bn: { good: 'ভালো', needsWork: 'আরও ভালো করা দরকার', poor: 'খারাপ' },
};

/** Couriers we book through an API, and the store's own, by code. */
export const COURIER_WORDS: Words = {
    en: {
        steadfast: 'Steadfast',
        pathao: 'Pathao',
        redx: 'RedX',
        own: 'Own courier',
        forces: 'Forces Courier',
    },
    bn: {
        steadfast: 'Steadfast',
        pathao: 'Pathao',
        redx: 'RedX',
        own: 'নিজস্ব কুরিয়ার',
        forces: 'Forces Courier',
    },
};

/** What a group without a value is called. */
export const NONE_WORDS: Words = {
    en: {
        district: 'No district',
        courier: 'No courier',
        campaign: 'Direct or unknown',
        salesPage: 'No sales page',
        landingPage: 'Not recorded',
        deletedSalesPage: 'Deleted sales page',
        product: 'Deleted product',
    },
    bn: {
        district: 'জেলা নেই',
        courier: 'কুরিয়ার ছাড়া',
        campaign: 'সরাসরি বা অজানা',
        salesPage: 'সেলস পেজ নেই',
        landingPage: 'রেকর্ড করা হয়নি',
        deletedSalesPage: 'মুছে ফেলা সেলস পেজ',
        product: 'মুছে ফেলা পণ্য',
    },
};

export function word(words: Words, language: ReportLanguage, code: string): string {
    return words[language][code] ?? code;
}

/** CSV column titles, per report. */
export const CSV_HEADERS: Record<ReportLanguage, Record<string, string[]>> = {
    en: {
        SALES: ['From (Dhaka)', 'To (Dhaka)', 'Orders', 'Items', 'Sales (taka)'],
        PRODUCTS: ['Name', 'Variation', 'SKU', 'Quantity', 'Orders', 'Sales (taka)'],
        ORDERS: ['Group', 'Name', 'Orders'],
        DELIVERY: [
            'Group',
            'Name',
            'Finished',
            'Delivered',
            'Partly delivered',
            'Returned',
            'Success rate (%)',
        ],
        CAMPAIGNS: [
            'Source',
            'Medium',
            'Campaign',
            'Sales page',
            'Landing page',
            'Orders',
            'Cancelled',
            'Finished',
            'Delivered',
            'Delivery rate (%)',
            'Order value (taka)',
            'Delivered revenue (taka)',
        ],
        CUSTOMERS: ['Measure', 'Value'],
        USAGE: ['From (Dhaka)', 'To (Dhaka)', 'Type', 'Messages', 'Segments'],
        SPEED: ['Page type', 'Metric', 'Samples', '75th percentile', 'Rating'],
        FINANCE: [
            'Courier',
            'Orders',
            'Reconciled',
            'Not reconciled yet',
            'COD collected (taka)',
            'Delivery charges (taka)',
            'COD charges (taka)',
            'Return charges (taka)',
            'Net COD (taka)',
        ],
    },
    bn: {
        SALES: ['শুরু (ঢাকা)', 'শেষ (ঢাকা)', 'অর্ডার', 'পণ্য সংখ্যা', 'বিক্রি (টাকা)'],
        PRODUCTS: ['নাম', 'ভেরিয়েশন', 'SKU', 'পরিমাণ', 'অর্ডার', 'বিক্রি (টাকা)'],
        ORDERS: ['ভাগ', 'নাম', 'অর্ডার'],
        DELIVERY: [
            'ভাগ',
            'নাম',
            'শেষ হয়েছে',
            'ডেলিভারি হয়েছে',
            'আংশিক ডেলিভারি',
            'ফেরত এসেছে',
            'সফলতার হার (%)',
        ],
        CAMPAIGNS: [
            'উৎস',
            'মাধ্যম',
            'ক্যাম্পেইন',
            'সেলস পেজ',
            'প্রথম দেখা পেজ',
            'অর্ডার',
            'বাতিল',
            'শেষ হয়েছে',
            'ডেলিভারি হয়েছে',
            'ডেলিভারির হার (%)',
            'অর্ডারের মূল্য (টাকা)',
            'ডেলিভারি হওয়া বিক্রি (টাকা)',
        ],
        CUSTOMERS: ['হিসাব', 'সংখ্যা'],
        USAGE: ['শুরু (ঢাকা)', 'শেষ (ঢাকা)', 'ধরন', 'এসএমএস', 'অংশ'],
        SPEED: ['পেজের ধরন', 'মাপ', 'নমুনা', '৭৫তম পার্সেন্টাইল', 'মান'],
        FINANCE: [
            'কুরিয়ার',
            'অর্ডার',
            'মিলানো হয়েছে',
            'এখনো মেলানো হয়নি',
            'আদায় হওয়া COD (টাকা)',
            'ডেলিভারি চার্জ (টাকা)',
            'COD চার্জ (টাকা)',
            'রিটার্ন চার্জ (টাকা)',
            'নিট COD (টাকা)',
        ],
    },
};

/** Row titles inside the CSV files. */
export const CSV_WORDS: Words = {
    en: {
        status: 'Status',
        cancelReason: 'Cancel reason',
        overall: 'Overall',
        district: 'District',
        courier: 'Courier',
        returnReason: 'Return reason',
        all: 'All',
        customers: 'Customers who ordered',
        returning: 'Ordered before',
        new: 'New customers',
        repeatRate: 'Repeat-customer rate (%)',
        incompleteStarted: 'Incomplete orders started',
        incompleteRecovered: 'Recovered by the shopper',
        incompleteConverted: 'Converted by staff',
        incompleteOpen: 'Still open',
        recoveryRate: 'Recovery rate (%)',
        total: 'Total',
    },
    bn: {
        status: 'অবস্থা',
        cancelReason: 'বাতিলের কারণ',
        overall: 'সব মিলিয়ে',
        district: 'জেলা',
        courier: 'কুরিয়ার',
        returnReason: 'ফেরতের কারণ',
        all: 'সব',
        customers: 'যারা অর্ডার করেছেন',
        returning: 'আগেও অর্ডার করেছেন',
        new: 'নতুন কাস্টমার',
        repeatRate: 'বারবার কেনার হার (%)',
        incompleteStarted: 'অসম্পূর্ণ অর্ডার শুরু',
        incompleteRecovered: 'কাস্টমার নিজে শেষ করেছেন',
        incompleteConverted: 'স্টাফ অর্ডার করেছেন',
        incompleteOpen: 'এখনো খোলা',
        recoveryRate: 'উদ্ধারের হার (%)',
        total: 'মোট',
    },
};
