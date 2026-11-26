export const BD_STAFF_PLUGIN_OPTIONS = Symbol('BD_STAFF_PLUGIN_OPTIONS');
export const loggerCtx = 'BdStaffPlugin';

export interface BdStaffPluginOptions {
    /** Where the merchant admin is reached from outside, e.g. `https://shop.example.com/admin`: invitation links start with it. */
    adminUrl: string;
}

export const OWNER_ROLE = 'owner';
export const MANAGER_ROLE = 'manager';
/** The five roles every store starts with (bd-core/store-defaults/roles.ts). They can't be edited or deleted here. */
export const DEFAULT_ROLE_CODES = [OWNER_ROLE, MANAGER_ROLE, 'order-staff', 'packer', 'marketing'];
/** Vendure's own two roles: support's, and every shopper's. Never shown, assigned or changed here. */
export const HIDDEN_ROLE_CODES = ['__super_admin_role__', '__customer_role__'];
export const CUSTOM_ROLE_PREFIX = 'custom-';

/** An invitation link works once, for this long. */
export const INVITE_TTL_MS = 48 * 3_600_000;
/** After the new owner accepts, the current owner has this long to cancel. */
export const TRANSFER_WINDOW_MS = 24 * 3_600_000;
/** An offer nobody accepted lapses after this long. */
export const TRANSFER_OFFER_TTL_MS = 7 * 24 * 3_600_000;
export const MIN_PASSWORD_LENGTH = 8;

/**
 * What a custom role may be made of, grouped for the admin's checkboxes. Nothing else can be put in
 * a role through our API: not SuperAdmin, not Vendure's channel, seller or API-key permissions.
 * `ownerOnly` permissions can be given only by an owner.
 */
export const ASSIGNABLE_PERMISSIONS: ReadonlyArray<{
    group: string;
    permissions: readonly string[];
    ownerOnly?: boolean;
}> = [
    {
        group: 'orders',
        permissions: [
            'ReadOrder',
            'UpdateOrder',
            'ConfirmOrder',
            'CancelOrder',
            'PackOrder',
            'PrintOrders',
            'BookCourier',
            'CreateManualOrder',
            'EditOrder',
            'ApplyManualDiscount',
            'OverridePrice',
            'UnlimitedDiscount',
            'VerifyPayment',
            'ReadRisk',
        ],
    },
    {
        group: 'customers',
        permissions: ['ReadCustomer', 'CreateCustomer', 'UpdateCustomer', 'ReadCustomerContact'],
    },
    {
        group: 'products',
        permissions: [
            'ReadCatalog',
            'CreateCatalog',
            'UpdateCatalog',
            'DeleteCatalog',
            'ReadProduct',
            'CreateProduct',
            'UpdateProduct',
            'DeleteProduct',
            'ReadAsset',
            'CreateAsset',
            'ReadCost',
            'ReadBranch',
            'ManageBranch',
            'ReadPurchase',
            'ManagePurchase',
            'ImportProducts',
        ],
    },
    {
        group: 'marketing',
        permissions: [
            'ReadPromotion',
            'CreatePromotion',
            'UpdatePromotion',
            'DeletePromotion',
            'ManageContent',
            'EditStorefront',
            'ManageTracking',
        ],
    },
    {
        group: 'reports',
        permissions: [
            'ReadReports',
            'ReadSalesFigures',
            'ReadStaffReport',
            'ReadActivityLog',
            'ReadFinance',
            'ManageReconciliation',
        ],
    },
    { group: 'settings', permissions: ['ReadSettings', 'UpdateStoreSettings', 'ManagePayments'] },
    {
        group: 'owner',
        ownerOnly: true,
        permissions: ['ManageStaff', 'ExportData', 'ManageAccounts', 'ReadAdministrator'],
    },
];
