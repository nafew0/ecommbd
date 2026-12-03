import '@fontsource/hind-siliguri/400.css';
import '@fontsource/hind-siliguri/600.css';
import './styles.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import {
    createBrowserRouter,
    Navigate,
    Outlet,
    RouterProvider,
    useLocation,
    useRouteError,
} from 'react-router';
import { Button } from './components/ui/button';
import { PageSkeleton } from './components/ui/misc';
import { AppLayout } from './layout/app-layout';
import { ApiError } from './lib/api';
import { AuthProvider, useAuth } from './lib/auth';
import { ConfirmProvider } from './lib/confirm';
import { I18nProvider, useI18n } from './lib/i18n';
import { MotionRoot } from './lib/motion';
import { isMissingBuildFile, reloadForNewBuild } from './lib/new-build';
import { ToastProvider } from './lib/toast';

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 30_000,
            refetchOnWindowFocus: false,
            // Don't retry what will fail again (permissions, validation); do retry flaky mobile data.
            retry: (count, error) => count < 2 && !(error instanceof ApiError && error.code === 'FORBIDDEN'),
        },
    },
});

// Only an account that must set up two-factor sign-in ever loads this.
const TwoFactorRequiredPage = lazy(() =>
    import('./pages/two-factor-required').then(module => ({ default: module.TwoFactorRequiredPage })),
);

function Loading() {
    return (
        <div className="mx-auto max-w-5xl p-6">
            <PageSkeleton />
        </div>
    );
}

/** Signed-in pages: wait for the session check, then show the app or go to sign-in. */
function Protected({ bare = false }: { bare?: boolean }) {
    const { status, mustEnrol } = useAuth();
    const location = useLocation();
    if (status === 'loading') return <Loading />;
    if (status === 'signedOut') {
        return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
    }
    // The server refuses everything else until two-factor is set up (phase 24): so does the app.
    if (mustEnrol) {
        return (
            <Suspense fallback={<Loading />}>
                <TwoFactorRequiredPage />
            </Suspense>
        );
    }
    // Print views have no menu: just the documents and a toolbar.
    return bare ? <Outlet /> : <AppLayout />;
}

/**
 * Any screen that fails to open. A tab left open across a deploy asks for a screen file the deploy
 * replaced: then the page reloads once to get the new build (lib/new-build.ts). Anything else
 * shows a short message with a Reload button instead of React Router's developer page.
 */
function RouteError() {
    const error = useRouteError();
    const { messages: m } = useI18n();
    if (isMissingBuildFile(error) && reloadForNewBuild()) return <Loading />;
    return (
        <div className="mx-auto max-w-5xl space-y-4 p-6" role="alert">
            <p>{m.errors.pageFailed}</p>
            <Button onClick={() => window.location.reload()}>{m.errors.reload}</Button>
        </div>
    );
}

// Vite also reports a screen file that failed to load (or its stylesheet) as this event.
window.addEventListener('vite:preloadError', event => {
    if (reloadForNewBuild()) event.preventDefault();
});

