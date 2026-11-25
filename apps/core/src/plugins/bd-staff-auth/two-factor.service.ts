import { decryptSecret, encryptSecret, type Keyring, parseKeyring } from '@ecommbd/shared';
import { Inject, Injectable } from '@nestjs/common';
import { type ID, Logger, RequestContext, TransactionalConnection } from '@vendure/core';
import { IsNull } from 'typeorm';
import { StaffClock } from './clock';
import {
    BD_STAFF_AUTH_PLUGIN_OPTIONS,
    type BdStaffAuthPluginOptions,
    loggerCtx,
    RECOVERY_CODES,
} from './constants';
import { BdStaffRecoveryCode, BdStaffTwoFactor } from './entities';
import {
    generateRecoveryCode,
    generateTotpSecret,
    hashRecoveryCode,
    matchTotp,
    otpauthUri,
    safeEqual,
} from './totp';

export type CodeKind = 'totp' | 'recovery';

/**
 * Staff two-factor: an authenticator app (TOTP) and ten recovery codes. The secret is stored
 * encrypted and never leaves the server after setup; recovery codes are stored as keyed hashes and
 * work once; a code that was accepted (or an older one) is never accepted again.
 */
@Injectable()
export class TwoFactorService {
    private readonly keyring: Keyring | null;

    constructor(
        @Inject(BD_STAFF_AUTH_PLUGIN_OPTIONS) private options: BdStaffAuthPluginOptions,
        private connection: TransactionalConnection,
        private clock: StaffClock,
    ) {
        this.keyring = options.keyring ? parseKeyring(options.keyring) : null;
        if (!this.keyring && options.enforceTwoFactor) {
            Logger.error(
                'STAFF_2FA_ENFORCE is on but SECRETS_KEYRING is not set: two-factor cannot be set up, so it is not enforced',
                loggerCtx,
            );
        }
    }

    /** False without SECRETS_KEYRING: there is nothing to encrypt the secret with. */
    get available(): boolean {
        return !!this.keyring;
    }

    async isEnabled(ctx: RequestContext, userId: ID): Promise<boolean> {
        return !!(await this.find(ctx, userId))?.enabledAt;
    }

    async status(
        ctx: RequestContext,
        userId: ID,
    ): Promise<{ enabledAt: Date | null; recoveryCodesLeft: number }> {
        const row = await this.find(ctx, userId);
        if (!row?.enabledAt) return { enabledAt: null, recoveryCodesLeft: 0 };
        const recoveryCodesLeft = await this.connection
            .getRepository(ctx, BdStaffRecoveryCode)
            .count({ where: { userId, usedAt: IsNull() } });
        return { enabledAt: row.enabledAt, recoveryCodesLeft };
    }

    /**
     * Starts (or restarts) setup: a new secret, kept as "not yet on" until the first code confirms
     * it. This answer is the only time the secret is ever sent anywhere.
     */
    async begin(
        ctx: RequestContext,
        userId: ID,
        account: string,
        issuer: string,
    ): Promise<{ secret: string; otpauthUri: string } | 'ALREADY_ENABLED' | 'NO_KEYRING'> {
        if (!this.keyring) return 'NO_KEYRING';
        const repository = this.connection.getRepository(ctx, BdStaffTwoFactor);
        const existing = await this.find(ctx, userId);
        if (existing?.enabledAt) return 'ALREADY_ENABLED';
        const secret = generateTotpSecret();
        const row = existing ?? new BdStaffTwoFactor({ userId, lastStep: 0 });
        row.secret = encryptSecret(secret, this.keyring, context(userId));
        row.enabledAt = null;
        await repository.save(row);
        return { secret, otpauthUri: otpauthUri(secret, account, issuer) };
    }

