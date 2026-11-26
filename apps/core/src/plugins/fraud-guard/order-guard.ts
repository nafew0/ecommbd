import { Order, type OrderProcess, TransactionalConnection } from '@vendure/core';
import { BlockListService } from './block-list.service';
import { deviceHashOf, deviceIdOf } from './device';
import { FraudSettingsService } from './fraud-settings.service';

const MINUTE = 60_000;

/**
 * Storefront orders only (staff decide for themselves): before payment, a blocked phone or IP
 * sees a polite "not available", never "you are blocked"; too many orders from one phone in a day
 * are refused; and, when the store turns it on, a phone can't order again for N minutes after an
 * order, seeing the merchant's own message (the storefront adds a WhatsApp button).
 *
 * Phase 28: too many orders from one browser (its device ID) in the store's window are refused
 * with the same "too many" message. The order keeps the device's hash, so the next one can count it.
 * `deviceSecret` (COOKIE_SECRET) keys the hash; without it there is no limit per device.
 */
export function createFraudGuard(deviceSecret?: string): OrderProcess<never> {
    let blockList: BlockListService;
    let settings: FraudSettingsService;
    let connection: TransactionalConnection;
    return {
        init(injector) {
            blockList = injector.get(BlockListService);
            settings = injector.get(FraudSettingsService);
            connection = injector.get(TransactionalConnection);
        },
        async onTransitionStart(_fromState, toState, { ctx, order }) {
            if (toState !== 'ArrangingPayment' || ctx.apiType !== 'shop') return;
            const phone = order.customer?.customFields?.phone;
            if (
                (await blockList.find(ctx, 'phone', phone)) ||
                (await blockList.find(ctx, 'ip', ctx.req?.ip))
            ) {
                return 'message.fraud-guard.unavailable';
            }
            const { velocity, device } = await settings.get(ctx);
            const orders = connection.getRepository(ctx, Order);
            const customerId = order.customerId ?? order.customer?.id;
            if (customerId) {
                const [row] = await orders.query(
                    `SELECT COUNT(*) FILTER (WHERE "orderPlacedAt" >= $3)::int AS "today", MAX("orderPlacedAt") AS "last"
                     FROM "order" WHERE "customerId" = $1 AND "id" <> $2 AND "orderPlacedAt" IS NOT NULL
                       AND "state" <> 'Cancelled'`,
                    [customerId, order.id, new Date(Date.now() - 24 * 60 * MINUTE)],
                );
                const recent = row as { today: number; last: Date | null };
                if (velocity.duplicateOrderMinutes && recent.last) {
                    const until = new Date(recent.last).getTime() + velocity.duplicateOrderMinutes * MINUTE;
                    if (until > Date.now()) {
                        return velocity.duplicateOrderMessage[ctx.languageCode === 'en' ? 'en' : 'bn'];
                    }
                }
                if (velocity.maxOrdersPerPhonePerDay && recent.today >= velocity.maxOrdersPerPhonePerDay) {
                    return 'message.fraud-guard.too-many';
                }
            }
            const deviceId = deviceIdOf(ctx);
            if (!deviceSecret || !deviceId) return;
            const hash = deviceHashOf(deviceSecret, deviceId);
            if (device.maxOrders) {
                const [row] = await orders.query(
                    `SELECT COUNT(*)::int AS "count" FROM "order"
                     WHERE "customFieldsDevicehash" = $1 AND "id" <> $2 AND "orderPlacedAt" >= $3
                       AND "state" <> 'Cancelled'`,
                    [hash, order.id, new Date(Date.now() - device.windowHours * 60 * MINUTE)],
                );
                if ((row as { count: number }).count >= device.maxOrders)
                    return 'message.fraud-guard.too-many';
            }
            // Saved with the order when it moves on (Vendure saves it after the transition).
            order.customFields.deviceHash = hash;
        },
    };
}
