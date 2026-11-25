import { csvDocument, endOfDhakaDay, fromDhaka } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    Administrator,
    type ID,
    Logger,
    type RequestContext,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
import { type EntityManager, type SelectQueryBuilder } from 'typeorm';
import type { BdActivityInput } from '../bd-core';
import { describeDevice, ipOf, userAgentOf } from '../bd-staff-auth';
import { EXPORT_LIMIT, loggerCtx, RETENTION_DAYS } from './constants';
import { BdActivityLogAnchor, BdActivityLogEntry } from './entities';
import { entryHash, sanitizeData } from './sanitize';

export interface ActivityFilter {
    administratorId?: ID | null;
    /** A whole action (`order.status`) or an area (`order`: everything that starts with `order.`). */
    action?: string | null;
    entityType?: string | null;
    entityId?: string | null;
    /** Dhaka calendar days, `YYYY-MM-DD`, both inclusive. */
    dateFrom?: string | null;
    dateTo?: string | null;
}

export interface ActivityActor {
    /** Who did it, when that isn't the request's own user (a sign-in has no session yet). */
    userId?: ID | null;
    /** The name to keep when there is no staff member (a masked sign-in name, "System"). */
    fallbackName?: string;
}

export interface ActivityView {
    id: ID;
    at: Date;
    administratorId: string | null;
    actorName: string;
    action: string;
    entityType: string;
    entityId: string;
    before: unknown;
    after: unknown;
    ip: string;
    device: string;
}

/** Any number: one writer at a time, in every process, so the chain has one order. */
const LOCK_KEY = 482_026_024;
const MAX_TAKE = 100;
const DAY_MS = 24 * 3_600_000;
const CSV_HEADERS = {
    en: ['Time (Dhaka)', 'Staff', 'Action', 'About', 'ID', 'Before', 'After', 'IP address', 'Device'],
    bn: ['সময় (ঢাকা)', 'স্টাফ', 'কাজ', 'বিষয়', 'আইডি', 'আগে', 'পরে', 'আইপি ঠিকানা', 'ডিভাইস'],
};

/**
 * The activity log (roadmap phase 24): who did what, when and from where. Entries are only ever
 * added (`record`) and read; nothing here changes one, and the single delete is `prune`, the
 * yearly clean-up. There is deliberately no update or delete method, for any role.
 */
@Injectable()
export class ActivityLogService {
    constructor(private connection: TransactionalConnection) {}

    /**
     * Adds an entry, in a transaction of its own (what is recorded has already happened). Never
     * throws: a log that can't be written must not break, or undo, the action it records.
     */
    async record(ctx: RequestContext, input: BdActivityInput, actor: ActivityActor = {}): Promise<void> {
        try {
            const who = await this.actorOf(ctx, actor);
            const content = {
                at: new Date(),
                administratorId: who.administratorId,
                actorName: who.name.slice(0, 120),
                action: input.action.slice(0, 60),
                entityType: input.entityType.slice(0, 40),
                entityId: input.entityId == null ? '' : String(input.entityId).slice(0, 64),
                before: sanitizeData(input.before),
                after: sanitizeData(input.after),
                ip: ipOf(ctx.req),
                device: ctx.req ? describeDevice(userAgentOf(ctx.req)).slice(0, 60) : '',
            };
            await this.connection.rawConnection.transaction(async manager => {
                await manager.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
                const prevHash = await this.lastHash(manager);
                await manager.save(
                    new BdActivityLogEntry({ ...content, prevHash, hash: entryHash(prevHash, content) }),
                );
            });
        } catch (error) {
            Logger.error(`Could not write the activity log (${input.action}): ${String(error)}`, loggerCtx);
        }
    }

    async list(
        filter: ActivityFilter,
        page: { skip?: number | null; take?: number | null },
    ): Promise<{ items: ActivityView[]; totalItems: number }> {
        const [rows, totalItems] = await this.filtered(filter)
            .orderBy('entry.id', 'DESC')
            .skip(Math.max(0, page.skip ?? 0))
            .take(Math.min(Math.max(1, page.take ?? 25), MAX_TAKE))
            .getManyAndCount();
        return { items: rows.map(view), totalItems };
    }

    /** The filtered entries as CSV (UTF-8 with a BOM, safe to open in a spreadsheet), oldest first. */
    async csv(filter: ActivityFilter, language: 'bn' | 'en'): Promise<{ csv: string; rows: number }> {
        const rows = await this.filtered(filter)
            .orderBy('entry.id', 'ASC')
            .take(EXPORT_LIMIT + 1)
            .getMany();
        if (rows.length > EXPORT_LIMIT) throw new UserInputError('error.bd-activity-log.too-many');
        const csv = csvDocument(
            CSV_HEADERS[language],
            rows.map(row => [
                dhakaTime(row.at),
                row.actorName,
                row.action,
                row.entityType,
                row.entityId,
                row.before ?? '',
                row.after ?? '',
                row.ip,
                row.device,
            ]),
        );
        return { csv, rows: rows.length };
    }

