/**
 * How often the address matcher (roadmap phase 28) is right, on a file of addresses with known
 * answers: one JSON object per line, `{ "text": "…", "districtId": "BD3026", "thanaId": "BD3026M26" }`.
 *
 *   npm run measure -w @ecommbd/bd-geo                      # the made-up sample next to this file
 *   npm run measure -w @ecommbd/bd-geo -- <file> --quiet    # another file, without listing the misses
 *
 * Prints the share with the district right, and with district and thana right, by confidence, and
 * (unless --quiet) each miss. Real addresses are personal data: keep such files out of the repo and
 * use --quiet when sharing the output.
 */
import fs from 'node:fs';
import path from 'node:path';
import { type AddressConfidence, findById, matchAddress } from '../src';

interface Row {
    text: string;
    districtId: string;
    thanaId: string;
}

const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
const file = args.find(arg => !arg.startsWith('--')) ?? path.join(__dirname, 'address-sample.jsonl');
const rows: Row[] = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(line => line.trim())
    .map(line => JSON.parse(line) as Row);

const name = (id: string | null | undefined) => (id ? (findById(id)?.en ?? id) : '—');
const percent = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : '—');

let districtRight = 0;
let bothRight = 0;
let none = 0;
const byConfidence: Record<AddressConfidence, { count: number; right: number }> = {
    high: { count: 0, right: 0 },
    medium: { count: 0, right: 0 },
    low: { count: 0, right: 0 },
};
const misses: string[] = [];
for (const row of rows) {
    const match = matchAddress(row.text);
    if (!match) {
        none += 1;
        misses.push(
            `  no suggestion  ${row.text}  (expected ${name(row.districtId)} / ${name(row.thanaId)})`,
        );
        continue;
    }
    const district = match.districtId === row.districtId;
    const both = district && match.thanaId === row.thanaId;
    if (district) districtRight += 1;
    if (both) bothRight += 1;
    byConfidence[match.confidence].count += 1;
    if (both) byConfidence[match.confidence].right += 1;
    if (!both) {
        misses.push(
            `  ${match.confidence.padEnd(6)}  ${row.text}  → ${name(match.districtId)} / ${name(match.thanaId)}` +
                `  (expected ${name(row.districtId)} / ${name(row.thanaId)})`,
        );
    }
}

console.log(`${rows.length} addresses from ${path.basename(file)}`);
console.log(`District right:          ${districtRight} (${percent(districtRight, rows.length)})`);
console.log(`District and thana right: ${bothRight} (${percent(bothRight, rows.length)})`);
console.log(`No suggestion:           ${none} (${percent(none, rows.length)})`);
for (const [confidence, { count, right }] of Object.entries(byConfidence)) {
    console.log(
        `  ${confidence.padEnd(6)} ${count} suggestions, ${right} fully right (${percent(right, count)})`,
    );
}
if (!quiet && misses.length) console.log(`\nMisses:\n${misses.join('\n')}`);
