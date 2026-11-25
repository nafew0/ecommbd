import {
    dhakaParts,
    fromDhaka,
    nextAllowedSendTime,
    isWithinQuietHours,
    maskPhone,
    parseBdMobile,
    renderSmsTemplate,
    type SmsEvent,
    type SmsLanguage,
    smsSegments,
    type SmsVariable,
    startOfDhakaDay,
} from '@ecommbd/shared';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
    Customer,
    type ID,
    type JobQueue,
    JobQueueService,
    Logger,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { In, IsNull, LessThan, LessThanOrEqual, MoreThan, MoreThanOrEqual, Not } from 'typeorm';
import {
    DELIVERY_CHECK_AFTER_MS,
    DELIVERY_CHECKS_PER_RUN,
    loggerCtx,
    NOTIFICATIONS_PLUGIN_OPTIONS,
    SMS_RETRIES,
} from './constants';
import { NoProviderError, type SmsDeliveryStatus, SmsPermanentError } from './sms-driver';
import { SmsProviderService } from './sms-provider.service';
import { BdSmsMessage } from './sms-message.entity';
import { SmsSettingsService } from './sms-settings.service';
import type { NotificationsPluginOptions } from './types';

export interface QueueSmsInput {
    event: SmsEvent;
    to: string;
    language: SmsLanguage;
    values: Partial<Record<SmsVariable, string | null>>;
    /** Same key, same SMS: e.g. `order:12:confirmed:+8801712345678`. */
    key: string;
    orderId?: ID | null;
    /** OTPs: never delayed by quiet hours. */
    urgent?: boolean;
}

const COUNTED = ['queued', 'scheduled', 'sent', 'delivered'];

/** A verification code is kept only until the SMS is finished with: staff never see codes. */
function hideCode(message: BdSmsMessage): BdSmsMessage {
    if (message.event === 'otp') message.body = message.body.replace(/\d{4,8}/g, '••••••');
    // A staff invitation's link is as good as a password until it is used.
    if (message.event === INVITE_EVENT)
        message.body = message.body.replace(/\/invite\/\S+/g, '/invite/••••••');
    return message;
}
const UNIQUE_VIOLATION = '23505';

/** The event name of a security notice to the owner (phase 24): see `queueSecuritySms`. */
export const SECURITY_EVENT = 'security';
/** The event name of a staff invitation (phase 24): its link is hidden once the SMS is finished with. */
export const INVITE_EVENT = 'invite';
/** The event name of the daily low-stock digest to the owner (phase 26). */
export const STOCK_ALERT_EVENT = 'stockAlert';
/** The event name of a test SMS sent from Settings → SMS (phase 23). */
export const TEST_EVENT = 'test';
const TEST_TEXT: Record<SmsLanguage, string> = {
    bn: 'এটি একটি পরীক্ষামূলক এসএমএস। আপনার দোকানের এসএমএস ঠিকমতো যাচ্ছে।',
    en: 'This is a test SMS. SMS from your store are working.',
};
/** While staff watch a test SMS, the provider is asked about it this often, for this long. */
const TEST_CHECK_EVERY_MS = 5_000;
const TEST_CHECK_FOR_MS = 3 * 60_000;
const DELIVERY_CHECK_WINDOW_MS = 48 * 3_600_000;

/**
 * Order SMS (roadmap phase 10). `queue` writes the message (or why it was skipped) and hands it to
 * a job that sends it with retries. Only Bangladeshi mobiles; customers who opted out get only the
 * events the merchant marked as required; a cap per phone and per store a day stops SMS pumping;
 * ordinary SMS wait for the morning during quiet hours. Nothing here can make an order fail.
 */
@Injectable()
export class SmsService implements OnModuleInit {
    private queue: JobQueue<{ messageId: ID }> | undefined;
    /** Test SMS being watched: when each was last asked about. */
    private testChecks = new Map<string, number>();

    constructor(
        @Inject(NOTIFICATIONS_PLUGIN_OPTIONS) private options: NotificationsPluginOptions,
        private connection: TransactionalConnection,
        private jobQueueService: JobQueueService,
        private settings: SmsSettingsService,
        private provider: SmsProviderService,
    ) {}

