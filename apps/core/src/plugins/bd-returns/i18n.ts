/** Refusals of return actions, in the request's language (`message.bd-returns.<code>`). */
const en = {
    'order-not-found': 'This order was not found',
    'return-not-found': 'This return was not found',
    'not-shipped': 'Only a shipped order can be partly delivered',
    'one-parcel': 'This order went out in more than one parcel. Record its delivery in the support Dashboard',
    'invalid-lines': 'Check the quantities: they must be whole numbers within what was sent',
    'nothing-kept': 'The customer kept nothing: mark the order returned instead',
    'everything-kept': 'The customer kept everything: mark the order delivered instead',
    'invalid-amount': 'Enter the amount in whole taka',
    'amount-too-large': 'The amount is more than the order total',
    'already-changed': 'This order has changed since you opened it. Reload and try again',
    'not-delivered': 'Only a delivered order can have items returned',
    'nothing-to-return': 'Choose at least one item to return',
    'confirm-required': 'Confirm that the goods came back',
    'return-window': 'The return window has passed. Confirm to accept this return anyway',
    'late-reason-required': 'The return window has passed: write why you are accepting this return',
    'late-reason-too-long': 'The reason for a late return is too long',
    'refund-too-large': 'The refund is more than the customer paid',
    'refund-failed': 'The refund could not be recorded',
    'invalid-reason': 'Choose why it came back',
    'note-too-long': 'The note is too long',
    'invalid-split': 'For every item, restocked plus damaged must equal what came back',
    'invalid-charge': 'Enter the return charge in whole taka',
    'not-exchangeable': 'An exchange can be made for a delivered or returned order',
    'address-missing': "The original order's address is incomplete. Create the new order by hand",
};

const bn: typeof en = {
    'order-not-found': 'এই অর্ডার পাওয়া যায়নি',
    'return-not-found': 'এই ফেরত পাওয়া যায়নি',
    'not-shipped': 'শুধু পাঠানো অর্ডার আংশিক ডেলিভারি করা যায়',
    'one-parcel': 'এই অর্ডার একাধিক পার্সেলে গেছে। সাপোর্ট ড্যাশবোর্ডে এর ডেলিভারি লিখুন',
    'invalid-lines': 'পরিমাণ দেখুন: পূর্ণ সংখ্যা হতে হবে এবং যা পাঠানো হয়েছে তার মধ্যে',
    'nothing-kept': 'কাস্টমার কিছুই রাখেননি: অর্ডারটি ফেরত হিসেবে চিহ্নিত করুন',
    'everything-kept': 'কাস্টমার সব রেখেছেন: অর্ডারটি ডেলিভারি হিসেবে চিহ্নিত করুন',
    'invalid-amount': 'টাকার অঙ্ক পূর্ণ টাকায় লিখুন',
    'amount-too-large': 'অঙ্কটি অর্ডারের মোটের চেয়ে বেশি',
    'already-changed': 'আপনি খোলার পর অর্ডারটি বদলেছে। আবার লোড করে চেষ্টা করুন',
    'not-delivered': 'শুধু ডেলিভারি হওয়া অর্ডারের পণ্য ফেরত নেওয়া যায়',
    'nothing-to-return': 'অন্তত একটি পণ্য বেছে নিন',
    'confirm-required': 'পণ্য ফেরত এসেছে তা নিশ্চিত করুন',
    'return-window': 'ফেরতের সময় পার হয়ে গেছে। তবুও নিতে চাইলে নিশ্চিত করুন',
    'late-reason-required': 'ফেরতের সময় পার হয়ে গেছে: কেন ফেরত নিচ্ছেন লিখুন',
    'late-reason-too-long': 'দেরিতে ফেরতের কারণটি বেশি বড়',
    'refund-too-large': 'রিফান্ড কাস্টমারের দেওয়া টাকার চেয়ে বেশি',
    'refund-failed': 'রিফান্ড লেখা যায়নি',
    'invalid-reason': 'কেন ফেরত এসেছে বেছে নিন',
    'note-too-long': 'নোটটি বেশি বড়',
    'invalid-split': 'প্রতিটি পণ্যে স্টকে ফেরত ও নষ্ট মিলে ফেরত আসা পরিমাণের সমান হতে হবে',
    'invalid-charge': 'ফেরত চার্জ পূর্ণ টাকায় লিখুন',
    'not-exchangeable': 'ডেলিভারি হওয়া বা ফেরত আসা অর্ডারের এক্সচেঞ্জ করা যায়',
    'address-missing': 'আগের অর্ডারের ঠিকানা অসম্পূর্ণ। নতুন অর্ডারটি হাতে তৈরি করুন',
};

const wrap = (messages: typeof en) => ({ message: { 'bd-returns': messages } });

export const returnTranslations = { en: wrap(en), bn: wrap(bn) };
export type ReturnMessage = keyof typeof en;
