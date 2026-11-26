import { asciiToBanglaDigits } from '@ecommbd/shared/text';

/**
 * Marketing integrations and product feeds (roadmap phase 31): Marketing → TikTok and Google
 * (TikTok, Google Analytics 4, Google Tag Manager, the event log) and Marketing → Product feeds.
 * English and Bangla side by side: `marketingTrackingBn` must have every key (TypeScript checks
 * it). Product names stay in Latin letters in Bangla too.
 */

const n = (value: number) => asciiToBanglaDigits(String(value));

export const marketingTrackingEn = {
    /** One line on the Meta tracking screen, under the Purchase trigger. */
    metaTriggerNote: 'This choice also applies to TikTok and Google Analytics.',
    metaTriggerLink: 'TikTok and Google settings',
    tracking: {
        title: 'TikTok and Google tracking',
        description:
            'Send your store’s visits and orders to TikTok ads and Google Analytics, and load Google Tag Manager if you use it.',
        saved: 'Tracking settings saved',
        noKeyring: 'Tokens and secrets can’t be saved yet: the server needs SECRETS_KEYRING (ask support).',
        saveIdFirst: 'Save the settings first. Then you can add this here.',
        secretSavedBadge: 'Saved',
        secretMissingBadge: 'Not saved',
        secretErrors: {
            target: 'Save the ID above first.',
            secret: 'This doesn’t look right. Copy it again and paste it whole, with no spaces.',
            keyring: 'It can’t be saved yet: the server needs SECRETS_KEYRING (ask support).',
            platform: 'Something went wrong. Please try again.',
        } as Record<string, string>,
        sendTest: 'Send test event',
        testErrors: {
            off: 'Enter the ID and save first.',
            noSecret: 'Save the token or secret first.',
            noTestCode: 'Enter a test event code under More options and save first.',
        } as Record<string, string>,
        purchaseNote:
            'Purchase is sent when the order reaches the step you chose on the Meta tracking screen (placed, confirmed or delivered). The Purchase value and the phone-order choice come from there too.',
        purchaseLink: 'Change it on Meta tracking',
        tiktok: {
            title: 'TikTok',
            description:
                'TikTok ads learn from your visits and orders: the Pixel in the browser, and the Events API from the server (it still works with ad blockers).',
            enabled: 'Send events to TikTok',
            pixelCode: 'Pixel code',
            pixelCodeHint:
                'From TikTok Ads Manager → Tools → Events → your Pixel. About 20 capital letters and digits, like CUSG5HBC77UD11VVRQEG.',
            browserPixel: 'Also load TikTok’s Pixel script in the browser',
            browserPixelHint:
                'The same events, sent twice and counted once. Off: the server sends everything. Keep “Automatic Advanced Matching” off in TikTok Events Manager, or TikTok’s script reads what shoppers type at checkout.',
            token: 'Events API access token',
            tokenHint:
                'From Events Manager → your Pixel → Settings → Events API → Generate access token. Never shown again once saved.',
            tokenSaved: 'Token saved',
            tokenMissing: 'No token yet: the server can’t send events to TikTok.',
            saveToken: 'Save token',
            moreSummary: 'Test event code',
            testCode: 'Test event code',
            testCodeHint: 'From Events Manager → Test events. Clear it when you’re done testing.',
            testNeedsCode:
                'A test event needs a test event code (under More options): without one it would count as a real visit in your ads data.',
            testOk: 'TikTok received the test event. You’ll see it in Events Manager → Test events in a moment.',
            testFailed: (message: string) => `TikTok refused the test event: ${message}`,
            testUnreachable: 'TikTok couldn’t be reached. Please try again in a little while.',
            holds: {
                token: (target: string, message: string) =>
                    `TikTok refused the access token of Pixel ${target} (${message}). Nothing is sent to TikTok until you save a new token below; its events wait up to 7 days.`,
                pixel: (target: string, message: string) =>
                    `TikTok refused Pixel ${target} (${message}). Check the Pixel code, and that the token was made for this Pixel, then save the token again. Nothing is sent to TikTok until then; its events wait up to 7 days.`,
            } as Record<string, (target: string, message: string) => string>,
            version: (version: string) => `TikTok Events API ${version}`,
        },
        ga4: {
            title: 'Google Analytics 4',
            description:
                'See visits, product views and carts in Google Analytics. Each order’s purchase is sent once, from the server.',
            enabled: 'Send data to Google Analytics',
            measurementId: 'Measurement ID',
            measurementIdHint:
                'From Google Analytics → Admin → Data streams → your web stream. It starts with G-, like G-AB12CD34EF.',
            browserTag: 'Load Google’s tag (gtag) in the browser',
            browserTagHint:
                'It sends page views, product views and carts. It never sends the purchase: the server does, once per order, so nothing is counted twice.',
            secret: 'Measurement Protocol API secret',
            secretHint:
                'From Admin → Data streams → your stream → Measurement Protocol API secrets → Create. Never shown again once saved.',
            secretSaved: 'API secret saved',
            secretMissing: 'No API secret yet: the server can’t send purchases to Google Analytics.',
            saveSecret: 'Save API secret',
            lateNote:
                'If Purchase is sent on "confirmed" or "delivered", it often reaches Google more than 24 hours after the visit. Google still counts the sale, but shows it without a source (which ad or site the buyer came from).',
            testOk: 'Google says the test purchase is well formed. Nothing was recorded. This checks the event, not the API secret: Google never says when a secret is wrong. To be sure, place a real order and look in Google Analytics → Realtime.',
            testInvalid: 'Google found problems in the test purchase:',
            testFailed: (message: string) => `Google couldn’t check the test purchase: ${message}`,
            testUnreachable: 'Google couldn’t be reached. Please try again in a little while.',
            holds: {
                token: (target: string, message: string) =>
                    `Google refused the request for ${target} (${message}). Nothing is sent to Google Analytics until you save the API secret again below; purchases wait up to 72 hours.`,
            } as Record<string, (target: string, message: string) => string>,
        },
        gtm: {
            title: 'Google Tag Manager',
            description: 'Only if you already manage your tags in GTM. Most stores don’t need it.',
            enabled: 'Load Google Tag Manager on the store',
            containerId: 'Container ID',
            containerIdHint:
                'From Tag Manager, at the top of your workspace. It starts with GTM-, like GTM-AB12CD3.',
            speedTitle: 'GTM can slow your store down',
            speed: 'Every tag in your container loads more scripts on the shopper’s phone. A slow store sells less. Keep only the tags you really use, and check your store’s speed after turning this on.',
            rulesTitle: 'What works and what doesn’t',
            ruleInline:
                'Tags with their own code (Custom HTML tags) are blocked by your store’s security policy. Google’s ready-made tags work.',
            ruleDomains: 'If a tag loads files from another website, add that website’s domain under',
            ruleDomainsLink: 'Custom scripts → Allowed domains',
            ruleDouble:
                'Don’t add a GA4 purchase tag in GTM: the server already sends each purchase, so it would be counted twice.',
        },
        log: {
            title: 'Event log',
            kept: 'Browser events are kept for 7 days and purchases for 90 days.',
            empty: 'No events yet.',
            platform: 'Platform',
            allPlatforms: 'TikTok and Google',
            platforms: { tiktok: 'TikTok', ga4: 'Google Analytics' } as Record<string, string>,
            event: 'Event',
            all: 'All events',
            status: 'Status',
            allStatuses: 'All statuses',
            statuses: { queued: 'Waiting', sent: 'Sent', failed: 'Failed', skipped: 'Skipped' } as Record<
                string,
                string
            >,
            sources: { browser: 'Browser', server: 'Server', test: 'Test' } as Record<string, string>,
            order: 'Order number',
            details: 'Details',
            payload:
                'What was sent: phone, email and customer ID hashed; the platform’s own cookie IDs and the page address as they are',
            response: 'The platform’s answer',
            attempts: (count: number) => `Tried ${count} times`,
            errors: {
                tooOld: 'Too old: the platform no longer accepts it',
                backlog: 'Too many events were waiting: older ones were dropped',
            } as Record<string, string>,
            previous: 'Previous',
            next: 'Next',
            range: (from: number, to: number, total: number) => `${from}–${to} of ${total}`,
        },
    },
    feeds: {
        title: 'Product feeds',
        description:
            'A link that Meta and Google read to learn your products, prices and stock. Needed for catalog ads that show each shopper the products they looked at.',
        saved: 'Product feed settings saved',
        enabled: 'Make product feeds',
        enabledHint: 'Off: the links stop working.',
        access: 'Who can open the links',
        accessOptions: {
            private: 'Only those with the secret link (recommended)',
            public: 'Anyone',
        } as Record<string, string>,
        accessHints: {
            private: 'The link has a secret part. Give it only to Meta and Google.',
            public: 'A plain link with no secret. Other websites can read your product list and prices too.',
        } as Record<string, string>,
        kinds: { meta: 'Meta catalog (Facebook and Instagram)', google: 'Google Merchant Center' } as Record<
            string,
            string
        >,
        link: 'Feed link',
        copy: 'Copy link',
        copied: 'Link copied',
        noAddress: 'There is no link yet: the store’s public address isn’t set on the server (ask support).',
        builtAt: 'Last made',
        notBuilt: 'Not made yet',
        firstBuild: 'The first file is made within about 10 minutes. Press "Rebuild now" to make it at once.',
        items: 'Items in the file',
        itemCount: (count: number) => `${count}`,
        size: 'File size',
        state: 'Status',
        states: {
            building: 'Being rebuilt',
            dirty: 'Changes waiting',
            ready: 'Up to date',
            none: 'Not made yet',
        } as Record<string, string>,
        dirtyHint: 'Your products changed. The file is rebuilt within about 10 minutes.',
        error: (message: string, when: string) =>
            `The last rebuild failed (${when}): ${message}. The last good file is still served.`,
        rebuild: 'Rebuild now',
        rebuildOutcomes: {
            built: 'The feeds are rebuilt.',
            off: 'Product feeds are off. Turn them on and save first.',
            busy: 'A rebuild is already running. Look again in a minute.',
            failed: 'The rebuild failed. The last good file is still served.',
            running: 'Still rebuilding: a large catalog takes a while. This page updates by itself.',
        } as Record<string, string>,
        newLink: 'New secret link',
        newLinkSummary: 'If the link reached the wrong hands',
        newLinkHint:
            'Use this if the link reached someone it shouldn’t have. The old links stop working at once, so you must replace them in Meta and Google.',
        newLinkConfirm: {
            title: 'Make a new secret link?',
            body: 'The old links stop working at once. You must put the new link in Meta Commerce Manager and Google Merchant Center, or they will stop updating your products.',
            confirm: 'Make new link',
        },
        newLinkDone: 'New links made. Replace the old ones in Meta and Google.',
        googleNote:
            'Bangladesh is not yet on Google Merchant Center’s country list, so Google may not accept this feed today. It is ready for when Google opens it.',
        excluded: {
            title: 'Products left out',
            none: 'Every product with a picture and a price is in the feeds.',
            summary: (count: number) => `${count} items left out`,
            intro: 'Meta and Google refuse products with no picture or no price, so these are left out. Fix them and they join the feed by themselves.',
            reasons: { noImage: 'No picture', noPrice: 'No price' } as Record<string, string>,
            total: (shown: number, total: number) =>
                `Showing the first ${shown} products. ${total} items (variations counted one by one) are left out in all.`,
        },
        how: {
            title: 'How the feeds work',
            summary: 'What is in the file, and when it updates',
            stock: 'Out-of-stock products stay in the feed, marked "out of stock", so their ads pause and come back by themselves.',
            disabled: 'Products you turned off are left out.',
            update: 'After you change a product, the feed updates within about 10 minutes. It is also rebuilt every night.',
            variants: 'Each variation (size, colour) is its own item, grouped under its product.',
        },
        metaSteps: {
            title: 'How to add this to Meta Commerce Manager',
            summary: '5 steps, once',
            steps: [
                'Open Meta Commerce Manager and choose your catalog (or create one: type "Ecommerce").',
                'Go to Data sources → Add items → Data feed.',
                'Choose "Scheduled feed" and paste the Meta catalog link from this page.',
                'Set it to update every hour (or every day), and choose BDT as the currency.',
                'Save. Meta reads the file and shows any problems under Data sources → Issues.',
            ],
        },
    },
};

