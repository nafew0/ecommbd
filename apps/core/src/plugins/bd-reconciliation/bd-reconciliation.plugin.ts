import { type OnApplicationBootstrap } from '@nestjs/common';
import { I18nService, PluginCommonModule, VendurePlugin } from '@vendure/core';
import { BdCorePlugin, registerStoreDefaults } from '../bd-core';
import { BdOrdersPlugin } from '../bd-orders';
import { manageReconciliationPermission, readFinancePermission } from './constants';
import { reconciliationPermissionsStep } from './defaults';
import { BdCourierClaim, BdOrderReconciliation, BdPayoutRow, BdPayoutStatement } from './entities';
import { reconciliationTranslations } from './i18n';
import { reconciliationAdminApiExtensions } from './reconciliation.api';
import { ReconciliationAdminResolver } from './reconciliation.resolver';
import { ReconciliationService } from './reconciliation.service';
import { ReconciliationSettingsService } from './settings.service';

registerStoreDefaults(reconciliationPermissionsStep);

/**
 * COD reconciliation (roadmap phase 25):
 * - courier payout statements imported from a CSV file, checked strictly, each line matched to a
 *   booking by consignment ID; the same file or line is never counted twice;
 * - per order: expected COD against collected and paid out, minus the courier's charges, and the
 *   net revenue for reports;
 * - a discrepancies queue (missing, short, over, unknown, duplicate, disputed), with dispute,
 *   resolve and write off;
 * - posting a statement to phase 53's ledger;
 * - lost-parcel claims.
 */
@VendurePlugin({
    imports: [PluginCommonModule, BdCorePlugin, BdOrdersPlugin],
    entities: [BdPayoutStatement, BdPayoutRow, BdOrderReconciliation, BdCourierClaim],
    providers: [ReconciliationSettingsService, ReconciliationService],
    adminApiExtensions: {
        schema: reconciliationAdminApiExtensions,
        resolvers: [ReconciliationAdminResolver],
    },
    configuration: config => {
        config.authOptions.customPermissions = [
            ...(config.authOptions.customPermissions ?? []),
            readFinancePermission,
            manageReconciliationPermission,
        ];
        config.settingsStoreFields = {
            ...config.settingsStoreFields,
            bdReconciliation: [
                {
                    name: 'settings',
                    readonly: true,
                    requiresPermission: {
                        read: readFinancePermission.Permission,
                        write: manageReconciliationPermission.Permission,
                    },
                },
            ],
        };
        return config;
    },
    compatibility: '^3.8.0',
})
export class BdReconciliationPlugin implements OnApplicationBootstrap {
    constructor(private i18n: I18nService) {}

    onApplicationBootstrap() {
        this.i18n.addTranslation('en', reconciliationTranslations.en);
        this.i18n.addTranslation('bn', reconciliationTranslations.bn);
    }
}
