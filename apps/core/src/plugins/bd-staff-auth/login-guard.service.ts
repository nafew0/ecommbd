import { RedisRateLimitStore } from '@ecommbd/shared';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Logger } from '@vendure/core';
import Redis from 'ioredis';
import { createHash } from 'node:crypto';
import { StaffClock } from './clock';
import {
    BD_STAFF_AUTH_PLUGIN_OPTIONS,
    type BdStaffAuthPluginOptions,
    DEFAULT_LOGIN_LIMITS,
    type LoginLimits,
    loggerCtx,
} from './constants';

export type LoginGate = 'ok' | 'locked' | 'throttled';

/**
 * Brute-force protection for staff sign-in, in the cache Redis (phase 03's counters): wrong tries
 * are counted per name and per IP address. From the third wrong try the next one must wait, twice
 * as long each time; after ten the name is locked for 15 minutes. Names are counted whether or not
 * an account has them, so a lock says nothing about which accounts exist.
 *
 * If Redis can't be reached, sign-in is allowed (and a warning logged): staff must be able to work.
 */
@Injectable()
export class LoginGuardService implements OnModuleDestroy {
    readonly limits: LoginLimits;
    private readonly redis: Redis;
    private readonly counters: RedisRateLimitStore;
    private readonly prefix: string;

    constructor(
        @Inject(BD_STAFF_AUTH_PLUGIN_OPTIONS) options: BdStaffAuthPluginOptions,
        private clock: StaffClock,
    ) {
        this.limits = { ...DEFAULT_LOGIN_LIMITS, ...options.limits };
        this.prefix = `${options.redisKeyPrefix}:staff-auth:`;
        // Connects on first use, so the worker process (nobody signs in there) opens no connection.
        this.redis = new Redis({
            ...options.redis,
            lazyConnect: true,
            maxRetriesPerRequest: 1,
            commandTimeout: 1000,
        });
        this.redis.on('error', () => undefined);
        this.counters = new RedisRateLimitStore(this.redis, this.prefix);
    }

    /** May this name be tried from this address right now? */
    async check(identifier: string, ip: string): Promise<LoginGate> {
        return this.safely('ok' as LoginGate, async () => {
            const account = accountKey(identifier);
            const [lockedUntil, waitUntil, fromIp] = await this.redis.mget(
                `${this.prefix}lock:${account}`,
                `${this.prefix}wait:${account}`,
                `${this.prefix}fail:ip:${ip}`,
            );
            const now = this.clock.now().getTime();
            if (Number(lockedUntil ?? 0) > now) return 'locked';
            if (Number(fromIp ?? 0) >= this.limits.perIp.limit) return 'throttled';
            if (Number(waitUntil ?? 0) > now) return 'throttled';
            return 'ok';
        });
    }

    /** Counts a wrong try. Returns when the lock ends, if this try locked the name. */
    async fail(identifier: string, ip: string): Promise<Date | null> {
        return this.safely(null, async () => {
            const account = accountKey(identifier);
            const { limits } = this;
            await this.counters.increment(`fail:ip:${ip}`, limits.perIp.windowMs);
            const { count } = await this.counters.increment(`fail:acct:${account}`, limits.failureWindowMs);
            const now = this.clock.now().getTime();
            if (count >= limits.maxFailures) {
                const until = now + limits.lockMs;
                await this.redis
                    .multi()
                    .set(`${this.prefix}lock:${account}`, until, 'PX', limits.lockMs)
                    .del(`${this.prefix}fail:acct:${account}`, `${this.prefix}wait:${account}`)
                    .exec();
                return new Date(until);
            }
            if (count >= limits.delayAfter && limits.baseDelayMs > 0) {
                const delay = limits.baseDelayMs * 2 ** (count - limits.delayAfter);
                await this.redis.set(`${this.prefix}wait:${account}`, now + delay, 'PX', delay);
            }
            return null;
        });
    }

    /** A sign-in went through: the name's wrong tries are forgotten. */
    async succeed(identifier: string): Promise<void> {
        const account = accountKey(identifier);
        await this.safely(undefined, async () => {
            await this.redis.del(`${this.prefix}fail:acct:${account}`, `${this.prefix}wait:${account}`);
        });
    }

    async lockedUntil(identifier: string): Promise<Date | null> {
        return this.safely(null, async () => {
            const until = Number((await this.redis.get(`${this.prefix}lock:${accountKey(identifier)}`)) ?? 0);
            return until > this.clock.now().getTime() ? new Date(until) : null;
        });
    }

    /** Lifts a lock (an owner or support does this). Returns whether there was one. */
    async unlock(identifier: string): Promise<boolean> {
        const account = accountKey(identifier);
        return this.safely(false, async () => {
            const [[, removed]] = (await this.redis
                .multi()
                .del(`${this.prefix}lock:${account}`)
                .del(`${this.prefix}fail:acct:${account}`, `${this.prefix}wait:${account}`)
                .exec()) as [[unknown, number], unknown];
            return removed > 0;
        });
    }

    /** Forgets an address's wrong tries (support, and tests). */
    async forgetIp(ip: string): Promise<void> {
        await this.safely(undefined, async () => {
            await this.redis.del(`${this.prefix}fail:ip:${ip}`);
        });
    }

    /**
     * A small counter of its own for the signed-in calls that check a code (turning two-factor
     * off, new recovery codes): `limit` tries per window. True when this try is allowed.
     */
    async allow(key: string, limit: number, windowMs: number): Promise<boolean> {
        return this.safely(true, async () => (await this.counters.increment(key, windowMs)).count <= limit);
    }

    /** Starts one of the `allow` counters again (support, and tests). */
    async forgetCounter(key: string): Promise<void> {
        await this.safely(undefined, async () => {
            await this.redis.del(`${this.prefix}${key}`);
        });
    }

    private async safely<T>(fallback: T, work: () => Promise<T>): Promise<T> {
        try {
            return await work();
        } catch (error) {
            Logger.warn(`Sign-in limits skipped (Redis unavailable): ${String(error)}`, loggerCtx);
            return fallback;
        }
    }

    async onModuleDestroy() {
        if (this.redis.status === 'ready') {
            await this.redis.quit();
        } else {
            this.redis.disconnect();
        }
    }
}

/** Names are counted by a hash, so no email address or phone number sits in Redis keys. */
function accountKey(identifier: string): string {
    return createHash('sha256').update(identifier.trim().toLowerCase()).digest('hex').slice(0, 32);
}
