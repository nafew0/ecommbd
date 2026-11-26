import { allUnits, type District, findDistrict, getThanas, type Thana } from './geo';
import { editDistance, normalizeForSearch, phoneticKey } from './search';

/**
 * Address clean-up (roadmap phase 28): reads a free-text Bangladeshi address ("House 12, Road 5,
 * Mirpur-10, Dhaka", "মোহাম্মদপুর", "kushtia sadar") and suggests the district, the thana and a
 * tidy street line. Rules only, on bd-geo's names and spellings; nothing is ever saved from here:
 * staff confirm a suggestion first. Many names repeat across districts ("Mirpur", "Kotwali"), so a
 * thana without its district is only a guess.
 */

export type AddressConfidence = 'high' | 'medium' | 'low';

export const ADDRESS_MATCH_REASONS = [
    /** The district came with the address (the order's own district, an import's state). */
    'districtGiven',
    /** The district is written in the address. */
    'districtNamed',
    /** The district is written with a spelling mistake. */
    'districtSpelling',
    /** No district written: it is the only one with this thana. */
    'districtFromThana',
    'thanaNamed',
    'thanaSpelling',
    /** No district written, and this thana's name is used in more than one district. */
    'thanaInSeveralDistricts',
    /** More than one thana of the district is written. */
    'severalThanas',
    /** The district is clear but no thana is. */
    'noThana',
    /** The thana written belongs to another district than the one written or given. */
    'districtConflict',
] as const;

export type AddressMatchReason = (typeof ADDRESS_MATCH_REASONS)[number];

export interface AddressMatch {
    districtId: string;
    /** Null when the district is clear but the thana isn't. */
    thanaId: string | null;
    /** The address line without the district and thana words at its end (house and road kept). */
    street: string;
    confidence: AddressConfidence;
    reasons: AddressMatchReason[];
}

export interface AddressHints {
    /** A district the address already has: a bd-geo ID or a name (an import's "state"). */
    district?: string | null;
    /** A place typed in its own box: an import's "city", an order's "area". */
    city?: string | null;
}

interface Token {
    key: string;
    start: number;
    end: number;
    /** Index in the token list; hint tokens come after the address's own. */
    index: number;
    digits: boolean;
    fromHint: boolean;
}

interface Match {
    first: number;
    last: number;
    /** The words as one search key ("kushtiasadar"). */
    key: string;
    units: Array<District | Thana>;
    fuzzy: boolean;
    /** Followed by "Road" without a number: a road named after the place ("Mirpur Road" is in Dhanmondi). */
    road: boolean;
}

interface Entry {
    key: string;
    phonetic: string;
    unit: District | Thana;
}

const words = (list: string) => new Set(list.split(' ').map(normalizeForSearch));

/** Words at the end of an address that say what kind of place came before them. */
const PLACE_WORDS = words(
    'thana ps upazila upazilla upozila zila zilla jela jila district dist division city sadar ' +
        'bangladesh bd থানা উপজেলা জেলা সদর বিভাগ বাংলাদেশ সিটি',
);

/** Words that are never a place on their own: they describe a house, a road or a landmark. */
const FILLER = new Set([
    ...PLACE_WORDS,
    ...words(
        'house holding home basa bari road rd lane street st block sector section avenue ave flat ' +
            'floor level apartment apt building tower plaza mansion villa para mohalla village vill ' +
            'gram post po office union ward near beside opposite opp behind front of the and to at in ' +
            'by east west north south middle new old bazar bazaar market mor more moor mosque masjid ' +
            'mandir school college madrasa madrasha hospital clinic bank parishad no number port ' +
            'বাসা বাড়ি বাড়ী রোড সড়ক লেন ব্লক সেক্টর ফ্ল্যাট তলা গ্রাম পোস্ট পোঃ ডাকঘর ইউনিয়ন ওয়ার্ড ' +
            'মসজিদ স্কুল কলেজ মাদ্রাসা বাজার মোড় পাশে সামনে কাছে পিছনে নং নম্বর হোল্ডিং এলাকা পাড়া মহল্লা',
    ),
]);

const SADAR = words('sadar shadar সদর');

const ROAD_WORDS = words('road rd avenue ave street lane highway রোড সড়ক');

/** Bangla case endings: "ঢাকার" (Dhaka's), "মিরপুরে" (in Mirpur), "ঢাকাতে". */
const BANGLA_ENDINGS = ['এর', 'ের', 'তে', 'র', 'ে'];

let entries: Entry[] | undefined;
let exact: Map<string, Array<District | Thana>> | undefined;

