import {
    ChartColumn,
    Globe,
    House,
    type LucideIcon,
    Megaphone,
    Package,
    Settings,
    ShoppingBag,
    Users,
    Wallet,
    Warehouse,
} from 'lucide-react';
import type { Messages } from '../messages/en';

type NavKey = keyof Messages['nav'];

/** Where a screen lives: the main sidebar, or one of the two areas that replace it. */
export type Area = 'main' | 'store' | 'settings';

interface LinkOptions {
    /** The heading it sits under in the Settings area. */
    section?: NavKey;
    /** A to-do screen: shows this count from the order stats when it is above zero. */
    count?: 'waitingConfirmation' | 'incompleteOpen' | 'paymentsToVerify' | 'unmappedAddresses';
}

export interface MenuLink extends LinkOptions {
    label: NavKey;
    to: string;
    /** Set to true by the phase that builds the screen (roadmap phase in `phase`). */
    ready: boolean;
    phase: string;
    /** Hidden when the role lacks this permission. The server enforces it either way. */
    permission?: string;
}

export interface MenuGroup {
    label: NavKey;
    icon: LucideIcon;
    /** Set on the two groups that open as their own area ("Online store", "Settings"). */
    area?: Exclude<Area, 'main'>;
    /** A group is either one link (`link`) or a list of `children`. */
    link?: MenuLink;
    children?: MenuLink[];
}

const link = (
    label: NavKey,
    to: string,
    phase: string,
    ready = false,
    permission?: string,
    options: LinkOptions = {},
): MenuLink => ({ label, to, phase, ready, permission, ...options });

/**
 * The merchant admin's whole menu (docs/design/admin-design-guide.md, section 3). Each item
 * appears when the phase that builds it ships. The order is fixed: nothing hides behind "More" or
 * moves, so a merchant finds a screen in the same place every day. Daily work comes first in each
 * group. "Phone order" is not here: it is the "Create order"
 * button on the order list, and an action in search (`ACTIONS`).
 */
