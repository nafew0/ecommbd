import { findDistrict, findThana } from '@ecommbd/bd-geo';
import {
    ALL_COURIERS,
    COURIER_MODES,
    COURIERS,
    type CourierMode,
    courierTrackingUrl,
    isCourier,
    isManualCourier,
    isPlaceCourier,
    type PlaceCourier,
    PLACE_COURIERS,
} from '@ecommbd/shared';
import { Args, Mutation, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, ErrorResult, type ID, Permission, RequestContext, UserInputError } from '@vendure/core';
import { updateStoreSettingsPermission } from '../bd-core';
import { readRiskPermission } from '../fraud-guard';
import { bookCourierPermission } from './constants';
import { CourierPlacesService } from './courier-places.service';
import { CourierScoreService } from './courier-score.service';
import { CourierClients } from './courier-clients.service';
import { CourierService } from './courier.service';
import { CourierSettingsService } from './courier-settings.service';
import { pathaoDriver } from './drivers/pathao';
import type { BdCourierBooking } from './entities';
import { CourierActionError, type CourierErrorCode } from './errors';

export class BdCourierError extends ErrorResult {
    readonly __typename = 'BdCourierError';
    readonly errorCode = 'BD_COURIER_ERROR' as never;
    readonly message: string;
    constructor(
        readonly reason: CourierErrorCode,
        readonly detail?: string,
    ) {
        super();
        this.message = `BD_COURIER.${reason}`;
    }
}

/** A booking as the Admin API shows it: the courier's tracking page, and whether it waits for the courier. */
const view = (booking: BdCourierBooking, couriers: CourierService) => ({
    ...booking,
    trackingUrl:
        booking.consignmentId && isCourier(booking.courier) && booking.status === 'booked'
            ? courierTrackingUrl(booking.courier, {
                  consignmentId: booking.consignmentId,
                  trackingCode: booking.trackingCode,
              })
            : null,
    waitingForCourier: couriers.waiting(booking),
    events: booking.events ?? [],
});

function courierAndMode(courier: string, mode: string) {
    if (!isCourier(courier) || !(COURIER_MODES as readonly string[]).includes(mode)) {
        throw new UserInputError('Unknown courier or mode');
    }
    return { courier, mode: mode as CourierMode };
}

function placeCourier(courier: string): PlaceCourier {
    if (!isPlaceCourier(courier)) throw new UserInputError('This courier has no places to map');
    return courier;
}

/** A refusal as a GraphQL error, in the request's language. */
function userError(error: unknown): never {
    if (error instanceof CourierActionError) throw new UserInputError(`errorResult.BD_COURIER.${error.code}`);
    throw error;
}

@Resolver()
export class CourierAdminResolver {
    constructor(
        private couriers: CourierService,
        private clients: CourierClients,
        private places: CourierPlacesService,
        private settings: CourierSettingsService,
        private score: CourierScoreService,
    ) {}

    private result(value: BdCourierBooking | CourierActionError) {
        return value instanceof CourierActionError
            ? new BdCourierError(value.code, value.detail)
            : view(value, this.couriers);
    }

    @Query()
    @Allow(Permission.ReadSettings)
    async bdCourierSetup(@Ctx() ctx: RequestContext) {
        // Webhook secrets are for staff who set couriers up; only they make one (on first look).
        const canSee = ctx.userHasPermissions([updateStoreSettingsPermission.Permission]);
        const webhooks = [];
        for (const courier of COURIERS) {
            const secret = canSee ? await this.settings.ensureWebhookSecret(ctx, courier) : null;
            webhooks.push({ courier, secret, url: this.couriers.webhookUrl(courier, secret) });
        }
        return {
            settings: await this.settings.get(ctx),
            credentials: await this.settings.credentialViews(ctx),
            webhooks,
            keyringConfigured: this.settings.keyringConfigured,
            pathaoCities: await this.places.count(ctx, 'pathao'),
            redxDistricts: await this.places.count(ctx, 'redx'),
        };
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission)
    async updateBdCourierSettings(@Ctx() ctx: RequestContext, @Args() args: { input: unknown }) {
        const before = await this.settings.get(ctx);
        const saved = await this.settings.update(ctx, args.input);
        // Sandbox and live have their own place IDs: the old mode's copy and maps go.
        for (const courier of PLACE_COURIERS) {
            if (saved.value && saved.value[courier].mode !== before[courier].mode) {
                await this.places.forget(ctx, courier);
            }
        }
        return { settings: saved.value, errors: saved.errors };
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission)
    async saveBdCourierCredentials(
        @Ctx() ctx: RequestContext,
        @Args() args: { courier: string; mode: string; input: unknown },
    ) {
        const { courier, mode } = courierAndMode(args.courier, args.mode);
        const saved = await this.settings.saveCredentials(ctx, courier, mode, args.input);
        return { credentials: saved.value, errors: saved.errors };
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission)
    async testBdCourierConnection(
        @Ctx() ctx: RequestContext,
        @Args() args: { courier: string; mode: string },
    ) {
        const { courier, mode } = courierAndMode(args.courier, args.mode);
        const tested = await this.clients.testConnection(ctx, courier, mode);
        return { ok: tested.ok, message: 'message' in tested ? tested.message : null };
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission)
    async syncBdPathaoLocations(@Ctx() ctx: RequestContext) {
        return this.places.sync(ctx, 'pathao').catch(userError);
    }

