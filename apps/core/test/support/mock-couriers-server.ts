import { MockCouriers } from './mock-couriers';

/**
 * The mock couriers as a server of their own, to try the admin by hand (or run the browser tests)
 * without courier accounts: `npm run mock:couriers -w @ecommbd/core`, then start the core with
 * `COURIER_STEADFAST_BASE_URL=http://127.0.0.1:4195/steadfast`,
 * `COURIER_PATHAO_BASE_URL=http://127.0.0.1:4195/pathao` and
 * `COURIER_REDX_BASE_URL=http://127.0.0.1:4195/redx`, and save the mock's credentials in
 * Settings → Couriers (the constants in `mock-couriers.ts`; RedX's access token is `rx-token`).
 *
 * Every phone gets a made-up history from its last digit (10 parcels, that many delivered; a phone
 * ending in 0 has none), so the courier score card shows something for any order.
 */
const port = Number(process.env.MOCK_COURIERS_PORT ?? 4195);
const mock = new MockCouriers(port);
mock.autoHistory = true;
void mock.start().then(() => {
    console.log(`Mock couriers on ${mock.url} (/steadfast, /pathao, /redx)`);
});
