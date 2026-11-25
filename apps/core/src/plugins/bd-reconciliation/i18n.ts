/** Refusals of reconciliation actions, in the request's language (`message.bd-reconciliation.<code>`). */
const en = {
    'not-found': 'This was not found',
    'no-file': 'Choose one CSV file',
    'cod-account': 'Choose the cash on delivery account first (Accounts → Settings): the payout leaves it',
    'same-account': 'Choose the bank or cash account the payout arrived in, not the cash on delivery account',
    'already-posted': 'This statement is already posted to the accounts',
    'invalid-decision': 'Choose disputed, resolved or written off',
    'note-required': 'Write a note',
    'note-too-long': 'The note is too long',
    'invalid-status': 'Choose a claim status',
    'invalid-amount': 'Enter the amount in whole taka',
    'no-booking': 'No courier parcel was found for this order',
};

const bn: typeof en = {
    'not-found': 'এটি পাওয়া যায়নি',
    'no-file': 'একটি CSV ফাইল বেছে নিন',
    'cod-account': 'আগে ক্যাশ অন ডেলিভারির অ্যাকাউন্ট বেছে নিন (হিসাব → সেটিংস): পেআউট সেখান থেকে যাবে',
    'same-account':
        'পেআউট যে ব্যাংক বা ক্যাশ অ্যাকাউন্টে এসেছে সেটি বেছে নিন, ক্যাশ অন ডেলিভারির অ্যাকাউন্ট নয়',
    'already-posted': 'এই স্টেটমেন্ট আগেই হিসাবে তোলা হয়েছে',
    'invalid-decision': 'বিরোধ, সমাধান বা বাদ দেওয়া বেছে নিন',
    'note-required': 'একটি নোট লিখুন',
    'note-too-long': 'নোটটি বেশি বড়',
    'invalid-status': 'ক্লেইমের অবস্থা বেছে নিন',
    'invalid-amount': 'টাকার অঙ্ক পূর্ণ টাকায় লিখুন',
    'no-booking': 'এই অর্ডারের কোনো কুরিয়ার পার্সেল পাওয়া যায়নি',
};

export const reconciliationTranslations = {
    en: { message: { 'bd-reconciliation': en } },
    bn: { message: { 'bd-reconciliation': bn } },
};
