import { randomBytes } from 'node:crypto';
import http from 'node:http';

/**
 * A stand-in for Steadfast, Pathao (phase 19) and RedX (phase 25) for end-to-end tests: their
 * documented endpoints and answers, with switches for refusals, an expired token, unclear answers to
 * a create call, and status changes. Pathao is under `/pathao`, Steadfast under `/steadfast`, RedX
 * under `/redx`.
 *
 * Each also answers a "customer history" lookup (the courier score card, phase 25) from `history`,
 * with `historyTrouble` for errors, timeouts and rate limits. Those lookups are not in the couriers'
 * public API pages: the paths and answers here are the assumptions the drivers are built on
 * (`drivers/fraud-check.ts`).
 *
 * To try the admin by hand without courier accounts: `npm run mock:couriers -w @ecommbd/core`
 * (see `mock-couriers-server.ts`).
 */

/**
 * How the next create calls go wrong: `drop` makes the parcel then drops the connection (like a
 * timeout after the courier acted), `error500` makes it then answers 500, `tooMany` answers 429
 * without making it.
 */
export type CreateTrouble = 'drop' | 'error500' | 'tooMany';

export const STEADFAST_CREDENTIALS = { apiKey: 'sf-key', secretKey: 'sf-secret' };
export const PATHAO_CREDENTIALS = {
    clientId: 'pc-id',
    clientSecret: 'pc-secret',
    username: 'merchant@example.com',
    password: 'pw',
};

export const REDX_CREDENTIALS = { accessToken: 'rx-token' };

/** RedX's areas by the district name it knows (the old spelling for Chattogram, on purpose). */
export const REDX_AREAS: Record<string, Array<{ id: number; name: string }>> = {
    Dhaka: [
        { id: 101, name: 'Mirpur' },
        { id: 102, name: 'Dhanmondi' },
        { id: 103, name: 'Gulshan' },
    ],
    Chittagong: [{ id: 201, name: 'Kotwali' }],
};

/** How a customer history lookup goes wrong. `timeout` answers after `slowMs`. */
export type HistoryTrouble = 'error' | 'timeout' | 'rateLimited';

export interface MockHistory {
    total: number;
    delivered: number;
    cancelled: number;
}

export interface MockParcel {
    courier: 'steadfast' | 'pathao' | 'redx';
    consignmentId: string;
    invoice: string;
    body: Record<string, unknown>;
    status: string;
}

export class MockCouriers {
    readonly parcels = new Map<string, MockParcel>();
    /** Phones (01…) the couriers refuse, like an invalid number. */
    readonly refusePhones = new Set<string>();
    /** The next Pathao calls answer 401 once (an expired token). */
    expirePathaoToken = false;
    tokensIssued = 0;
    /** Trouble for the next create calls, one per call, either courier. */
    readonly createTrouble: CreateTrouble[] = [];
    /** Create calls received (Steadfast and Pathao). */
    createCalls = 0;
    /** Steadfast's status_by_invoice answers 500 while set. */
    invoiceLookupDown = false;
    /** RedX refuses to cancel while set (like a parcel already picked up). */
    redxRefusesCancel = false;
    /** What the couriers know about a phone (`01…`). A phone not listed has no history (404). */
    readonly history = new Map<string, MockHistory>();
    /** Trouble for history lookups, by phone (`01…`). */
    readonly historyTrouble = new Map<string, HistoryTrouble>();
    /** History lookups received, by courier. */
    readonly historyCalls = { steadfast: 0, pathao: 0, redx: 0 };
    /** How long a `timeout` lookup takes to answer. */
    slowMs = 2500;
    /**
     * For trying the admin by hand: a phone not in `history` gets one made up from its last digit
     * (10 parcels, that many delivered; 0: no history), so every order shows something.
     */
    autoHistory = false;
    private server?: http.Server;
    private nextId = 1000;

    constructor(readonly port: number) {}

