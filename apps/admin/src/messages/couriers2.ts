import { asciiToBanglaDigits } from '@ecommbd/shared/text';

/**
 * Couriers II (roadmap phase 25, part A): the courier score card, RedX, couriers booked by hand
 * (your own courier, Forces Courier), courier charges and the default courier rules. English and
 * Bangla side by side: `couriers2Bn` must have every key (TypeScript checks it).
 */

const n = (value: number | string) => asciiToBanglaDigits(String(value));

export const couriers2En = {
    score: {
        title: 'Courier score',
        rate: (percent: string) => `${percent}% delivered`,
        parcels: (count: string) => `of ${count} parcels, here and at the couriers`,
        noHistory: 'No delivery history for this phone yet.',
        ownStore: 'This store',
        own: (orders: string, delivered: string, returned: string, cancelled: string) =>
            `${orders} earlier orders · ${delivered} delivered · ${returned} returned · ${cancelled} cancelled`,
        ownNone: 'First order here',
        courier: (delivered: string, total: string, percent: string) =>
            `${delivered} of ${total} delivered (${percent}%)`,
        statuses: {
            notFound: 'No parcels with this courier',
            error: 'Couldn’t check now',
            rateLimited: 'Asked too often: checked again later',
            pending: 'Checking…',
        } as Record<string, string>,
        combinedRisk: (score: string) => `Risk with courier history: ${score}`,
        noLookups: 'Courier lookups are off (Settings → Couriers).',
        compact: (percent: string, count: string) => `Delivered ${percent}% of ${count} parcels`,
    },
    reasons: {
        courierReturns: (percent: number) => `Couriers delivered only ${percent}%`,
        courierDelivered: (percent: number) => `Couriers delivered ${percent}%`,
    },
    settings: {
        redxStore: 'RedX pickup store ID',
        redxStoreHint: 'From RedX’s panel. Leave empty to use your account’s default pickup store.',
        redxPlaces: (count: number) => `RedX areas saved for ${count} districts`,
        syncRedx: 'Get RedX’s areas now',
        syncedRedx: (districts: number, areas: number) => `Saved ${areas} areas in ${districts} districts`,
        redxModeHint:
            'Sandbox and live have their own areas: changing the mode clears RedX’s saved areas and address matches.',
        manualTitle: 'Couriers booked by hand',
        manualHint:
            'For your own riders or a courier without a connection to this system. Staff type the reference number on the order and move the parcel’s status themselves.',
        ownName: 'Your courier’s name',
        ownNameHint: 'Shown on orders and stickers, e.g. “Our rider”.',
        forcesHint: 'Forces Courier has no connection to this system yet: bookings are written by hand.',
        branch: 'Pickup branch',
        branchAny: 'The branch the order ships from',
        charges: 'Courier charges',
        chargesHint:
            'What each courier charges you for a parcel. Used to pick the cheapest courier, and as the charge of a parcel booked by hand. Leave empty when you don’t know.',
        chargesNone: 'Turn a courier on to set its charges.',
        regular: 'Regular',
        express: 'Express',
        chargeLabel: (courier: string, zone: string, service: string) => `${courier}, ${zone}, ${service}`,
        rules: {
            cheapest: 'The cheapest (by your charges)',
            bestRate: 'Best delivery rate for the district',
        } as Record<string, string>,
        rulesHint:
            '“Best delivery rate” looks at your own parcels to that district in the last 180 days, and needs 20 finished parcels with a courier. Until then the cheapest is used.',
        districtRules: 'Districts with their own courier',
        district: 'District',
        districtRule: 'Courier',
        addDistrict: 'Add a district',
        removeDistrict: 'Remove',
        scoreTitle: 'Courier score: ask the couriers',
        scoreHint:
            'Shows on each order how many parcels the customer’s phone received and sent back with this courier. The couriers don’t publish this service officially: turn it on only if the courier has allowed your account to use it. If a check fails, the order page still works.',
        scoreOn: (name: string) => `Ask ${name} about the customer’s phone`,
    },
    order: {
        reference: 'Reference or consignment number',
        service: 'Service',
        services: { regular: 'Regular', express: 'Express' } as Record<string, string>,
        byHandHint: (name: string) =>
            `${name} is booked by hand: hand the parcel over, then write its reference number here.`,
        saveByHand: 'Save booking',
        moveTitle: 'Move the parcel',
        move: { pickedUp: 'Picked up', delivered: 'Delivered', returned: 'Returned' } as Record<
            string,
            string
        >,
        moved: 'Parcel status saved',
        moveConfirm: (status: string) => `Mark this parcel “${status}”? The order follows.`,
        cancelAtCourier: 'Cancel booking',
        cancelAtCourierConfirm:
            'The parcel is cancelled at the courier and the order goes back to Packed. Only before pickup.',
        suggested: (name: string) => `Suggested: ${name}`,
    },
    bulk: { courier: 'Courier for these orders' },
    unmapped: {
        description:
            'Thanas a courier couldn’t match by name. Choose the courier’s own area once: the waiting orders are booked now, and later orders to that thana book as usual.',
        city: { pathao: 'Pathao city', redx: 'District' } as Record<string, string>,
        zone: { pathao: 'Pathao zone', redx: 'RedX area' } as Record<string, string>,
        noPlaces: (name: string) => `Get ${name}’s areas first (Settings → Couriers).`,
    },
};

