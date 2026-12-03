import {
    cleanText,
    isPlaceholderEmail,
    isStaleHistory,
    normalizeTypedOrderNumber,
    parseBdMobile,
    parseCheckoutEmail,
    parseCheckoutName,
    passwordProblem,
    placeholderEmailFor,
    RECYCLED_NUMBER_RULES,
    dhakaDateKey,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
    Administrator,
    AuthenticatedSession,
    ConfigService,
    Customer,
    ExternalAuthenticationMethod,
    type ID,
    Logger,
    NativeAuthenticationMethod,
    PasswordCipher,
    type RequestContext,
    RoleService,
    SessionService,
    TransactionalConnection,
    User,
} from '@vendure/core';
import { IsNull, Not } from 'typeorm';
import { CustomerStatsService, PhoneCustomerService } from '../bd-checkout';
import { type AccountErrorCode, loggerCtx, PHONE_OTP_STRATEGY } from './constants';
import { LoginCodeService } from './login-code.service';

/** What the recycled-number rule moved aside (on `customer.customFieldsHistorygate`, internal). */
export interface HistoryGate {
    firstName: string;
    lastName: string;
    /** A real email the account had, put back when the shopper proves the history is theirs. */
    emailAddress: string | null;
    /** Wrong order numbers on `day` (Dhaka). */
    tries: number;
    day: string;
}

type Fail = { ok: false; error: AccountErrorCode };
type Done<T = object> = ({ ok: true } & T) | Fail;
const fail = (error: AccountErrorCode): Fail => ({ ok: false, error });

/** How long after a sign-in by code a password may be set without the current one. */
const FRESH_CODE_LOGIN_MS = 15 * 60_000;

const PG_UNIQUE = '23505';
const isUnique = (error: unknown) =>
    (error as { code?: string; driverError?: { code?: string } })?.driverError?.code === PG_UNIQUE ||
    (error as { code?: string })?.code === PG_UNIQUE;

/**
 * Shopper accounts (roadmap phase 32). A customer is their phone (phase 03): signing in with a
 * code sent to it opens that customer's account, creating the user the first time, so every guest
 * order placed with the phone appears in its history, except where the recycled-number rule
 * (docs/decisions/recycled-phone-numbers.md) hides it. Passwords are optional.
 */
@Injectable()
export class AccountService {
    constructor(
        private connection: TransactionalConnection,
        private codes: LoginCodeService,
        private roles: RoleService,
        private sessions: SessionService,
        private cipher: PasswordCipher,
        private config: ConfigService,
        private moduleRef: ModuleRef,
    ) {}

    private get phoneCustomers() {
        return this.moduleRef.get(PhoneCustomerService, { strict: false });
    }

    /** The signed-in shopper's customer, or undefined. */
    async activeCustomer(ctx: RequestContext): Promise<Customer | undefined> {
        if (!ctx.activeUserId) return undefined;
        return (
            (await this.connection.getRepository(ctx, Customer).findOne({
                where: { user: { id: ctx.activeUserId }, deletedAt: IsNull() },
                relations: { user: true },
            })) ?? undefined
        );
    }

    /** The phone-otp strategy's check: the User to start a session for, or an error code. */
    async loginWithCode(
        ctx: RequestContext,
        phoneInput: string,
        code: string,
    ): Promise<User | AccountErrorCode> {
        const parsed = parseBdMobile(String(phoneInput ?? '').slice(0, 40));
        if (!parsed.ok) return 'INVALID_PHONE';
        const phone = parsed.phone.e164;
        const checked = await this.codes.check(ctx, phone, 'login', code);
        if (!checked.ok) return checked.error;

        let customer = await this.phoneCustomers.findByPhone(ctx, phone);
        if (!customer) {
            customer = (await this.phoneCustomers.findOrCreate(ctx, { name: '', phone, source: 'web' }))
                .customer;
        }
        let user = customer.user ?? null;
        const existingUser = !!user;
        if (user && (await this.isStaff(ctx, user.id))) return 'NOT_AVAILABLE';
        if (!user) user = await this.createUser(ctx, customer, phone);
        await this.ensureCodeMethod(ctx, user, phone);
        await this.applyRecycledRule(ctx, customer, user, existingUser);
        return (await this.connection.getRepository(ctx, User).findOne({
            where: { id: user.id },
            relations: { roles: { channels: true }, authenticationMethods: true },
        }))!;
    }

