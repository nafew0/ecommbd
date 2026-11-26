import {
    BUILT_IN_KINDS,
    nameCode,
    parseVariationKind,
    sameKindName,
    sameName,
    type SettingsFieldError,
    STORE_KIND_PREFIX,
    uniqueCode,
} from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import {
    EventBus,
    type ID,
    idsAreEqual,
    LanguageCode,
    ProductOption,
    ProductOptionGroup,
    ProductOptionGroupService,
    ProductOptionService,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { BdActivityEvent } from '../bd-core';

type Name = { bn: string; en: string };

export interface VariationKindView {
    id: ID;
    code: string;
    name: Name;
    /** Products (not deleted) that use the kind. */
    productCount: number;
    builtIn: boolean;
    options: Array<{ id: ID; code: string; name: Name; variantCount: number }>;
}

export type SaveVariationKindResult =
    { kind: VariationKindView; errors: [] } | { kind: null; errors: SettingsFieldError[] };

/** Bangla and English names from Vendure translations. */
export function namesOf(translations: Array<{ languageCode: string; name: string }> | undefined): Name {
    const pick = (language: string) => translations?.find(item => item.languageCode === language)?.name ?? '';
    return { bn: pick('bn'), en: pick('en') };
}

/** Translations for the languages that have text; Vendure falls back to the other one. */
export function nameTranslations(name: Name) {
    return (['bn', 'en'] as const)
        .filter(language => name[language])
        .map(language => ({ languageCode: LanguageCode[language], name: name[language] }));
}

/** Options in their kind's order: place, then the order they were made in. */
export function byPosition(a: ProductOption, b: ProductOption): number {
    return (a.customFields?.position ?? 0) - (b.customFields?.position ?? 0) || Number(a.id) - Number(b.id);
}

/**
 * Store kinds of variation (roadmap phase 29): Vendure option groups kept at store level, coded
 * `kind:<code>` and shared by products. The kinds screen lists, names and orders them; a kind or
 * option that products use can't be deleted. The product form and the WooCommerce import find
 * them here.
 */
@Injectable()
export class VariationKindService {
    constructor(
        private connection: TransactionalConnection,
        private groups: ProductOptionGroupService,
        private options: ProductOptionService,
        private events: EventBus,
    ) {}

    /** The store kinds of the request's channel, oldest first, with their options in order. */
    async storeKinds(ctx: RequestContext): Promise<ProductOptionGroup[]> {
        const groups = await this.connection
            .getRepository(ctx, ProductOptionGroup)
            .createQueryBuilder('kind')
            .leftJoinAndSelect('kind.translations', 'translation')
            .leftJoinAndSelect('kind.options', 'option', 'option.deletedAt IS NULL')
            .leftJoinAndSelect('option.translations', 'optionTranslation')
            .innerJoin('kind.channels', 'channel', 'channel.id = :channelId', { channelId: ctx.channelId })
            .where('kind.deletedAt IS NULL')
            .andWhere('kind.code LIKE :prefix', { prefix: `${STORE_KIND_PREFIX}%` })
            .orderBy('kind.id', 'ASC')
            .getMany();
        for (const group of groups) group.options = [...(group.options ?? [])].sort(byPosition);
        return groups;
    }

    async storeKind(ctx: RequestContext, id: ID): Promise<ProductOptionGroup | undefined> {
        return (await this.storeKinds(ctx)).find(group => idsAreEqual(group.id, id));
    }

    async list(ctx: RequestContext): Promise<VariationKindView[]> {
        const kinds = await this.storeKinds(ctx);
        if (!kinds.length) return [];
        const repository = this.connection.getRepository(ctx, ProductOptionGroup);
        const products = (await repository.query(
            `SELECT pg."productOptionGroupId" AS id, COUNT(*)::int AS count
             FROM product_option_groups_product_option_group pg
             JOIN product p ON p.id = pg."productId" AND p."deletedAt" IS NULL
             WHERE pg."productOptionGroupId" = ANY($1) GROUP BY pg."productOptionGroupId"`,
            [kinds.map(kind => kind.id)],
        )) as Array<{ id: ID; count: number }>;
        const optionIds = kinds.flatMap(kind => kind.options.map(option => option.id));
        const variants = optionIds.length
            ? ((await repository.query(
                  `SELECT pvo."productOptionId" AS id, COUNT(*)::int AS count
                   FROM product_variant_options_product_option pvo
                   JOIN product_variant v ON v.id = pvo."productVariantId" AND v."deletedAt" IS NULL
                   WHERE pvo."productOptionId" = ANY($1) GROUP BY pvo."productOptionId"`,
                  [optionIds],
              )) as Array<{ id: ID; count: number }>)
            : [];
        const count = (rows: Array<{ id: ID; count: number }>, id: ID) =>
            rows.find(row => idsAreEqual(row.id, id))?.count ?? 0;
        return kinds.map(kind => ({
            id: kind.id,
            code: kind.code,
            name: namesOf(kind.translations),
            productCount: count(products, kind.id),
            builtIn: BUILT_IN_KINDS.some(builtIn => builtIn.code === kind.code),
            options: kind.options.map(option => ({
                id: option.id,
                code: option.code,
                name: namesOf(option.translations),
                variantCount: count(variants, option.id),
            })),
        }));
    }

    /**
     * Creates or updates a kind: its names and its options in order. An option left out is
     * deleted, unless a variation still uses it. Names must differ from the other kinds'.
     */
    async save(ctx: RequestContext, input: unknown): Promise<SaveVariationKindResult> {
        // IDs arrive decoded, as numbers with the default ID strategy.
        const text = (id: unknown) => (id == null ? null : String(id));
        const raw = (input ?? {}) as { id?: unknown; options?: Array<{ id?: unknown }> };
        const parsed = parseVariationKind({
            ...raw,
            id: text(raw.id),
            options: Array.isArray(raw.options)
                ? raw.options.map(option => ({ ...option, id: text(option?.id) }))
                : raw.options,
        });
        if (!parsed.ok) return { kind: null, errors: parsed.errors };
        const value = parsed.kind;
        const all = await this.list(ctx);
        const current = value.id ? all.find(kind => idsAreEqual(kind.id, value.id!)) : undefined;
        if (value.id && !current) return { kind: null, errors: [{ path: 'id', code: 'notFound' }] };
        if (all.some(kind => kind !== current && sameKindName(kind.name, value.name))) {
            return { kind: null, errors: [{ path: 'name.bn', code: 'taken' }] };
        }
        const errors: SettingsFieldError[] = [];
        value.options.forEach((option, index) => {
            if (option.id && !current?.options.some(existing => idsAreEqual(existing.id, option.id!))) {
                errors.push({ path: `options.${index}.id`, code: 'notFound' });
            }
        });
        const removed = (current?.options ?? []).filter(
            existing => !value.options.some(option => option.id && idsAreEqual(option.id, existing.id)),
        );
        if (removed.some(option => option.variantCount > 0)) errors.push({ path: 'options', code: 'inUse' });
        if (errors.length) return { kind: null, errors };

        let group: ProductOptionGroup;
        if (current) {
            group = await this.groups.update(ctx, {
                id: current.id,
                translations: nameTranslations(value.name),
            });
        } else {
            const code = uniqueCode(
                `${STORE_KIND_PREFIX}${nameCode(value.name)}`,
                all.map(kind => kind.code),
            );
            group = await this.groups.create(ctx, { code, translations: nameTranslations(value.name) });
        }
        for (const option of removed) {
            const result = await this.options.delete(ctx, option.id);
            if (result.result !== 'DELETED') {
                await this.connection.rollBackTransaction(ctx);
                return { kind: null, errors: [{ path: 'options', code: 'inUse' }] };
            }
        }
        const codes = (current?.options ?? []).filter(option => !removed.includes(option)).map(o => o.code);
        for (const [position, option] of value.options.entries()) {
            const input = {
                translations: nameTranslations(option.name),
                customFields: { position },
            };
            const existing = option.id
                ? current?.options.find(item => idsAreEqual(item.id, option.id!))
                : undefined;
            if (existing) {
                await this.options.update(ctx, { id: existing.id, ...input });
            } else {
                const code = uniqueCode(nameCode(option.name), codes);
                codes.push(code);
                await this.options.create(ctx, group, { code, ...input });
            }
        }
        const saved = (await this.list(ctx)).find(kind => idsAreEqual(kind.id, group.id))!;
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'settings.changed',
                entityType: 'VariationKind',
                entityId: group.id,
                before: current ? summary(current) : undefined,
                after: summary(saved),
            }),
        );
        return { kind: saved, errors: [] };
    }

    /** Deletes a kind no product uses; otherwise says how many products do. */
    async delete(ctx: RequestContext, id: ID): Promise<{ deleted: boolean; productCount: number }> {
        const kind = (await this.list(ctx)).find(item => idsAreEqual(item.id, id));
        if (!kind) return { deleted: false, productCount: 0 };
        if (kind.productCount > 0) return { deleted: false, productCount: kind.productCount };
        const result = await this.groups.delete(ctx, kind.id);
        if (result.result !== 'DELETED') return { deleted: false, productCount: kind.productCount };
        await this.events.publish(
            new BdActivityEvent(ctx, {
                action: 'settings.changed',
                entityType: 'VariationKind',
                entityId: kind.id,
                before: summary(kind),
                after: { deleted: true },
            }),
        );
        return { deleted: true, productCount: 0 };
    }

    /**
     * A store kind by name (Bangla or English, colour and color alike), made when there is none:
     * the WooCommerce import puts a global attribute's options here.
     */
    async findOrCreate(ctx: RequestContext, name: Name): Promise<ProductOptionGroup> {
        const kinds = await this.storeKinds(ctx);
        const found = kinds.find(kind => sameKindName(namesOf(kind.translations), name));
        if (found) return found;
        const code = uniqueCode(
            `${STORE_KIND_PREFIX}${nameCode(name)}`,
            kinds.map(kind => kind.code),
        );
        const created = await this.groups.create(ctx, { code, translations: nameTranslations(name) });
        return (await this.storeKind(ctx, created.id))!;
    }

    /** An option of a store kind by name, added at the end when there is none. */
    async findOrCreateOption(
        ctx: RequestContext,
        kind: ProductOptionGroup,
        name: Name,
    ): Promise<ProductOption> {
        const fresh = (await this.storeKind(ctx, kind.id)) ?? kind;
        const options = fresh.options ?? [];
        const found = options.find(option => sameName(namesOf(option.translations), name));
        if (found) return found;
        const position = options.reduce(
            (max, option) => Math.max(max, (option.customFields?.position ?? 0) + 1),
            0,
        );
        return this.options.create(ctx, fresh, {
            code: uniqueCode(
                nameCode(name),
                options.map(option => option.code),
            ),
            translations: nameTranslations(name),
            customFields: { position },
        });
    }

    /** The store defaults step: Size and Colour, unless the store has them (by code or name). */
    async ensureBuiltIn(ctx: RequestContext): Promise<string[]> {
        const created: string[] = [];
        for (const builtIn of BUILT_IN_KINDS) {
            const kinds = await this.storeKinds(ctx);
            if (
                kinds.some(
                    kind =>
                        kind.code === builtIn.code || sameKindName(namesOf(kind.translations), builtIn.name),
                )
            )
                continue;
            const group = await this.groups.create(ctx, {
                code: builtIn.code,
                translations: nameTranslations(builtIn.name),
            });
            created.push(`variation kind ${builtIn.code} (${String(group.id)})`);
        }
        return created;
    }
}

/** What the activity log keeps of a kind: its names and options, no counts. */
function summary(kind: VariationKindView) {
    return {
        code: kind.code,
        name: kind.name,
        options: kind.options.map(option => option.name.en || option.name.bn),
    };
}