    get url() {
        return `http://127.0.0.1:${this.port}`;
    }

    start(): Promise<void> {
        this.server = http.createServer((req, res) => {
            let body = '';
            req.on('data', chunk => (body += chunk));
            req.on('end', () => this.handle(req, res, body));
        });
        // Rejects when the port is taken, so a caller can use a mock that is already running.
        return new Promise((resolve, reject) => {
            this.server!.once('error', reject);
            this.server!.listen(this.port, '127.0.0.1', () => resolve());
        });
    }

    stop(): Promise<void> {
        return new Promise(resolve => (this.server ? this.server.close(() => resolve()) : resolve()));
    }

    byInvoice(invoice: string): MockParcel | undefined {
        return [...this.parcels.values()].find(parcel => parcel.invoice === invoice);
    }

    /** Steadfast's parcel for an invoice (its status_by_invoice). */
    private steadfastByInvoice(invoice: string): MockParcel | undefined {
        return [...this.parcels.values()].find(p => p.courier === 'steadfast' && p.invoice === invoice);
    }

    private handle(req: http.IncomingMessage, res: http.ServerResponse, raw: string) {
        const json = (status: number, value: unknown) => {
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify(value));
        };
        /** Answers a create call that made `parcel`, unless trouble was asked for. */
        const created = (parcel: MockParcel | null, answer: () => void) => {
            const trouble = this.createTrouble.shift();
            if (trouble === 'tooMany') return json(429, { message: 'Too Many Attempts.' });
            if (parcel) this.parcels.set(`${parcel.courier}:${parcel.consignmentId}`, parcel);
            if (trouble === 'drop') return req.socket.destroy();
            if (trouble === 'error500') return json(500, { message: 'Server Error' });
            answer();
        };
        const url = new URL(req.url ?? '/', this.url);
        const input = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        /**
         * A customer history lookup for `phone` (`01…`): trouble first, then the history as `answer`
         * shapes it, or `notFound`.
         */
        const customerHistory = (
            courier: 'steadfast' | 'pathao' | 'redx',
            phone: string,
            answer: (history: MockHistory) => unknown,
            notFound: () => void,
        ) => {
            this.historyCalls[courier]++;
            const trouble = this.historyTrouble.get(phone);
            if (trouble === 'rateLimited') return json(429, { message: 'Too Many Attempts.' });
            if (trouble === 'error') return json(500, { message: 'Server Error' });
            const last = Number(phone.slice(-1));
            const history =
                this.history.get(phone) ??
                (this.autoHistory && last > 0
                    ? { total: 10, delivered: last, cancelled: 10 - last }
                    : undefined);
            const reply = () => (history ? json(200, answer(history)) : notFound());
            if (trouble === 'timeout') return void setTimeout(reply, this.slowMs).unref();
            reply();
        };

