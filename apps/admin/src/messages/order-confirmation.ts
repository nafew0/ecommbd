/**
 * Order confirmation services I (roadmap phase 28): the order limit per browser in Fake-order
 * protection, and the address check on the order page (a suggested district, thana and street for
 * an address that isn't on the lists). English and Bangla side by side: `orderConfirmationBn` must
 * have every key (TypeScript checks it).
 */

type AddressFixError =
    'NOT_FOUND' | 'NOT_EDITABLE' | 'COURIER_BOOKED' | 'INVALID_ADDRESS' | 'NOTHING_CHANGED';

export const orderConfirmationEn = {
    device: {
        maxOrders: 'Most website orders from one browser',
        maxOrdersHint:
            '0 means no limit. Counts orders from the same phone or computer, whatever number is typed.',
        windowHours: 'Within how many hours',
        windowHoursHint: 'From 1 to 168 (a week).',
        privacy:
            'Your privacy policy tells shoppers about this. If you wrote your own policy, add a line saying a device ID is kept to stop repeated fake orders, and is not shared or used for ads.',
    },
    address: {
        title: 'Check the address',
        description: 'This address isn’t on the district and thana lists, so couriers may not place it.',
        now: 'Now',
        suggested: 'Suggested',
        aiBadge: 'AI suggestion',
        confidence: {
            high: 'Sure',
            medium: 'Likely',
            low: 'Only a guess: check with the customer',
        },
        reasons: {
            districtGiven: 'District chosen with the order',
            districtNamed: 'District written in the address',
            districtSpelling: 'District written with a spelling mistake',
            districtFromThana: 'District found from the thana',
            thanaNamed: 'Thana written in the address',
            thanaSpelling: 'Thana written with a spelling mistake',
            thanaInSeveralDistricts: 'Several districts have a thana of this name',
            severalThanas: 'More than one thana is written',
            noThana: 'The thana isn’t clear: choose it',
            districtConflict: 'The thana is in another district than the one written',
            aiSuggestion: 'Suggested by an AI model, checked against the lists',
        } as Record<string, string>,
        noSuggestion: 'No place in this address was recognised. Choose the district and thana yourself.',
        noThana: 'Thana not chosen',
        use: 'Use this',
        edit: 'Edit, then save',
        choose: 'Choose district and thana',
        dismiss: 'Address is fine',
        keepsCharge: 'Only the address changes. The delivery charge stays as it is.',
        dialogTitle: 'Confirm the address',
        save: 'Save address',
        saved: 'Address updated.',
        dismissed: 'Address marked as checked.',
        errors: {
            NOT_FOUND: 'This order wasn’t found.',
            NOT_EDITABLE: 'This order can’t be changed any more.',
            COURIER_BOOKED: 'Cancel the courier booking first, then change the address.',
            INVALID_ADDRESS: 'Choose a district and one of its thanas, and write the address line.',
            NOTHING_CHANGED: 'Nothing changed.',
        } satisfies Record<AddressFixError, string>,
        historyFixed: 'Address changed',
        historyBy: {
            rules: 'from the suggestion',
            ai: 'from the AI suggestion',
            staff: 'typed by staff',
        } as Record<string, string>,
        historyDismissed: 'Address checked and kept as it was',
        filter: 'Address needs checking',
    },
};