export const couriers2Bn: typeof couriers2En = {
    score: {
        title: 'কুরিয়ার স্কোর',
        rate: (percent: string) => `${percent}% ডেলিভারি হয়েছে`,
        parcels: (count: string) => `মোট ${count}টি পার্সেলের মধ্যে, এই স্টোরে ও কুরিয়ারে`,
        noHistory: 'এই ফোন নম্বরের এখনো কোনো ডেলিভারির ইতিহাস নেই।',
        ownStore: 'এই স্টোর',
        own: (orders: string, delivered: string, returned: string, cancelled: string) =>
            `আগের ${orders}টি অর্ডার · ${delivered}টি ডেলিভারি হয়েছে · ${returned}টি ফেরত এসেছে · ${cancelled}টি বাতিল`,
        ownNone: 'এখানে প্রথম অর্ডার',
        courier: (delivered: string, total: string, percent: string) =>
            `${total}টির মধ্যে ${delivered}টি ডেলিভারি হয়েছে (${percent}%)`,
        statuses: {
            notFound: 'এই কুরিয়ারে কোনো পার্সেল নেই',
            error: 'এখন জানা যায়নি',
            rateLimited: 'বারবার খোঁজ নেওয়া হয়েছে: পরে আবার দেখা হবে',
            pending: 'খোঁজ নেওয়া হচ্ছে…',
        } as Record<string, string>,
        combinedRisk: (score: string) => `কুরিয়ারের ইতিহাসসহ ঝুঁকি: ${score}`,
        noLookups: 'কুরিয়ারের কাছে খোঁজ নেওয়া বন্ধ আছে (সেটিংস → কুরিয়ার)।',
        compact: (percent: string, count: string) => `${count}টি পার্সেলের ${percent}% ডেলিভারি হয়েছে`,
    },
    reasons: {
        courierReturns: (percent: number) => `কুরিয়ারে মাত্র ${n(percent)}% ডেলিভারি হয়েছে`,
        courierDelivered: (percent: number) => `কুরিয়ারে ${n(percent)}% ডেলিভারি হয়েছে`,
    },
    settings: {
        redxStore: 'রেডএক্স পিকআপ স্টোর আইডি',
        redxStoreHint:
            'রেডএক্সের প্যানেল থেকে নিন। খালি রাখলে আপনার অ্যাকাউন্টের ঠিক করা পিকআপ স্টোর ব্যবহার হবে।',
        redxPlaces: (count: number) => `${n(count)}টি জেলার রেডএক্স এলাকা সেভ করা আছে`,
        syncRedx: 'এখনই রেডএক্সের এলাকা আনুন',
        syncedRedx: (districts: number, areas: number) =>
            `${n(districts)}টি জেলার ${n(areas)}টি এলাকা সেভ হয়েছে`,
        redxModeHint:
            'স্যান্ডবক্স আর লাইভের এলাকা আলাদা: মোড বদলালে রেডএক্সের সেভ করা এলাকা আর ঠিকানার মিল মুছে যায়।',
        manualTitle: 'হাতে বুক করা কুরিয়ার',
        manualHint:
            'আপনার নিজের রাইডার, বা যে কুরিয়ারের সাথে এই সিস্টেমের সংযোগ নেই, তাদের জন্য। স্টাফ অর্ডারে রেফারেন্স নম্বর লিখে রাখবেন আর পার্সেলের অবস্থা নিজেরাই বদলাবেন।',
        ownName: 'আপনার কুরিয়ারের নাম',
        ownNameHint: 'অর্ডার আর স্টিকারে দেখাবে, যেমন “আমাদের রাইডার”।',
        forcesHint: 'ফোর্সেস কুরিয়ারের সাথে এই সিস্টেমের এখনো সংযোগ নেই: বুকিং হাতে লিখে রাখতে হয়।',
        branch: 'পিকআপ শাখা',
        branchAny: 'অর্ডার যে শাখা থেকে যাবে',
        charges: 'কুরিয়ার চার্জ',
        chargesHint:
            'প্রতিটি কুরিয়ার একটি পার্সেলের জন্য আপনার কাছ থেকে যা নেয়। সবচেয়ে কম খরচের কুরিয়ার বাছতে, আর হাতে বুক করা পার্সেলের চার্জ হিসেবে ব্যবহার হয়। জানা না থাকলে খালি রাখুন।',
        chargesNone: 'চার্জ বসাতে আগে একটি কুরিয়ার চালু করুন।',
        regular: 'রেগুলার',
        express: 'এক্সপ্রেস',
        chargeLabel: (courier: string, zone: string, service: string) => `${courier}, ${zone}, ${service}`,
        rules: {
            cheapest: 'সবচেয়ে কম খরচের (আপনার চার্জ অনুযায়ী)',
            bestRate: 'ওই জেলায় যার ডেলিভারি সবচেয়ে ভালো',
        } as Record<string, string>,
        rulesHint:
            '“ডেলিভারি সবচেয়ে ভালো” গত ১৮০ দিনে ওই জেলায় আপনার নিজের পার্সেল দেখে ঠিক হয়, আর একটি কুরিয়ারের ২০টি শেষ হওয়া পার্সেল লাগে। ততদিন সবচেয়ে কম খরচের কুরিয়ার নেওয়া হয়।',
        districtRules: 'যেসব জেলার জন্য আলাদা কুরিয়ার',
        district: 'জেলা',
        districtRule: 'কুরিয়ার',
        addDistrict: 'জেলা যোগ করুন',
        removeDistrict: 'সরান',
        scoreTitle: 'কুরিয়ার স্কোর: কুরিয়ারের কাছে খোঁজ নিন',
        scoreHint:
            'প্রতিটি অর্ডারে দেখায় ক্রেতার ফোন নম্বরে এই কুরিয়ারের কতটি পার্সেল ডেলিভারি হয়েছে আর কতটি ফেরত গেছে। কুরিয়ারগুলো এই সেবা আনুষ্ঠানিকভাবে দেয় না: কুরিয়ার আপনার অ্যাকাউন্টে এটি ব্যবহারের অনুমতি দিলে তবেই চালু করুন। খোঁজ নিতে না পারলেও অর্ডারের পাতা ঠিকই চলে।',
        scoreOn: (name: string) => `ক্রেতার ফোন নম্বর নিয়ে ${name}-এর কাছে খোঁজ নিন`,
    },
    order: {
        reference: 'রেফারেন্স বা কনসাইনমেন্ট নম্বর',
        service: 'সার্ভিস',
        services: { regular: 'রেগুলার', express: 'এক্সপ্রেস' } as Record<string, string>,
        byHandHint: (name: string) =>
            `${name} হাতে বুক করতে হয়: পার্সেল বুঝিয়ে দিয়ে তার রেফারেন্স নম্বর এখানে লিখুন।`,
        saveByHand: 'বুকিং সেভ করুন',
        moveTitle: 'পার্সেলের অবস্থা বদলান',
        move: {
            pickedUp: 'পার্সেল তোলা হয়েছে',
            delivered: 'ডেলিভারি হয়েছে',
            returned: 'ফেরত এসেছে',
        } as Record<string, string>,
        moved: 'পার্সেলের অবস্থা সেভ হয়েছে',
        moveConfirm: (status: string) => `পার্সেলটি “${status}” করবেন? অর্ডারও সেই অনুযায়ী বদলাবে।`,
        cancelAtCourier: 'বুকিং বাতিল করুন',
        cancelAtCourierConfirm:
            'কুরিয়ারের কাছে পার্সেলটি বাতিল হবে আর অর্ডার আবার প্যাকড হবে। শুধু পার্সেল তোলার আগে করা যায়।',
        suggested: (name: string) => `প্রস্তাবিত: ${name}`,
    },
    bulk: { courier: 'এই অর্ডারগুলোর কুরিয়ার' },
    unmapped: {
        description:
            'যেসব থানা কুরিয়ার নাম দিয়ে মেলাতে পারেনি। কুরিয়ারের নিজের এলাকা একবার বেছে দিন: অপেক্ষার অর্ডারগুলো এখনই বুক হবে, আর পরে ওই থানার অর্ডার স্বাভাবিকভাবে বুক করা যাবে।',
        city: { pathao: 'পাঠাওর শহর', redx: 'জেলা' } as Record<string, string>,
        zone: { pathao: 'পাঠাওর জোন', redx: 'রেডএক্সের এলাকা' } as Record<string, string>,
        noPlaces: (name: string) => `আগে ${name}-এর এলাকা আনুন (সেটিংস → কুরিয়ার)।`,
    },
};