    /** The first code turns two-factor on. Returns the recovery codes: shown once, never again. */
    async confirm(
        ctx: RequestContext,
        userId: ID,
        code: string,
    ): Promise<string[] | 'NOT_STARTED' | 'INVALID_CODE'> {
        const row = await this.find(ctx, userId);
        if (!row || row.enabledAt) return 'NOT_STARTED';
        if (!(await this.acceptTotp(ctx, row, code))) return 'INVALID_CODE';
        await this.connection
            .getRepository(ctx, BdStaffTwoFactor)
            .update({ id: row.id }, { enabledAt: this.clock.now() });
        return this.newRecoveryCodes(ctx, userId);
    }

    /**
     * Checks an authenticator code or, failing that, a recovery code (which is then used up).
     * `allowRecovery` is off where only the authenticator will do.
     */
    async verify(
        ctx: RequestContext,
        userId: ID,
        code: string,
        allowRecovery = true,
    ): Promise<CodeKind | null> {
        const row = await this.find(ctx, userId);
        if (!row?.enabledAt || !code) return null;
        if (await this.acceptTotp(ctx, row, code)) return 'totp';
        return allowRecovery && (await this.useRecoveryCode(ctx, userId, code)) ? 'recovery' : null;
    }

    /** Removes two-factor and its recovery codes. */
    async remove(ctx: RequestContext, userId: ID): Promise<boolean> {
        const removed = await this.connection.getRepository(ctx, BdStaffTwoFactor).delete({ userId });
        await this.connection.getRepository(ctx, BdStaffRecoveryCode).delete({ userId });
        return (removed.affected ?? 0) > 0;
    }

    /** Ten new recovery codes; the old ones stop working. */
    async newRecoveryCodes(ctx: RequestContext, userId: ID): Promise<string[]> {
        const repository = this.connection.getRepository(ctx, BdStaffRecoveryCode);
        await repository.delete({ userId });
        const codes = Array.from({ length: RECOVERY_CODES }, generateRecoveryCode);
        await repository.save(
            codes.map(
                code =>
                    new BdStaffRecoveryCode({
                        userId,
                        codeHash: hashRecoveryCode(code, userId, this.options.secret),
                        usedAt: null,
                    }),
            ),
        );
        return codes;
    }

    private find(ctx: RequestContext, userId: ID) {
        return this.connection.getRepository(ctx, BdStaffTwoFactor).findOne({ where: { userId } });
    }

    /** True once per code: the step it belongs to must be newer than the last one accepted. */
    private async acceptTotp(ctx: RequestContext, row: BdStaffTwoFactor, code: string): Promise<boolean> {
        if (!this.keyring) return false;
        let secret: string;
        try {
            secret = decryptSecret(row.secret, this.keyring, context(row.userId));
        } catch (error) {
            Logger.error(`Could not read a two-factor secret: ${String(error)}`, loggerCtx);
            return false;
        }
        const step = matchTotp(secret, code, this.clock.now());
        if (step === null) return false;
        // One statement, so two requests with the same code can't both win.
        const result = await this.connection
            .getRepository(ctx, BdStaffTwoFactor)
            .createQueryBuilder()
            .update()
            .set({ lastStep: step })
            .where('id = :id AND "lastStep" < :step', { id: row.id, step })
            .execute();
        return (result.affected ?? 0) > 0;
    }

    private async useRecoveryCode(ctx: RequestContext, userId: ID, code: string): Promise<boolean> {
        const repository = this.connection.getRepository(ctx, BdStaffRecoveryCode);
        const unused = await repository.find({ where: { userId, usedAt: IsNull() } });
        const hash = hashRecoveryCode(code, userId, this.options.secret);
        let match: BdStaffRecoveryCode | undefined;
        for (const candidate of unused) {
            if (safeEqual(candidate.codeHash, hash) && !match) match = candidate;
        }
        if (!match) return false;
        const result = await repository.update(
            { id: match.id, usedAt: IsNull() },
            { usedAt: this.clock.now() },
        );
        return (result.affected ?? 0) > 0;
    }
}

/** Bound into the encryption, so one user's stored secret can't be moved to another user's row. */
const context = (userId: ID) => `bd-staff-2fa:${userId}`;