    async onModuleInit() {
        this.queue = await this.jobQueueService.createQueue({
            name: 'bd-send-sms',
            process: async job => {
                await this.send(job.data.messageId, job.attempts >= SMS_RETRIES);
            },
        });
    }

    async queueSms(ctx: RequestContext, input: QueueSmsInput): Promise<BdSmsMessage | null> {
        try {
            return await this.write(ctx, input);
        } catch (error) {
            // SMS must never break an order: log and move on.
            Logger.error(`Could not queue SMS (${input.event}): ${String(error)}`, loggerCtx);
            return null;
        }
    }

    private async write(ctx: RequestContext, input: QueueSmsInput): Promise<BdSmsMessage | null> {
        const settings = await this.settings.get(ctx);
        const event = settings.events[input.event];
        if (!event.enabled) return null;
        const repository = this.connection.getRepository(ctx, BdSmsMessage);
        const existing = await repository.findOne({ where: { idempotencyKey: input.key } });
        if (existing) return existing;

        const parsed = parseBdMobile(input.to);
        const text = renderSmsTemplate(event[input.language], input.values, input.language);
        const counted = smsSegments(text);
        const message = new BdSmsMessage({
            idempotencyKey: input.key,
            orderId: input.orderId ?? null,
            event: input.event,
            to: parsed.ok ? parsed.phone.e164 : input.to.slice(0, 20),
            body: text,
            language: input.language,
            unicode: counted.encoding === 'ucs2',
            segments: counted.segments,
            status: 'queued',
            reason: '',
            sendAfter: null,
        });
        const skip = await this.skipReason(
            ctx,
            input,
            event.required,
            parsed.ok ? parsed.phone.e164 : null,
            settings.caps,
        );
        if (skip) {
            message.status = 'skipped';
            message.reason = skip;
            hideCode(message);
        } else if (!input.urgent && settings.quietHours.enabled) {
            const { startHour, endHour } = settings.quietHours;
            const now = new Date();
            if (isWithinQuietHours(now, startHour, endHour)) {
                message.status = 'scheduled';
                message.sendAfter = nextAllowedSendTime(now, startHour, endHour);
            }
        }
        let saved: BdSmsMessage;
        try {
            saved = await repository.save(message);
        } catch (error) {
            // The same event at the same moment (a retry): the other one wins.
            if (
                (error as { code?: string; driverError?: { code?: string } }).driverError?.code ===
                UNIQUE_VIOLATION
            ) {
                return repository.findOne({ where: { idempotencyKey: input.key } });
            }
            throw error;
        }
        if (saved.status === 'queued') {
            await this.queue?.add({ messageId: saved.id }, { retries: SMS_RETRIES });
        }
        return saved;
    }

    private async skipReason(
        ctx: RequestContext,
        input: QueueSmsInput,
        required: boolean,
        phone: string | null,
        caps: { perPhonePerDay: number; perStorePerDay: number },
    ): Promise<string | null> {
        // Foreign and landline numbers are never sent SMS (pumping protection, and couriers call them).
        if (!phone) return 'not a Bangladeshi mobile number';
        if (!required && !input.urgent) {
            const customer = await this.connection.getRepository(ctx, Customer).findOne({
                where: { customFields: { phone }, deletedAt: IsNull() },
                select: { id: true, customFields: { smsOptOut: true } } as never,
            });
            if (customer?.customFields.smsOptOut) return 'the customer opted out of SMS';
        }
        const today = startOfDhakaDay(new Date());
        const repository = this.connection.getRepository(ctx, BdSmsMessage);
        const forPhone = await repository.count({
            where: { to: phone, status: In(COUNTED), createdAt: MoreThanOrEqual(today) },
        });
        if (forPhone >= caps.perPhonePerDay) return 'daily limit for this phone';
        if (!input.urgent) {
            const forStore = await repository.count({
                where: { status: In(COUNTED), createdAt: MoreThanOrEqual(today) },
            });
            if (forStore >= caps.perStorePerDay) {
                Logger.warn(
                    `The store reached its daily SMS limit (${caps.perStorePerDay}); SMS are skipped until tomorrow`,
                    loggerCtx,
                );
                return 'daily limit for the store';
            }
        }
        return null;
    }

