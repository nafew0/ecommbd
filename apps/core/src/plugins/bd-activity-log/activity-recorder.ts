import { bdStatusOf, maskEmail, maskPhone } from '@ecommbd/shared';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import {
    EventBus,
    Logger,
    OrderStateTransitionEvent,
    ProductEvent,
    RequestContext,
    SettingsStoreService,
    type VendureEvent,
} from '@vendure/core';
import type { Type } from '@vendure/common/lib/shared-types';
import { BdActivityEvent } from '../bd-core';
import {
    StaffLockedEvent,
    StaffLoginEvent,
    StaffLoginFailedEvent,
    StaffSessionRevokedEvent,
    StaffTwoFactorEvent,
    StaffTwoFactorPolicyEvent,
    StaffUnlockedEvent,
} from '../bd-staff-auth';
import { ActivityLogService } from './activity-log.service';
import { loggerCtx } from './constants';
import { changedPaths } from './sanitize';

/** Settings-store keys that are not settings a person changed: bookkeeping, and per-user choices. */
const NOT_SETTINGS = /^bdAdmin\.|^bdStore\.(history|defaults)$|status$/i;

/** A sign-in name is an email or a phone number: only a masked form is kept. */
const maskName = (identifier: string) =>
    identifier.includes('@') ? maskEmail(identifier) : maskPhone(identifier);

/**
 * Listens for everything the activity log records (roadmap phase 24) and writes it. A listener
 * runs after the action has finished, in its own transaction, and never throws back into it.
 */
@Injectable()
export class ActivityRecorder implements OnApplicationBootstrap {
    constructor(
        private events: EventBus,
        private log: ActivityLogService,
        private settingsStore: SettingsStoreService,
    ) {}

    onApplicationBootstrap() {
        // What other plugins ask to have recorded: staff changes, prices, stock, exports, picks.
        this.on(BdActivityEvent, event =>
            this.log.record(event.ctx, event.input, { userId: event.input.actorUserId ?? undefined }),
        );

        this.on(OrderStateTransitionEvent, event => {
            const { fromState, toState, order, ctx } = event;
            // Placed orders only, and not what a shopper does at checkout (placing the order, paying
            // online): that is in the order's own history, and is not staff activity. Staff, the
            // scheduled tasks and courier updates are recorded.
            if (!bdStatusOf(toState) && !bdStatusOf(fromState)) return;
            if (ctx.apiType === 'shop') return;
            return this.log.record(ctx, {
                action: 'order.status',
                entityType: 'Order',
                entityId: order.id,
                before: { state: fromState },
                after: {
                    state: toState,
                    orderNumber: order.customFields.orderNumber ?? order.code,
                    ...(toState === 'Cancelled' && order.customFields.cancelReason
                        ? { cancelReason: order.customFields.cancelReason }
                        : {}),
                },
            });
        });

        this.on(ProductEvent, event => {
            // Edits by a signed-in person; a bulk import (thousands of products in a job) is not listed one by one.
            if (!event.ctx.req || !event.ctx.activeUserId) return;
            return this.log.record(event.ctx, {
                action: `product.${event.type}`,
                entityType: 'Product',
                entityId: event.entity.id,
                after: { name: productName(event.entity) },
            });
        });

        this.on(StaffLoginEvent, event =>
            this.log.record(
                event.ctx,
                {
                    action: 'login.success',
                    entityType: 'User',
                    entityId: event.input.userId,
                    after: { method: event.input.method, newDevice: event.input.newDevice },
                },
                { userId: event.input.userId },
            ),
        );
        this.on(StaffLoginFailedEvent, event => {
            // Refusals while locked or made to wait are not tries: an attacker could write
            // thousands of them. The wrong tries themselves are limited, and the lock is recorded.
            if (event.input.reason !== 'credentials' && event.input.reason !== 'code') return;
            return this.log.record(
                event.ctx,
                {
                    action: 'login.failed',
                    entityType: 'User',
                    entityId: event.input.userId,
                    after: { reason: event.input.reason },
                },
                { userId: event.input.userId, fallbackName: maskName(event.input.identifier) },
            );
        });
        this.on(StaffLockedEvent, event =>
            this.log.record(
                event.ctx,
                {
                    action: 'login.locked',
                    entityType: 'User',
                    entityId: event.input.userId,
                    after: { until: event.input.until.toISOString() },
                },
                { userId: event.input.userId, fallbackName: maskName(event.input.identifier) },
            ),
        );
        this.on(StaffUnlockedEvent, event =>
            this.log.record(
                event.ctx,
                { action: 'login.unlocked', entityType: 'User', entityId: event.input.userId },
                { userId: event.input.byUserId },
            ),
        );
        this.on(StaffTwoFactorEvent, event =>
            this.log.record(
                event.ctx,
                {
                    action: 'login.twoFactor',
                    entityType: 'User',
                    entityId: event.input.userId,
                    after: { change: event.input.action },
                },
                { userId: event.input.byUserId },
            ),
        );
        this.on(StaffTwoFactorPolicyEvent, event =>
            this.log.record(
                event.ctx,
                {
                    action: 'login.twoFactorPolicy',
                    entityType: 'Settings',
                    entityId: 'bdStaffAuth.settings',
                    before: { requireForAll: !event.input.requireForAll },
                    after: { requireForAll: event.input.requireForAll },
                },
                { userId: event.input.byUserId },
            ),
        );
        this.on(StaffSessionRevokedEvent, event =>
            this.log.record(
                event.ctx,
                {
                    action: 'login.sessionsEnded',
                    entityType: 'User',
                    entityId: event.input.userId,
                    after: { sessions: event.input.sessions, reason: event.input.reason },
                },
                // A timeout has nobody behind it.
                { userId: event.input.byUserId ?? undefined, fallbackName: 'System' },
            ),
        );

        this.watchSettings();
    }

