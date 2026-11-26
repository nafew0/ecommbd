import { describe, expect, it } from 'vitest';
import { en } from '../messages/en';
import { bn } from '../messages/bn';
import { matches, searchIndex } from './command-search';
import { ACTIONS, activeLink, areaOf, MENU, permissionFor, visibleMenu } from './menu';

describe('menu', () => {
    it('shows only built screens: Home, Reports, Orders, Products, Customers, Accounts, Marketing, Online store and Settings', () => {
        const menu = visibleMenu(MENU, () => true);
        expect(menu.map(group => group.label)).toEqual([
            'home',
            // Phase 30: one link, right after Home.
            'reports',
            'orders',
            'products',
            'customers',
            'accounts',
            'marketing',
            'onlineStore',
            'settings',
        ]);
        expect(menu[2]!.children!.map(child => child.to)).toEqual([
            '/orders',
            '/orders/confirm',
            '/orders/tasks',
            '/orders/incomplete',
            '/orders/payments',
            '/orders/payment-reviews',
            '/orders/campaigns',
            '/orders/unmapped-addresses',
            '/orders/returns',
            '/orders/drafts',
            '/orders/woocommerce',
            '/orders/staff-report',
        ]);
        // The first five are always shown; the rest sit under "More".
        expect(menu[2]!.children!.map(child => Boolean(child.more))).toEqual([
            false,
            false,
            false,
            false,
            false,
            true,
            true,
            true,
            // Returned parcels: daily work for a COD shop.
            false,
            // Draft orders (phase 26).
            true,
            true,
            true,
        ]);
        expect(menu[3]!.children!.map(child => child.to)).toEqual([
            '/products',
            '/products/categories',
            '/products/stock',
            // Product reviews (phase 26): a queue to read, so not under "More".
            '/products/reviews',
            // Bulk edit and import/export (phase 26): occasional work, under "More".
            '/products/bulk',
            '/products/variation-kinds',
            '/products/media',
            '/products/import',
            '/products/brands',
            '/products/purchases',
            '/products/suppliers',
            '/products/branches',
            '/products/transfers',
        ]);
        expect(menu[4]!.children!.map(child => child.to)).toEqual([
            '/customers',
            '/customers/messages',
            '/customers/blocked',
        ]);
        expect(menu[5]!.children!.map(child => child.to)).toEqual([
            '/accounts',
            '/accounts/profit',
            '/accounts/expenses',
            '/accounts/transactions',
            '/accounts/reconciliation',
        ]);
        expect(menu[5]!.children!.map(child => Boolean(child.more))).toEqual([
            false,
            false,
            true,
            true,
            false,
        ]);
        expect(menu[6]!.children!.map(child => child.to)).toEqual([
            '/marketing/tracking',
            '/marketing/tiktok-google',
            '/marketing/coupons',
            '/marketing/quantity-offers',
            '/marketing/feeds',
            '/marketing/scripts',
        ]);
        // Online store lands on its overview (the editors are full screen, with no menu), and
        // holds the sales pages.
        expect(menu[7]!.area).toBe('store');
        expect(menu[7]!.children!.map(child => child.to)).toEqual([
            '/store',
            '/store/design/home',
            '/store/design/product',
            '/sales-pages',
            '/store/pages',
            '/store/menus',
            '/store/theme',
            '/store/search',
            // Phase 27: maintenance mode and hiding from search engines.
            '/store/status',
        ]);
        expect(areaOf('/sales-pages')).toBe('store');
        expect(areaOf('/store')).toBe('store');
        // A role that may open nothing in the store doesn't see the area for its overview alone.
        expect(visibleMenu(MENU, permission => permission === 'ReadOrder').map(group => group.label)).toEqual(
            ['home', 'orders'],
        );
        expect(menu[8]!.area).toBe('settings');
        expect(menu[8]!.children!.map(child => child.to)).toEqual([
            '/settings/store',
            '/settings/staff',
            '/settings/activity',
            '/settings/products',
            '/settings/orders',
            '/settings/cost',
            '/settings/purchases',
            '/settings/fraud',
            '/settings/invoice',
            '/settings/delivery',
            '/settings/branches',
            '/settings/couriers',
            '/settings/payments',
            '/settings/online-payments',
            '/settings/accounts',
            '/settings/reconciliation',
            '/settings/sms',
            '/settings/woocommerce',
        ]);
        // Every settings screen sits under a heading.
        expect(menu[8]!.children!.every(child => child.section)).toBe(true);
    });

    it('hides a screen the role may not open', () => {
        const menu = visibleMenu(
            MENU,
            permission =>
                ![
                    'ReadSettings',
                    'RunMigration',
                    'ReadCustomer',
                    'ReadOrder',
                    'ConfirmOrder',
                    'ManageContent',
                    'VerifyPayment',
                    'CreateManualOrder',
                    'ReadProduct',
                    'ReadCatalog',
                    'EditStorefront',
                    'BookCourier',
                    'ReadCost',
                    'ReadPurchase',
                    'ManageAccounts',
                    'ReadBranch',
                    'ManageStaff',
                    'ReadActivityLog',
                    'ReadStaffReport',
                    'UpdateOrder',
                    'ReadFinance',
                    'ReadPromotion',
                    // Phase 26: bulk edit and custom scripts.
                    'UpdateProduct',
                    'ManageTracking',
                    // Phase 29: the media library.
                    'ReadAsset',
                    // Phase 30: reports.
                    'ReadReports',
                ].includes(permission),
        );
        expect(menu.map(group => group.label)).toEqual(['home']);
        // A packer sees the orders, but not the confirmation queue.
        const packer = visibleMenu(MENU, permission => permission === 'ReadOrder');
        expect(packer.find(group => group.label === 'orders')!.children!.map(child => child.to)).toEqual([
            '/orders',
            '/orders/incomplete',
            '/orders/payment-reviews',
            '/orders/campaigns',
            '/orders/woocommerce',
        ]);
    });

    it('knows the permission a path needs, from the closest menu link', () => {
        expect(permissionFor('/settings/staff')).toBe('ManageStaff');
        expect(permissionFor('/settings/activity')).toBe('ReadActivityLog');
        expect(permissionFor('/orders/tasks')).toBe('ConfirmOrder');
        expect(permissionFor('/reports')).toBe('ReadReports');
        // An order's own page belongs to "All orders".
        expect(permissionFor('/orders/123')).toBe('ReadOrder');
        // Screens everyone may open: home, the area overviews, a person's own security.
        expect(permissionFor('/')).toBeUndefined();
        expect(permissionFor('/store')).toBeUndefined();
        expect(permissionFor('/account/security')).toBeUndefined();
    });

    it('knows which sidebar a path shows, and which link marks the page', () => {
        expect(areaOf('/')).toBe('main');
        expect(areaOf('/orders/12')).toBe('main');
        expect(areaOf('/settings/delivery')).toBe('settings');
        expect(areaOf('/store/menus')).toBe('store');
        expect(areaOf('/storefront')).toBe('main');
        const orders = MENU.find(group => group.label === 'orders')!;
        expect(activeLink(orders, '/orders/123')!.to).toBe('/orders');
        expect(activeLink(orders, '/orders/woocommerce')!.to).toBe('/orders/woocommerce');
        expect(activeLink(orders, '/products')).toBeUndefined();
        expect(activeLink(MENU[0]!, '/orders')).toBeUndefined();
    });

    it('search finds every screen in both languages, and only what the role may open', () => {
        const all = searchIndex(
            visibleMenu(MENU, () => true),
            () => true,
            'bn',
            () => {},
            () => {},
        );
        const find = (query: string) =>
            all.filter(result => matches(result, query)).map(result => result.key);
        // A screen under "More" is still found, in English and in Bangla.
        expect(find('woocommerce orders')).toContain('/orders/woocommerce');
        expect(find(bn.nav.unmappedAddresses)).toEqual(['/orders/unmapped-addresses']);
        expect(find('delivery')).toContain('/settings/delivery');
        expect(find('create order')).toEqual(['action:createOrder']);
        expect(all.find(result => result.key === '/settings/delivery')!.label).toBe(bn.nav.delivery);
        expect(all.filter(result => result.kind === 'action')).toHaveLength(ACTIONS.length + 1);

        const packer = (permission: string) => permission === 'ReadOrder';
        const few = searchIndex(
            visibleMenu(MENU, packer),
            packer,
            'en',
            () => {},
            () => {},
        );
        expect(few.map(result => result.key)).toEqual([
            'action:tour',
            '/',
            '/orders',
            '/orders/incomplete',
            '/orders/payment-reviews',
            '/orders/campaigns',
            '/orders/woocommerce',
        ]);
    });

    it('lists every menu of the plan, with a label in the messages', () => {
        expect(MENU.map(group => group.label)).toEqual([
            'home',
            'reports',
            'orders',
            'products',
            'customers',
            'accounts',
            'marketing',
            'onlineStore',
            'settings',
        ]);
        for (const group of MENU) {
            for (const item of [group.link, ...(group.children ?? [])].filter(Boolean)) {
                expect(en.nav[item!.label]).toBeTruthy();
            }
        }
    });
});