    /** The job: hands the SMS to the provider. Throws to retry; after the last try it's marked failed. */
    async send(messageId: ID, lastTry: boolean): Promise<void> {
        const repository = this.connection.rawConnection.getRepository(BdSmsMessage);
        const message = await repository.findOne({ where: { id: messageId } });
        if (!message || message.status !== 'queued') return;
        const ctx = RequestContext.empty();
        const settings = await this.settings.get(ctx);
        message.attempts += 1;
        try {
            const result = await this.options.driver.send(
                {
                    to: message.to,
                    text: message.body,
                    senderId: settings.senderId,
                    unicode: message.unicode,
                },
                await this.provider.account(ctx),
            );
            message.status = result.status;
            message.providerMessageId = result.providerMessageId;
            message.sentAt = new Date();
            message.reason = result.unmasked ? 'sent without the sender name' : '';
            await repository.save(hideCode(message));
            // Shown on the settings screen until the provider accepts the sender ID.
            if (settings.senderId) {
                await this.provider
                    .noteMasking(ctx, !!result.unmasked)
                    .catch(error =>
                        Logger.warn(`Could not note the sender ID's state: ${String(error)}`, loggerCtx),
                    );
            }
        } catch (error) {
            if (error instanceof NoProviderError) {
                message.status = 'skipped';
                message.reason = 'no SMS provider set up';
                await repository.save(hideCode(message));
                return;
            }
            message.reason = String(error instanceof Error ? error.message : error).slice(0, 200);
            // The provider refused it for good (wrong key, no balance, bad number): no more tries.
            const final = lastTry || error instanceof SmsPermanentError;
            if (final) {
                hideCode(message);
                message.status = 'failed';
                Logger.error(
                    `SMS to ${maskPhone(message.to)} failed after ${message.attempts} tries: ${message.reason}`,
                    loggerCtx,
                );
            }
            await repository.save(message);
            if (!final) throw error;
        }
    }

    /** Every few minutes: SMS held back by quiet hours whose time has come. */
    async releaseScheduled(): Promise<number> {
        const repository = this.connection.rawConnection.getRepository(BdSmsMessage);
        const due = await repository.find({
            where: { status: 'scheduled', sendAfter: LessThanOrEqual(new Date()) },
            take: 500,
            order: { sendAfter: 'ASC' },
        });
        for (const message of due) {
            await repository.update(message.id, { status: 'queued' });
            await this.queue?.add({ messageId: message.id }, { retries: SMS_RETRIES });
        }
        return due.length;
    }

    /**
     * A provider's delivery report (or a status check) settles a sent SMS: delivered or failed. Only a
     * message still "sent" changes, so a repeated report does nothing. Returns whether one changed.
     */
    async deliveryReport(providerMessageId: string, status: SmsDeliveryStatus): Promise<boolean> {
        if (status === 'sent') return false;
        const result = await this.connection.rawConnection
            .getRepository(BdSmsMessage)
            .update(
                { providerMessageId, status: 'sent' },
                { status, ...(status === 'failed' ? { reason: 'the provider could not deliver it' } : {}) },
            );
        return (result.affected ?? 0) > 0;
    }

    /**
     * The delivery-report webhook. The secret in the address is compared in constant time; an SMS
     * the report doesn't name, or one already settled, changes nothing (so replays are harmless).
     */
    async webhook(secret: string, body: unknown): Promise<{ status: number; changed?: boolean }> {
        const expected = this.options.webhookSecret;
        if (!expected) return { status: 404 };
        const digest = (value: string) => createHash('sha256').update(value).digest();
        if (!timingSafeEqual(digest(secret), digest(expected))) return { status: 403 };
        const report = this.options.driver.parseDeliveryReport?.(body);
        if (!report) return { status: 200, changed: false };
        return { status: 200, changed: await this.deliveryReport(report.providerMessageId, report.status) };
    }

