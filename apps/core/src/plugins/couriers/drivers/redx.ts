import {
    type CourierCall,
    type CourierDriver,
    CourierError,
    courierDate,
    failureOf,
    jsonOf,
    type ParcelInput,
    str,
    type WebhookReading,
} from './types';

/**
 * RedX's merchant API (openapi.redx.com.bd `v1.0.0-beta`, sandbox at sandbox.redx.com.bd): the
 * merchant's access token in an `API-ACCESS-TOKEN: Bearer …` header; areas (by district) to address
 * a parcel; create a parcel, which answers with a tracking ID; parcel info for its status; and a
 * parcel update that cancels it before pickup. Status updates also come by webhook when RedX has
 * set the merchant's URL up; polling is the main path.
 *
 * Built from RedX's public developer page and community clients, against our mock: the request
 * fields are documented; the answers' shapes (`tracking_id`, `parcel.status`, `areas[]`) and the
 * status words are assumed until checked with real credentials. Not available: finding a parcel by
 * our invoice (so no `findParcel`: after a booking with no clear answer, staff check RedX's panel).
 */

const headers = (call: CourierCall) => ({
    'content-type': 'application/json',
    accept: 'application/json',
    'api-access-token': `Bearer ${call.credentials.accessToken ?? ''}`,
});

const url = (call: CourierCall, path: string) => `${call.baseUrl.replace(/\/$/, '')}/${path}`;

/** RedX's error text: `message`, or the first of `validation_errors`. */
function messageOf(body: Record<string, unknown>): string {
    const errors = body.validation_errors;
    if (Array.isArray(errors) && errors.length) {
        const first = errors[0] as unknown;
        const text =
            first && typeof first === 'object'
                ? (str((first as Record<string, unknown>).message) ?? JSON.stringify(first).slice(0, 200))
                : str(first);
        if (text) return text;
    }
    return str(body.message) ?? 'no message';
}

export interface RedxArea {
    id: number;
    name: string;
}

export const redxDriver: CourierDriver & {
    /** RedX's delivery areas in a district, by the district's English name. */
    areas(call: CourierCall, districtName: string): Promise<RedxArea[]>;
} = {
    async testConnection(call) {
        try {
            const response = await call.http.request(url(call, 'pickup/stores'), {
                headers: headers(call),
                idempotent: true,
            });
            const body = jsonOf(response);
            return response.status === 200
                ? { ok: true }
                : { ok: false, message: `RedX refused the token (${messageOf(body)})` };
        } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : String(error) };
        }
    },

    async areas(call, districtName) {
        const response = await call.http.request(
            url(call, `areas?district_name=${encodeURIComponent(districtName)}`),
            { headers: headers(call), idempotent: true },
        );
        const body = jsonOf(response);
        if (response.status !== 200) {
            throw new CourierError(`RedX areas failed: ${messageOf(body)}`, body, failureOf(response.status));
        }
        const list = Array.isArray(body.areas) ? (body.areas as Array<Record<string, unknown>>) : [];
        return list
            .map(item => ({ id: Number(item.id), name: str(item.name) ?? '' }))
            .filter(area => Number.isInteger(area.id) && area.id > 0 && area.name);
    },

    async createParcel(call, parcel: ParcelInput) {
        const redx = parcel.redx;
        if (!redx) throw new CourierError('No RedX area', null, 'refused');
        const response = await call.http.request(url(call, 'parcel'), {
            method: 'POST',
            headers: headers(call),
            body: JSON.stringify({
                customer_name: parcel.recipientName.slice(0, 100),
                customer_phone: parcel.recipientPhone,
                delivery_area: redx.areaName,
                delivery_area_id: redx.areaId,
                customer_address: parcel.recipientAddress.slice(0, 250),
                merchant_invoice_id: parcel.invoice,
                cash_collection_amount: String(parcel.codAmount),
                // Grams.
                parcel_weight: Math.round(parcel.weightKg * 1000),
                instruction: parcel.note.slice(0, 250),
                value: redx.value,
                is_closed_box: false,
                ...(redx.pickupStoreId ? { pickup_store_id: Number(redx.pickupStoreId) } : {}),
            }),
        });
        const body = jsonOf(response);
        const id = str(body.tracking_id);
        if (!id) {
            // A 2xx without a tracking ID is unclear (unknown), like a 5xx.
            throw new CourierError(
                `RedX refused the parcel: ${messageOf(body)}`,
                body,
                failureOf(response.status),
            );
        }
        return {
            consignmentId: id,
            trackingCode: id,
            status: 'pickup-pending',
            deliveryFee: null,
            raw: body,
        };
    },

    async getStatus(call, parcel) {
        const response = await call.http.request(
            url(call, `parcel/info/${encodeURIComponent(parcel.consignmentId ?? '')}`),
            { headers: headers(call), idempotent: true },
        );
        const body = jsonOf(response);
        const info = body.parcel as Record<string, unknown> | undefined;
        const status = str(info?.status);
        if (!status) throw new CourierError(`RedX status failed: ${messageOf(body)}`, body);
        return { status, at: courierDate(info?.updated_at), raw: body };
    },

    async cancelParcel(call, consignmentId) {
        const response = await call.http.request(url(call, 'parcels'), {
            method: 'PATCH',
            headers: headers(call),
            body: JSON.stringify({
                entity_type: 'parcel-tracking-id',
                entity_id: consignmentId,
                update_details: {
                    property_name: 'status',
                    new_value: 'cancelled',
                    reason: 'Cancelled by the merchant',
                },
            }),
            // Cancelling twice is harmless.
            idempotent: true,
        });
        const body = jsonOf(response);
        if (response.status < 200 || response.status >= 300) {
            throw new CourierError(
                `RedX didn't cancel the parcel: ${messageOf(body)}`,
                body,
                failureOf(response.status),
            );
        }
    },

    readWebhook(body): WebhookReading {
        const input = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
        const consignmentId = str(input.tracking_number) ?? str(input.tracking_id);
        const status = str(input.status);
        if (!consignmentId || !status) return { kind: 'ignored', reason: 'no tracking_number or status' };
        return {
            kind: 'status',
            consignmentId,
            invoice: str(input.invoice_number),
            trackingCode: consignmentId,
            status,
            at: courierDate(input.timestamp),
            raw: input,
        };
    },
};
