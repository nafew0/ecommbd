import { findDistrict, findThana, getDistricts } from '@ecommbd/bd-geo';
import { matchPlace, type PlaceCourier } from '@ecommbd/shared';
import { Injectable } from '@nestjs/common';
import { Logger, RequestContext, TransactionalConnection } from '@vendure/core';
import { COURIER_NAMES, loggerCtx } from './constants';
import { CourierClients } from './courier-clients.service';
import { CourierSettingsService } from './courier-settings.service';
import { pathaoDriver } from './drivers/pathao';
import { redxDriver } from './drivers/redx';
import { BdCourierBooking, BdCourierLocation, BdCourierLocationMap } from './entities';
import { CourierActionError } from './errors';

/** RedX lists its areas by district: our district is its "city", numbered from our district ID (`BD3026` → 3026). */
const districtNumber = (districtId: string) => Number(districtId.replace(/^BD/, ''));

/**
 * Pathao and RedX address parcels by their own place IDs (phases 19 and 25). We keep a copy of the
 * courier's places (refreshed weekly or with "Get the areas now") and a map from our district and
 * thana to them: matched by name, or chosen by staff on the unmapped addresses screen.
 * - **Pathao:** cities and their zones. Areas (the level below a zone) aren't fetched:
 *   `recipient_area` is optional and city and zone place a parcel.
 * - **RedX:** one list of delivery areas, asked for district by district. The district is the
 *   "city" (so it is always known) and RedX's area the "zone".
 *
 * Sandbox and live have their own IDs, so the copy and the map are for the current mode only: they
 * are cleared when the mode changes (`forget`), and staff get the places again.
 */
@Injectable()
export class CourierPlacesService {
    constructor(
        private connection: TransactionalConnection,
        private clients: CourierClients,
        private settings: CourierSettingsService,
    ) {}

    /**
     * Our district and thana as the courier's city and zone: a saved map first; else matched by name
     * and aliases from the copied location list (and saved as `auto`); else null (unmapped).
     */
    async place(ctx: RequestContext, courier: PlaceCourier, districtId: string, thanaId: string) {
        if (!districtId || !thanaId) return null;
        const maps = this.connection.getRepository(ctx, BdCourierLocationMap);
        const saved = await maps.findOne({ where: { courier, districtId, thanaId } });
        if (saved) return saved;
        const district = findDistrict(districtId);
        const thana = findThana(thanaId);
        if (!district || !thana) return null;
        const locations = this.connection.getRepository(ctx, BdCourierLocation);
        let cityId: number;
        if (courier === 'redx') {
            cityId = districtNumber(districtId);
        } else {
            const cities = await locations.find({ where: { courier, kind: 'city' } });
            const city = matchPlace(
                [district.en, ...district.aliases],
                cities.map(c => ({ id: c.externalId, name: c.name })),
            );
            if (!city) return null;
            cityId = city.id;
        }
        const zones = await locations.find({ where: { courier, kind: 'zone', parentId: cityId } });
        const zone = matchPlace(
            [thana.en, ...thana.aliases],
            zones.map(z => ({ id: z.externalId, name: z.name })),
        );
        if (!zone) return null;
        return maps.save(
            new BdCourierLocationMap({
                courier,
                districtId,
                thanaId,
                cityId,
                zoneId: zone.id,
                areaId: null,
                source: 'auto',
            }),
        );
    }

    /** The name of a copied place (RedX wants its area's name beside the ID). */
    async zoneName(ctx: RequestContext, courier: PlaceCourier, zoneId: number): Promise<string> {
        const zone = await this.connection
            .getRepository(ctx, BdCourierLocation)
            .findOne({ where: { courier, kind: 'zone', externalId: zoneId } });
        return zone?.name ?? '';
    }

    /** Fetches the courier's places (weekly, or "Get the areas now"). Returns how many of each. */
    async sync(ctx: RequestContext, courier: PlaceCourier): Promise<{ cities: number; zones: number }> {
        const handle = await this.clients.handle(ctx, courier, await this.settings.mode(ctx, courier));
        if (!handle) throw new CourierActionError('COURIER_OFF');
        const repository = this.connection.getRepository(ctx, BdCourierLocation);
        const keep = (kind: 'city' | 'zone', externalId: number, parentId: number | null, name: string) =>
            repository.upsert({ courier, kind, externalId, parentId, name: name.slice(0, 120) }, [
                'courier',
                'kind',
                'externalId',
            ]);
        let cities = 0;
        let zones = 0;
        if (courier === 'redx') {
            for (const district of getDistricts()) {
                // RedX may know the district by an older spelling (Chittagong, Comilla…).
                let areas: Awaited<ReturnType<typeof redxDriver.areas>> = [];
                for (const name of [district.en, ...district.aliases]) {
                    areas = await redxDriver.areas(handle.call, name);
                    if (areas.length) break;
                }
                if (!areas.length) continue;
                cities++;
                await keep('city', districtNumber(district.id), null, district.en);
                for (const area of areas) {
                    zones++;
                    await keep('zone', area.id, districtNumber(district.id), area.name);
                }
            }
            return { cities, zones };
        }
        for (const city of await pathaoDriver.cities(handle.call)) {
            cities++;
            await keep('city', city.id, null, city.name);
            for (const zone of await pathaoDriver.zones(handle.call, city.id)) {
                zones++;
                await keep('zone', zone.id, city.id, zone.name);
            }
        }
        return { cities, zones };
    }