        if (url.pathname.startsWith('/steadfast/')) {
            if (
                req.headers['api-key'] !== STEADFAST_CREDENTIALS.apiKey ||
                req.headers['secret-key'] !== STEADFAST_CREDENTIALS.secretKey
            ) {
                return json(401, { status: 401, message: 'Unauthorized' });
            }
            const path = url.pathname.replace('/steadfast/', '');
            if (path === 'get_balance') return json(200, { status: 200, current_balance: 0 });
            const fraud = /^fraud_check\/(\d+)$/.exec(path);
            if (fraud) {
                return customerHistory(
                    'steadfast',
                    fraud[1]!,
                    history => ({
                        total_parcels: history.total,
                        total_delivered: history.delivered,
                        total_cancelled: history.cancelled,
                    }),
                    () => json(404, { status: 404, message: 'Not found' }),
                );
            }
            if (path === 'create_order') {
                this.createCalls++;
                if (this.refusePhones.has(String(input.recipient_phone))) {
                    return json(422, {
                        status: 400,
                        errors: { recipient_phone: ['The recipient phone is invalid.'] },
                    });
                }
                const id = String(this.nextId++);
                const parcel: MockParcel = {
                    courier: 'steadfast',
                    consignmentId: id,
                    invoice: String(input.invoice),
                    body: input,
                    status: 'in_review',
                };
                return created(parcel, () =>
                    json(200, {
                        status: 200,
                        message: 'Consignment has been created successfully.',
                        consignment: {
                            consignment_id: Number(id),
                            invoice: input.invoice,
                            tracking_code: `SF${id}`,
                            status: 'in_review',
                        },
                    }),
                );
            }
            const byInvoice = /^status_by_invoice\/(.+)$/.exec(path);
            if (byInvoice) {
                if (this.invoiceLookupDown) return json(500, { message: 'Server Error' });
                const parcel = this.steadfastByInvoice(decodeURIComponent(byInvoice[1]!));
                return parcel
                    ? json(200, { status: 200, delivery_status: parcel.status })
                    : json(404, { status: 404, message: 'Consignment not found' });
            }
            const match = /^status_by_cid\/(\w+)$/.exec(path);
            if (match) {
                const parcel = this.parcels.get(`steadfast:${match[1]}`);
                return parcel
                    ? json(200, { status: 200, delivery_status: parcel.status })
                    : json(404, { status: 404 });
            }
            return json(404, {});
        }

        if (url.pathname.startsWith('/pathao/aladdin/api/v1/')) {
            const path = url.pathname.replace('/pathao/aladdin/api/v1/', '');
            if (path === 'issue-token') {
                const ok =
                    input.client_id === PATHAO_CREDENTIALS.clientId &&
                    input.client_secret === PATHAO_CREDENTIALS.clientSecret &&
                    (input.grant_type === 'refresh_token' || input.password === PATHAO_CREDENTIALS.password);
                if (!ok) return json(401, { message: 'Invalid credentials' });
                this.tokensIssued++;
                return json(200, {
                    token_type: 'Bearer',
                    expires_in: 432000,
                    access_token: `pat-${randomBytes(4).toString('hex')}`,
                    refresh_token: 'refresh',
                });
            }
            if (!String(req.headers.authorization ?? '').startsWith('Bearer pat-'))
                return json(401, { message: 'Unauthenticated' });
            if (this.expirePathaoToken) {
                this.expirePathaoToken = false;
                return json(401, { message: 'Unauthenticated' });
            }
            if (path === 'user/success' && req.method === 'POST') {
                return customerHistory(
                    'pathao',
                    String(input.phone),
                    history => ({
                        code: 200,
                        data: {
                            customer: {
                                total_delivery: history.total,
                                successful_delivery: history.delivered,
                            },
                        },
                    }),
                    // Pathao answers a phone it doesn't know with zeros.
                    () =>
                        json(200, {
                            code: 200,
                            data: { customer: { total_delivery: 0, successful_delivery: 0 } },
                        }),
                );
            }
            if (path === 'countries/1/city-list') {
                return json(200, {
                    code: 200,
                    data: {
                        data: [
                            { city_id: 1, city_name: 'Dhaka' },
                            { city_id: 2, city_name: 'Chittagong' },
                        ],
                    },
                });
            }
            const zones = /^cities\/(\d+)\/zone-list$/.exec(path);
            if (zones) {
                const list =
                    zones[1] === '1'
                        ? [
                              { zone_id: 11, zone_name: 'Mirpur' },
                              { zone_id: 12, zone_name: 'Dhanmondi' },
                              { zone_id: 13, zone_name: 'Gulshan' },
                          ]
                        : [{ zone_id: 21, zone_name: 'Kotwali' }];
                return json(200, { code: 200, data: { data: list } });
            }
            if (path === 'stores')
                return json(200, {
                    code: 200,
                    data: { data: [{ store_id: 555, store_name: 'Main store' }] },
                });
            if (path === 'orders' && req.method === 'POST') {
                this.createCalls++;
                if (this.refusePhones.has(String(input.recipient_phone))) {
                    return json(422, {
                        code: 422,
                        message: 'Please fix the given errors',
                        errors: { recipient_phone: ['The recipient phone format is invalid.'] },
                    });
                }
                const id = `DL${this.nextId++}PATH`;
                const parcel: MockParcel = {
                    courier: 'pathao',
                    consignmentId: id,
                    invoice: String(input.merchant_order_id),
                    body: input,
                    status: 'Pending',
                };
                return created(parcel, () =>
                    json(200, {
                        code: 200,
                        message: 'Order Created Successfully',
                        data: {
                            consignment_id: id,
                            merchant_order_id: input.merchant_order_id,
                            order_status: 'Pending',
                            delivery_fee: 60,
                        },
                    }),
                );
            }
            const info = /^orders\/(\w+)\/info$/.exec(path);
            if (info) {
                const parcel = this.parcels.get(`pathao:${info[1]}`);
                return parcel
                    ? json(200, {
                          code: 200,
                          data: {
                              consignment_id: parcel.consignmentId,
                              order_status_slug: parcel.status,
                              updated_at: new Date().toISOString(),
                          },
                      })
                    : json(404, { code: 404 });
            }
            return json(404, {});
        }