    /**
     * Walks the chain from the oldest entry: each must name the hash of the one before it, and its
     * own hash must match its content. `brokenAtId` is the first entry that doesn't.
     */
    async verify(): Promise<{ ok: boolean; checked: number; brokenAtId: ID | null }> {
        const repository = this.connection.rawConnection.getRepository(BdActivityLogEntry);
        const anchor = await this.anchor(this.connection.rawConnection.manager);
        let prevHash = anchor?.hash ?? '';
        let lastId = 0;
        let checked = 0;
        for (;;) {
            const rows = await repository
                .createQueryBuilder('entry')
                .where('entry.id > :lastId', { lastId })
                .orderBy('entry.id', 'ASC')
                .take(1000)
                .getMany();
            if (!rows.length) return { ok: true, checked, brokenAtId: null };
            for (const row of rows) {
                if (row.prevHash !== prevHash || row.hash !== entryHash(prevHash, row)) {
                    return { ok: false, checked, brokenAtId: row.id };
                }
                prevHash = row.hash;
                lastId = Number(row.id);
                checked += 1;
            }
        }
    }

    /**
     * The daily task: removes entries older than a year. The hash of the last one removed is kept
     * as the chain's new start, so what is left can still be verified.
     */
    async prune(now = new Date()): Promise<number> {
        const before = new Date(now.getTime() - RETENTION_DAYS * DAY_MS);
        return this.connection.rawConnection.transaction(async manager => {
            await manager.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
            const last = await manager
                .getRepository(BdActivityLogEntry)
                .createQueryBuilder('entry')
                .where('entry.at < :before', { before })
                .orderBy('entry.id', 'DESC')
                .take(1)
                .getOne();
            if (!last) return 0;
            // By ID, not by time: the chain is in ID order, and nothing older may be left behind.
            const result = await manager
                .createQueryBuilder()
                .delete()
                .from(BdActivityLogEntry)
                .where('id <= :id', { id: last.id })
                .execute();
            const removed = result.affected ?? 0;
            const anchor = (await this.anchor(manager)) ?? new BdActivityLogAnchor({ removed: 0 });
            anchor.hash = last.hash;
            anchor.throughId = Number(last.id);
            anchor.removed += removed;
            await manager.save(anchor);
            return removed;
        });
    }

    private filtered(filter: ActivityFilter): SelectQueryBuilder<BdActivityLogEntry> {
        const qb = this.connection.rawConnection
            .getRepository(BdActivityLogEntry)
            .createQueryBuilder('entry');
        if (filter.administratorId) {
            qb.andWhere('entry.administratorId = :administratorId', {
                administratorId: String(filter.administratorId),
            });
        }
        if (filter.action) {
            if (filter.action.includes('.')) qb.andWhere('entry.action = :action', { action: filter.action });
            else
                qb.andWhere('entry.action LIKE :area', { area: `${filter.action.replace(/[%_\\]/g, '')}.%` });
        }
        if (filter.entityType)
            qb.andWhere('entry.entityType = :entityType', { entityType: filter.entityType });
        if (filter.entityId) qb.andWhere('entry.entityId = :entityId', { entityId: String(filter.entityId) });
        if (filter.dateFrom) qb.andWhere('entry.at >= :from', { from: dhakaDay(filter.dateFrom) });
        if (filter.dateTo) qb.andWhere('entry.at < :to', { to: endOfDhakaDay(dhakaDay(filter.dateTo)) });
        return qb;
    }

    private async lastHash(manager: EntityManager): Promise<string> {
        const last = await manager
            .getRepository(BdActivityLogEntry)
            .createQueryBuilder('entry')
            .select(['entry.id', 'entry.hash'])
            .orderBy('entry.id', 'DESC')
            .take(1)
            .getOne();
        return last?.hash ?? (await this.anchor(manager))?.hash ?? '';
    }

    private async anchor(manager: EntityManager): Promise<BdActivityLogAnchor | null> {
        const [anchor] = await manager
            .getRepository(BdActivityLogAnchor)
            .find({ order: { id: 'ASC' }, take: 1 });
        return anchor ?? null;
    }

    private async actorOf(
        ctx: RequestContext,
        actor: ActivityActor,
    ): Promise<{ administratorId: string | null; name: string }> {
        const userId = actor.userId ?? ctx.activeUserId;
        if (userId) {
            const administrator = await this.connection.rawConnection
                .getRepository(Administrator)
                .findOne({ where: { user: { id: userId } }, withDeleted: true });
            if (administrator) {
                return {
                    administratorId: String(administrator.id),
                    name: `${administrator.firstName} ${administrator.lastName}`.trim() || 'Staff',
                };
            }
        }
        const fallback = actor.fallbackName ?? (ctx.apiType === 'shop' && ctx.req ? 'Customer' : 'System');
        return { administratorId: null, name: fallback };
    }
}

function view(row: BdActivityLogEntry): ActivityView {
    return {
        id: row.id,
        at: row.at,
        administratorId: row.administratorId,
        actorName: row.actorName,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        before: row.before ? (JSON.parse(row.before) as unknown) : null,
        after: row.after ? (JSON.parse(row.after) as unknown) : null,
        ip: row.ip,
        device: row.device,
    };
}

/** `2026-11-25` (a Dhaka calendar day) → 00:00 Dhaka time that day, as UTC. */
function dhakaDay(date: string): Date {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!match) throw new UserInputError('error.bd-activity-log.invalid-date');
    return fromDhaka(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** `2026-11-25 23:59:07` in Dhaka (UTC+6, no daylight saving). */
function dhakaTime(at: Date): string {
    return new Date(at.getTime() + 6 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
}
