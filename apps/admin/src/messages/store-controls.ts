/**
 * Store controls (roadmap phase 27): Online store → Store status (maintenance mode, the staff
 * preview link, hiding from search engines), the warning on the home page, VAT and the invoice
 * logo in the invoice settings, the storefront switches in the theme, and the reason for a late
 * return. English and Bangla side by side: `storeControlsBn` must have every key (TypeScript checks
 * it).
 */

export const storeControlsEn = {
    status: {
        title: 'Store status',
        description: 'Close the store for a while, or keep it out of search engines.',
        maintenance: 'Maintenance mode',
        maintenanceHint:
            'Shoppers see a “We’ll be back soon” page instead of the store, the cart and checkout included. Search engines are asked to come back later, so your pages keep their place.',
        maintenanceSwitch: 'Close the store for maintenance',
        maintenanceOn:
            'Your store is closed. Shoppers see the “We’ll be back soon” page and can’t order from the store.',
        message: 'Message for shoppers',
        messageHint:
            'Optional. Empty: “We are working on the shop right now. Please come back a little later.”',
        messageBn: 'Message in Bangla',
        messageEn: 'Message in English',
        backBy: 'Back by',
        backByHint: 'Optional, Bangladesh time. Shown on the page and told to search engines.',
        preview: 'Staff preview link',
        previewHint:
            'Open this link to see the live store while it is closed. It works for 12 hours in that browser. Share it with your staff only.',
        previewNone: 'There is no preview link yet.',
        previewMake: 'Make a link',
        previewOpen: 'Open',
        previewRenew: 'Make a new link',
        previewRenewTitle: 'Make a new preview link?',
        previewRenewBody: 'The old link stops working at once, also in browsers that already opened it.',
        previewRenewed: 'New preview link made. The old one no longer works.',
        search: 'Search engines',
        searchHint: 'Google and other search engines show your store in their results.',
        searchSwitch: 'Hide the store from search engines',
        searchSwitchHint:
            'Every page asks search engines not to show it, and robots.txt asks them not to visit. Takes effect within a minute.',
        searchOn:
            'Your store is hidden from search engines: new shoppers can’t find it on Google. Turn this off when the store is ready.',
        open: 'Open',
        closed: 'Closed',
        hidden: 'Hidden from search',
        saved: 'Store status saved. The store follows within a minute.',
        readOnly: 'Only the owner can close, open or hide the store.',
    },
    home: {
        closed: 'Your store is closed for maintenance. Shoppers can’t see it or order.',
        hidden: 'Your store is hidden from search engines.',
        manage: 'Store status',
    },
    print: {
        vat: 'VAT',
        vatPercent: 'VAT rate (%)',
        vatHint:
            'Your prices include VAT. Invoices show how much of the products’ price is VAT; delivery is not counted. 0: no VAT line.',
        invoiceLogo: 'Invoice logo',
        invoiceLogoHint:
            'Optional. A logo for printed invoices only, such as a black-and-white one. Empty: your store logo.',
    },
    theme: {
        shop: 'Cart and pages',
        afterAdd: 'After “Add to cart”',
        afterAddOptions: { drawer: 'Open the cart drawer', page: 'Go to the cart page' } as Record<
            string,
            string
        >,
        breadcrumbs: 'Show the page path',
        breadcrumbsHint: 'The “Home / Category / Product” line above products and categories.',
        backToTop: 'Back-to-top button',
        backToTopHint: 'A small button on long pages that takes shoppers back to the top.',
    },
    returns: {
        lateReason: 'Why are you accepting it late?',
        lateReasonHint: 'Required. It is written in the order’s timeline.',
    },
};