function index() {
    if (!entries || !exact) {
        entries = [];
        exact = new Map();
        for (const unit of allUnits()) {
            if (unit.kind === 'division') continue;
            for (const key of new Set([unit.en, unit.bn, ...unit.aliases].map(normalizeForSearch))) {
                entries.push({ key, phonetic: phoneticKey(key), unit });
                exact.set(key, [...(exact.get(key) ?? []), unit]);
            }
        }
    }
    return { entries, exact };
}

function tokenize(text: string, offset: number, fromHint: boolean): Token[] {
    const tokens: Token[] = [];
    for (const found of text.matchAll(/\p{N}+|[\p{L}\p{M}\u200C\u200D]+/gu)) {
        const key = normalizeForSearch(found[0]);
        if (!key) continue;
        tokens.push({
            key,
            start: found.index,
            end: found.index + found[0].length,
            index: offset + tokens.length,
            digits: /^\d+$/.test(key),
            fromHint,
        });
    }
    return tokens;
}

function isBangla(key: string) {
    return /[ঀ-৿]/.test(key);
}

/** Units with exactly this name, trying Bangla case endings too. */
function exactUnits(key: string): Array<District | Thana> {
    const { exact: map } = index();
    const found = map.get(key);
    if (found) return found;
    if (!isBangla(key)) return [];
    for (const ending of BANGLA_ENDINGS) {
        const stem = key.endsWith(ending) ? key.slice(0, -ending.length) : '';
        const units = stem.length >= 2 ? map.get(stem) : undefined;
        if (units) return units;
    }
    return [];
}

/** Units whose name sounds the same (romanized) or is one or two letters off. */
function fuzzyUnits(key: string): Array<District | Thana> {
    const length = [...key].length;
    const phonetic = phoneticKey(key);
    const { entries: all } = index();
    if (!isBangla(key) && length >= 4) {
        const alike = all.filter(entry => entry.phonetic === phonetic);
        if (alike.length) return unique(alike.map(entry => entry.unit));
    }
    const allowed = length >= 8 ? 2 : length >= 5 ? 1 : 0;
    if (!allowed) return [];
    const near = all
        .map(entry => ({ unit: entry.unit, distance: editDistance(key, entry.key, allowed) }))
        .filter(candidate => candidate.distance <= allowed);
    const best = Math.min(...near.map(candidate => candidate.distance));
    return unique(near.filter(candidate => candidate.distance === best).map(candidate => candidate.unit));
}

function unique<T>(items: T[]): T[] {
    return [...new Set(items)];
}

/**
 * Place names in the tokens, left to right, longest first: "Sher-e-Bangla Nagar" is one name, not
 * four words. Exact names first, everywhere; then sound-alike and misspelt names, only in the words
 * no exact name took ("Block C, Dhaka" must not read "C Dhaka" as a misspelt "Dhaka").
 */
function findPlaces(tokens: Token[]): Match[] {
    const matches: Match[] = [];
    const taken = new Set<number>();
    for (const fuzzy of [false, true]) {
        let i = 0;
        while (i < tokens.length) {
            const found = taken.has(i) ? null : placeAt(tokens, i, fuzzy, taken);
            if (found) {
                matches.push(found);
                for (let j = found.first; j <= found.last; j++) taken.add(j);
            }
            i = found ? found.last + 1 : i + 1;
        }
    }
    return matches.sort((a, b) => a.first - b.first);
}

function placeAt(tokens: Token[], i: number, fuzzy: boolean, taken: Set<number>): Match | null {
    for (let length = fuzzy ? 3 : 4; length >= 1; length--) {
        const span = tokens.slice(i, i + length);
        // A span can't cross from the address into the hint, hold a number or a word another name
        // took, or be one filler word.
        if (span.length !== length || span.some(token => token.digits || taken.has(token.index))) continue;
        if (span.some(token => token.fromHint !== span[0]!.fromHint)) continue;
        if (length === 1 && FILLER.has(span[0]!.key)) continue;
        const key = span.map(token => token.key).join('');
        const units = fuzzy ? fuzzyUnits(key) : exactUnits(key);
        if (units.length) return toMatch(tokens, span, key, units, fuzzy);
    }
    return null;
}

function toMatch(
    tokens: Token[],
    span: Token[],
    key: string,
    units: Array<District | Thana>,
    fuzzy: boolean,
): Match {
    const last = span[span.length - 1]!.index;
    const next = tokens[last + 1];
    const road = !!next && ROAD_WORDS.has(next.key) && !tokens[last + 2]?.digits;
    return { first: span[0]!.index, last, key, units, fuzzy, road };
}

/** Exact names first, then road names, then misspellings. */
function weight(match: Match): number {
    return match.fuzzy ? 2 : match.road ? 1 : 0;
}

