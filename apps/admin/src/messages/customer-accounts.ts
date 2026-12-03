import { asciiToBanglaDigits } from '@ecommbd/shared/text';

/**
 * Shopper accounts (roadmap phase 32) in the merchant admin: the Account card on a customer and
 * the privacy requests list. `customerAccountsBn` must have every key (TypeScript checks it).
 */

const n = (value: number) => asciiToBanglaDigits(String(value));

export const customerAccountsEn = {
    card: {
        title: 'Online account',
        none: 'No online account yet. The customer can sign in on your store with this phone number at any time.',
        has: 'Signs in on your store with this phone number.',
        lastLogin: 'Last sign-in',
        never: 'Never',
        password: 'Password',
        passwordSet: 'Set',
        passwordNone: 'Not set (signs in with a code by SMS)',
        hidden: (date: string) =>
            `Orders from before ${date} are hidden from this customer's account: the number had not been used for a year, so it may now belong to someone else. If you know it is the same person, show the orders again.`,
        showHistory: 'Show earlier orders',
        historyShown: 'Earlier orders are shown in their account again.',
        privacy: 'Customer data',
        privacyHint:
            'When a customer asks for their data, or asks you to delete it, do it here. Both are recorded under Customers → Privacy requests.',
        download: 'Download customer data',
        downloaded: 'Customer data downloaded.',
        delete: 'Delete customer data',
        deleteConfirm:
            'Delete this customer’s personal data? Their name, phone numbers, email, addresses and notes are removed from the customer, their orders and messages. Orders keep their items, amounts and payments for your accounts. This can’t be undone.',
        deleted: 'Customer data deleted.',
    },
    requests: {
        title: 'Privacy requests',
        description:
            'Customers who downloaded their data or deleted their account, and requests your staff handled for them.',
        empty: 'No privacy requests yet.',
        emptyBody: 'Customers can download or delete their data from their account on your store.',
        columns: {
            when: 'When',
            request: 'Request',
            who: 'Done by',
            customer: 'Customer',
            details: 'Details',
        },
        kinds: { export: 'Downloaded data', delete: 'Deleted account' } as Record<string, string>,
        byShopper: 'The customer',
        byStaff: (name: string | null) => (name ? `Staff: ${name}` : 'Staff'),
        customer: (id: string) => `Customer #${id}`,
        summary: (orders: number, addresses: number) =>
            `${orders === 1 ? '1 order' : `${orders} orders`}, ${addresses === 1 ? '1 address' : `${addresses} addresses`}`,
        ordersOnly: (orders: number) => (orders === 1 ? '1 order' : `${orders} orders`),
    },
};

export const customerAccountsBn: typeof customerAccountsEn = {
    card: {
        title: 'অনলাইন অ্যাকাউন্ট',
        none: 'এখনও কোনো অনলাইন অ্যাকাউন্ট নেই। গ্রাহক যেকোনো সময় এই ফোন নম্বর দিয়ে আপনার স্টোরে লগইন করতে পারেন।',
        has: 'এই ফোন নম্বর দিয়ে আপনার স্টোরে লগইন করেন।',
        lastLogin: 'সর্বশেষ লগইন',
        never: 'কখনও না',
        password: 'পাসওয়ার্ড',
        passwordSet: 'সেট করা আছে',
        passwordNone: 'সেট করা নেই (এসএমএস কোড দিয়ে লগইন করেন)',
        hidden: (date: string) =>
            `${date} এর আগের অর্ডারগুলো এই গ্রাহকের অ্যাকাউন্টে লুকানো আছে: নম্বরটি এক বছর ব্যবহার হয়নি, তাই এটি এখন অন্য কারও হতে পারে। একই মানুষ জানলে অর্ডারগুলো আবার দেখান।`,
        showHistory: 'আগের অর্ডার দেখান',
        historyShown: 'আগের অর্ডারগুলো আবার তার অ্যাকাউন্টে দেখা যাচ্ছে।',
        privacy: 'গ্রাহকের তথ্য',
        privacyHint:
            'কোনো গ্রাহক তার তথ্য চাইলে, বা মুছে ফেলতে বললে, এখান থেকে করুন। দুটোই গ্রাহক → প্রাইভেসি অনুরোধ এ লেখা থাকে।',
        download: 'গ্রাহকের তথ্য ডাউনলোড করুন',
        downloaded: 'গ্রাহকের তথ্য ডাউনলোড হয়েছে।',
        delete: 'গ্রাহকের তথ্য মুছুন',
        deleteConfirm:
            'এই গ্রাহকের ব্যক্তিগত তথ্য মুছবেন? তার নাম, ফোন নম্বর, ইমেইল, ঠিকানা ও নোট গ্রাহক, অর্ডার ও মেসেজ থেকে মুছে যাবে। আপনার হিসাবের জন্য অর্ডারের পণ্য, টাকা ও পেমেন্ট থেকে যাবে। এটি ফেরানো যাবে না।',
        deleted: 'গ্রাহকের তথ্য মুছে ফেলা হয়েছে।',
    },
    requests: {
        title: 'প্রাইভেসি অনুরোধ',
        description:
            'যেসব গ্রাহক তাদের তথ্য ডাউনলোড করেছেন বা অ্যাকাউন্ট মুছেছেন, আর আপনার স্টাফ যেসব অনুরোধ তাদের হয়ে করেছেন।',
        empty: 'এখনও কোনো প্রাইভেসি অনুরোধ নেই।',
        emptyBody: 'গ্রাহকরা আপনার স্টোরে তাদের অ্যাকাউন্ট থেকে তথ্য ডাউনলোড বা মুছে ফেলতে পারেন।',
        columns: {
            when: 'কখন',
            request: 'অনুরোধ',
            who: 'কে করেছেন',
            customer: 'গ্রাহক',
            details: 'বিস্তারিত',
        },
        kinds: { export: 'তথ্য ডাউনলোড', delete: 'অ্যাকাউন্ট মুছে ফেলা' },
        byShopper: 'গ্রাহক নিজে',
        byStaff: (name: string | null) => (name ? `স্টাফ: ${name}` : 'স্টাফ'),
        customer: (id: string) => `গ্রাহক #${n(Number(id))}`,
        summary: (orders: number, addresses: number) => `${n(orders)}টি অর্ডার, ${n(addresses)}টি ঠিকানা`,
        ordersOnly: (orders: number) => `${n(orders)}টি অর্ডার`,
    },
};