    /**
     * Every few minutes: asks the provider about SMS that are still "sent". Each message is asked
     * about a few times, further and further apart (`DELIVERY_CHECK_AFTER_MS`), for two days at most.
     * When the provider can't be reached the run stops; the same messages are due again next time.
     */
    async pollDelivery(now = new Date()): Promise<number> {
        const driver = this.options.driver;
        if (!driver.getStatus) return 0;
        const account = await this.provider.account(RequestContext.empty());
        if (driver.needsKey && !account.apiKey) return 0;
        const repository = this.connection.rawConnection.getRepository(BdSmsMessage);
        const waiting = await repository.find({
            where: {
                status: 'sent',
                providerMessageId: Not(IsNull()),
                deliveryChecks: LessThan(DELIVERY_CHECK_AFTER_MS.length),
                sentAt: MoreThan(new Date(now.getTime() - DELIVERY_CHECK_WINDOW_MS)),
            },
            order: { deliveryChecks: 'ASC', sentAt: 'ASC' },
            take: 2000,
        });
        const due = waiting
            .filter(
                message =>
                    now.getTime() - (message.sentAt?.getTime() ?? 0) >=
                    (DELIVERY_CHECK_AFTER_MS[message.deliveryChecks] ?? 0),
            )
            .slice(0, DELIVERY_CHECKS_PER_RUN);
        let checked = 0;
        for (const message of due) {
            let status: SmsDeliveryStatus;
            try {
                status = await driver.getStatus(message.providerMessageId!, account);
            } catch (error) {
                Logger.warn(`SMS status check stopped: ${String(error)}`, loggerCtx);
                break;
            }
            checked += 1;
            await repository.update(message.id, { deliveryChecks: message.deliveryChecks + 1 });
            await this.deliveryReport(message.providerMessageId!, status);
        }
        return checked;
    }

    /**
     * "Send a test SMS" (Settings → SMS): one fixed message to the number staff typed, through the
     * same outbox and job as every other SMS, so its status shows and changes. Only Bangladeshi
     * mobiles, and the daily limit per phone applies. Quiet hours don't: staff are waiting for it.
     */
    async sendTest(
        ctx: RequestContext,
        to: string,
        language: SmsLanguage,
    ): Promise<{ message: BdSmsMessage | null; error: 'invalidPhone' | 'limit' | null }> {
        const parsed = parseBdMobile(to);
        if (!parsed.ok) return { message: null, error: 'invalidPhone' };
        const settings = await this.settings.get(ctx);
        const repository = this.connection.getRepository(ctx, BdSmsMessage);
        const today = await repository.count({
            where: {
                to: parsed.phone.e164,
                status: In(COUNTED),
                createdAt: MoreThanOrEqual(startOfDhakaDay(new Date())),
            },
        });
        if (today >= settings.caps.perPhonePerDay) return { message: null, error: 'limit' };
        const text = TEST_TEXT[language];
        const counted = smsSegments(text);
        const message = await repository.save(
            new BdSmsMessage({
                idempotencyKey: `test:${randomUUID()}`,
                orderId: null,
                event: TEST_EVENT,
                to: parsed.phone.e164,
                body: text,
                language,
                unicode: counted.encoding === 'ucs2',
                segments: counted.segments,
                status: 'queued',
                reason: '',
                sendAfter: null,
            }),
        );
        await this.queue?.add({ messageId: message.id }, { retries: SMS_RETRIES });
        return { message, error: null };
    }