    private async isStaff(ctx: RequestContext, userId: ID): Promise<boolean> {
        return this.connection
            .getRepository(ctx, Administrator)
            .exists({ where: { user: { id: userId }, deletedAt: IsNull() } });
    }

    /** A user for a phone customer: identifier `<digits>@phone.invalid`, so it never clashes with staff. */
    private async createUser(ctx: RequestContext, customer: Customer, phone: string): Promise<User> {
        const role = await this.roles.getCustomerRole(ctx);
        try {
            return await this.connection.withTransaction(ctx, async tx => {
                const user = await this.connection
                    .getRepository(tx, User)
                    .save(
                        new User({ identifier: placeholderEmailFor(phone), verified: true, roles: [role] }),
                    );
                await this.connection
                    .getRepository(tx, Customer)
                    .update({ id: customer.id, user: IsNull() }, { user: { id: user.id } });
                const owner = await this.connection
                    .getRepository(tx, Customer)
                    .findOne({ where: { id: customer.id }, relations: { user: true } });
                if (owner?.user?.id !== user.id) throw Object.assign(new Error('raced'), { code: PG_UNIQUE });
                return user;
            });
        } catch (error) {
            // The same new phone signing in twice at once: the other request made the user.
            if (!isUnique(error)) throw error;
            const again = await this.connection
                .getRepository(ctx, Customer)
                .findOne({ where: { id: customer.id }, relations: { user: true } });
            if (!again?.user) throw error;
            return again.user;
        }
    }

    private async ensureCodeMethod(ctx: RequestContext, user: User, phone: string) {
        const repository = this.connection.getRepository(ctx, ExternalAuthenticationMethod);
        const existing = await repository.findOne({
            where: { user: { id: user.id }, strategy: PHONE_OTP_STRATEGY },
        });
        if (existing) {
            if (existing.externalIdentifier !== phone)
                await repository.update(existing.id, { externalIdentifier: phone });
        } else {
            await repository.save(
                new ExternalAuthenticationMethod({
                    strategy: PHONE_OTP_STRATEGY,
                    externalIdentifier: phone,
                    user,
                }),
            );
        }
        if (!user.verified)
            await this.connection.getRepository(ctx, User).update(user.id, { verified: true });
    }

    /** The newest sign-in or order on this account, or null when it has none. */
    async latestActivity(ctx: RequestContext, customerId: ID, user: User | null): Promise<Date | null> {
        const [row] = (await this.connection.rawConnection.query(
            `SELECT GREATEST(
                (SELECT max("orderPlacedAt") FROM "order" WHERE "customerId" = $1),
                (SELECT max("placedAt") FROM woo_legacy_order WHERE "customerId" = $1)
             ) AS latest`,
            [customerId],
        )) as Array<{ latest: Date | null }>;
        const dates = [row?.latest ? new Date(row.latest) : null, user?.lastLogin ?? null].filter(
            (date): date is Date => !!date,
        );
        return dates.length ? new Date(Math.max(...dates.map(date => date.getTime()))) : null;
    }

    /**
     * The recycled-number rule: a sign-in by code on an account unused here for 12 months hides
     * its earlier orders, addresses, name and email (moved to the gate), and ends the old owner's
     * ways in: their sessions, their password and an email sign-in name. Typing one of the hidden
     * orders' numbers (or staff) brings it all back.
     */
    private async applyRecycledRule(
        ctx: RequestContext,
        customer: Customer,
        user: User,
        existingUser: boolean,
    ) {
        const fields = customer.customFields as { historyHiddenBefore?: Date | null };
        if (fields.historyHiddenBefore) return;
        const latest = await this.latestActivity(ctx, customer.id, existingUser ? user : null);
        if (!isStaleHistory(latest)) return;
        const realEmail = isPlaceholderEmail(customer.emailAddress) ? null : customer.emailAddress;
        const gate: HistoryGate = {
            firstName: customer.firstName,
            lastName: customer.lastName,
            emailAddress: realEmail,
            tries: 0,
            day: '',
        };
        const phone = (customer.customFields as { phone?: string | null }).phone!;
        await this.connection.getRepository(ctx, Customer).update(customer.id, {
            firstName: '',
            lastName: '',
            ...(realEmail ? { emailAddress: placeholderEmailFor(phone) } : {}),
            customFields: { historyHiddenBefore: new Date(), historyGate: JSON.stringify(gate) },
        } as never);
        if (existingUser) {
            await this.sessions.deleteSessionsByUser(ctx, user);
            await this.connection
                .getRepository(ctx, NativeAuthenticationMethod)
                .delete({ user: { id: user.id } });
            if (
                !isPlaceholderEmail(user.identifier) &&
                !(await this.identifierTaken(ctx, placeholderEmailFor(phone), user.id))
            ) {
                await this.connection
                    .getRepository(ctx, User)
                    .update(user.id, { identifier: placeholderEmailFor(phone) });
            }
        }
        Logger.info(
            `Customer ${customer.id}: earlier orders hidden after a sign-in on an unused number`,
            loggerCtx,
        );
    }

