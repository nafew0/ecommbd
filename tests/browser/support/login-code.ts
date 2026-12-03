import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

/**
 * The sign-in code last sent to a phone (phase 32), as only a test can know it: the store keeps
 * an HMAC keyed from COOKIE_SECRET, so the test reads the hash from the database and tries all 10⁶
 * codes. COOKIE_SECRET comes from the environment, or from apps/core/.env (never printed).
 */
function cookieSecret(): string {
    if (process.env.COOKIE_SECRET) return process.env.COOKIE_SECRET;
    const file = readFileSync(path.join(__dirname, '../../../apps/core/.env'), 'utf8');
    const line = file.split('\n').find(row => row.startsWith('COOKIE_SECRET='));
    return (line ?? '')
        .slice('COOKIE_SECRET='.length)
        .trim()
        .replace(/^['"]|['"]$/g, '');
}

export async function latestLoginCode(
    phoneE164: string,
    purpose = 'login',
    timeoutMs = 10_000,
): Promise<string> {
    const key = createHmac('sha256', cookieSecret()).update('bd-login-code').digest();
    const client = new pg.Client({
        host: process.env.DB_HOST ?? '127.0.0.1',
        port: Number(process.env.DB_PORT ?? 54320),
        database: process.env.DB_NAME ?? 'ecommbd',
        user: process.env.DB_USERNAME ?? 'ecommbd',
        password: process.env.DB_PASSWORD ?? 'ecommbd',
    });
    await client.connect();
    try {
        const started = Date.now();
        for (;;) {
            const { rows } = await client.query<{ codeHash: string }>(
                'SELECT "codeHash" FROM bd_login_code WHERE phone = $1 AND purpose = $2 AND "usedAt" IS NULL ORDER BY id DESC LIMIT 1',
                [phoneE164, purpose],
            );
            const row = rows[0];
            if (row) {
                for (let n = 0; n < 1_000_000; n++) {
                    const code = String(n).padStart(6, '0');
                    if (
                        createHmac('sha256', key).update(`${phoneE164}:${purpose}:${code}`).digest('hex') ===
                        row.codeHash
                    )
                        return code;
                }
                throw new Error('No 6-digit code matches the stored hash');
            }
            if (Date.now() - started > timeoutMs)
                throw new Error(`No code was sent to …${phoneE164.slice(-3)}`);
            await new Promise(resolve => setTimeout(resolve, 200));
        }
    } finally {
        await client.end();
    }
}
