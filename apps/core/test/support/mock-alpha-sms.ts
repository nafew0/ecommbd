import http from 'node:http';

/**
 * A stand-in for Alpha SMS (sms.net.bd, phase 23) for end-to-end tests: its documented endpoints
 * and answers (https://sms.bd/api), with switches for each kind of refusal, slow and broken
 * answers, sender IDs that aren't approved, and delivery statuses.
 */

export const ALPHA_KEY = 'alpha-test-key-7f3c9a';

/**
 * How the next send calls go wrong, one per call: `hang` never answers (a timeout), `error500`
 * answers HTTP 500, `html` answers a page that isn't JSON, a number answers that Alpha error code.
 */
export type SendTrouble = 'hang' | 'error500' | 'html' | number;

export interface MockAlphaRequest {
    id: number;
    to: string;
    msg: string;
    senderId: string | null;
    /** What the report API says: tests change it to Delivered, Not Delivered… */
    status: string;
}

export class MockAlphaSms {
    readonly requests: MockAlphaRequest[] = [];
    /** Sender IDs the account may use; any other gets 413. */
    readonly approvedSenders = new Set<string>();
    /** Numbers (8801…) Alpha refuses with 416. */
    readonly invalidNumbers = new Set<string>();
    readonly sendTrouble: SendTrouble[] = [];
    /** Send calls received, refused ones included. */
    sendCalls = 0;
    /** Taka, as Alpha's string. */
    balance = '250.5000';
    /** The balance and report endpoints answer 500 while set. */
    readsDown = false;
    /** The balance and report endpoints never answer while set (a timeout). */
    readsHang = false;
    private server?: http.Server;
    private nextId = 5000;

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
        return new Promise(resolve => this.server!.listen(this.port, '127.0.0.1', () => resolve()));
    }

    stop(): Promise<void> {
        this.server?.closeAllConnections();
        return new Promise(resolve => (this.server ? this.server.close(() => resolve()) : resolve()));
    }

    sentTo(e164: string): MockAlphaRequest[] {
        const digits = e164.replace(/^\+/, '');
        return this.requests.filter(request => request.to === digits);
    }

    byId(id: string | number): MockAlphaRequest | undefined {
        return this.requests.find(request => request.id === Number(id));
    }

    private handle(req: http.IncomingMessage, res: http.ServerResponse, raw: string) {
        const json = (value: unknown, status = 200) => {
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify(value));
        };
        const refuse = (code: number, msg: string) => json({ error: code, msg });
        const url = new URL(req.url ?? '/', this.url);

        if (url.pathname === '/sendsms' && req.method === 'POST') {
            this.sendCalls += 1;
            const trouble = this.sendTrouble.shift();
            if (trouble === 'hang') return;
            if (trouble === 'error500') return json({ message: 'Server Error' }, 500);
            if (trouble === 'html') {
                res.writeHead(502, { 'content-type': 'text/html' });
                return res.end('<html>Bad gateway</html>');
            }
            if (typeof trouble === 'number') return refuse(trouble, 'Refused');
            const input = JSON.parse(raw || '{}') as Record<string, string | undefined>;
            if (input.api_key !== ALPHA_KEY) return refuse(405, 'Authorization required');
            if (!input.msg) return refuse(414, 'Message is empty');
            if (!input.to || !/^8801[3-9]\d{8}$/.test(input.to) || this.invalidNumbers.has(input.to)) {
                return refuse(416, 'No valid number found');
            }
            if (input.sender_id && !this.approvedSenders.has(input.sender_id)) {
                return refuse(413, 'Invalid Sender ID');
            }
            if (Number(this.balance) < 0.4) return refuse(417, 'Insufficient balance');
            const request: MockAlphaRequest = {
                id: this.nextId++,
                to: input.to,
                msg: input.msg,
                senderId: input.sender_id ?? null,
                status: 'Sent',
            };
            this.requests.push(request);
            return json({
                error: 0,
                msg: 'Request successfully submitted',
                data: { request_id: request.id },
            });
        }

        if (
            req.method === 'GET' &&
            (url.pathname === '/user/balance/' || url.pathname.startsWith('/report/'))
        ) {
            if (this.readsHang) return;
            if (this.readsDown) return json({ message: 'Server Error' }, 500);
            if (url.searchParams.get('api_key') !== ALPHA_KEY) return refuse(405, 'Authorization required');
            if (url.pathname === '/user/balance/') {
                return json({ error: 0, msg: 'Success', data: { balance: this.balance } });
            }
            const match = /^\/report\/request\/(\d+)\/$/.exec(url.pathname);
            const request = match && this.byId(match[1]!);
            if (!request) return refuse(404, 'Not found');
            return json({
                error: 0,
                msg: 'Success',
                data: {
                    request_id: request.id,
                    request_status: 'Complete',
                    request_charge: '0.4000',
                    recipients: [{ number: request.to, charge: '0.4000', status: request.status }],
                },
            });
        }
        json({ error: 404, msg: 'Not found' }, 404);
    }
}