export const marketingTrackingBn: typeof marketingTrackingEn = {
    metaTriggerNote: 'এই পছন্দ TikTok ও Google Analytics এর জন্যও কাজ করে।',
    metaTriggerLink: 'TikTok ও Google এর সেটিংস',
    tracking: {
        title: 'TikTok ও Google ট্র্যাকিং',
        description:
            'আপনার স্টোরের ভিজিট ও অর্ডার TikTok বিজ্ঞাপন আর Google Analytics এ পাঠান, আর ব্যবহার করলে Google Tag Manager চালু করুন।',
        saved: 'ট্র্যাকিং সেটিংস সেভ হয়েছে',
        noKeyring: 'এখনো টোকেন বা সিক্রেট সেভ করা যাবে না: সার্ভারে SECRETS_KEYRING লাগবে (সাপোর্টকে জানান)।',
        saveIdFirst: 'আগে সেটিংস সেভ করুন। তারপর এখানে এটি দিতে পারবেন।',
        secretSavedBadge: 'সেভ করা আছে',
        secretMissingBadge: 'সেভ করা নেই',
        secretErrors: {
            target: 'আগে ওপরের আইডি সেভ করুন।',
            secret: 'এটি ঠিক মনে হচ্ছে না। আবার কপি করে পুরোটা পেস্ট করুন, কোনো ফাঁকা জায়গা ছাড়া।',
            keyring: 'এখনো সেভ করা যাবে না: সার্ভারে SECRETS_KEYRING লাগবে (সাপোর্টকে জানান)।',
            platform: 'কিছু একটা সমস্যা হয়েছে। আবার চেষ্টা করুন।',
        },
        sendTest: 'টেস্ট ইভেন্ট পাঠান',
        testErrors: {
            off: 'আগে আইডি বসিয়ে সেভ করুন।',
            noSecret: 'আগে টোকেন বা সিক্রেট সেভ করুন।',
            noTestCode: 'আগে "আরও অপশন" এ টেস্ট ইভেন্ট কোড বসিয়ে সেভ করুন।',
        },
        purchaseNote:
            'মেটা ট্র্যাকিং পেজে যে ধাপ বেছে নিয়েছেন (অর্ডার হলে, কনফার্ম হলে বা ডেলিভারি হলে), অর্ডার সেই ধাপে পৌঁছালে Purchase পাঠানো হয়। Purchase এর মূল্য আর ফোন অর্ডারের পছন্দও সেখান থেকে আসে।',
        purchaseLink: 'মেটা ট্র্যাকিং পেজে বদলান',
        tiktok: {
            title: 'TikTok',
            description:
                'TikTok এর বিজ্ঞাপন আপনার ভিজিট ও অর্ডার থেকে শেখে: ব্রাউজারে পিক্সেল, আর সার্ভার থেকে Events API (অ্যাড ব্লকার থাকলেও কাজ করে)।',
            enabled: 'TikTok এ ইভেন্ট পাঠান',
            pixelCode: 'পিক্সেল কোড',
            pixelCodeHint:
                'TikTok Ads Manager → Tools → Events → আপনার পিক্সেল থেকে। প্রায় ২০টি বড় হাতের অক্ষর ও সংখ্যা, যেমন CUSG5HBC77UD11VVRQEG।',
            browserPixel: 'ব্রাউজারেও TikTok এর পিক্সেল স্ক্রিপ্ট চালান',
            browserPixelHint:
                'একই ইভেন্ট দুইভাবে যায়, একবার গোনা হয়। বন্ধ রাখলে সার্ভার সব পাঠায়। TikTok Events Manager এ “Automatic Advanced Matching” বন্ধ রাখুন, নইলে TikTok এর স্ক্রিপ্ট চেকআউটে কাস্টমার যা লেখেন তা পড়ে।',
            token: 'Events API অ্যাক্সেস টোকেন',
            tokenHint:
                'Events Manager → আপনার পিক্সেল → Settings → Events API → Generate access token থেকে। সেভ করার পর আর দেখানো হয় না।',
            tokenSaved: 'টোকেন সেভ করা আছে',
            tokenMissing: 'এখনো টোকেন নেই: সার্ভার TikTok এ ইভেন্ট পাঠাতে পারবে না।',
            saveToken: 'টোকেন সেভ করুন',
            moreSummary: 'টেস্ট ইভেন্ট কোড',
            testCode: 'টেস্ট ইভেন্ট কোড',
            testCodeHint: 'Events Manager → Test events থেকে। পরীক্ষা শেষে মুছে দিন।',
            testNeedsCode:
                'টেস্ট ইভেন্ট পাঠাতে টেস্ট ইভেন্ট কোড লাগবে ("আরও অপশন" এ): কোড ছাড়া এটি বিজ্ঞাপনের হিসাবে আসল ভিজিট হিসেবে গোনা হতো।',
            testOk: 'TikTok টেস্ট ইভেন্টটি পেয়েছে। একটু পরে Events Manager → Test events এ দেখতে পাবেন।',
            testFailed: (message: string) => `TikTok টেস্ট ইভেন্টটি নেয়নি: ${message}`,
            testUnreachable: 'TikTok এর সাথে যোগাযোগ করা যায়নি। একটু পরে আবার চেষ্টা করুন।',
            holds: {
                token: (target: string, message: string) =>
                    `TikTok পিক্সেল ${target} এর অ্যাক্সেস টোকেন নেয়নি (${message})। নিচে নতুন টোকেন সেভ না করা পর্যন্ত TikTok এ কিছুই পাঠানো হবে না; ইভেন্টগুলো ৭ দিন পর্যন্ত অপেক্ষায় থাকবে।`,
                pixel: (target: string, message: string) =>
                    `TikTok পিক্সেল ${target} নেয়নি (${message})। পিক্সেল কোড ঠিক আছে কিনা, আর টোকেনটি এই পিক্সেলের জন্য বানানো কিনা দেখে টোকেন আবার সেভ করুন। ততক্ষণ TikTok এ কিছুই পাঠানো হবে না; ইভেন্টগুলো ৭ দিন পর্যন্ত অপেক্ষায় থাকবে।`,
            },
            version: (version: string) => `TikTok Events API ${version}`,
        },
        ga4: {
            title: 'Google Analytics 4',
            description:
                'Google Analytics এ ভিজিট, পণ্য দেখা ও কার্ট দেখুন। প্রতিটি অর্ডারের purchase সার্ভার থেকে একবারই পাঠানো হয়।',
            enabled: 'Google Analytics এ ডেটা পাঠান',
            measurementId: 'মেজারমেন্ট আইডি',
            measurementIdHint:
                'Google Analytics → Admin → Data streams → আপনার ওয়েব স্ট্রিম থেকে। G- দিয়ে শুরু, যেমন G-AB12CD34EF।',
            browserTag: 'ব্রাউজারে Google এর ট্যাগ (gtag) চালান',
            browserTagHint:
                'এটি পেজ ভিউ, পণ্য দেখা ও কার্ট পাঠায়। purchase কখনো পাঠায় না: সেটি সার্ভার পাঠায়, প্রতি অর্ডারে একবার, তাই কিছুই দুইবার গোনা হয় না।',
            secret: 'Measurement Protocol API সিক্রেট',
            secretHint:
                'Admin → Data streams → আপনার স্ট্রিম → Measurement Protocol API secrets → Create থেকে। সেভ করার পর আর দেখানো হয় না।',
            secretSaved: 'API সিক্রেট সেভ করা আছে',
            secretMissing: 'এখনো API সিক্রেট নেই: সার্ভার Google Analytics এ purchase পাঠাতে পারবে না।',
            saveSecret: 'API সিক্রেট সেভ করুন',
            lateNote:
                'Purchase যদি "কনফার্ম" বা "ডেলিভারি" হলে পাঠানো হয়, তাহলে সেটি প্রায়ই ভিজিটের ২৪ ঘণ্টারও পরে Google এ পৌঁছায়। Google বিক্রিটা গোনে, কিন্তু উৎস (ক্রেতা কোন বিজ্ঞাপন বা সাইট থেকে এসেছেন) ছাড়া দেখায়।',
            testOk: 'Google বলছে টেস্ট purchase ঠিকভাবে তৈরি। কিছুই রেকর্ড হয়নি। এতে ইভেন্টটি যাচাই হয়, API সিক্রেট নয়: সিক্রেট ভুল হলে Google তা জানায় না। নিশ্চিত হতে একটি আসল অর্ডার দিয়ে Google Analytics → Realtime এ দেখুন।',
            testInvalid: 'Google টেস্ট purchase এ সমস্যা পেয়েছে:',
            testFailed: (message: string) => `Google টেস্ট purchase যাচাই করতে পারেনি: ${message}`,
            testUnreachable: 'Google এর সাথে যোগাযোগ করা যায়নি। একটু পরে আবার চেষ্টা করুন।',
            holds: {
                token: (target: string, message: string) =>
                    `Google ${target} এর অনুরোধ নেয়নি (${message})। নিচে API সিক্রেট আবার সেভ না করা পর্যন্ত Google Analytics এ কিছুই পাঠানো হবে না; purchase গুলো ৭২ ঘণ্টা পর্যন্ত অপেক্ষায় থাকবে।`,
            },
        },
        gtm: {
            title: 'Google Tag Manager',
            description: 'শুধু যদি আপনি আগে থেকেই GTM দিয়ে ট্যাগ চালান। বেশিরভাগ স্টোরের এটি লাগে না।',
            enabled: 'স্টোরে Google Tag Manager চালু করুন',
            containerId: 'কন্টেইনার আইডি',
            containerIdHint:
                'Tag Manager এ আপনার ওয়ার্কস্পেসের ওপরে থাকে। GTM- দিয়ে শুরু, যেমন GTM-AB12CD3।',
            speedTitle: 'GTM আপনার স্টোরকে ধীর করে দিতে পারে',
            speed: 'কন্টেইনারের প্রতিটি ট্যাগ ক্রেতার ফোনে আরও স্ক্রিপ্ট লোড করে। স্টোর ধীর হলে বিক্রি কমে। শুধু যে ট্যাগগুলো সত্যিই লাগে সেগুলো রাখুন, আর এটি চালু করার পর স্টোরের গতি দেখে নিন।',
            rulesTitle: 'কোনটা চলবে, কোনটা চলবে না',
            ruleInline:
                'নিজের কোড লেখা ট্যাগ (Custom HTML ট্যাগ) আপনার স্টোরের নিরাপত্তা নীতি আটকে দেয়। Google এর তৈরি ট্যাগগুলো চলে।',
            ruleDomains:
                'কোনো ট্যাগ অন্য ওয়েবসাইট থেকে ফাইল লোড করলে সেই ওয়েবসাইটের ডোমেইন যোগ করুন এখানে:',
            ruleDomainsLink: 'কাস্টম স্ক্রিপ্ট → অনুমোদিত ডোমেইন',
            ruleDouble:
                'GTM এ GA4 purchase ট্যাগ যোগ করবেন না: সার্ভার প্রতিটি purchase আগেই পাঠায়, তাই সেটি দুইবার গোনা হবে।',
        },
        log: {
            title: 'ইভেন্ট লগ',
            kept: 'ব্রাউজারের ইভেন্ট ৭ দিন আর purchase ৯০ দিন রাখা হয়।',
            empty: 'এখনো কোনো ইভেন্ট নেই।',
            platform: 'প্ল্যাটফর্ম',
            allPlatforms: 'TikTok ও Google',
            platforms: { tiktok: 'TikTok', ga4: 'Google Analytics' },
            event: 'ইভেন্ট',
            all: 'সব ইভেন্ট',
            status: 'অবস্থা',
            allStatuses: 'সব অবস্থা',
            statuses: {
                queued: 'অপেক্ষায়',
                sent: 'পাঠানো হয়েছে',
                failed: 'ব্যর্থ',
                skipped: 'বাদ দেওয়া',
            },
            sources: { browser: 'ব্রাউজার', server: 'সার্ভার', test: 'টেস্ট' },
            order: 'অর্ডার নম্বর',
            details: 'বিস্তারিত',
            payload:
                'যা পাঠানো হয়েছে: ফোন, ইমেইল ও কাস্টমার আইডি হ্যাশ করা; প্ল্যাটফর্মের নিজের কুকি আইডি আর পেজের ঠিকানা যেমন আছে তেমন',
            response: 'প্ল্যাটফর্মের উত্তর',
            attempts: (count: number) => `${n(count)} বার চেষ্টা হয়েছে`,
            errors: {
                tooOld: 'বেশি পুরোনো: প্ল্যাটফর্ম আর নেয় না',
                backlog: 'অনেক ইভেন্ট জমে গিয়েছিল: পুরোনোগুলো বাদ দেওয়া হয়েছে',
            },
            previous: 'আগের',
            next: 'পরের',
            range: (from: number, to: number, total: number) => `${n(total)}টির মধ্যে ${n(from)}–${n(to)}`,
        },
    },
    feeds: {
        title: 'পণ্যের ফিড',
        description:
            'একটি লিংক, যা থেকে Meta ও Google আপনার পণ্য, দাম ও স্টক জেনে নেয়। ক্যাটালগ বিজ্ঞাপনের জন্য লাগে, যেখানে ক্রেতাকে তার দেখা পণ্যই দেখানো হয়।',
        saved: 'পণ্যের ফিডের সেটিংস সেভ হয়েছে',
        enabled: 'পণ্যের ফিড তৈরি করুন',
        enabledHint: 'বন্ধ রাখলে লিংকগুলো কাজ করবে না।',
        access: 'লিংক কে খুলতে পারবে',
        accessOptions: {
            private: 'শুধু যার কাছে গোপন লিংক আছে (পরামর্শ)',
            public: 'যে কেউ',
        },
        accessHints: {
            private: 'লিংকে একটি গোপন অংশ থাকে। শুধু Meta ও Google কে দিন।',
            public: 'কোনো গোপন অংশ ছাড়া সাধারণ লিংক। অন্য ওয়েবসাইটও আপনার পণ্যের তালিকা ও দাম পড়তে পারবে।',
        },
        kinds: { meta: 'Meta ক্যাটালগ (Facebook ও Instagram)', google: 'Google Merchant Center' },
        link: 'ফিডের লিংক',
        copy: 'লিংক কপি করুন',
        copied: 'লিংক কপি হয়েছে',
        noAddress: 'এখনো লিংক নেই: সার্ভারে স্টোরের ঠিকানা সেট করা নেই (সাপোর্টকে জানান)।',
        builtAt: 'শেষ তৈরি',
        notBuilt: 'এখনো তৈরি হয়নি',
        firstBuild:
            'প্রথম ফাইল প্রায় ১০ মিনিটের মধ্যে তৈরি হয়। এখনই চাইলে "এখনই নতুন করে তৈরি করুন" চাপুন।',
        items: 'ফাইলে আইটেম',
        itemCount: (count: number) => `${n(count)}টি`,
        size: 'ফাইলের সাইজ',
        state: 'অবস্থা',
        states: {
            building: 'নতুন করে তৈরি হচ্ছে',
            dirty: 'পরিবর্তন অপেক্ষায়',
            ready: 'হালনাগাদ আছে',
            none: 'এখনো তৈরি হয়নি',
        },
        dirtyHint: 'আপনার পণ্যে পরিবর্তন হয়েছে। প্রায় ১০ মিনিটের মধ্যে ফাইল নতুন করে তৈরি হবে।',
        error: (message: string, when: string) =>
            `শেষবার তৈরি করা যায়নি (${when}): ${message}। আগের ভালো ফাইলটিই দেওয়া হচ্ছে।`,
        rebuild: 'এখনই নতুন করে তৈরি করুন',
        rebuildOutcomes: {
            built: 'ফিড নতুন করে তৈরি হয়েছে।',
            off: 'পণ্যের ফিড বন্ধ আছে। আগে চালু করে সেভ করুন।',
            busy: 'ফিড এখনই তৈরি হচ্ছে। এক মিনিট পরে আবার দেখুন।',
            failed: 'ফিড তৈরি করা যায়নি। আগের ভালো ফাইলটিই দেওয়া হচ্ছে।',
            running: 'এখনো তৈরি হচ্ছে: পণ্য বেশি হলে একটু সময় লাগে। এই পেজ নিজে থেকেই আপডেট হবে।',
        },
        newLink: 'নতুন গোপন লিংক',
        newLinkSummary: 'লিংক ভুল কারও হাতে গেলে',
        newLinkHint:
            'লিংকটি ভুল কারও হাতে গেলে এটি ব্যবহার করুন। পুরোনো লিংকগুলো সঙ্গে সঙ্গে বন্ধ হয়ে যাবে, তাই Meta ও Google এ বদলে দিতে হবে।',
        newLinkConfirm: {
            title: 'নতুন গোপন লিংক বানাবেন?',
            body: 'পুরোনো লিংকগুলো সঙ্গে সঙ্গে বন্ধ হয়ে যাবে। নতুন লিংকটি Meta Commerce Manager আর Google Merchant Center এ বসাতে হবে, নইলে তারা আপনার পণ্য আপডেট করা বন্ধ করে দেবে।',
            confirm: 'নতুন লিংক বানান',
        },
        newLinkDone: 'নতুন লিংক তৈরি হয়েছে। Meta ও Google এ পুরোনোগুলো বদলে দিন।',
        googleNote:
            'Google Merchant Center এর দেশের তালিকায় বাংলাদেশ এখনো নেই, তাই Google আজ এই ফিড না-ও নিতে পারে। Google চালু করলে এটি তৈরি থাকবে।',
        excluded: {
            title: 'যে পণ্যগুলো বাদ পড়েছে',
            none: 'ছবি ও দাম আছে এমন সব পণ্য ফিডে আছে।',
            summary: (count: number) => `${n(count)}টি আইটেম বাদ পড়েছে`,
            intro: 'ছবি বা দাম না থাকলে Meta ও Google পণ্য নেয় না, তাই এগুলো বাদ রাখা হয়েছে। ঠিক করে দিলে নিজে থেকেই ফিডে চলে আসবে।',
            reasons: { noImage: 'ছবি নেই', noPrice: 'দাম নেই' },
            total: (shown: number, total: number) =>
                `প্রথম ${n(shown)}টি পণ্য দেখানো হচ্ছে। মোট ${n(total)}টি আইটেম (প্রতিটি ভ্যারিয়েশন আলাদা গুনে) বাদ পড়েছে।`,
        },
        how: {
            title: 'ফিড কীভাবে কাজ করে',
            summary: 'ফাইলে কী থাকে, আর কখন আপডেট হয়',
            stock: 'স্টক শেষ হওয়া পণ্য ফিডে থাকে, "স্টকে নেই" হিসেবে, তাই তার বিজ্ঞাপন নিজে থেকেই থামে আর আবার চালু হয়।',
            disabled: 'যে পণ্য আপনি বন্ধ করে রেখেছেন সেগুলো বাদ থাকে।',
            update: 'পণ্য বদলানোর পর প্রায় ১০ মিনিটের মধ্যে ফিড আপডেট হয়। প্রতি রাতেও একবার নতুন করে তৈরি হয়।',
            variants: 'প্রতিটি ভ্যারিয়েশন (সাইজ, রং) আলাদা আইটেম, নিজের পণ্যের নিচে একসাথে থাকে।',
        },
        metaSteps: {
            title: 'Meta Commerce Manager এ কীভাবে যোগ করবেন',
            summary: '৫টি ধাপ, একবারই',
            steps: [
                'Meta Commerce Manager খুলে আপনার ক্যাটালগ বেছে নিন (না থাকলে বানান: ধরন "Ecommerce")।',
                'Data sources → Add items → Data feed এ যান।',
                '"Scheduled feed" বেছে নিয়ে এই পেজের Meta ক্যাটালগ লিংকটি পেস্ট করুন।',
                'প্রতি ঘণ্টায় (বা প্রতিদিন) আপডেট হবে এমন সেট করুন, আর মুদ্রা BDT বেছে নিন।',
                'সেভ করুন। Meta ফাইলটি পড়ে, আর কোনো সমস্যা থাকলে Data sources → Issues এ দেখায়।',
            ],
        },
    },
};