    @Mutation()
    @Allow(updateStoreSettingsPermission.Permission)
    async syncBdCourierLocations(@Ctx() ctx: RequestContext, @Args() args: { courier: string }) {
        return this.places.sync(ctx, placeCourier(args.courier)).catch(userError);
    }

    @Query()
    @Allow(Permission.ReadSettings)
    async bdPathaoStores(@Ctx() ctx: RequestContext) {
        const handle = await this.clients.handle(ctx, 'pathao', await this.settings.mode(ctx, 'pathao'));
        return handle ? pathaoDriver.stores(handle.call) : [];
    }

    @Query()
    @Allow(Permission.ReadOrder)
    async bdCourierBooking(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        const booking = await this.couriers.bookingFor(ctx, args.orderId);
        return booking ? view(booking, this.couriers) : null;
    }

    @Query()
    @Allow(Permission.ReadOrder)
    async bdCourierBookings(@Ctx() ctx: RequestContext, @Args() args: { orderIds: ID[] }) {
        if (args.orderIds.length > 100) throw new UserInputError('At most 100 orders at once');
        return (await this.couriers.bookingsFor(ctx, args.orderIds)).map(booking =>
            view(booking, this.couriers),
        );
    }

    @Query()
    @Allow(Permission.ReadOrder)
    async bdPathaoCities(@Ctx() ctx: RequestContext) {
        return this.bdCourierCities(ctx, { courier: 'pathao' });
    }

    @Query()
    @Allow(Permission.ReadOrder)
    async bdCourierCities(@Ctx() ctx: RequestContext, @Args() args: { courier: string }) {
        return (await this.places.list(ctx, placeCourier(args.courier), 'city')).map(place => ({
            id: place.externalId,
            name: place.name,
        }));
    }

    @Query()
    @Allow(Permission.ReadOrder)
    async bdCourierZones(@Ctx() ctx: RequestContext, @Args() args: { courier: string; cityId: number }) {
        return (await this.places.list(ctx, placeCourier(args.courier), 'zone', args.cityId)).map(place => ({
            id: place.externalId,
            name: place.name,
        }));
    }

    @Query()
    @Allow(Permission.ReadOrder)
    bdDefaultCourier(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        return this.couriers.defaultCourierFor(ctx, args.orderId);
    }

    @Query()
    @Allow(Permission.ReadOrder)
    async bdCourierOptions(@Ctx() ctx: RequestContext, @Args() args: { orderId?: ID | null }) {
        const settings = await this.settings.get(ctx);
        return {
            couriers: ALL_COURIERS.filter(courier => settings[courier].enabled).map(courier => ({
                code: courier,
                name: courier === 'own' ? settings.own.name || null : null,
                manual: isManualCourier(courier),
            })),
            defaultCourier: args.orderId ? await this.couriers.defaultCourierFor(ctx, args.orderId) : null,
        };
    }

    /**
     * The courier score card. Staff with ReadRisk only (what couriers know about a customer), and
     * only in the Admin API: the Shop API has no such query.
     */
    @Query()
    @Allow(readRiskPermission.Permission)
    bdCourierScore(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        return this.score.forOrder(ctx, args.orderId);
    }