    /**
     * A security notice to the store's owner (a new device signed in, an account was locked):
     * fixed text rather than a template, never held back by quiet hours, once per `key`. The daily
     * limit per phone still applies. Never throws. `event: 'invite'` is a staff invitation, sent the
     * same way to the invited person.
     */
    async queueSecuritySms(
        ctx: RequestContext,
        input: {
            to: string;
            text: string;
            language: SmsLanguage;
            key: string;
            event?: typeof SECURITY_EVENT | typeof INVITE_EVENT | typeof STOCK_ALERT_EVENT;
        },
    ): Promise<BdSmsMessage | null> {
        try {
            const parsed = parseBdMobile(input.to);
            if (!parsed.ok) return null;
            const repository = this.connection.getRepository(ctx, BdSmsMessage);
            const existing = await repository.findOne({ where: { idempotencyKey: input.key } });
            if (existing) return existing;
            const settings = await this.settings.get(ctx);
            const today = await repository.count({
                where: {
                    to: parsed.phone.e164,
                    status: In(COUNTED),
                    createdAt: MoreThanOrEqual(startOfDhakaDay(new Date())),
                },
            });
            const counted = smsSegments(input.text);
            const limited = today >= settings.caps.perPhonePerDay;
            const message = await repository.save(
                new BdSmsMessage({
                    idempotencyKey: input.key,
                    orderId: null,
                    event: input.event ?? SECURITY_EVENT,
                    to: parsed.phone.e164,
                    body: input.text,
                    language: input.language,
                    unicode: counted.encoding === 'ucs2',
                    segments: counted.segments,
                    status: limited ? 'skipped' : 'queued',
                    reason: limited ? 'daily limit for this phone' : '',
                    sendAfter: null,
                }),
            );
            if (!limited) await this.queue?.add({ messageId: message.id }, { retries: SMS_RETRIES });
            return message;
        } catch (error) {
            // A notice must never get in the way of what caused it. (Two at once: the other one won.)
            if ((error as { driverError?: { code?: string } }).driverError?.code !== UNIQUE_VIOLATION) {
                Logger.error(`Could not queue a security SMS: ${String(error)}`, loggerCtx);
            }
            return null;
        }
    }

    /**
     * The latest test SMS, newest first. One that is still "sent" is asked about right away (at most
     * every few seconds, for a few minutes), so staff watching the screen see it become delivered.
     */
    async testMessages(ctx: RequestContext): Promise<BdSmsMessage[]> {
        const repository = this.connection.getRepository(ctx, BdSmsMessage);
        const find = () =>
            repository.find({ where: { event: TEST_EVENT }, order: { createdAt: 'DESC' }, take: 5 });
        const rows = await find();
        const driver = this.options.driver;
        const now = Date.now();
        let changed = false;
        for (const row of rows) {
            const sentAt = row.sentAt?.getTime() ?? 0;
            const key = String(row.id);
            if (
                !driver.getStatus ||
                row.status !== 'sent' ||
                !row.providerMessageId ||
                now - sentAt < TEST_CHECK_EVERY_MS ||
                now - sentAt > TEST_CHECK_FOR_MS ||
                now - (this.testChecks.get(key) ?? 0) < TEST_CHECK_EVERY_MS
            ) {
                continue;
            }
            if (this.testChecks.size > 100) this.testChecks.clear();
            this.testChecks.set(key, now);
            try {
                const status = await driver.getStatus(
                    row.providerMessageId,
                    await this.provider.account(ctx),
                );
                changed = (await this.deliveryReport(row.providerMessageId, status)) || changed;
            } catch (error) {
                Logger.warn(`Test SMS status check failed: ${String(error)}`, loggerCtx);
            }
        }
        return changed ? find() : rows;
    }

    /** SMS parts sent today and this month (Dhaka time), for the merchant's usage counter. */
    async usage(ctx: RequestContext) {
        const now = new Date();
        const today = startOfDhakaDay(now);
        const { year, month: monthNumber } = dhakaParts(now);
        const month = fromDhaka(year, monthNumber, 1);
        const sum = async (from: Date) => {
            const [row] = await this.connection.getRepository(ctx, BdSmsMessage).query(
                `SELECT COUNT(*)::int AS messages, COALESCE(SUM("segments"), 0)::int AS segments
                 FROM "bd_sms_message" WHERE "status" IN ('sent', 'delivered') AND "sentAt" >= $1`,
                [from],
            );
            return row as { messages: number; segments: number };
        };
        return { today: await sum(today), month: await sum(month), provider: this.options.driver.code };
    }

    forOrder(ctx: RequestContext, orderId: ID) {
        return this.connection
            .getRepository(ctx, BdSmsMessage)
            .find({ where: { orderId }, order: { createdAt: 'DESC' } });
    }
}
