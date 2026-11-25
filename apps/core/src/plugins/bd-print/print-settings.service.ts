import {
    defaultPrintSettings,
    parsePrintSettings,
    type PrintSettings,
    type SettingsFieldError,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { AssetService, ConfigService, type ID, RequestContext, SettingsStoreService } from '@vendure/core';
import { mergeDefaults } from '../bd-core';
import { rawId } from '../bd-branches/ids';
import { PRINT_SETTINGS_KEY } from './constants';

export type UpdatePrintSettingsResult =
    { settings: PrintSettings; errors: [] } | { settings: null; errors: SettingsFieldError[] };

/** Print settings in Vendure's settings store. Only this service writes them. */
@Injectable()
export class PrintSettingsService {
    constructor(
        private settingsStore: SettingsStoreService,
        private assets: AssetService,
        private config: ConfigService,
    ) {}

    async get(ctx: RequestContext): Promise<PrintSettings> {
        const stored = await this.settingsStore.get<PrintSettings>(ctx, PRINT_SETTINGS_KEY);
        return mergeDefaults(defaultPrintSettings(), stored ?? undefined);
    }

    async update(ctx: RequestContext, input: unknown): Promise<UpdatePrintSettingsResult> {
        const parsed = parsePrintSettings(input);
        if (!parsed.ok) {
            return { settings: null, errors: parsed.errors };
        }
        // The invoice logo (phase 27) must be an image that exists, uploaded like the store logo.
        const logoId = parsed.settings.invoice.logoAssetId;
        if (logoId && !(await this.logo(ctx, logoId))) {
            return { settings: null, errors: [{ path: 'invoice.logoAssetId', code: 'notFound' }] };
        }
        const saved = await this.settingsStore.set(ctx, PRINT_SETTINGS_KEY, parsed.settings);
        if (!saved.result) {
            throw new Error(`Could not save print settings: ${saved.error}`);
        }
        return { settings: parsed.settings, errors: [] };
    }

    /**
     * The invoice logo's asset (or the asset with `id`); null when none is set or it was deleted.
     * The id is kept as the admin sent it (encoded in tests, `T_1`), like the store logo's.
     */
    async logo(ctx: RequestContext, id?: ID | null) {
        const assetId = rawId(this.config, id === undefined ? (await this.get(ctx)).invoice.logoAssetId : id);
        return assetId ? ((await this.assets.findOne(ctx, assetId)) ?? null) : null;
    }
}