    /**
     * Every settings screen saves through Vendure's SettingsStoreService.set, which has no event:
     * it is wrapped here, once, so a save by a signed-in staff member is recorded with the names
     * of the fields that changed. Values are never kept (some settings are keys and passwords).
     */
    private watchSettings() {
        const store = this.settingsStore as unknown as {
            set: (...args: unknown[]) => Promise<{ result: boolean }>;
        };
        const original = store.set.bind(this.settingsStore);
        store.set = async (...args: unknown[]) => {
            const ctx = args.find((arg): arg is RequestContext => arg instanceof RequestContext);
            const [key, value] = args.filter(arg => arg !== ctx) as [string, unknown];
            const watched =
                !!ctx?.req && !!ctx.activeUserId && ctx.apiType === 'admin' && !NOT_SETTINGS.test(key);
            let before: unknown;
            if (watched) {
                before = await this.settingsStore.get(ctx, key).catch(() => undefined);
            }
            const result = await original(...args);
            if (watched && result.result) {
                const fields = changedPaths(before ?? {}, value ?? {});
                if (fields.length) {
                    // Delivered once the save has committed (and not at all if it is rolled back).
                    await this.events
                        .publish(
                            new BdActivityEvent(ctx, {
                                action: 'settings.changed',
                                entityType: 'Settings',
                                entityId: key,
                                after: { fields: fields.slice(0, 60) },
                            }),
                        )
                        .catch(() => undefined);
                }
            }
            return result;
        };
    }

    private on<T extends VendureEvent>(type: Type<T>, record: (event: T) => Promise<void> | void) {
        this.events.ofType(type).subscribe(event => {
            void (async () => record(event))().catch((error: unknown) =>
                Logger.error(`Activity log listener failed: ${String(error)}`, loggerCtx),
            );
        });
    }
}

function productName(product: { name?: string; slug?: string; translations?: Array<{ name: string }> }) {
    return product.name ?? product.translations?.[0]?.name ?? product.slug ?? '';
}
