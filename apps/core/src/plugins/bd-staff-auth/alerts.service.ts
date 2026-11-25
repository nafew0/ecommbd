import { maskPhone } from '@ecommbd/shared';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import {
    AdministratorService,
    EventBus,
    type ID,
    LanguageCode,
    Logger,
    type RequestContext,
} from '@vendure/core';
import { StoreSettingsService } from '../bd-core';
import { SmsService } from '../notifications';
import { BD_STAFF_AUTH_PLUGIN_OPTIONS, type BdStaffAuthPluginOptions, loggerCtx } from './constants';
import { StaffLockedEvent, StaffLoginEvent } from './events';
import { ALERT_SMS } from './i18n';
import { LoginGuardService } from './login-guard.service';
import { describeDevice } from './totp';

/**
 * SMS to the store owner's own mobile (Store settings, private) when a staff member signs in on a
 * new device and when an account is locked. Sent through phase 23's outbox after the sign-in is
 * done, so it can never hold a sign-in up; with no owner mobile set, nothing is sent.
 */
@Injectable()
export class StaffAlertsService implements OnApplicationBootstrap {
    constructor(
        @Inject(BD_STAFF_AUTH_PLUGIN_OPTIONS) private options: BdStaffAuthPluginOptions,
        private events: EventBus,
        private sms: SmsService,
        private storeSettings: StoreSettingsService,
        private administrators: AdministratorService,
        private guard: LoginGuardService,
    ) {}

    onApplicationBootstrap() {
        this.events.ofType(StaffLoginEvent).subscribe(event => {
            if (!event.input.newDevice || this.options.newDeviceAlerts === false) return;
            const { userId, deviceKey, userAgent } = event.input;
            this.send(event.ctx, `staff-device:${userId}:${deviceKey}`, userId, (language, name) =>
                ALERT_SMS.newDevice[language](name, describeDevice(userAgent)),
            );
        });
        this.events.ofType(StaffLockedEvent).subscribe(event => {
            const { userId, until } = event.input;
            // A name nobody has can be "locked" too; there is no one to tell the owner about.
            if (userId === null) return;
            const minutes = Math.max(1, Math.round(this.guard.limits.lockMs / 60_000));
            this.send(
                event.ctx,
                `staff-lock:${userId}:${Math.floor(until.getTime() / 60_000)}`,
                userId,
                (language, name) => ALERT_SMS.locked[language](name, minutes),
            );
        });
    }

    private send(
        ctx: RequestContext,
        key: string,
        userId: ID,
        text: (language: 'bn' | 'en', name: string) => string,
    ) {
        void (async () => {
            const to = (await this.storeSettings.get(ctx)).profile.ownerPhone;
            if (!to) return;
            const administrator = await this.administrators.findOneByUserId(ctx, userId);
            const name =
                `${administrator?.firstName ?? ''} ${administrator?.lastName ?? ''}`.trim().slice(0, 40) ||
                'staff';
            const language = ctx.channel.defaultLanguageCode === LanguageCode.en ? 'en' : 'bn';
            const message = await this.sms.queueSecuritySms(ctx, {
                to,
                text: text(language, name),
                language,
                key,
            });
            if (message) Logger.verbose(`Security SMS queued for ${maskPhone(to)}`, loggerCtx);
        })().catch((error: unknown) =>
            Logger.error(`Could not send a security SMS: ${String(error)}`, loggerCtx),
        );
    }
}