// Each screen is its own chunk, loaded when first opened: the first load stays small on mobile data.
const router = createBrowserRouter(
    [
        {
            element: <Providers />,
            errorElement: <RouteError />,
            hydrateFallbackElement: <Loading />,
            children: [
                {
                    path: '/login',
                    lazy: () => import('./pages/login').then(module => ({ Component: module.LoginPage })),
                },
                {
                    path: '/invite/:token',
                    lazy: () => import('./pages/join').then(module => ({ Component: module.JoinPage })),
                },
                {
                    path: '/print',
                    element: <Protected bare />,
                    children: [
                        {
                            index: true,
                            lazy: () =>
                                import('./pages/print').then(module => ({ Component: module.PrintPage })),
                        },
                        {
                            path: 'purchase',
                            lazy: () =>
                                import('./pages/purchase-print').then(module => ({
                                    Component: module.PurchasePrintPage,
                                })),
                        },
                        {
                            path: 'profit',
                            lazy: () =>
                                import('./pages/profit-print').then(module => ({
                                    Component: module.ProfitPrintPage,
                                })),
                        },
                    ],
                },
                {
                    // Full-screen editors (phase 15): the page editor and the theme, with their own top bar.
                    // No path of its own: /store itself is the Online store overview, in the usual layout.
                    element: <Protected bare />,
                    children: [
                        {
                            path: '/store/design/:kind/:pageId?',
                            lazy: () =>
                                import('./pages/page-editor').then(module => ({
                                    Component: module.PageEditorPage,
                                })),
                        },
                        {
                            path: '/store/theme',
                            lazy: () =>
                                import('./pages/theme-editor').then(module => ({
                                    Component: module.ThemeEditorPage,
                                })),
                        },
                    ],
                },
                {
                    path: '/',
                    element: <Protected />,
                    children: [
                        {
                            index: true,
                            lazy: () =>
                                import('./pages/home').then(module => ({ Component: module.HomePage })),
                        },
                        {
                            path: 'reports',
                            lazy: () =>
                                import('./pages/reports').then(module => ({ Component: module.ReportsPage })),
                        },
                        {
                            path: 'orders',
                            lazy: () =>
                                import('./pages/orders').then(module => ({ Component: module.OrdersPage })),
                        },
                        {
                            path: 'orders/confirm',
                            lazy: () =>
                                import('./pages/confirm-orders').then(module => ({
                                    Component: module.ConfirmOrdersPage,
                                })),
                        },
                        {
                            path: 'orders/tasks',
                            lazy: () =>
                                import('./pages/my-tasks').then(module => ({
                                    Component: module.MyTasksPage,
                                })),
                        },
                        {
                            path: 'orders/staff-report',
                            lazy: () =>
                                import('./pages/staff-report').then(module => ({
                                    Component: module.StaffReportPage,
                                })),
                        },
                        {
                            path: 'orders/drafts',
                            lazy: () =>
                                import('./pages/draft-orders').then(module => ({
                                    Component: module.DraftOrdersPage,
                                })),
                        },
                        {
                            path: 'products/reviews',
                            lazy: () =>
                                import('./pages/reviews').then(module => ({ Component: module.ReviewsPage })),
                        },
                        {
                            path: 'marketing/quantity-offers',
                            lazy: () =>
                                import('./pages/quantity-offers').then(module => ({
                                    Component: module.QuantityOffersPage,
                                })),
                        },
                        {
                            path: 'marketing/quantity-offers/:id',
                            lazy: () =>
                                import('./pages/quantity-offer').then(module => ({
                                    Component: module.QuantityOfferPage,
                                })),
                        },
                        {
                            path: 'marketing/coupons',
                            lazy: () =>
                                import('./pages/coupons').then(module => ({ Component: module.CouponsPage })),
                        },
                        {
                            path: 'marketing/coupons/:id',
                            lazy: () =>
                                import('./pages/coupon').then(module => ({ Component: module.CouponPage })),
                        },
                        {
                            path: 'orders/phone',
                            lazy: () =>
                                import('./pages/phone-order').then(module => ({
                                    Component: module.PhoneOrderPage,
                                })),
                        },
                        {
                            path: 'products',
                            lazy: () =>
                                import('./pages/products').then(module => ({
                                    Component: module.ProductsPage,
                                })),
                        },
                        {
                            path: 'products/categories',
                            lazy: () =>
                                import('./pages/categories').then(module => ({
                                    Component: module.CategoriesPage,
                                })),
                        },
                        {
                            path: 'products/bulk',
                            lazy: () =>
                                import('./pages/bulk-edit').then(module => ({
                                    Component: module.BulkEditPage,
                                })),
                        },
                        {
                            path: 'products/variation-kinds',
                            lazy: () =>
                                import('./pages/variation-kinds').then(module => ({
                                    Component: module.VariationKindsPage,
                                })),
                        },
                        {
                            path: 'products/media',
                            lazy: () =>
                                import('./pages/media-library').then(module => ({
                                    Component: module.MediaLibraryPage,
                                })),
                        },
                        {
                            path: 'products/import',
                            lazy: () =>
                                import('./pages/import-export').then(module => ({
                                    Component: module.ImportExportPage,
                                })),
                        },
                        {
                            path: 'marketing/scripts',
                            lazy: () =>
                                import('./pages/custom-scripts').then(module => ({
                                    Component: module.CustomScriptsPage,
                                })),
                        },
                        {
                            path: 'products/stock',
                            lazy: () =>
                                import('./pages/stock').then(module => ({ Component: module.StockPage })),
                        },
                        {
                            path: 'products/brands',
                            lazy: () =>
                                import('./pages/brands').then(module => ({ Component: module.BrandsPage })),
                        },
                        {
                            path: 'products/brands/new',
                            lazy: () =>
                                import('./pages/brand').then(module => ({ Component: module.BrandPage })),
                        },
                        {
                            path: 'products/brands/:id',
                            lazy: () =>
                                import('./pages/brand').then(module => ({ Component: module.BrandPage })),
                        },
                        {
                            path: 'products/suppliers',
                            lazy: () =>
                                import('./pages/suppliers').then(module => ({
                                    Component: module.SuppliersPage,
                                })),
                        },
                        {
                            path: 'products/suppliers/new',
                            lazy: () =>
                                import('./pages/supplier').then(module => ({
                                    Component: module.SupplierPage,
                                })),
                        },
                        {
                            path: 'products/suppliers/:id',
                            lazy: () =>
                                import('./pages/supplier').then(module => ({
                                    Component: module.SupplierPage,
                                })),
                        },
                        {
                            path: 'products/purchases',
                            lazy: () =>
                                import('./pages/purchases').then(module => ({
                                    Component: module.PurchasesPage,
                                })),
                        },
                        {
                            path: 'products/purchases/new',
                            lazy: () =>
                                import('./pages/purchase').then(module => ({
                                    Component: module.PurchasePage,
                                })),
                        },
                        {
                            path: 'products/purchases/:id',
                            lazy: () =>
                                import('./pages/purchase').then(module => ({
                                    Component: module.PurchasePage,
                                })),
                        },
                        {
                            path: 'products/branches',
                            lazy: () =>
                                import('./pages/branches').then(module => ({
                                    Component: module.BranchesPage,
                                })),
                        },
                        {
                            path: 'products/branches/new',
                            lazy: () =>
                                import('./pages/branch').then(module => ({ Component: module.BranchPage })),
                        },
                        {
                            path: 'products/branches/:id',
                            lazy: () =>
                                import('./pages/branch').then(module => ({ Component: module.BranchPage })),
                        },
                        {
                            path: 'products/transfers',
                            lazy: () =>
                                import('./pages/transfers').then(module => ({
                                    Component: module.TransfersPage,
                                })),
                        },
                        {
                            path: 'products/transfers/new',
                            lazy: () =>
                                import('./pages/transfer').then(module => ({
                                    Component: module.TransferPage,
                                })),
                        },
                        {
                            path: 'products/transfers/:id',
                            lazy: () =>
                                import('./pages/transfer').then(module => ({
                                    Component: module.TransferPage,
                                })),
                        },
                        {
                            path: 'products/:id',
                            lazy: () =>
                                import('./pages/product-form').then(module => ({
                                    Component: module.ProductFormPage,
                                })),
                        },
                        {
                            path: 'orders/payments',
                            lazy: () =>
                                import('./pages/verify-payments').then(module => ({
                                    Component: module.VerifyPaymentsPage,
                                })),
                        },
                        {
                            path: 'marketing/tiktok-google',
                            lazy: () =>
                                import('./pages/other-tracking').then(module => ({
                                    Component: module.OtherTrackingPage,
                                })),
                        },
                        {
                            path: 'marketing/feeds',
                            lazy: () =>
                                import('./pages/product-feeds').then(module => ({
                                    Component: module.ProductFeedsPage,
                                })),
                        },
                        {
                            path: 'marketing/tracking',
                            lazy: () =>
                                import('./pages/meta-tracking').then(module => ({
                                    Component: module.MetaTrackingPage,
                                })),
                        },
                        {
                            path: 'orders/unmapped-addresses',
                            lazy: () =>
                                import('./pages/unmapped-addresses').then(module => ({
                                    Component: module.UnmappedAddressesPage,
                                })),
                        },
                        {
                            path: 'settings/couriers',
                            lazy: () =>
                                import('./pages/courier-settings').then(module => ({
                                    Component: module.CourierSettingsPage,
                                })),
                        },
                        {
                            path: 'orders/payment-reviews',
                            lazy: () =>
                                import('./pages/payment-reviews').then(module => ({
                                    Component: module.PaymentReviewsPage,
                                })),
                        },
                        {
                            path: 'settings/online-payments',
                            lazy: () =>
                                import('./pages/online-payment-settings').then(module => ({
                                    Component: module.OnlinePaymentSettingsPage,
                                })),
                        },
                        {
                            path: 'orders/:id',
                            lazy: () =>
                                import('./pages/order-detail').then(module => ({
                                    Component: module.OrderDetailPage,
                                })),
                        },
                        {
                            path: 'settings/staff',
                            lazy: () =>
                                import('./pages/staff').then(module => ({ Component: module.StaffPage })),
                        },
                        {
                            path: 'settings/activity',
                            lazy: () =>
                                import('./pages/activity-log').then(module => ({
                                    Component: module.ActivityLogPage,
                                })),
                        },
                        {
                            path: 'account/security',
                            lazy: () =>
                                import('./pages/my-security').then(module => ({
                                    Component: module.MySecurityPage,
                                })),
                        },
                        {
                            path: 'settings/orders',
                            lazy: () =>
                                import('./pages/order-settings').then(module => ({
                                    Component: module.OrderSettingsPage,
                                })),
                        },
                        {
                            path: 'settings/accounts',
                            lazy: () =>
                                import('./pages/account-settings').then(module => ({
                                    Component: module.AccountSettingsPage,
                                })),
                        },
                        {
                            path: 'settings/branches',
                            lazy: () =>
                                import('./pages/branch-settings').then(module => ({
                                    Component: module.BranchSettingsPage,
                                })),
                        },
                        {
                            path: 'settings/purchases',
                            lazy: () =>
                                import('./pages/purchase-settings').then(module => ({
                                    Component: module.PurchaseSettingsPage,
                                })),
                        },
                        {
                            path: 'settings/products',
                            lazy: () =>
                                import('./pages/product-settings').then(module => ({
                                    Component: module.ProductSettingsPage,
                                })),
                        },
                        {
                            path: 'settings/cost',
                            lazy: () =>
                                import('./pages/cost-settings').then(module => ({
                                    Component: module.CostSettingsPage,
                                })),
                        },
                        {
                            path: 'settings/invoice',
                            lazy: () =>
                                import('./pages/print-settings').then(module => ({
                                    Component: module.PrintSettingsPage,
                                })),
                        },
                        {
                            path: 'settings/payments',
                            lazy: () =>
                                import('./pages/payment-settings').then(module => ({
                                    Component: module.PaymentSettingsPage,
                                })),
                        },
                        {
                            path: 'settings/fraud',
                            lazy: () =>
                                import('./pages/fraud-settings').then(module => ({
                                    Component: module.FraudSettingsPage,
                                })),
                        },
                        {
                            path: 'orders/woocommerce',
                            lazy: () =>
                                import('./pages/woo-orders').then(module => ({
                                    Component: module.WooOrdersPage,
                                })),
                        },
                        {
                            path: 'orders/incomplete',
                            lazy: () =>
                                import('./pages/incomplete-orders').then(module => ({
                                    Component: module.IncompleteOrdersPage,
                                })),
                        },
                        {
                            path: 'customers/messages',
                            lazy: () =>
                                import('./pages/contact-messages').then(module => ({
                                    Component: module.ContactMessagesPage,
                                })),
                        },
                        {
                            path: 'customers/privacy',
                            lazy: () =>
                                import('./pages/privacy-requests').then(module => ({
                                    Component: module.PrivacyRequestsPage,
                                })),
                        },
                        {
                            path: 'customers/blocked',
                            lazy: () =>
                                import('./pages/block-list').then(module => ({
                                    Component: module.BlockListPage,
                                })),
                        },
                        {
                            path: 'settings/woocommerce',
                            lazy: () =>
                                import('./pages/woo-migration').then(module => ({
                                    Component: module.WooMigrationPage,
                                })),
                        },
                        {
                            path: 'settings/sms',
                            lazy: () =>
                                import('./pages/sms-settings').then(module => ({
                                    Component: module.SmsSettingsPage,
                                })),
                        },
                        {
                            path: 'settings/delivery',
                            lazy: () =>
                                import('./pages/delivery-settings').then(module => ({
                                    Component: module.DeliverySettingsPage,
                                })),
                        },
                        {
                            path: 'accounts',
                            lazy: () =>
                                import('./pages/accounts').then(module => ({
                                    Component: module.AccountsPage,
                                })),
                        },
                        {
                            path: 'accounts/new',
                            lazy: () =>
                                import('./pages/account').then(module => ({ Component: module.AccountPage })),
                        },
                        {
                            path: 'accounts/expenses',
                            lazy: () =>
                                import('./pages/expenses').then(module => ({
                                    Component: module.ExpensesPage,
                                })),
                        },
                        {
                            path: 'accounts/expenses/new',
                            lazy: () =>
                                import('./pages/expense').then(module => ({ Component: module.ExpensePage })),
                        },
                        {
                            path: 'accounts/expenses/:id',
                            lazy: () =>
                                import('./pages/expense').then(module => ({ Component: module.ExpensePage })),
                        },
                        {
                            path: 'orders/returns',
                            lazy: () =>
                                import('./pages/returned-parcels').then(module => ({
                                    Component: module.ReturnedParcelsPage,
                                })),
                        },
                        {
                            path: 'accounts/reconciliation',
                            lazy: () =>
                                import('./pages/reconciliation').then(module => ({
                                    Component: module.ReconciliationPage,
                                })),
                        },
                        {
                            path: 'accounts/reconciliation/statements/:id',
                            lazy: () =>
                                import('./pages/reconciliation').then(module => ({
                                    Component: module.PayoutStatementPage,
                                })),
                        },
                        {
                            path: 'settings/reconciliation',
                            lazy: () =>
                                import('./pages/reconciliation-settings').then(module => ({
                                    Component: module.ReconciliationSettingsPage,
                                })),
                        },
                        {
                            path: 'accounts/transactions',
                            lazy: () =>
                                import('./pages/transactions').then(module => ({
                                    Component: module.TransactionsPage,
                                })),
                        },
                        {
                            path: 'accounts/profit',
                            lazy: () =>
                                import('./pages/profit-loss').then(module => ({
                                    Component: module.ProfitLossPage,
                                })),
                        },
                        {
                            path: 'accounts/:id',
                            lazy: () =>
                                import('./pages/account').then(module => ({ Component: module.AccountPage })),
                        },
                        {
                            path: 'customers',
                            lazy: () =>
                                import('./pages/customers').then(module => ({
                                    Component: module.CustomersPage,
                                })),
                        },
                        {
                            path: 'customers/:id',
                            lazy: () =>
                                import('./pages/customer-detail').then(module => ({
                                    Component: module.CustomerDetailPage,
                                })),
                        },
                        {
                            path: 'settings/store',
                            lazy: () =>
                                import('./pages/store-settings').then(module => ({
                                    Component: module.StoreSettingsPage,
                                })),
                        },
                        {
                            path: 'store',
                            lazy: () =>
                                import('./pages/online-store').then(module => ({
                                    Component: module.OnlineStorePage,
                                })),
                        },
                        {
                            path: 'store/theme-builder',
                            lazy: () =>
                                import('./pages/theme-builder').then(module => ({
                                    Component: module.ThemeBuilderPage,
                                })),
                        },
                        {
                            path: 'store/pages',
                            lazy: () =>
                                import('./pages/content-pages').then(module => ({
                                    Component: module.ContentPagesPage,
                                })),
                        },
                        {
                            path: 'sales-pages',
                            lazy: () =>
                                import('./pages/sales-pages').then(module => ({
                                    Component: module.SalesPagesPage,
                                })),
                        },
                        {
                            path: 'orders/campaigns',
                            lazy: () =>
                                import('./pages/order-campaigns').then(module => ({
                                    Component: module.OrderCampaignsPage,
                                })),
                        },
                        {
                            path: 'store/pages/:id',
                            lazy: () =>
                                import('./pages/content-page-edit').then(module => ({
                                    Component: module.ContentPageEditPage,
                                })),
                        },
                        {
                            path: 'store/menus',
                            lazy: () =>
                                import('./pages/content-menus').then(module => ({
                                    Component: module.ContentMenusPage,
                                })),
                        },
                        {
                            path: 'store/search',
                            lazy: () =>
                                import('./pages/search-settings').then(module => ({
                                    Component: module.SearchSettingsPage,
                                })),
                        },
                        {
                            path: 'store/status',
                            lazy: () =>
                                import('./pages/store-status').then(module => ({
                                    Component: module.StoreStatusPage,
                                })),
                        },
                        {
                            path: 'ui-kit',
                            lazy: () =>
                                import('./pages/ui-kit').then(module => ({ Component: module.UiKitPage })),
                        },
                        {
                            path: '*',
                            lazy: () =>
                                import('./pages/not-found').then(module => ({
                                    Component: module.NotFoundPage,
                                })),
                        },
                    ],
                },
            ],
        },
    ],
    { basename: '/admin' },
);

/** Providers that need the router (sign-out navigates to the sign-in page). */
function Providers() {
    return (
        <AuthProvider onSignedOut={() => void router.navigate('/login', { replace: true })}>
            <Outlet />
        </AuthProvider>
    );
}

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <QueryClientProvider client={queryClient}>
            <I18nProvider>
                <MotionRoot>
                    <ToastProvider>
                        <ConfirmProvider>
                            <RouterProvider router={router} />
                        </ConfirmProvider>
                    </ToastProvider>
                </MotionRoot>
            </I18nProvider>
        </QueryClientProvider>
    </StrictMode>,
);