export const MENU: MenuGroup[] = [
    { label: 'home', icon: House, link: link('home', '/', '02', true) },
    { label: 'reports', icon: ChartColumn, link: link('reports', '/reports', '30', true, 'ReadReports') },
    {
        label: 'orders',
        icon: ShoppingBag,
        children: [
            link('allOrders', '/orders', '04', true, 'ReadOrder'),
            link('confirmOrders', '/orders/confirm', '04', true, 'ConfirmOrder', {
                count: 'waitingConfirmation',
            }),
            link('myTasks', '/orders/tasks', '24', true, 'ConfirmOrder'),
            link('incompleteOrders', '/orders/incomplete', '11', true, 'ReadOrder', {
                count: 'incompleteOpen',
            }),
            link('verifyPayments', '/orders/payments', '08', true, 'VerifyPayment', {
                count: 'paymentsToVerify',
            }),
            // Returned parcels: daily work for a COD shop.
            link('returnedParcels', '/orders/returns', '25', true, 'UpdateOrder'),
            link('unmappedAddresses', '/orders/unmapped-addresses', '19', true, 'BookCourier', {
                count: 'unmappedAddresses',
            }),
            link('paymentReviews', '/orders/payment-reviews', '18', true, 'ReadOrder'),
            link('draftOrders', '/orders/drafts', '26', true, 'CreateManualOrder'),
            link('ordersByCampaign', '/orders/campaigns', '16', true, 'ReadOrder'),
            link('staffReport', '/orders/staff-report', '24', true, 'ReadStaffReport'),
            link('wooOrders', '/orders/woocommerce', '21', true, 'ReadOrder'),
        ],
    },
    {
        label: 'products',
        icon: Package,
        children: [
            link('allProducts', '/products', '05', true, 'ReadProduct'),
            link('categories', '/products/categories', '05', true, 'ReadCatalog'),
            link('brands', '/products/brands', '55', true, 'ReadCatalog'),
            link('reviews', '/products/reviews', '26', true, 'ManageContent'),
            link('variationKinds', '/products/variation-kinds', '29', true, 'ReadProduct'),
            // Every uploaded picture (phase 29): mostly reached through the picker.
            link('mediaLibrary', '/products/media', '29', true, 'ReadAsset'),
            link('bulkEdit', '/products/bulk', '26', true, 'UpdateProduct'),
            link('importExport', '/products/import', '26', true, 'ReadProduct'),
        ],
    },
    {
        // Goods coming in and moving between branches. The addresses stay under /products.
        label: 'inventory',
        icon: Warehouse,
        children: [
            link('stock', '/products/stock', '05', true, 'ReadProduct'),
            link('purchases', '/products/purchases', '52', true, 'ReadPurchase'),
            link('suppliers', '/products/suppliers', '52', true, 'ReadPurchase'),
            link('branches', '/products/branches', '54', true, 'ReadBranch'),
            link('transfers', '/products/transfers', '54', true, 'ReadBranch'),
        ],
    },
    {
        label: 'customers',
        icon: Users,
        children: [
            link('customerList', '/customers', '03', true, 'ReadCustomer'),
            link('contactMessages', '/customers/messages', '61', true, 'ReadCustomer'),
            link('blockList', '/customers/blocked', '11', true, 'ReadCustomer'),
            link('privacyRequests', '/customers/privacy', '32', true, 'ReadCustomer'),
        ],
    },
    {
        label: 'accounts',
        icon: Wallet,
        children: [
            link('accountList', '/accounts', '53', true, 'ManageAccounts'),
            link('profitAndLoss', '/accounts/profit', '53', true, 'ManageAccounts'),
            link('expenses', '/accounts/expenses', '53', true, 'ManageAccounts'),
            link('transactions', '/accounts/transactions', '53', true, 'ManageAccounts'),
            link('reconciliation', '/accounts/reconciliation', '25', true, 'ReadFinance'),
        ],
    },
    {
        label: 'marketing',
        icon: Megaphone,
        children: [
            link('tracking', '/marketing/tracking', '20', true, 'ReadSettings'),
            link('otherTracking', '/marketing/tiktok-google', '31', true, 'ReadSettings'),
            link('coupons', '/marketing/coupons', '26', true, 'ReadPromotion'),
            link('quantityOffers', '/marketing/quantity-offers', '26', true, 'ReadPromotion'),
            // The feed links carry a secret: only staff who manage tracking see them.
            link('productFeeds', '/marketing/feeds', '31', true, 'ManageTracking'),
            link('customScripts', '/marketing/scripts', '26', true, 'ManageTracking'),
        ],
    },
    {
        label: 'onlineStore',
        icon: Globe,
        area: 'store',
        children: [
            // The overview comes first: it is where "Online store" lands. The editors (home page,
            // product page, theme) are full screen and have no menu, so they can't be the way in.
            link('storeOverview', '/store', '15', true),
            link('homePage', '/store/design/home', '15', true, 'EditStorefront'),
            // The header, footer, product page and the other parts every shop has (redesign R7).
            link('themeBuilder', '/store/theme-builder', '60', true, 'EditStorefront'),
            link('landingPages', '/sales-pages', '16', true, 'EditStorefront'),
            link('pages', '/store/pages', '12', true, 'ManageContent'),
            link('menus', '/store/menus', '12', true, 'ManageContent'),
            // The announcement bar and header layout are in Theme, footer links in Menus.
            link('theme', '/store/theme', '15', true, 'EditStorefront'),
            link('search', '/store/search', '13', true, 'ManageContent'),
            // Maintenance mode and "hide from search engines": every role sees it, the owner changes it.
            link('storeStatus', '/store/status', '27', true, 'ReadSettings'),
        ],
    },
    {
        label: 'settings',
        icon: Settings,
        area: 'settings',
        children: [
            link('store', '/settings/store', '02', true, 'ReadSettings', { section: 'secStore' }),
            link('staff', '/settings/staff', '24', true, 'ManageStaff', { section: 'secStore' }),
            link('activityLog', '/settings/activity', '24', true, 'ReadActivityLog', { section: 'secStore' }),
            link('productSettings', '/settings/products', '55', true, 'ReadCatalog', { section: 'secStore' }),
            link('orderSettings', '/settings/orders', '04', true, 'ReadSettings', { section: 'secOrders' }),
            link('cost', '/settings/cost', '51', true, 'ReadCost', { section: 'secOrders' }),
            link('purchaseSettings', '/settings/purchases', '52', true, 'ReadPurchase', {
                section: 'secOrders',
            }),
            link('fraud', '/settings/fraud', '11', true, 'ReadSettings', { section: 'secOrders' }),
            link('invoice', '/settings/invoice', '06', true, 'ReadSettings', { section: 'secOrders' }),
            link('checkout', '/settings/checkout', '14', false, undefined, { section: 'secOrders' }),
            link('delivery', '/settings/delivery', '07', true, 'ReadSettings', { section: 'secDelivery' }),
            link('branchSettings', '/settings/branches', '54', true, 'ReadBranch', {
                section: 'secDelivery',
            }),
            link('couriers', '/settings/couriers', '19', true, 'ReadSettings', { section: 'secDelivery' }),
            link('payments', '/settings/payments', '08', true, 'ReadSettings', { section: 'secPayments' }),
            link('onlinePayments', '/settings/online-payments', '18', true, 'ReadSettings', {
                section: 'secPayments',
            }),
            link('accountSettings', '/settings/accounts', '53', true, 'ManageAccounts', {
                section: 'secMoney',
            }),
            link('reconciliationSettings', '/settings/reconciliation', '25', true, 'ReadFinance', {
                section: 'secMoney',
            }),
            link('sms', '/settings/sms', '10', true, 'ReadSettings', { section: 'secMessages' }),
            link('migration', '/settings/woocommerce', '21', true, 'RunMigration', {
                section: 'secMovingIn',
            }),
        ],
    },
];