export const storeControlsBn: typeof storeControlsEn = {
    status: {
        title: 'স্টোরের অবস্থা',
        description: 'কিছুক্ষণের জন্য স্টোর বন্ধ রাখুন, বা সার্চ ইঞ্জিন থেকে লুকিয়ে রাখুন।',
        maintenance: 'মেইনটেন্যান্স মোড',
        maintenanceHint:
            'স্টোরের বদলে ক্রেতারা “শিগগিরই ফিরছি” পেজ দেখবেন, কার্ট আর চেকআউটেও। সার্চ ইঞ্জিনকে পরে আসতে বলা হয়, তাই আপনার পেজগুলোর জায়গা ঠিক থাকে।',
        maintenanceSwitch: 'মেইনটেন্যান্সের জন্য স্টোর বন্ধ রাখুন',
        maintenanceOn:
            'আপনার স্টোর এখন বন্ধ। ক্রেতারা “শিগগিরই ফিরছি” পেজ দেখছেন, স্টোর থেকে অর্ডার করতে পারছেন না।',
        message: 'ক্রেতাদের জন্য বার্তা',
        messageHint: 'ঐচ্ছিক। খালি রাখলে দেখাবে: “এখন দোকানে কাজ চলছে। একটু পরে আবার আসুন।”',
        messageBn: 'বার্তা (বাংলায়)',
        messageEn: 'বার্তা (ইংরেজিতে)',
        backBy: 'কখন খুলবে',
        backByHint: 'ঐচ্ছিক, বাংলাদেশ সময়ে। পেজে দেখাবে, সার্চ ইঞ্জিনকেও জানানো হবে।',
        preview: 'স্টাফ প্রিভিউ লিংক',
        previewHint:
            'স্টোর বন্ধ থাকার সময় লাইভ স্টোর দেখতে এই লিংক খুলুন। সেই ব্রাউজারে ১২ ঘণ্টা কাজ করবে। শুধু আপনার স্টাফদের দিন।',
        previewNone: 'এখনো কোনো প্রিভিউ লিংক নেই।',
        previewMake: 'লিংক তৈরি করুন',
        previewOpen: 'খুলুন',
        previewRenew: 'নতুন লিংক তৈরি করুন',
        previewRenewTitle: 'নতুন প্রিভিউ লিংক তৈরি করবেন?',
        previewRenewBody: 'পুরোনো লিংক সঙ্গে সঙ্গে বন্ধ হয়ে যাবে, যে ব্রাউজারে আগে খোলা হয়েছে সেখানেও।',
        previewRenewed: 'নতুন প্রিভিউ লিংক তৈরি হয়েছে। পুরোনোটি আর কাজ করবে না।',
        search: 'সার্চ ইঞ্জিন',
        searchHint: 'গুগল ও অন্য সার্চ ইঞ্জিন তাদের ফলাফলে আপনার স্টোর দেখায়।',
        searchSwitch: 'সার্চ ইঞ্জিন থেকে স্টোর লুকিয়ে রাখুন',
        searchSwitchHint:
            'প্রতিটি পেজ সার্চ ইঞ্জিনকে এটি না দেখাতে বলবে, আর robots.txt আসতে নিষেধ করবে। এক মিনিটের মধ্যে কার্যকর হয়।',
        searchOn:
            'আপনার স্টোর সার্চ ইঞ্জিন থেকে লুকানো: নতুন ক্রেতারা গুগলে খুঁজে পাবেন না। স্টোর তৈরি হলে এটি বন্ধ করুন।',
        open: 'খোলা',
        closed: 'বন্ধ',
        hidden: 'সার্চে লুকানো',
        saved: 'স্টোরের অবস্থা সেভ হয়েছে। এক মিনিটের মধ্যে স্টোরে দেখা যাবে।',
        readOnly: 'শুধু মালিক স্টোর বন্ধ করতে, খুলতে বা লুকাতে পারেন।',
    },
    home: {
        closed: 'আপনার স্টোর মেইনটেন্যান্সের জন্য বন্ধ। ক্রেতারা দেখতে বা অর্ডার করতে পারছেন না।',
        hidden: 'আপনার স্টোর সার্চ ইঞ্জিন থেকে লুকানো।',
        manage: 'স্টোরের অবস্থা',
    },
    print: {
        vat: 'ভ্যাট',
        vatPercent: 'ভ্যাটের হার (%)',
        vatHint:
            'আপনার দামে ভ্যাট ধরা আছে। ইনভয়েসে পণ্যের দামের মধ্যে কত ভ্যাট তা দেখাবে; ডেলিভারি চার্জ ধরা হয় না। ০ হলে ভ্যাটের লাইন থাকবে না।',
        invoiceLogo: 'ইনভয়েসের লোগো',
        invoiceLogoHint:
            'ঐচ্ছিক। শুধু প্রিন্ট করা ইনভয়েসের জন্য আলাদা লোগো, যেমন সাদা-কালো। খালি রাখলে স্টোরের লোগো।',
    },
    theme: {
        shop: 'কার্ট ও পেজ',
        afterAdd: '“কার্টে যোগ করুন” চাপার পর',
        afterAddOptions: { drawer: 'কার্ট ড্রয়ার খুলবে', page: 'কার্ট পেজে যাবে' },
        breadcrumbs: 'পেজের পথ দেখান',
        breadcrumbsHint: 'পণ্য ও ক্যাটাগরির ওপরে “হোম / ক্যাটাগরি / পণ্য” লাইন।',
        backToTop: 'ওপরে যাওয়ার বাটন',
        backToTopHint: 'লম্বা পেজে একটি ছোট বাটন, চাপলে পেজের শুরুতে ফিরে যায়।',
    },
    returns: {
        lateReason: 'দেরিতে কেন ফেরত নিচ্ছেন?',
        lateReasonHint: 'লিখতেই হবে। অর্ডারের টাইমলাইনে লেখা থাকবে।',
    },
};