interface DistrictChoice {
    district: District;
    match: Match | null;
    source: 'given' | 'named' | 'spelling' | 'fromThana' | 'fromThanaShared';
}

interface ThanaCandidate {
    thana: Thana;
    match: Match;
}

const TYPE_ORDER: Record<Thana['type'], number> = { metro_thana: 0, city_corporation: 1, upazila: 2 };

/** A district by its bd-geo ID or its name (exact or sound-alike), or undefined. */
export function findDistrictByName(value: string): District | undefined {
    const byId = findDistrict(value.trim());
    if (byId) return byId;
    const key = normalizeForSearch(value);
    if (!key) return undefined;
    const exactDistricts = exactUnits(key).filter(isDistrict);
    const districts = exactDistricts.length ? exactDistricts : fuzzyUnits(key).filter(isDistrict);
    return districts.length === 1 ? districts[0] : undefined;
}

/** A thana of this district by its name (exact or sound-alike), or undefined. */
export function findThanaByName(districtId: string, value: string): Thana | undefined {
    const key = normalizeForSearch(value);
    if (!key) return undefined;
    const inDistrict = (units: Array<District | Thana>) =>
        units.filter((unit): unit is Thana => unit.kind === 'thana' && unit.districtId === districtId);
    const exactThanas = inDistrict(exactUnits(key));
    const thanas = exactThanas.length ? exactThanas : inDistrict(fuzzyUnits(key));
    return thanas.length === 1 ? thanas[0] : undefined;
}

function isDistrict(unit: District | Thana): unit is District {
    return unit.kind === 'district';
}

function chooseDistrict(
    given: District | undefined,
    districts: Array<{ district: District; match: Match }>,
    thanas: ThanaCandidate[],
): DistrictChoice | null {
    if (given) return { district: given, match: null, source: 'given' };
    if (districts.length) {
        const hasThana = (choice: { district: District; match: Match }) =>
            thanas.some(
                candidate =>
                    candidate.thana.districtId === choice.district.id && candidate.match !== choice.match,
            );
        const best = [...districts].sort(
            (a, b) =>
                Number(hasThana(b)) - Number(hasThana(a)) ||
                Number(a.match.fuzzy) - Number(b.match.fuzzy) ||
                b.match.last - a.match.last,
        )[0]!;
        return { ...best, source: best.match.fuzzy ? 'spelling' : 'named' };
    }
    const exactThanas = thanas.filter(candidate => !candidate.match.fuzzy);
    const pool = exactThanas.length ? exactThanas : thanas;
    if (!pool.length) return null;
    const districtIds = unique(pool.map(candidate => candidate.thana.districtId));
    // A name used in several districts: prefer a city area (most online orders come from cities).
    const best = [...pool].sort(
        (a, b) =>
            TYPE_ORDER[a.thana.type] - TYPE_ORDER[b.thana.type] ||
            b.match.last - a.match.last ||
            a.thana.id.localeCompare(b.thana.id),
    )[0]!;
    return {
        district: findDistrict(best.thana.districtId)!,
        match: null,
        source: districtIds.length === 1 ? 'fromThana' : 'fromThanaShared',
    };
}

/** "<District> Sadar" written as "Sadar" next to the district's name. */
function sadarOf(district: District): Thana | undefined {
    return getThanas(district.id).find(thana => /\bSadar$/.test(thana.en));
}

/**
 * Suggests the district, thana and a tidy street line for a free-text address, or null when no
 * place in it is recognized. See ADDRESS_MATCH_REASONS for what the reasons mean.
 */
