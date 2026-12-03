import {
    hitRateLimit,
    LOGIN_CODE_RULES,
    type LoginCodePurpose,
    RedisRateLimitStore,
    startOfDhakaDay,
} from '@ecommbd/shared';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Logger, type RequestContext, TransactionalConnection } from '@vendure/core';
import Redis from 'ioredis';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { IsNull, LessThan, MoreThanOrEqual } from 'typeorm';
import { StoreSettingsService } from '../bd-core';
import { SmsService } from '../notifications';
import {
    type AccountErrorCode,
    type AccountRateLimits,
    BD_CUSTOMER_ACCOUNTS_OPTIONS,
    type BdCustomerAccountsOptions,
    DEFAULT_ACCOUNT_RATE_LIMITS,
    loggerCtx,
} from './constants';
import { BdLoginCode } from './entities';

export interface CodeResult {
    success: boolean;
    errorCode: AccountErrorCode | null;
    message: string | null;
    /** Seconds until another code may be asked for. */
    retryAfterSeconds: number | null;
    /** The store's WhatsApp number (E.164) when codes can't be sent: the shopper's fallback. */
    whatsapp: string | null;
}

export type CheckResult = { ok: true } | { ok: false; error: AccountErrorCode };

/**
 * Sign-in and confirmation codes by SMS (roadmap phase 32): 6 digits, 5 minutes, 5 wrong tries,
 * a minute between codes and 6 a phone a day (all purposes), 30 an IP address an hour and a daily
 * cap for the store, on top of phase 10's SMS caps. Only an HMAC is kept; a code works once and
 * only for its purpose. Asking for a code answers the same whether or not the number has an account.
 */
@Injectable()
export class LoginCodeService implements OnModuleDestroy {
    readonly limits: AccountRateLimits;
    private readonly key: Buffer;
    private readonly redis: Redis;
    private readonly store: RedisRateLimitStore;

    constructor(
        private connection: TransactionalConnection,
        private moduleRef: ModuleRef,
        @Inject(BD_CUSTOMER_ACCOUNTS_OPTIONS) private options: BdCustomerAccountsOptions,
    ) {
        this.limits = { ...DEFAULT_ACCOUNT_RATE_LIMITS, ...options.rateLimits };
        // A key of its own, so no other signature made with COOKIE_SECRET matches a code's hash.
        this.key = createHmac('sha256', options.secret).update('bd-login-code').digest();
        this.redis = new Redis({
            ...options.redis,
            lazyConnect: true,
            maxRetriesPerRequest: 1,
            commandTimeout: 1000,
        });
        this.redis.on('error', () => undefined);
        this.store = new RedisRateLimitStore(this.redis, `${options.redisKeyPrefix}:rl:`);
    }

    private hash(phone: string, purpose: LoginCodePurpose, code: string): string {
        return createHmac('sha256', this.key).update(`${phone}:${purpose}:${code}`).digest('hex');
    }

    /** Counts one request in the cache Redis; 0 when allowed (and when Redis can't be reached). */
    async hit(key: string, rule: { limit: number; windowMs: number }): Promise<number> {
        try {
            const result = await hitRateLimit(this.store, key, rule);
            return result.allowed ? 0 : Math.max(1, Math.ceil(result.retryAfterMs / 1000));
        } catch (error) {
            Logger.warn(`Account rate limit skipped (Redis unavailable): ${String(error)}`, loggerCtx);
            return 0;
        }
    }

    /** Sends a code to `phone` (E.164, already checked to be a Bangladeshi mobile). */
    async send(
        ctx: RequestContext,
        phone: string,
        purpose: LoginCodePurpose,
        customerId: number | null,
        ip: string | undefined,
    ): Promise<CodeResult> {
        const repository = this.connection.getRepository(ctx, BdLoginCode);
        const now = Date.now();
        if (ip) {
            const wait = await this.hit(`account-code:ip:${ip}`, this.limits.codesPerIp);
            if (wait) return this.fail(ctx, 'RATE_LIMITED', { retryAfterSeconds: wait });
        }
        // A minute between codes of one kind (a sign-in, then at once a code to delete, is fine);
        // the daily limit counts every kind together.
        const last = await repository.findOne({ where: { phone, purpose }, order: { createdAt: 'DESC' } });
        const wait = last
            ? Math.ceil((last.createdAt.getTime() + LOGIN_CODE_RULES.cooldownMs - now) / 1000)
            : 0;
        if (wait > 0) return this.fail(ctx, 'COOLDOWN', { retryAfterSeconds: wait });
        const dayStart = startOfDhakaDay(new Date(now));
        const today = await repository.count({ where: { phone, createdAt: MoreThanOrEqual(dayStart) } });
        if (today >= LOGIN_CODE_RULES.perPhonePerDay)
            return this.fail(ctx, 'DAILY_LIMIT', { whatsapp: true });
        const storeToday = await repository.count({ where: { createdAt: MoreThanOrEqual(dayStart) } });
        if (storeToday >= (this.options.codesPerStorePerDay ?? LOGIN_CODE_RULES.perStorePerDay)) {
            Logger.warn('The daily cap of sign-in codes was reached', loggerCtx);
            return this.fail(ctx, 'DAILY_LIMIT', { whatsapp: true });
        }

        const code = String(randomInt(0, 10 ** LOGIN_CODE_RULES.length)).padStart(
            LOGIN_CODE_RULES.length,
            '0',
        );
        const saved = await repository.save(
            new BdLoginCode({
                phone,
                purpose,
                customerId,
                codeHash: this.hash(phone, purpose, code),
                expiresAt: new Date(now + LOGIN_CODE_RULES.ttlMs),
                attempts: 0,
                usedAt: null,
            }),
        );
        const language = ctx.languageCode === 'en' ? 'en' : 'bn';
        const { profile } = await this.moduleRef.get(StoreSettingsService, { strict: false }).get(ctx);
        const sms = await this.moduleRef.get(SmsService, { strict: false }).queueSms(ctx, {
            event: 'otp',
            to: phone,
            language,
            key: `account-code:${saved.id}`,
            urgent: true,
            values: {
                code,
                storeName: profile.storeName[language] || profile.storeName.bn || profile.storeName.en,
            },
        });
        if (!sms || sms.status === 'skipped') {
            const capped = !!sms && /cap|limit/i.test(sms.reason);
            return this.fail(ctx, capped ? 'DAILY_LIMIT' : 'SMS_UNAVAILABLE', { whatsapp: true });
        }
        return { ...this.ok(), retryAfterSeconds: LOGIN_CODE_RULES.cooldownMs / 1000 };
    }