export const orderConfirmationBn: typeof orderConfirmationEn = {
    device: {
        maxOrders: 'একটি ব্রাউজার থেকে সর্বোচ্চ ওয়েবসাইট অর্ডার',
        maxOrdersHint:
            '০ মানে কোনো সীমা নেই। একই ফোন বা কম্পিউটার থেকে আসা অর্ডার গোনা হয়, যে নম্বরই লেখা হোক।',
        windowHours: 'কত ঘণ্টার মধ্যে',
        windowHoursHint: '১ থেকে ১৬৮ (এক সপ্তাহ)।',
        privacy:
            'আপনার প্রাইভেসি নীতিতে ক্রেতাদের এটি জানানো আছে। নিজে নীতি লিখে থাকলে একটি লাইন যোগ করুন: বারবার ভুয়া অর্ডার ঠেকাতে একটি ডিভাইস আইডি রাখা হয়, যা কারও সাথে শেয়ার বা বিজ্ঞাপনে ব্যবহার হয় না।',
    },
    address: {
        title: 'ঠিকানা যাচাই করুন',
        description: 'এই ঠিকানা জেলা ও থানার তালিকায় নেই, তাই কুরিয়ার জায়গাটি না-ও চিনতে পারে।',
        now: 'এখন',
        suggested: 'প্রস্তাব',
        aiBadge: 'এআই-এর প্রস্তাব',
        confidence: {
            high: 'নিশ্চিত',
            medium: 'সম্ভবত',
            low: 'শুধু অনুমান: কাস্টমারের সাথে মিলিয়ে নিন',
        },
        reasons: {
            districtGiven: 'অর্ডারে জেলা বেছে নেওয়া ছিল',
            districtNamed: 'ঠিকানায় জেলার নাম লেখা আছে',
            districtSpelling: 'জেলার নাম বানান ভুলে লেখা',
            districtFromThana: 'থানা থেকে জেলা পাওয়া গেছে',
            thanaNamed: 'ঠিকানায় থানার নাম লেখা আছে',
            thanaSpelling: 'থানার নাম বানান ভুলে লেখা',
            thanaInSeveralDistricts: 'এই নামের থানা কয়েকটি জেলায় আছে',
            severalThanas: 'একাধিক থানার নাম লেখা আছে',
            noThana: 'থানা পরিষ্কার নয়: বেছে নিন',
            districtConflict: 'থানাটি লেখা জেলার নয়, অন্য জেলার',
            aiSuggestion: 'এআই মডেলের প্রস্তাব, তালিকার সাথে মিলিয়ে দেখা',
        },
        noSuggestion: 'এই ঠিকানায় কোনো জায়গা চেনা যায়নি। জেলা ও থানা নিজে বেছে নিন।',
        noThana: 'থানা বেছে নেওয়া হয়নি',
        use: 'এটি ব্যবহার করুন',
        edit: 'বদলে সেভ করুন',
        choose: 'জেলা ও থানা বেছে নিন',
        dismiss: 'ঠিকানা ঠিক আছে',
        keepsCharge: 'শুধু ঠিকানা বদলাবে। ডেলিভারি চার্জ আগের মতোই থাকবে।',
        dialogTitle: 'ঠিকানা নিশ্চিত করুন',
        save: 'ঠিকানা সেভ করুন',
        saved: 'ঠিকানা বদলানো হয়েছে।',
        dismissed: 'ঠিকানা যাচাই করা হয়েছে।',
        errors: {
            NOT_FOUND: 'অর্ডারটি পাওয়া যায়নি।',
            NOT_EDITABLE: 'এই অর্ডার আর বদলানো যাবে না।',
            COURIER_BOOKED: 'আগে কুরিয়ার বুকিং বাতিল করুন, তারপর ঠিকানা বদলান।',
            INVALID_ADDRESS: 'একটি জেলা ও সেই জেলার একটি থানা বেছে নিন, আর ঠিকানা লিখুন।',
            NOTHING_CHANGED: 'কিছু বদলায়নি।',
        },
        historyFixed: 'ঠিকানা বদলানো হয়েছে',
        historyBy: {
            rules: 'প্রস্তাব থেকে',
            ai: 'এআই-এর প্রস্তাব থেকে',
            staff: 'স্টাফ নিজে লিখেছেন',
        },
        historyDismissed: 'ঠিকানা যাচাই করে আগের মতো রাখা হয়েছে',
        filter: 'ঠিকানা যাচাই করতে হবে',
    },
};