    private identifierTaken(ctx: RequestContext, identifier: string, exceptUserId: ID): Promise<boolean> {
        return this.connection
            .getRepository(ctx, User)
            .exists({ where: { identifier, id: Not(exceptUserId), deletedAt: IsNull() } });
    }

    gateOf(customer: Customer): { hiddenBefore: Date | null; gate: HistoryGate | null } {
        const fields = customer.customFields as {
            historyHiddenBefore?: Date | null;
            historyGate?: string | null;
        };
        let gate: HistoryGate | null;
        try {
            gate = fields.historyGate ? (JSON.parse(fields.historyGate) as HistoryGate) : null;
        } catch {
            gate = null;
        }
        return {
            hiddenBefore: fields.historyHiddenBefore ? new Date(fields.historyHiddenBefore) : null,
            gate,
        };
    }

    async hiddenBefore(ctx: RequestContext, customerId: ID): Promise<Date | null> {
        const customer = await this.connection.getRepository(ctx, Customer).findOne({
            where: { id: customerId },
            select: { id: true, customFields: { historyHiddenBefore: true } } as never,
        });
        return customer ? this.gateOf(customer).hiddenBefore : null;
    }

    /** The shopper types the number of one of the hidden orders: the history is theirs. */
    async verifyHistory(ctx: RequestContext, typed: string): Promise<Done> {
        const customer = await this.activeCustomer(ctx);
        if (!customer) return fail('NOT_SIGNED_IN');
        const { hiddenBefore, gate } = this.gateOf(customer);
        if (!hiddenBefore) return fail('NOTHING_HIDDEN');
        const today = dhakaDateKey(new Date());
        const tries = gate?.day === today ? gate.tries : 0;
        if (tries >= RECYCLED_NUMBER_RULES.triesPerDay) return fail('TOO_MANY_ATTEMPTS');
        const number = normalizeTypedOrderNumber(typed);
        const digits = /^\d{1,12}$/.test(number) ? number : null;
        const [match] = number
            ? ((await this.connection.rawConnection.query(
                  `SELECT 1 FROM "order" o WHERE o."customerId" = $1 AND o."orderPlacedAt" < $2
                     AND (upper(o."customFieldsOrdernumber") = $3 OR ($4::text IS NOT NULL AND o."customFieldsOrdernumber" ~ ('-' || $4::text || '$')))
                   UNION ALL
                   SELECT 1 FROM woo_legacy_order l WHERE l."customerId" = $1 AND upper(l.number) = $3
                   LIMIT 1`,
                  [customer.id, hiddenBefore, number, digits],
              )) as unknown[])
            : [];
        if (!match) {
            const next: HistoryGate = {
                ...(gate ?? { firstName: '', lastName: '', emailAddress: null }),
                tries: tries + 1,
                day: today,
            };
            await this.connection
                .getRepository(ctx, Customer)
                .update(customer.id, { customFields: { historyGate: JSON.stringify(next) } } as never);
            return fail(
                tries + 1 >= RECYCLED_NUMBER_RULES.triesPerDay ? 'TOO_MANY_ATTEMPTS' : 'WRONG_ORDER_NUMBER',
            );
        }
        await this.restoreHistory(ctx, customer);
        return { ok: true };
    }

