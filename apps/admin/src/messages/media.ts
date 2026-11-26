import { asciiToBanglaDigits } from '@ecommbd/shared/text';

/**
 * The media library (roadmap phase 29): Products → Media library, the details of a picture, deleting
 * one that is in use, and the picker ("Upload new" or "From library") on the product form, the page
 * editor and sales pages. English and Bangla side by side: `mediaBn` must have every key
 * (TypeScript checks it).
 */

const n = (value: number) => asciiToBanglaDigits(String(value));

export const mediaEn = {
    title: 'Media library',
    description:
        'Every picture you have uploaded, in one place. Use one again on any product, page or sales page without uploading it again.',
    upload: 'Upload picture',
    uploaded: 'Picture uploaded.',
    tabsLabel: 'Which pictures',
    tabs: { all: 'All pictures', unused: 'Not used' },
    search: 'Search by file name or description',
    empty: 'No pictures yet',
    emptyBody: 'Pictures you upload for products, pages and sales pages show here.',
    emptyUnused: 'Every picture is used somewhere.',
    noResults: 'No picture matches your search.',
    usedIn: (count: number) =>
        count === 0 ? 'Not used' : count === 1 ? 'Used in 1 place' : `Used in ${count} places`,
    noDescription: 'No description',
    preparing: 'Being prepared',
    failed: 'Couldn’t be prepared',
    open: (name: string) => `Open ${name}`,
    details: 'Picture details',
    fileName: 'File name',
    fileSize: 'File size',
    dimensions: 'Size',
    pixels: (width: number, height: number) => `${width} × ${height} px`,
    uploadedAt: 'Uploaded',
    openFull: 'Open full size',
    descriptionTitle: 'Description (alt text)',
    descriptionHint:
        'Say what the picture shows. Shoppers who use a screen reader hear it, and search engines read it. The store shows it wherever the place has no description of its own.',
    descriptionBn: 'Description in Bangla',
    descriptionEn: 'Description in English',
    saveDescription: 'Save description',
    descriptionSaved: 'Description saved.',
    descriptionReadOnly: 'Your role can’t change descriptions.',
    whereUsed: 'Where it is used',
    notUsed: 'Not used anywhere yet.',
    kinds: {
        product: 'Product',
        category: 'Category',
        brand: 'Brand logo',
        review: 'Review photo',
        home: 'Home page',
        page: 'Page',
        salesPage: 'Sales page',
        systemPage: 'Store layout',
        savedSection: 'Saved section',
        storeLogo: 'Store logo',
        favicon: 'Browser icon',
        invoiceLogo: 'Invoice logo',
    } as Record<string, string>,
    delete: 'Delete picture',
    deleteTitle: 'Delete this picture?',
    deleteBody: 'It isn’t used anywhere. It can’t be brought back.',
    inUseTitle: 'This picture is in use',
    inUseBody: (count: number) =>
        count === 1
            ? 'Deleting it also takes it off this place. It can’t be brought back.'
            : `Deleting it also takes it off these ${count} places. It can’t be brought back.`,
    inUseConfirm: 'Remove everywhere and delete',
    logoTitle: 'This picture is a logo',
    logoBody:
        'It is your store logo, browser icon or invoice logo. Choose another logo in the settings first, then delete it.',
    deleted: 'Picture deleted.',
    fromLibrary: 'From library',
    uploadNew: 'Upload new',
    pickerTitle: 'Choose a picture',
    pickerDescription: 'Pictures you have already uploaded. Tap one to use it.',
    pickerEmpty: 'No pictures yet. Use “Upload new” instead.',
    use: (name: string) => `Use ${name}`,
};