    /**
     * The courier's mode changed (sandbox ↔ live): the copied places and every map (also staff's)
     * used the other mode's IDs, so they go. A booking already made keeps its own IDs.
     */
    async forget(ctx: RequestContext, courier: PlaceCourier) {
        const maps = await this.connection.getRepository(ctx, BdCourierLocationMap).delete({ courier });
        const places = await this.connection.getRepository(ctx, BdCourierLocation).delete({ courier });
        Logger.info(
            `${COURIER_NAMES[courier]} mode changed: cleared ${places.affected ?? 0} places and ${maps.affected ?? 0} address maps`,
            loggerCtx,
        );
    }

    list(ctx: RequestContext, courier: PlaceCourier, kind: 'city' | 'zone', parentId?: number | null) {
        return this.connection.getRepository(ctx, BdCourierLocation).find({
            where: { courier, kind, ...(parentId ? { parentId } : {}) },
            order: { name: 'ASC' },
        });
    }

    count(ctx: RequestContext, courier: PlaceCourier): Promise<number> {
        return this.connection
            .getRepository(ctx, BdCourierLocation)
            .count({ where: { courier, kind: 'city' } });
    }

    /**
     * Addresses a courier couldn't place: the latest failed booking of each order still waiting to
     * be booked, by courier, district and thana, with the orders that wait.
     */
    async unmapped(ctx: RequestContext) {
        const rows: Array<{
            orderId: number;
            courier: string;
            districtId: string | null;
            thanaId: string | null;
        }> = await this.connection.getRepository(ctx, BdCourierBooking).query(
            // Vendure keeps the shipping address as JSON text.
            `SELECT DISTINCT ON (b."orderId") b."orderId", b."courier",
                        o."shippingAddress"::jsonb -> 'customFields' ->> 'districtId' AS "districtId",
                        o."shippingAddress"::jsonb -> 'customFields' ->> 'thanaId' AS "thanaId"
                 FROM bd_courier_booking b
                 JOIN "order" o ON o.id = b."orderId"
                 WHERE b."errorCode" = 'UNMAPPED_ADDRESS'
                   AND o.state IN ('Confirmed', 'Packed')
                   AND NOT EXISTS (SELECT 1 FROM bd_courier_booking live WHERE live."activeKey" = b."orderId"::text)
                 ORDER BY b."orderId", b.id DESC`,
        );
        const groups = new Map<
            string,
            { courier: PlaceCourier; districtId: string; thanaId: string; orderIds: number[] }
        >();
        for (const row of rows) {
            if (!row.districtId || !row.thanaId) continue;
            const courier: PlaceCourier = row.courier === 'redx' ? 'redx' : 'pathao';
            const mapped = await this.connection
                .getRepository(ctx, BdCourierLocationMap)
                .count({ where: { courier, districtId: row.districtId, thanaId: row.thanaId } });
            if (mapped) continue;
            const key = `${courier}|${row.districtId}|${row.thanaId}`;
            const group = groups.get(key) ?? {
                courier,
                districtId: row.districtId,
                thanaId: row.thanaId,
                orderIds: [],
            };
            group.orderIds.push(row.orderId);
            groups.set(key, group);
        }
        return [...groups.values()];
    }

    async setMapping(
        ctx: RequestContext,
        input: {
            courier: PlaceCourier;
            districtId: string;
            thanaId: string;
            cityId: number;
            zoneId: number;
            areaId?: number | null;
        },
    ) {
        const { courier } = input;
        if (!findDistrict(input.districtId) || (!findThana(input.thanaId) && input.thanaId !== 'other')) {
            throw new CourierActionError('INVALID_INPUT');
        }
        const zone = await this.connection.getRepository(ctx, BdCourierLocation).findOne({
            where: { courier, kind: 'zone', externalId: input.zoneId, parentId: input.cityId },
        });
        if (!zone) throw new CourierActionError('INVALID_INPUT');
        const repository = this.connection.getRepository(ctx, BdCourierLocationMap);
        await repository.upsert(
            {
                courier,
                districtId: input.districtId,
                thanaId: input.thanaId,
                cityId: input.cityId,
                zoneId: input.zoneId,
                areaId: input.areaId ?? null,
                source: 'manual',
            },
            ['courier', 'districtId', 'thanaId'],
        );
        return repository.findOne({
            where: { courier, districtId: input.districtId, thanaId: input.thanaId },
        });
    }
}