    /** Shows the hidden history again: what the shopper hasn't replaced comes back. */
    async restoreHistory(ctx: RequestContext, customer: Customer): Promise<void> {
        const { gate } = this.gateOf(customer);
        const changes: Record<string, unknown> = {
            customFields: { historyHiddenBefore: null, historyGate: null },
        };
        if (gate) {
            if (!customer.firstName && !customer.lastName) {
                changes.firstName = gate.firstName;
                changes.lastName = gate.lastName;
            }
            if (
                gate.emailAddress &&
                isPlaceholderEmail(customer.emailAddress) &&
                !(await this.connection.getRepository(ctx, Customer).exists({
                    where: { emailAddress: gate.emailAddress, id: Not(customer.id), deletedAt: IsNull() },
                }))
            ) {
                changes.emailAddress = gate.emailAddress;
            }
        }
        await this.connection.getRepository(ctx, Customer).update(customer.id, changes as never);
    }

    /** Name and email, from the profile page. */
    async updateProfile(ctx: RequestContext, input: { name: string; email?: string | null }): Promise<Done> {
        const customer = await this.activeCustomer(ctx);
        if (!customer) return fail('NOT_SIGNED_IN');
        const name = parseCheckoutName(input.name ?? '');
        if (!name.ok) return fail('NOT_AVAILABLE');
        const typedEmail = cleanText(input.email ?? '');
        const email = typedEmail ? parseCheckoutEmail(typedEmail) : null;
        if (email && !email.ok) return fail('NOT_AVAILABLE');
        const phone = (customer.customFields as { phone?: string | null }).phone;
        const user = customer.user!;
        let emailAddress = customer.emailAddress;
        if (email?.ok && email.email && email.email !== customer.emailAddress) {
            const taken =
                (await this.connection.getRepository(ctx, Customer).exists({
                    where: { emailAddress: email.email, id: Not(customer.id), deletedAt: IsNull() },
                })) || (await this.identifierTaken(ctx, email.email, user.id));
            if (taken) return fail('PHONE_TAKEN');
            emailAddress = email.email;
        } else if (!email && !isPlaceholderEmail(customer.emailAddress)) {
            if (!phone) return fail('NEEDS_PHONE');
            emailAddress = placeholderEmailFor(phone);
        }
        await this.connection.withTransaction(ctx, async tx => {
            await this.connection
                .getRepository(tx, Customer)
                .update(customer.id, { firstName: name.name, lastName: '', emailAddress });
            // An email sign-in name (migrated accounts) follows the email; a phone one stays.
            if (!isPlaceholderEmail(user.identifier) && emailAddress !== user.identifier) {
                const identifier = isPlaceholderEmail(emailAddress)
                    ? emailAddress
                    : emailAddress.toLowerCase();
                await this.connection.getRepository(tx, User).update(user.id, { identifier });
                await this.connection
                    .getRepository(tx, NativeAuthenticationMethod)
                    .update({ user: { id: user.id } }, { identifier });
            }
        });
        return { ok: true };
    }

    /** Does the account have a password (a migrated WordPress one counts until it is replaced)? */
    async hasPassword(ctx: RequestContext, userId: ID): Promise<boolean> {
        const native = await this.connection
            .getRepository(ctx, NativeAuthenticationMethod)
            .createQueryBuilder('n')
            .addSelect('n.passwordHash')
            .where('n.userId = :id', { id: userId })
            .getOne();
        return !!native?.passwordHash;
    }

    /**
     * Sets or changes the password. Changing one needs the current password, or a sign-in by code
     * in the last 15 minutes (how a forgotten password is replaced). Other sessions end.
     */
    async setPassword(ctx: RequestContext, password: string, currentPassword?: string | null): Promise<Done> {
        const customer = await this.activeCustomer(ctx);
        if (!customer?.user) return fail('NOT_SIGNED_IN');
        const problem = passwordProblem(String(password ?? ''));
        if (problem) return fail(`PASSWORD_${problem}` as AccountErrorCode);
        const user = customer.user;
        const repository = this.connection.getRepository(ctx, NativeAuthenticationMethod);
        const native = await repository
            .createQueryBuilder('n')
            .addSelect('n.passwordHash')
            .where('n.userId = :id', { id: user.id })
            .getOne();
        if (native?.passwordHash) {
            if (currentPassword) {
                if (!(await this.cipher.check(String(currentPassword).slice(0, 4096), native.passwordHash)))
                    return fail('WRONG_PASSWORD');
            } else if (!(await this.freshCodeLogin(ctx))) {
                return fail('CURRENT_PASSWORD_REQUIRED');
            }
        }
        const passwordHash = await this.cipher.hash(password);
        if (native) {
            await repository.update(native.id, {
                passwordHash,
                passwordResetToken: null,
                verificationToken: null,
            });
        } else {
            await repository.save(
                new NativeAuthenticationMethod({ identifier: user.identifier, passwordHash, user }),
            );
        }
        await this.endOtherSessions(ctx, user.id);
        return { ok: true };
    }