export function matchAddress(text: string, hints: AddressHints = {}): AddressMatch | null {
    const own = tokenize(text, 0, false);
    const tokens = [...own, ...tokenize(hints.city ?? '', own.length, true)];
    const matches = findPlaces(tokens);
    const given = hints.district ? findDistrictByName(hints.district) : undefined;
    const districts = matches.flatMap(match =>
        match.units.filter(isDistrict).map(district => ({ district, match })),
    );
    const thanas = matches.flatMap(match =>
        match.units.filter((unit): unit is Thana => unit.kind === 'thana').map(thana => ({ thana, match })),
    );
    let choice = chooseDistrict(given, districts, thanas);
    if (!choice) return null;
    const reasons: AddressMatchReason[] = [];
    let inDistrict = thanasIn(choice, thanas);
    if (!inDistrict.length && (choice.source === 'given' || choice.source === 'named')) {
        // "Tongi, Dhaka": the thana written is another district's (Gazipur's) and nowhere else.
        const elsewhere = unique(
            thanas
                .filter(candidate => !candidate.match.fuzzy && candidate.match !== choice!.match)
                .map(candidate => candidate.thana.districtId),
        );
        if (elsewhere.length === 1) {
            choice = { district: findDistrict(elsewhere[0]!)!, match: null, source: 'fromThana' };
            inDistrict = thanasIn(choice, thanas);
            reasons.push('districtConflict');
        }
    }
    const best = [...inDistrict].sort(
        (a, b) => weight(a.match) - weight(b.match) || b.match.last - a.match.last,
    )[0];
    let thana = best?.thana;
    const thanaFuzzy = best?.match.fuzzy ?? false;
    if (!thana && tokens.some(token => SADAR.has(token.key))) {
        thana = sadarOf(choice.district);
    }
    const several =
        !!best &&
        unique(
            inDistrict
                .filter(candidate => weight(candidate.match) === weight(best.match))
                .map(candidate => candidate.thana.id),
        ).length > 1;
    // "Kushtia Sadar" (or its old name "Comilla Sadar") names its district too; "Tongi" doesn't.
    const thanaNamesDistrict =
        !!best && !thanaFuzzy && namesOf(choice.district).some(name => best.match.key.startsWith(name));
    const source = choice.source === 'fromThana' && thanaNamesDistrict ? 'named' : choice.source;

    reasons.unshift(DISTRICT_REASON[source]);
    if (choice.source === 'fromThanaShared') reasons.push('thanaInSeveralDistricts');
    if (thana) reasons.push(thanaFuzzy ? 'thanaSpelling' : 'thanaNamed');
    else reasons.push('noThana');
    if (several) reasons.push('severalThanas');

    const dropped = new Set<number>();
    for (const match of matches) {
        const named = match.units.some(
            unit => unit === choice!.district || (thana !== undefined && unit === thana),
        );
        for (let i = match.first; i <= match.last && named; i++) dropped.add(i);
    }
    return {
        districtId: choice.district.id,
        thanaId: thana?.id ?? null,
        street: tidy(text, own, dropped),
        confidence: confidenceOf(source, thana, thanaFuzzy, several || !!best?.match.road, reasons),
        reasons: unique(reasons),
    };
}

const DISTRICT_REASON: Record<DistrictChoice['source'], AddressMatchReason> = {
    given: 'districtGiven',
    named: 'districtNamed',
    spelling: 'districtSpelling',
    fromThana: 'districtFromThana',
    fromThanaShared: 'districtFromThana',
};

function namesOf(unit: District | Thana): string[] {
    return [unit.en, unit.bn, ...unit.aliases].map(normalizeForSearch);
}

function thanasIn(choice: DistrictChoice, thanas: ThanaCandidate[]): ThanaCandidate[] {
    // The district's own word ("Sherpur" the district) isn't also its thana ("Sherpur" in Bogura).
    return thanas.filter(
        candidate => candidate.thana.districtId === choice.district.id && candidate.match !== choice.match,
    );
}

function confidenceOf(
    source: DistrictChoice['source'],
    thana: Thana | undefined,
    thanaFuzzy: boolean,
    /** More than one thana, or the thana only as a road's name. */
    unsure: boolean,
    reasons: AddressMatchReason[],
): AddressConfidence {
    if (!thana || source === 'fromThanaShared' || reasons.includes('districtConflict')) return 'low';
    const sure = source === 'given' || source === 'named';
    if (sure && !thanaFuzzy && !unsure) return 'high';
    if (source === 'fromThana' && thanaFuzzy) return 'low';
    return 'medium';
}

/**
 * The address line, tidied: spaces and commas cleaned, and the place words at its end dropped
 * (the district and thana it was matched to, "Dhaka-1207", "Bangladesh", "Thana"), keeping house,
 * road and area ("Mirpur-10" stays: the number says which part of Mirpur). If nothing would be
 * left, the whole line stays.
 */
export function tidyStreet(text: string): string {
    return tidy(text, tokenize(text, 0, false), new Set());
}

function tidy(text: string, tokens: Token[], dropped: Set<number>): string {
    let cut = text.length;
    for (let i = tokens.length - 1; i >= 0; i--) {
        const token = tokens[i]!;
        const postcode = /^\d{4}$/.test(token.key) && i > 0 && dropped.has(i - 1);
        if (!dropped.has(i) && !PLACE_WORDS.has(token.key) && !postcode) break;
        cut = token.start;
    }
    return clean(text.slice(0, cut)) || clean(text);
}

function clean(text: string): string {
    return text
        .normalize('NFC')
        .replace(/[\u200B\uFEFF]/g, '')
        .replace(/\s+/g, ' ')
        .replace(/\s+([,;.।])/g, '$1')
        .replace(/([,;])(?:\s*[,;])+/g, '$1')
        .replace(/^[\s,;.:\-–—/|।]+|[\s,;:\-–—/|(।]+$/g, '')
        .trim();
}
