/** Staff management messages in English and Bangla (`error.bd-staff.<key>`), and what is sent out. */
export const staffTranslations = {
    en: {
        error: {
            'bd-staff': {
                'use-staff-screen':
                    'Staff and roles are managed on the Staff screen of the admin, not with this call.',
                'no-such-staff': 'This staff member was not found.',
            },
        },
    },
    bn: {
        error: {
            'bd-staff': {
                'use-staff-screen': 'স্টাফ ও ভূমিকা অ্যাডমিনের স্টাফ পাতা থেকে ঠিক করুন, এই কল দিয়ে নয়।',
                'no-such-staff': 'এই স্টাফকে পাওয়া যায়নি।',
            },
        },
    },
};

type Language = 'bn' | 'en';

/** The invitation, by SMS (short: one link) and by email. `{link}` is put in by the sender. */
export const INVITE_TEXT = {
    sms: {
        en: (store: string, link: string) =>
            `${store}: you are invited to join the staff. Open within 48 hours: ${link}`,
        bn: (store: string, link: string) =>
            `${store}: আপনাকে স্টাফ হিসেবে যোগ দিতে বলা হয়েছে। ৪৮ ঘণ্টার মধ্যে খুলুন: ${link}`,
    },
    email: {
        en: (store: string, link: string) => ({
            subject: `Join the staff of ${store}`,
            body: `You are invited to join the staff of ${store}.\nOpen this link within 48 hours to choose your password:\n${link}\nIf you did not expect this, ignore this email.`,
        }),
        bn: (store: string, link: string) => ({
            subject: `${store}-এর স্টাফ হিসেবে যোগ দিন`,
            body: `আপনাকে ${store}-এর স্টাফ হিসেবে যোগ দিতে বলা হয়েছে।\nপাসওয়ার্ড ঠিক করতে ৪৮ ঘণ্টার মধ্যে এই লিংকটি খুলুন:\n${link}\nআপনি এটি আশা না করে থাকলে এই ইমেইলটি উপেক্ষা করুন।`,
        }),
    },
} satisfies Record<string, Record<Language, unknown>>;

/** SMS to the store's owner mobile at each step of an ownership transfer. Fixed text, not a template. */
export const TRANSFER_SMS: Record<
    'started' | 'accepted' | 'completed' | 'cancelled',
    Record<Language, (name: string) => string>
> = {
    started: {
        en: name =>
            `Ownership of your store was offered to ${name}. Not you? Sign in and cancel it under Staff.`,
        bn: name =>
            `আপনার দোকানের মালিকানা ${name}-কে দেওয়ার প্রস্তাব করা হয়েছে। আপনি না করে থাকলে সাইন ইন করে স্টাফ পাতা থেকে বাতিল করুন।`,
    },
    accepted: {
        en: name =>
            `${name} accepted ownership of your store. It changes in 24 hours unless you cancel it under Staff.`,
        bn: name =>
            `${name} আপনার দোকানের মালিকানা গ্রহণ করেছেন। স্টাফ পাতা থেকে বাতিল না করলে ২৪ ঘণ্টা পর মালিকানা বদলে যাবে।`,
    },
    completed: {
        en: name => `${name} is now the owner of your store.`,
        bn: name => `${name} এখন আপনার দোকানের মালিক।`,
    },
    cancelled: {
        en: name => `The ownership transfer to ${name} was cancelled.`,
        bn: name => `${name}-কে মালিকানা দেওয়া বাতিল হয়েছে।`,
    },
};