    /** Signed in with a code in the last 15 minutes. */
    async freshCodeLogin(ctx: RequestContext): Promise<boolean> {
        const session = ctx.session;
        if (!session || session.authenticationStrategy !== PHONE_OTP_STRATEGY) return false;
        const row = await this.connection
            .getRepository(ctx, AuthenticatedSession)
            .findOne({ where: { id: session.id }, select: { id: true, createdAt: true } });
        return !!row && Date.now() - row.createdAt.getTime() < FRESH_CODE_LOGIN_MS;
    }

    /**
     * Ends every other session of this account, and drops each from Vendure's session cache.
     */
    private async endOtherSessions(ctx: RequestContext, userId: ID) {
        const repository = this.connection.getRepository(ctx, AuthenticatedSession);
        const others = await repository.find({
            where: { user: { id: userId }, ...(ctx.session ? { id: Not(ctx.session.id) } : {}) },
        });
        if (!others.length) return;
        await repository.remove(others);
        for (const session of others) {
            await Promise.resolve(this.config.authOptions.sessionCacheStrategy.delete(session.token)).catch(
                () => undefined,
            );
        }
    }

    /** "Log out everywhere": every session of this account ends, this one too. */
    async logoutEverywhere(ctx: RequestContext): Promise<Done> {
        const customer = await this.activeCustomer(ctx);
        if (!customer?.user) return fail('NOT_SIGNED_IN');
        await this.sessions.deleteSessionsByUser(ctx, customer.user);
        return { ok: true };
    }

    /** Sends a confirmation code: to the account's phone, or to a new one being added. */
    async sendConfirmationCode(
        ctx: RequestContext,
        purpose: 'delete' | 'phoneOld' | 'phoneNew' | 'addPhone',
        newPhone: string | null,
        ip: string | undefined,
    ) {
        const customer = await this.activeCustomer(ctx);
        if (!customer) return this.codes.fail(ctx, 'NOT_SIGNED_IN');
        const own = (customer.customFields as { phone?: string | null }).phone ?? null;
        let to: string | null = own;
        if (purpose === 'phoneNew' || purpose === 'addPhone') {
            const parsed = parseBdMobile(String(newPhone ?? '').slice(0, 40));
            if (!parsed.ok) return this.codes.fail(ctx, 'INVALID_PHONE');
            if (parsed.phone.e164 === own) return this.codes.fail(ctx, 'SAME_PHONE');
            if (purpose === 'addPhone' && own) return this.codes.fail(ctx, 'NOT_AVAILABLE');
            to = parsed.phone.e164;
        }
        if (!to) return this.codes.fail(ctx, 'NEEDS_PHONE');
        return this.codes.send(ctx, to, purpose, Number(customer.id), ip);
    }

    /** A legacy email-only account adds its mobile number (a code to that number proves it). */
    async addPhone(ctx: RequestContext, phoneInput: string, code: string): Promise<Done> {
        const customer = await this.activeCustomer(ctx);
        if (!customer?.user) return fail('NOT_SIGNED_IN');
        if ((customer.customFields as { phone?: string | null }).phone) return fail('NOT_AVAILABLE');
        const parsed = parseBdMobile(String(phoneInput ?? '').slice(0, 40));
        if (!parsed.ok) return fail('INVALID_PHONE');
        const checked = await this.codes.check(ctx, parsed.phone.e164, 'addPhone', code, Number(customer.id));
        if (!checked.ok) return fail(checked.error);
        return this.attachPhone(ctx, customer, parsed.phone.e164);
    }