        if (url.pathname.startsWith('/redx/')) {
            if (req.headers['api-access-token'] !== `Bearer ${REDX_CREDENTIALS.accessToken}`) {
                return json(401, { message: 'Unauthorized', status_code: 401 });
            }
            const path = url.pathname.replace('/redx/', '');
            if (path === 'pickup/stores') {
                return json(200, { pickup_stores: [{ id: 77, name: 'Main store', area_id: 101 }] });
            }
            if (path === 'areas') {
                return json(200, { areas: REDX_AREAS[url.searchParams.get('district_name') ?? ''] ?? [] });
            }
            if (path === 'customer-success-return-rate') {
                return customerHistory(
                    'redx',
                    // `8801…` → `01…`
                    String(url.searchParams.get('phoneNumber') ?? '').replace(/^88/, ''),
                    history => ({
                        data: { totalParcels: history.total, deliveredParcels: history.delivered },
                    }),
                    () => json(404, { message: 'Customer not found' }),
                );
            }
            if (path === 'parcel' && req.method === 'POST') {
                this.createCalls++;
                if (this.refusePhones.has(String(input.customer_phone))) {
                    return json(400, {
                        message: 'Validation failed',
                        validation_errors: [{ field: 'customer_phone', message: 'Invalid customer phone.' }],
                    });
                }
                const id = `RX${this.nextId++}BD`;
                const parcel: MockParcel = {
                    courier: 'redx',
                    consignmentId: id,
                    invoice: String(input.merchant_invoice_id),
                    body: input,
                    status: 'pickup-pending',
                };
                return created(parcel, () => json(201, { tracking_id: id }));
            }
            if (path === 'parcels' && req.method === 'PATCH') {
                const parcel = this.parcels.get(`redx:${String(input.entity_id)}`);
                if (!parcel) return json(404, { message: 'Parcel not found' });
                if (this.redxRefusesCancel || parcel.status !== 'pickup-pending') {
                    return json(400, { message: 'This parcel can no longer be cancelled.' });
                }
                parcel.status = 'cancelled';
                return json(200, { success: true, message: 'Parcel updated' });
            }
            const info = /^parcel\/info\/(\w+)$/.exec(path);
            if (info) {
                const parcel = this.parcels.get(`redx:${info[1]}`);
                return parcel
                    ? json(200, {
                          parcel: {
                              tracking_id: parcel.consignmentId,
                              merchant_invoice_id: parcel.invoice,
                              status: parcel.status,
                          },
                      })
                    : json(404, { message: 'Parcel not found' });
            }
            return json(404, {});
        }
        json(404, {});
    }
}
