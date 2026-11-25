/** Bulk edit and CSV messages (`message.bd-bulk.<key>`) in English and Bangla. Terms follow docs/glossary.md. */
const en = {
    nothing: 'There is nothing to save.',
    'too-many': 'Too many changes at once. Save 500 or fewer at a time.',
    duplicate: 'The same product is in the changes twice.',
    'undo-not-last': 'Only the last bulk change can be undone, and only once.',
    'no-file': 'Choose one CSV file.',
    'import-missing': 'This import is no longer waiting. Upload the file again.',
    'import-nothing': 'This file changes nothing: every line is the same as now or has a problem.',
    'import-busy': 'Another import is still running. Wait for it to finish.',
    'import-queue': 'The import could not be started. Please try again.',
};

const bn: typeof en = {
    nothing: 'সেভ করার মতো কিছু নেই।',
    'too-many': 'একসাথে অনেক বেশি পরিবর্তন। একবারে ৫০০ বা তার কম সেভ করুন।',
    duplicate: 'পরিবর্তনের মধ্যে একই পণ্য দুইবার আছে।',
    'undo-not-last': 'শুধু সর্বশেষ বাল্ক পরিবর্তনটি ফিরিয়ে নেওয়া যায়, এবং একবারই।',
    'no-file': 'একটি CSV ফাইল বেছে নিন।',
    'import-missing': 'এই ইমপোর্টটি আর অপেক্ষায় নেই। ফাইলটি আবার আপলোড করুন।',
    'import-nothing': 'এই ফাইলে বদলানোর কিছু নেই: প্রতিটি লাইন এখনকার মতোই, অথবা তাতে সমস্যা আছে।',
    'import-busy': 'আরেকটি ইমপোর্ট এখনো চলছে। সেটি শেষ হওয়া পর্যন্ত অপেক্ষা করুন।',
    'import-queue': 'ইমপোর্ট শুরু করা যায়নি। আবার চেষ্টা করুন।',
};

export const bulkTranslations = {
    en: { message: { 'bd-bulk': en } },
    bn: { message: { 'bd-bulk': bn } },
};
