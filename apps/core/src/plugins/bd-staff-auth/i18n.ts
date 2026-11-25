/** Staff sign-in messages in English and Bangla (`error.bd-staff-auth.<key>`). */
export const staffAuthTranslations = {
    en: {
        error: {
            'bd-staff-auth': {
                'two-factor-setup-required':
                    'Set up two-factor sign-in first. Nothing else works until then.',
                'no-such-staff': 'This staff member was not found.',
                'not-yourself': 'Turn your own two-factor off with your password and a code.',
            },
        },
    },
    bn: {
        error: {
            'bd-staff-auth': {
                'two-factor-setup-required':
                    'আগে টু-ফ্যাক্টর সাইন-ইন চালু করুন। তার আগে আর কিছু করা যাবে না।',
                'no-such-staff': 'এই স্টাফকে পাওয়া যায়নি।',
                'not-yourself': 'নিজের টু-ফ্যাক্টর বন্ধ করতে পাসওয়ার্ড ও কোড দিন।',
            },
        },
    },
};

/** The SMS the owner gets. Fixed text, not a template: a security notice is not the store's to reword or switch off. */
export const ALERT_SMS = {
    newDevice: {
        en: (name: string, device: string) =>
            `Security: ${name} signed in to your store admin on a new device (${device}). Not expected? Change the password and end their sessions.`,
        bn: (name: string, device: string) =>
            `নিরাপত্তা: ${name} নতুন ডিভাইস (${device}) থেকে আপনার দোকানের অ্যাডমিনে সাইন ইন করেছেন। আপনার জানা না থাকলে পাসওয়ার্ড বদলান এবং সেশন বন্ধ করুন।`,
    },
    locked: {
        en: (name: string, minutes: number) =>
            `Security: the admin account ${name} is locked for ${minutes} minutes after too many wrong sign-in tries.`,
        bn: (name: string, minutes: number) =>
            `নিরাপত্তা: বারবার ভুল সাইন-ইন চেষ্টার কারণে অ্যাডমিন অ্যাকাউন্ট ${name} ${minutes} মিনিটের জন্য লক করা হয়েছে।`,
    },
};
