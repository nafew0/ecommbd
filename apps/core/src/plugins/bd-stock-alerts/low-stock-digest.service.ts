import { dhakaDateKey, lowStockDigestText, planLowStockDigest } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { Logger, RequestContext, TransactionalConnection } from '@vendure/core';
import { In } from 'typeorm';
import { LowStockSettingsService, StockService } from '../bd-catalog';
import { StoreSettingsService } from '../bd-core';
import { SmsService, STOCK_ALERT_EVENT, TestEmailService } from '../notifications';
import { BdLowStockNotice } from './low-stock-notice.entity';

const loggerCtx = 'BdStockAlertsPlugin';

export interface LowStockDigestResult {
    /** Variations named today (low, and not told about since they were last restocked). */
    fresh: number;
    total: number;
    sms: boolean;
    email: boolean;
}

/**
 * The daily low-stock digest (roadmap phase 26), to the owner's mobile through phase 23's SMS
 * outbox and/or to the store's email through SMTP.
 * - Nothing is sent when nothing new is low.
 * - A variation is named once; it is named again only after it has been restocked above its
 *   alert quantity and has run low again.
 * - At most one SMS a Dhaka day (the outbox's key), and never to a placeholder email.
 */
@Injectable()
export class LowStockDigestService {
    constructor(
        private connection: TransactionalConnection,
        private stock: StockService,
        private settings: LowStockSettingsService,
        private storeSettings: StoreSettingsService,
        private sms: SmsService,
        private email: TestEmailService,
    ) {}

    async run(ctx: RequestContext, now = new Date()): Promise<LowStockDigestResult> {
        const nothing = { fresh: 0, total: 0, sms: false, email: false };
        const { digest } = await this.settings.get(ctx);
        if (digest === 'off') return nothing;
        const repository = this.connection.getRepository(ctx, BdLowStockNotice);
        const rows = await this.stock.lowStockRows(ctx);
        const told = (await repository.find({ select: { variantId: true } })).map(notice =>
            String(notice.variantId),
        );
        const plan = planLowStockDigest(
            rows.map(row => ({ variantId: String(row.id), name: row.sku, available: row.available })),
            told,
        );
        // Restocked: forgotten, so running low again is news.
        if (plan.restocked.length) await repository.delete({ variantId: In(plan.restocked.map(Number)) });
        if (!plan.fresh.length) return { ...nothing, total: plan.total };

        const store = await this.storeSettings.get(ctx);
        const language = store.locale.defaultLanguage === 'en' ? 'en' : 'bn';
        // The owner reads the digest in the store's language, whatever the task's context says.
        const named = await this.stock.variantNames(
            new RequestContext({
                apiType: ctx.apiType,
                channel: ctx.channel,
                languageCode: language as never,
                isAuthorized: ctx.isAuthorized,
                authorizedAsOwnerOnly: ctx.authorizedAsOwnerOnly,
                session: ctx.session,
            }),
            plan.fresh.slice(0, 30).map(item => item.variantId),
        );
        const fresh = plan.fresh.map(item => ({ ...item, name: named.get(item.variantId) ?? item.name }));
        const result: LowStockDigestResult = {
            fresh: fresh.length,
            total: plan.total,
            sms: false,
            email: false,
        };
        if (digest === 'sms' || digest === 'both') {
            const message = await this.sms.queueSecuritySms(ctx, {
                to: store.profile.ownerPhone,
                text: lowStockDigestText({ fresh, total: plan.total }, language, 'sms').body,
                language,
                key: `low-stock:${dhakaDateKey(now)}`,
                event: STOCK_ALERT_EVENT,
            });
            result.sms = !!message && message.status !== 'skipped';
        }
        if (digest === 'email' || digest === 'both') {
            const text = lowStockDigestText({ fresh, total: plan.total }, language, 'email');
            // `sendPlain` refuses an empty, malformed or placeholder address itself.
            const error = await this.email.sendPlain(store.profile.email, text.subject, text.body);
            result.email = error === null;
        }
        if (result.sms || result.email) {
            await repository
                .createQueryBuilder()
                .insert()
                .values(fresh.map(item => ({ variantId: Number(item.variantId) })))
                .orIgnore()
                .execute();
        } else {
            // Not marked as told: the owner hears about them once a mobile or an email is set.
            Logger.warn('The low-stock digest had nowhere to go (no owner mobile or store email)', loggerCtx);
        }
        return result;
    }
}