export const mediaBn: typeof mediaEn = {
    title: 'ছবির লাইব্রেরি',
    description:
        'আপনার আপলোড করা সব ছবি এক জায়গায়। যেকোনো পণ্য, পেজ বা সেলস পেজে আবার আপলোড না করেই ব্যবহার করুন।',
    upload: 'ছবি আপলোড করুন',
    uploaded: 'ছবি আপলোড হয়েছে।',
    tabsLabel: 'কোন ছবি',
    tabs: { all: 'সব ছবি', unused: 'ব্যবহার হয়নি' },
    search: 'ফাইলের নাম বা বর্ণনা দিয়ে খুঁজুন',
    empty: 'এখনো কোনো ছবি নেই',
    emptyBody: 'পণ্য, পেজ ও সেলস পেজের জন্য আপলোড করা ছবি এখানে দেখাবে।',
    emptyUnused: 'সব ছবিই কোথাও না কোথাও ব্যবহার হচ্ছে।',
    noResults: 'খোঁজার সাথে মেলে এমন কোনো ছবি নেই।',
    usedIn: (count: number) => (count === 0 ? 'ব্যবহার হয়নি' : `${n(count)} জায়গায় ব্যবহার হচ্ছে`),
    noDescription: 'বর্ণনা নেই',
    preparing: 'তৈরি হচ্ছে',
    failed: 'তৈরি করা যায়নি',
    open: (name: string) => `${name} খুলুন`,
    details: 'ছবির তথ্য',
    fileName: 'ফাইলের নাম',
    fileSize: 'ফাইলের আকার',
    dimensions: 'মাপ',
    pixels: (width: number, height: number) => `${n(width)} × ${n(height)} পিক্সেল`,
    uploadedAt: 'আপলোডের সময়',
    openFull: 'পুরো ছবি খুলুন',
    descriptionTitle: 'ছবির বর্ণনা (alt text)',
    descriptionHint:
        'ছবিতে কী আছে লিখুন। স্ক্রিন রিডার ব্যবহার করেন এমন ক্রেতারা এটি শোনেন, সার্চ ইঞ্জিনও পড়ে। যেখানে আলাদা বর্ণনা নেই, স্টোর সেখানে এটিই দেখায়।',
    descriptionBn: 'বাংলায় বর্ণনা',
    descriptionEn: 'ইংরেজিতে বর্ণনা',
    saveDescription: 'বর্ণনা সেভ করুন',
    descriptionSaved: 'বর্ণনা সেভ হয়েছে।',
    descriptionReadOnly: 'আপনার রোল বর্ণনা বদলাতে পারে না।',
    whereUsed: 'কোথায় ব্যবহার হচ্ছে',
    notUsed: 'এখনো কোথাও ব্যবহার হয়নি।',
    kinds: {
        product: 'পণ্য',
        category: 'ক্যাটাগরি',
        brand: 'ব্র্যান্ডের লোগো',
        review: 'রিভিউয়ের ছবি',
        home: 'হোম পেজ',
        page: 'পেজ',
        salesPage: 'সেলস পেজ',
        systemPage: 'স্টোরের লেআউট',
        savedSection: 'সেভ করা সেকশন',
        storeLogo: 'স্টোরের লোগো',
        favicon: 'ব্রাউজারের আইকন',
        invoiceLogo: 'ইনভয়েসের লোগো',
    },
    delete: 'ছবি মুছুন',
    deleteTitle: 'ছবিটি মুছবেন?',
    deleteBody: 'ছবিটি কোথাও ব্যবহার হচ্ছে না। মুছলে আর ফেরানো যাবে না।',
    inUseTitle: 'এই ছবিটি ব্যবহার হচ্ছে',
    inUseBody: (count: number) =>
        count === 1
            ? 'মুছলে এই জায়গা থেকেও ছবিটি সরে যাবে। আর ফেরানো যাবে না।'
            : `মুছলে এই ${n(count)}টি জায়গা থেকেও ছবিটি সরে যাবে। আর ফেরানো যাবে না।`,
    inUseConfirm: 'সব জায়গা থেকে সরিয়ে মুছুন',
    logoTitle: 'এই ছবিটি একটি লোগো',
    logoBody:
        'এটি আপনার স্টোরের লোগো, ব্রাউজারের আইকন বা ইনভয়েসের লোগো। আগে সেটিংসে অন্য লোগো দিন, তারপর মুছুন।',
    deleted: 'ছবি মুছে ফেলা হয়েছে।',
    fromLibrary: 'লাইব্রেরি থেকে',
    uploadNew: 'নতুন আপলোড',
    pickerTitle: 'একটি ছবি বেছে নিন',
    pickerDescription: 'আগে আপলোড করা ছবি। যেটি চান সেটিতে চাপুন।',
    pickerEmpty: 'এখনো কোনো ছবি নেই। “নতুন আপলোড” দিয়ে ছবি দিন।',
    use: (name: string) => `${name} নিন`,
};