/** Things to do that search offers beside the screens. */
export const ACTIONS: Array<{
    label: 'createOrder' | 'addProduct' | 'addSalesPage';
    to: string;
    permission: string;
}> = [
    { label: 'createOrder', to: '/orders/phone', permission: 'CreateManualOrder' },
    { label: 'addProduct', to: '/products/new', permission: 'CreateProduct' },
    { label: 'addSalesPage', to: '/sales-pages', permission: 'EditStorefront' },
];

/**
 * The permission a path needs, from the menu link it belongs to (the closest one). The admin shows
 * a plain "your role can't open this" there instead of a screen full of refused requests; the
 * server checks every request either way.
 */
export function permissionFor(pathname: string): string | undefined {
    return closestLink(MENU, pathname)?.permission;
}

const linksOf = (group: MenuGroup) => (group.link ? [group.link] : (group.children ?? []));

/**
 * The link that marks the current page, across every group. The closest wins: /products/stock is
 * "Stock" (Stock and purchases), not "All products" (/products). Home only marks the home page.
 */
export function closestLink(menu: readonly MenuGroup[], pathname: string): MenuLink | undefined {
    return menu
        .flatMap(linksOf)
        .filter(item =>
            item.to === '/' ? pathname === '/' : pathname === item.to || pathname.startsWith(`${item.to}/`),
        )
        .sort((a, b) => b.to.length - a.to.length)[0];
}

/** Which sidebar a path shows. The full-screen editors under /store have no sidebar at all. */
export function areaOf(pathname: string): Area {
    if (pathname === '/settings' || pathname.startsWith('/settings/')) return 'settings';
    if (pathname === '/store' || pathname.startsWith('/store/')) return 'store';
    // Sales pages are part of the online store; their address stays as it was.
    if (pathname === '/sales-pages' || pathname.startsWith('/sales-pages/')) return 'store';
    return 'main';
}

/**
 * The link of a group that marks the current page. The closest wins: /orders/woocommerce marks
 * only "WooCommerce orders", while an order's own page (/orders/123) still marks "All orders".
 */
export function activeLink(group: MenuGroup, pathname: string): MenuLink | undefined {
    return closestLink([group], pathname);
}

/** The menu this person sees: built screens their role may open. Empty groups disappear. */
export function visibleMenu(menu: readonly MenuGroup[], can: (permission: string) => boolean): MenuGroup[] {
    const allowed = (item: MenuLink) => item.ready && (!item.permission || can(item.permission));
    return menu.flatMap(group => {
        if (group.link) {
            return allowed(group.link) ? [group] : [];
        }
        const children = (group.children ?? []).filter(allowed);
        // A link without a permission (an area's overview) doesn't keep a group alive by itself.
        return children.some(item => item.permission) ? [{ ...group, children }] : [];
    });
}