    @Query()
    @Allow(Permission.ReadOrder)
    async bdPathaoZones(@Ctx() ctx: RequestContext, @Args() args: { cityId: number }) {
        return this.bdCourierZones(ctx, { courier: 'pathao', cityId: args.cityId });
    }

    @Query()
    @Allow(Permission.ReadOrder)
    async bdUnmappedAddresses(@Ctx() ctx: RequestContext) {
        const language = ctx.languageCode === 'en' ? 'en' : 'bn';
        return (await this.places.unmapped(ctx)).map(group => ({
            ...group,
            districtName: findDistrict(group.districtId)?.[language] ?? group.districtId,
            thanaName: findThana(group.thanaId)?.[language] ?? group.thanaId,
        }));
    }

    @Query()
    @Allow(Permission.ReadOrder)
    bdCourierCounts(@Ctx() ctx: RequestContext) {
        return this.couriers.counts(ctx);
    }

    @Mutation()
    @Allow(bookCourierPermission.Permission)
    async bookBdCourier(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID; courier?: string | null }) {
        return this.result(await this.couriers.book(ctx, args.orderId, args.courier));
    }

    @Mutation()
    @Allow(bookCourierPermission.Permission)
    async bookBdCouriers(
        @Ctx() ctx: RequestContext,
        @Args() args: { orderIds: ID[]; courier?: string | null },
    ) {
        if (args.orderIds.length > 100) throw new UserInputError('At most 100 orders at once');
        return this.couriers.bookMany(ctx, args.orderIds, args.courier).catch(userError);
    }

    @Mutation()
    @Allow(bookCourierPermission.Permission)
    async markBdCourierBooked(
        @Ctx() ctx: RequestContext,
        @Args()
        args: {
            orderId: ID;
            courierName?: string | null;
            trackingCode: string;
            courier?: string | null;
            service?: string | null;
        },
    ) {
        return this.result(await this.couriers.markBookedManually(ctx, args));
    }

    /** The same permission as marking an order shipped, delivered or returned. */
    @Mutation()
    @Allow(Permission.UpdateOrder)
    async setBdCourierManualStatus(
        @Ctx() ctx: RequestContext,
        @Args() args: { orderId: ID; outcome: string },
    ) {
        return this.result(await this.couriers.setManualStatus(ctx, args));
    }

    @Mutation()
    @Allow(bookCourierPermission.Permission)
    async cancelBdCourierBooking(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        return this.result(await this.couriers.cancelBooking(ctx, args.orderId));
    }

    @Mutation()
    @Allow(bookCourierPermission.Permission)
    async resolveBdCourierBooking(
        @Ctx() ctx: RequestContext,
        @Args() args: { orderId: ID; consignmentId?: string | null },
    ) {
        return this.result(await this.couriers.resolveUnconfirmed(ctx, args));
    }

    @Mutation()
    @Allow(bookCourierPermission.Permission)
    async confirmBdCourierCodUpdated(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        return this.result(await this.couriers.confirmCodUpdated(ctx, args.orderId));
    }

    @Mutation()
    @Allow(Permission.UpdateOrder)
    async checkBdCourierStatus(@Ctx() ctx: RequestContext, @Args() args: { orderId: ID }) {
        const booking = await this.couriers.bookingFor(ctx, args.orderId);
        if (!booking) return null;
        const checked = await this.couriers.check(ctx, booking.id);
        return checked ? view(checked, this.couriers) : null;
    }

    @Mutation()
    @Allow(bookCourierPermission.Permission)
    async setBdPathaoMapping(
        @Ctx() ctx: RequestContext,
        @Args() args: { districtId: string; thanaId: string; cityId: number; zoneId: number },
    ) {
        return this.setBdCourierMapping(ctx, { ...args, courier: 'pathao' });
    }

    @Mutation()
    @Allow(bookCourierPermission.Permission)
    async setBdCourierMapping(
        @Ctx() ctx: RequestContext,
        @Args()
        args: { courier: string; districtId: string; thanaId: string; cityId: number; zoneId: number },
    ) {
        await this.places.setMapping(ctx, { ...args, courier: placeCourier(args.courier) }).catch(userError);
        return true;
    }
}

@Resolver('BdCourierBookingResult')
export class BdCourierBookingResultResolver {
    @ResolveField()
    __resolveType(value: unknown): string {
        return value instanceof ErrorResult ? 'BdCourierError' : 'BdCourierBooking';
    }
}