    /**
     * Checks a typed code against the newest unused one for this phone and purpose (and customer,
     * for confirmations). Each try is counted before the comparison, in one statement, so parallel
     * guesses can't go past the limit; a right code is used up in the same way.
     */
    async check(
        ctx: RequestContext,
        phone: string,
        purpose: LoginCodePurpose,
        typed: string,
        customerId: number | null = null,
    ): Promise<CheckResult> {
        const repository = this.connection.getRepository(ctx, BdLoginCode);
        const latest = await repository.findOne({
            where: {
                phone,
                purpose,
                usedAt: IsNull(),
                ...(customerId === null ? {} : { customerId }),
            },
            order: { createdAt: 'DESC' },
        });
        if (!latest) return { ok: false, error: 'NO_CODE' };
        if (latest.expiresAt.getTime() <= Date.now()) return { ok: false, error: 'EXPIRED' };
        const counted: Array<{ attempts: number }> = await this.connection
            .getRepository(ctx, BdLoginCode)
            .query(
                `UPDATE bd_login_code SET attempts = attempts + 1 WHERE id = $1 AND attempts < $2 AND "usedAt" IS NULL RETURNING attempts`,
                [latest.id, LOGIN_CODE_RULES.attempts],
            )
            .then(
                (result: unknown) =>
                    (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result) as Array<{
                        attempts: number;
                    }>,
            );
        if (!counted.length) return { ok: false, error: 'TOO_MANY_ATTEMPTS' };
        const digits = String(typed ?? '')
            .replace(/[০-৯]/g, digit => String(digit.charCodeAt(0) - 0x09e6))
            .replace(/\D/g, '')
            .slice(0, 12);
        const given = Buffer.from(this.hash(phone, purpose, digits), 'hex');
        if (!timingSafeEqual(given, Buffer.from(latest.codeHash, 'hex'))) {
            return {
                ok: false,
                error: counted[0]!.attempts >= LOGIN_CODE_RULES.attempts ? 'TOO_MANY_ATTEMPTS' : 'WRONG_CODE',
            };
        }
        const used = await repository
            .createQueryBuilder()
            .update()
            .set({ usedAt: new Date() })
            .where('id = :id AND "usedAt" IS NULL', { id: latest.id })
            .execute();
        return used.affected ? { ok: true } : { ok: false, error: 'NO_CODE' };
    }

    /** Daily: codes older than a day (the daily limits only look at today). */
    async prune(): Promise<number> {
        const result = await this.connection.rawConnection
            .getRepository(BdLoginCode)
            .delete({ createdAt: LessThan(new Date(Date.now() - 2 * 24 * 60 * 60_000)) });
        return result.affected ?? 0;
    }

    ok(): CodeResult {
        return { success: true, errorCode: null, message: null, retryAfterSeconds: null, whatsapp: null };
    }

    async fail(
        ctx: RequestContext,
        errorCode: AccountErrorCode,
        extra: { retryAfterSeconds?: number; whatsapp?: boolean } = {},
    ): Promise<CodeResult> {
        let whatsapp: string | null = null;
        if (extra.whatsapp) {
            const { profile } = await this.moduleRef.get(StoreSettingsService, { strict: false }).get(ctx);
            whatsapp = profile.whatsapp || null;
        }
        return {
            success: false,
            errorCode,
            message: ctx.translate(`message.bd-customer-accounts.${errorCode}`),
            retryAfterSeconds: extra.retryAfterSeconds ?? null,
            whatsapp,
        };
    }

    async onModuleDestroy() {
        if (this.redis.status === 'ready') await this.redis.quit();
        else this.redis.disconnect();
    }
}