    /** Changing the phone needs a code sent to the old number and one sent to the new one. */
    async changePhone(
        ctx: RequestContext,
        phoneInput: string,
        oldCode: string,
        newCode: string,
    ): Promise<Done> {
        const customer = await this.activeCustomer(ctx);
        if (!customer?.user) return fail('NOT_SIGNED_IN');
        const own = (customer.customFields as { phone?: string | null }).phone;
        if (!own) return fail('NEEDS_PHONE');
        const parsed = parseBdMobile(String(phoneInput ?? '').slice(0, 40));
        if (!parsed.ok) return fail('INVALID_PHONE');
        if (parsed.phone.e164 === own) return fail('SAME_PHONE');
        const old = await this.codes.check(ctx, own, 'phoneOld', oldCode, Number(customer.id));
        if (!old.ok) return fail(old.error);
        const fresh = await this.codes.check(
            ctx,
            parsed.phone.e164,
            'phoneNew',
            newCode,
            Number(customer.id),
        );
        if (!fresh.ok) return fail(fresh.error);
        return this.attachPhone(ctx, customer, parsed.phone.e164);
    }

    /**
     * Puts a proven phone on the account. A guest customer with that phone is merged in (its
     * orders and addresses move here); another account keeps it (PHONE_TAKEN, support moves it).
     */
    private async attachPhone(ctx: RequestContext, customer: Customer, phone: string): Promise<Done> {
        const other = await this.phoneCustomers.findByPhone(ctx, phone);
        if (other && other.id !== customer.id && other.user) return fail('PHONE_TAKEN');
        const user = customer.user!;
        const oldPhone = (customer.customFields as { phone?: string | null }).phone ?? null;
        await this.connection.withTransaction(ctx, async tx => {
            const customers = this.connection.getRepository(tx, Customer);
            if (other && other.id !== customer.id) {
                await customers.update(other.id, { customFields: { phone: null } } as never);
                await this.merge(tx, other.id, customer.id);
            }
            await customers.update(customer.id, {
                phoneNumber: phone,
                customFields: { phone },
                ...(isPlaceholderEmail(customer.emailAddress)
                    ? { emailAddress: placeholderEmailFor(phone) }
                    : {}),
            } as never);
            if (oldPhone && user.identifier === placeholderEmailFor(oldPhone)) {
                const identifier = placeholderEmailFor(phone);
                await this.connection.getRepository(tx, User).update(user.id, { identifier });
                await this.connection
                    .getRepository(tx, NativeAuthenticationMethod)
                    .update({ user: { id: user.id } }, { identifier });
            }
            await this.connection
                .getRepository(tx, ExternalAuthenticationMethod)
                .update(
                    { user: { id: user.id }, strategy: PHONE_OTP_STRATEGY },
                    { externalIdentifier: phone },
                );
        });
        if (other && other.id !== customer.id) {
            const fresh = await this.connection
                .getRepository(ctx, Customer)
                .findOne({ where: { id: customer.id }, relations: { user: true } });
            if (fresh) await this.applyRecycledRule(ctx, fresh, user, true);
            await this.moduleRef.get(CustomerStatsService, { strict: false }).refresh(customer.id);
        }
        return { ok: true };
    }

    /** Moves a guest customer's orders, imported orders and addresses to the account, then removes it. */
    private async merge(tx: RequestContext, fromId: ID, toId: ID) {
        const query = (sql: string) => this.connection.getRepository(tx, Customer).query(sql, [fromId, toId]);
        await query(`UPDATE "order" SET "customerId" = $2 WHERE "customerId" = $1`);
        await query(`UPDATE woo_legacy_order SET "customerId" = $2 WHERE "customerId" = $1`);
        await query(`UPDATE address SET "customerId" = $2 WHERE "customerId" = $1`);
        await query(`UPDATE history_entry SET "customerId" = $2 WHERE "customerId" = $1`);
        await this.connection.getRepository(tx, Customer).update(fromId, {
            deletedAt: new Date(),
            phoneNumber: '',
            customFields: { alternatePhone: null },
        } as never);
    }

    /** Admin: the account's state on the customer page. */
    async accountInfo(ctx: RequestContext, customerId: ID) {
        const customer = await this.connection.getRepository(ctx, Customer).findOne({
            where: { id: customerId },
            relations: { user: true },
        });
        if (!customer) return null;
        const { hiddenBefore } = this.gateOf(customer);
        return {
            hasAccount: !!customer.user && !customer.user.deletedAt,
            lastLoginAt: customer.user?.lastLogin ?? null,
            hasPassword: customer.user ? await this.hasPassword(ctx, customer.user.id) : false,
            historyHiddenBefore: hiddenBefore,
        };
    }
}
