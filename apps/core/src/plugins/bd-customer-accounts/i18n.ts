import type { AccountErrorCode } from './constants';

/** Shopper account messages in English and Bangla (`message.bd-customer-accounts.<code>`). */
const en: Record<AccountErrorCode, string> = {
    INVALID_PHONE: 'Enter a Bangladeshi mobile number, like 01712345678.',
    COOLDOWN: 'Please wait a minute before asking for a new code.',
    DAILY_LIMIT: 'No more codes can be sent to this number today. Message the store on WhatsApp for help.',
    RATE_LIMITED: 'Too many tries. Please wait a few minutes and try again.',
    SMS_UNAVAILABLE: 'We can’t send codes right now. Message the store on WhatsApp for help.',
    NO_CODE: 'Ask for a code first.',
    EXPIRED: 'This code has expired. Ask for a new one.',
    WRONG_CODE: 'That code isn’t right. Check the SMS and try again.',
    TOO_MANY_ATTEMPTS: 'Too many wrong codes. Ask for a new one.',
    NOT_SIGNED_IN: 'Please sign in first.',
    PHONE_TAKEN: 'This number belongs to another account. Contact the store to move it.',
    SAME_PHONE: 'That is already your number.',
    NEEDS_PHONE: 'Add your mobile number to your account first.',
    WRONG_PASSWORD: 'The password isn’t right.',
    PASSWORD_TOO_SHORT: 'Use at least 8 characters.',
    PASSWORD_TOO_LONG: 'Use at most 128 characters.',
    PASSWORD_TOO_COMMON: 'This password is too common. Choose a harder one.',
    CURRENT_PASSWORD_REQUIRED: 'Enter your current password, or sign in again with a code first.',
    WRONG_ORDER_NUMBER: 'That isn’t one of the earlier orders on this number.',
    NOTHING_HIDDEN: 'No earlier orders are hidden.',
    NOT_AVAILABLE: 'This isn’t available. Sign in with your mobile number instead.',
};

const bn: Record<AccountErrorCode, string> = {
    INVALID_PHONE: 'একটি বাংলাদেশি মোবাইল নম্বর লিখুন, যেমন 01712345678।',
    COOLDOWN: 'নতুন কোডের জন্য এক মিনিট অপেক্ষা করুন।',
    DAILY_LIMIT: 'আজ এই নম্বরে আর কোড পাঠানো যাবে না। সাহায্যের জন্য স্টোরকে হোয়াটসঅ্যাপে মেসেজ দিন।',
    RATE_LIMITED: 'অনেকবার চেষ্টা করা হয়েছে। কয়েক মিনিট পরে আবার চেষ্টা করুন।',
    SMS_UNAVAILABLE: 'এখন কোড পাঠানো যাচ্ছে না। সাহায্যের জন্য স্টোরকে হোয়াটসঅ্যাপে মেসেজ দিন।',
    NO_CODE: 'আগে একটি কোড চান।',
    EXPIRED: 'কোডের মেয়াদ শেষ। নতুন কোড চান।',
    WRONG_CODE: 'কোডটি সঠিক নয়। এসএমএস দেখে আবার চেষ্টা করুন।',
    TOO_MANY_ATTEMPTS: 'অনেকবার ভুল কোড দেওয়া হয়েছে। নতুন কোড চান।',
    NOT_SIGNED_IN: 'আগে লগইন করুন।',
    PHONE_TAKEN: 'এই নম্বরটি অন্য একটি অ্যাকাউন্টের। নম্বর সরাতে স্টোরের সাথে যোগাযোগ করুন।',
    SAME_PHONE: 'এটি আগে থেকেই আপনার নম্বর।',
    NEEDS_PHONE: 'আগে আপনার অ্যাকাউন্টে মোবাইল নম্বর যোগ করুন।',
    WRONG_PASSWORD: 'পাসওয়ার্ড সঠিক নয়।',
    PASSWORD_TOO_SHORT: 'কমপক্ষে ৮টি অক্ষর দিন।',
    PASSWORD_TOO_LONG: 'সর্বোচ্চ ১২৮টি অক্ষর দিন।',
    PASSWORD_TOO_COMMON: 'এই পাসওয়ার্ড খুব সাধারণ। আরও কঠিন একটি বেছে নিন।',
    CURRENT_PASSWORD_REQUIRED: 'বর্তমান পাসওয়ার্ড দিন, অথবা আগে কোড দিয়ে আবার লগইন করুন।',
    WRONG_ORDER_NUMBER: 'এটি এই নম্বরের আগের কোনো অর্ডার নয়।',
    NOTHING_HIDDEN: 'আগের কোনো অর্ডার লুকানো নেই।',
    NOT_AVAILABLE: 'এটি চালু নেই। মোবাইল নম্বর দিয়ে লগইন করুন।',
};

export const accountTranslations = {
    en: { message: { 'bd-customer-accounts': en } },
    bn: { message: { 'bd-customer-accounts': bn } },
};
