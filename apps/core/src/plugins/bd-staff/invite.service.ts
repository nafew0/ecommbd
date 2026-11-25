import { cleanText, isPlaceholderEmail, maskEmail, maskPhone, parseBdMobile } from '@ecommbd/shared';
import { Inject, Injectable } from '@nestjs/common';
import {
    Administrator,
    AdministratorService,
    EventBus,
    type ID,
    LanguageCode,
    Logger,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { createHash, randomBytes } from 'node:crypto';
import { IsNull } from 'typeorm';
import { BdActivityEvent, StoreSettingsService } from '../bd-core';
import { ipOf, LoginGuardService, StaffClock } from '../bd-staff-auth';
import { INVITE_EVENT, SmsService, TestEmailService } from '../notifications';
import {
    BD_STAFF_PLUGIN_OPTIONS,
    type BdStaffPluginOptions,
    INVITE_TTL_MS,
    loggerCtx,
    MIN_PASSWORD_LENGTH,
} from './constants';
import { BdStaffInvite } from './entities';
import { INVITE_TEXT } from './i18n';
import { nameOf, roleRef, StaffService, type StaffRoleRef } from './staff.service';

export type InviteError =
    | 'INVALID_CONTACT'
    | 'PLACEHOLDER_EMAIL'
    | 'ALREADY_STAFF'
    | 'ROLE_NOT_FOUND'
    | 'NOT_ALLOWED'
    | 'NOT_FOUND';
/** The invitation exists, but could not be sent: the owner can still pass the link on. */
export type InviteSendError = 'EMAIL_NOT_CONFIGURED' | 'SEND_FAILED';
/** `INVALID_INVITE` is the one answer for a link that is wrong, used, cancelled or out of time. */
export type AcceptError = 'INVALID_INVITE' | 'INVALID_NAME' | 'WEAK_PASSWORD' | 'TOO_MANY_ATTEMPTS';

export interface InviteView {
    id: ID;
    contact: string;
    channel: 'email' | 'sms';
    role: StaffRoleRef | null;
    invitedBy: string;
    createdAt: Date;
    expiresAt: Date;
    expired: boolean;
}

export interface InviteResult {
    invite: InviteView | null;
    /** Shown to the inviter this once, to pass on by hand if they like. Never stored or logged. */
    link: string | null;
    sent: boolean;
    sendError: InviteSendError | null;
    error: InviteError | null;
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const refused = (error: InviteError): InviteResult => ({
    invite: null,
    link: null,
    sent: false,
    sendError: null,
    error,
});
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Inviting staff (roadmap phase 24): a single-use link, good for 48 hours, sent by email or SMS.
 * Only the SHA-256 of the link's token is stored; the token itself is in the message, in the
 * answer to whoever invited (once), and nowhere else: not in a log, not in the activity log.
 */
@Injectable()
export class InviteService {
    constructor(
        @Inject(BD_STAFF_PLUGIN_OPTIONS) private options: BdStaffPluginOptions,
        private connection: TransactionalConnection,
        private staff: StaffService,
        private administrators: AdministratorService,
        private storeSettings: StoreSettingsService,
        private sms: SmsService,
        private mail: TestEmailService,
        private guard: LoginGuardService,
        private clock: StaffClock,
        private events: EventBus,
    ) {}

    async pending(ctx: RequestContext): Promise<InviteView[]> {
        const invites = await this.connection.getRepository(ctx, BdStaffInvite).find({
            where: { acceptedAt: IsNull(), cancelledAt: IsNull() },
            order: { id: 'DESC' },
            take: 200,
        });
        return Promise.all(invites.map(invite => this.view(ctx, invite)));
    }

    async invite(ctx: RequestContext, input: { contact: string; roleId: ID }): Promise<InviteResult> {
        const contact = parseContact(input.contact);
        if (typeof contact === 'string') return refused(contact);
        const role = await this.staff.findRole(ctx, input.roleId);
        if (!role) return refused('ROLE_NOT_FOUND');
        if (!(await this.staff.canGrant(ctx, role))) return refused('NOT_ALLOWED');
        if (await this.isStaff(ctx, contact.value)) return refused('ALREADY_STAFF');
        const me = await this.staff.me(ctx);
        const repository = this.connection.getRepository(ctx, BdStaffInvite);
        // One open invitation per person: an older link stops working.
        await repository.update(
            { contact: contact.value, acceptedAt: IsNull(), cancelledAt: IsNull() },
            { cancelledAt: this.clock.now() },
        );
        const token = newToken();
        const invite = await repository.save(
            new BdStaffInvite({
                tokenHash: hashOf(token),
                contact: contact.value,
                channel: contact.channel,
                roleId: String(role.id),
                invitedByAdministratorId: String(me?.id ?? ''),
                expiresAt: new Date(this.clock.now().getTime() + INVITE_TTL_MS),
                acceptedAt: null,
                cancelledAt: null,
                sends: 1,
            }),
        );
        await this.record(ctx, 'staff.invited', invite, role.code);
        return this.deliver(ctx, invite, token);
    }

    /** A new link (the old one stops working) and 48 more hours. */
    async resend(ctx: RequestContext, inviteId: ID): Promise<InviteResult> {
        const invite = await this.open(ctx, inviteId);
        if (!invite) return refused('NOT_FOUND');
        const role = await this.staff.findRole(ctx, invite.roleId);
        if (!role) return refused('ROLE_NOT_FOUND');
        if (!(await this.staff.canGrant(ctx, role))) return refused('NOT_ALLOWED');
        const token = newToken();
        invite.tokenHash = hashOf(token);
        invite.expiresAt = new Date(this.clock.now().getTime() + INVITE_TTL_MS);
        invite.sends += 1;
        await this.connection.getRepository(ctx, BdStaffInvite).save(invite);
        await this.record(ctx, 'staff.inviteResent', invite, role.code);
        return this.deliver(ctx, invite, token);
    }

    async cancel(ctx: RequestContext, inviteId: ID): Promise<boolean> {
        const invite = await this.open(ctx, inviteId);
        if (!invite) return false;
        invite.cancelledAt = this.clock.now();
        await this.connection.getRepository(ctx, BdStaffInvite).save(invite);
        await this.record(ctx, 'staff.inviteCancelled', invite, null);
        return true;
    }

    /**
     * What the "join" page shows before the form: the store and the role, and who the link is for
     * (masked). Null for any link that won't work, whatever the reason.
     */
    async preview(ctx: RequestContext, token: string) {
        if (!(await this.allowTry(ctx))) return null;
        const invite = await this.connection
            .getRepository(ctx, BdStaffInvite)
            .findOne({ where: { tokenHash: hashOf(String(token ?? '')) } });
        if (!invite || invite.acceptedAt || invite.cancelledAt || invite.expiresAt <= this.clock.now()) {
            return null;
        }
        const role = await this.staff.findRole(ctx, invite.roleId);
        return {
            contact: invite.channel === 'sms' ? maskPhone(invite.contact) : maskEmail(invite.contact),
            channel: invite.channel,
            role: role ? roleRef(role) : null,
            storeName: (await this.storeSettings.get(ctx)).profile.storeName,
            expiresAt: invite.expiresAt,
        };
    }

    /**
     * Creates the staff account with the name and password the invited person chose. The link is
     * used up in the same transaction, so it works exactly once even if two requests race.
     */
    async accept(
        ctx: RequestContext,
        input: { token: string; firstName: string; lastName?: string | null; password: string },
    ): Promise<{ ok: boolean; error: AcceptError | null; identifier: string | null }> {
        const no = (error: AcceptError) => ({ ok: false, error, identifier: null });
        if (!(await this.allowTry(ctx))) return no('TOO_MANY_ATTEMPTS');
        const firstName = cleanText(String(input.firstName ?? ''));
        const lastName = cleanText(String(input.lastName ?? ''));
        if (!firstName || firstName.length > 60 || lastName.length > 60) return no('INVALID_NAME');
        const password = String(input.password ?? '');
        if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) return no('WEAK_PASSWORD');
        const tokenHash = hashOf(String(input.token ?? ''));
        const system = await this.staff.systemContext(ctx);
        try {
            const joined = await this.connection.withTransaction(system, async txCtx => {
                const now = this.clock.now();
                const [rows] = (await this.connection.getRepository(txCtx, BdStaffInvite).query(
                    `UPDATE "bd_staff_invite" SET "acceptedAt" = $1
                     WHERE "tokenHash" = $2 AND "acceptedAt" IS NULL AND "cancelledAt" IS NULL AND "expiresAt" > $1
                     RETURNING "id", "contact", "roleId"`,
                    [now, tokenHash],
                )) as [Array<{ id: ID; contact: string; roleId: string }>, number];
                const invite = rows[0];
                if (!invite) return null;
                const role = await this.staff.findRole(txCtx, invite.roleId);
                // The role was deleted, or someone joined with this contact meanwhile: no account.
                if (!role || (await this.isStaff(txCtx, invite.contact))) throw new Unusable();
                const administrator = await this.administrators.create(txCtx, {
                    firstName,
                    lastName,
                    emailAddress: invite.contact,
                    password,
                    roleIds: [role.id],
                });
                return { invite, administrator, role };
            });
            if (!joined) return no('INVALID_INVITE');
            await this.events.publish(
                new BdActivityEvent(ctx, {
                    action: 'staff.joined',
                    entityType: 'Administrator',
                    entityId: joined.administrator.id,
                    after: { name: nameOf(joined.administrator), role: joined.role.code },
                    actorUserId: joined.administrator.user.id,
                }),
            );
            return { ok: true, error: null, identifier: joined.invite.contact };
        } catch (error) {
            if (!(error instanceof Unusable)) {
                // The error's name only: nothing of the request (it holds the link and the password).
                Logger.error(`Could not accept a staff invitation (${(error as Error).name})`, loggerCtx);
            }
            return no('INVALID_INVITE');
        }
    }

    /** Ten tries per address per 15 minutes at the two calls anyone can make. */
    private allowTry(ctx: RequestContext): Promise<boolean> {
        return this.guard.allow(`invite:ip:${ipOf(ctx.req) || 'unknown'}`, 10, 15 * 60_000);
    }

    private async deliver(ctx: RequestContext, invite: BdStaffInvite, token: string): Promise<InviteResult> {
        const link = `${this.options.adminUrl.replace(/\/+$/, '')}/invite/${token}`;
        const language = ctx.channel.defaultLanguageCode === LanguageCode.en ? 'en' : 'bn';
        const names = (await this.storeSettings.get(ctx)).profile.storeName;
        const store = (names[language] || names.bn || names.en || 'Ecomm BD').slice(0, 40);
        let sendError: InviteSendError | null = null;
        if (invite.channel === 'sms') {
            const message = await this.sms.queueSecuritySms(ctx, {
                to: invite.contact,
                text: INVITE_TEXT.sms[language](store, link),
                language,
                key: `staff-invite:${invite.id}:${invite.sends}`,
                event: INVITE_EVENT,
            });
            if (!message || message.status === 'skipped') sendError = 'SEND_FAILED';
        } else {
            // Checked when the invitation was made too; never send to a placeholder address.
            if (isPlaceholderEmail(invite.contact)) return refused('PLACEHOLDER_EMAIL');
            const text = INVITE_TEXT.email[language](store, link);
            const failed = await this.mail.sendPlain(invite.contact, text.subject, text.body);
            if (failed) sendError = failed === 'notConfigured' ? 'EMAIL_NOT_CONFIGURED' : 'SEND_FAILED';
        }
        return { invite: await this.view(ctx, invite), link, sent: !sendError, sendError, error: null };
    }

    private open(ctx: RequestContext, inviteId: ID): Promise<BdStaffInvite | null> {
        return this.connection
            .getRepository(ctx, BdStaffInvite)
            .findOne({ where: { id: inviteId, acceptedAt: IsNull(), cancelledAt: IsNull() } });
    }

    private async isStaff(ctx: RequestContext, contact: string): Promise<boolean> {
        return !!(await this.connection
            .getRepository(ctx, Administrator)
            .findOne({ where: { emailAddress: contact, deletedAt: IsNull() }, select: { id: true } }));
    }

    private async view(ctx: RequestContext, invite: BdStaffInvite): Promise<InviteView> {
        const role = await this.staff.findRole(ctx, invite.roleId);
        const by = invite.invitedByAdministratorId
            ? await this.connection
                  .getRepository(ctx, Administrator)
                  .findOne({ where: { id: invite.invitedByAdministratorId }, withDeleted: true })
            : null;
        return {
            id: invite.id,
            contact: invite.contact,
            channel: invite.channel,
            role: role ? roleRef(role) : null,
            invitedBy: by ? nameOf(by) : '',
            createdAt: invite.createdAt,
            expiresAt: invite.expiresAt,
            expired: invite.expiresAt <= this.clock.now(),
        };
    }

    /** The contact is masked again when the entry is written; the link is never part of it. */
    private record(ctx: RequestContext, action: string, invite: BdStaffInvite, role: string | null) {
        return this.events.publish(
            new BdActivityEvent(ctx, {
                action,
                entityType: 'StaffInvite',
                entityId: invite.id,
                after: { contact: invite.contact, channel: invite.channel, ...(role ? { role } : {}) },
            }),
        );
    }
}

class Unusable extends Error {}

/** 256 random bits, URL-safe. */
function newToken(): string {
    return randomBytes(32).toString('base64url');
}

function parseContact(input: string): { value: string; channel: 'email' | 'sms' } | InviteError {
    const typed = cleanText(String(input ?? ''));
    if (typed.includes('@')) {
        const email = typed.toLowerCase();
        if (email.length > 254 || !EMAIL.test(email)) return 'INVALID_CONTACT';
        // A phone-only customer's stand-in address is nobody's inbox.
        if (isPlaceholderEmail(email)) return 'PLACEHOLDER_EMAIL';
        return { value: email, channel: 'email' };
    }
    const phone = parseBdMobile(typed);
    return phone.ok ? { value: phone.phone.e164, channel: 'sms' } : 'INVALID_CONTACT';
}
