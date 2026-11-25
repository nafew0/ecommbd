/**
 * Custom head and footer scripts (roadmap phase 26): the code a merchant pastes for a tag manager,
 * a chat box or a site verification. Only `<script>`, `<noscript>` and `<meta>` are taken. The
 * pasted HTML is parsed here, strictly, into small structured entries; raw HTML is never stored or
 * rendered. The same checks run again on every entry before the storefront uses it.
 *
 * No Node-only code: the merchant admin imports this file by path.
 */

export const CUSTOM_SCRIPT_LIMITS = {
    /** One paste. */
    html: 20_000,
    entries: 20,
    /** One inline script. */
    body: 16_000,
    /** Every inline script together. */
    totalBody: 32_000,
    attribute: 2_000,
    attributes: 20,
    noscriptItems: 5,
    domains: 30,
} as const;

export const CUSTOM_SCRIPT_POSITIONS = ['head', 'footer'] as const;
export type CustomScriptPosition = (typeof CUSTOM_SCRIPT_POSITIONS)[number];

type Attrs = Record<string, string>;

export type CustomScriptEntry =
    | { kind: 'script'; attrs: Attrs; body: string }
    | { kind: 'meta'; attrs: Attrs }
    | { kind: 'noscript'; items: Array<{ tag: 'img' | 'iframe'; attrs: Attrs }> };

/** An entry as stored: where it goes, and a handle for the admin's list (`uid`, never `id`). */
export type StoredCustomScript = CustomScriptEntry & { uid: string; position: CustomScriptPosition };

export interface CustomScriptsSettings {
    /** One switch: no custom script, meta or noscript reaches the storefront while it is on. */
    safeMode: boolean;
    /** Also on the cart, checkout, thank-you, tracking and review-form pages. Off by default. */
    allowCheckout: boolean;
    /** Host names the scripts load from and talk to; the storefront's CSP allows exactly these. */
    domains: string[];
    entries: StoredCustomScript[];
}

export function defaultCustomScriptsSettings(): CustomScriptsSettings {
    return { safeMode: false, allowCheckout: false, domains: [], entries: [] };
}

export type CustomScriptErrorCode =
    | 'tag'
    | 'text'
    | 'unclosed'
    | 'malformed'
    | 'attribute'
    | 'handler'
    | 'url'
    | 'type'
    | 'empty'
    | 'bodyWithSrc'
    | 'meta'
    | 'tooLong'
    | 'tooMany';

export interface CustomScriptError {
    code: CustomScriptErrorCode;
    /** The tag or attribute it is about. */
    detail?: string;
}

const fail = (code: CustomScriptErrorCode, detail?: string): CustomScriptError =>
    detail === undefined ? { code } : { code, detail };

const isError = (value: object): value is CustomScriptError => 'code' in value;

const SCRIPT_ATTRIBUTES = [
    'src',
    'async',
    'defer',
    'type',
    'id',
    'crossorigin',
    'integrity',
    'referrerpolicy',
    'nomodule',
    'charset',
];
const SCRIPT_TYPES = [
    '',
    'text/javascript',
    'application/javascript',
    'module',
    'application/json',
    'application/ld+json',
];
const META_ATTRIBUTES = ['name', 'property', 'content'];
/** A page-wide referrer or viewport rule is the storefront's own to set. */
const META_REFUSED = ['referrer', 'viewport'];
const NOSCRIPT_ATTRIBUTES = ['src', 'width', 'height', 'alt', 'title'];
/** Presentation the CSP wouldn't apply anyway: dropped, not refused, so common snippets paste. */
const NOSCRIPT_DROPPED = ['style', 'frameborder', 'border', 'loading'];

/** An `https://` address with a host name, or null. `//host/path` is read as https. */
export function httpsUrl(input: string): string | null {
    const value = input.trim();
    const full = value.startsWith('//') ? `https:${value}` : value;
    if (!/^https:\/\//i.test(full) || !URL.canParse(full)) return null;
    const url = new URL(full);
    return url.username || url.password || !url.hostname.includes('.') ? null : url.href;
}

/** Script addresses hidden behind spaces or control characters still count. */
const isScriptUrl = (value: string) =>
    // eslint-disable-next-line no-control-regex
    /^(javascript|vbscript|data):/i.test(value.replace(/[\u0000- \u007f-\u009f]/g, ''));

/** Attribute names and values every tag must pass. */
function checkAttributes(attrs: Attrs, allowed: string[], dataAllowed: boolean): CustomScriptError | null {
    const names = Object.keys(attrs);
    if (names.length > CUSTOM_SCRIPT_LIMITS.attributes) return fail('tooMany');
    for (const name of names) {
        const value = attrs[name];
        if (!/^[a-z][a-z0-9-]*$/.test(name) || typeof value !== 'string')
            return fail('malformed', name.slice(0, 40));
        if (name.startsWith('on')) return fail('handler', name);
        if (!allowed.includes(name) && !(dataAllowed && name.startsWith('data-')))
            return fail('attribute', name);
        if (value.length > CUSTOM_SCRIPT_LIMITS.attribute) return fail('tooLong', name);
        if (isScriptUrl(value)) return fail('url', name);
    }
    return null;
}

function checkScript(attrs: Attrs, body: string): CustomScriptEntry | CustomScriptError {
    const error = checkAttributes(attrs, SCRIPT_ATTRIBUTES, true);
    if (error) return error;
    if (!SCRIPT_TYPES.includes((attrs.type ?? '').trim().toLowerCase())) return fail('type', attrs.type);
    if (attrs.src !== undefined) {
        const src = httpsUrl(attrs.src);
        if (!src) return fail('url', 'src');
        if (body.trim()) return fail('bodyWithSrc');
        return { kind: 'script', attrs: { ...attrs, src }, body: '' };
    }
    if (!body.trim()) return fail('empty');
    if (body.length > CUSTOM_SCRIPT_LIMITS.body) return fail('tooLong', 'script');
    // A closing tag inside the text would end the element early wherever it is written out.
    if (/<\/script/i.test(body)) return fail('malformed', 'script');
    return { kind: 'script', attrs, body };
}

function checkMeta(attrs: Attrs): CustomScriptEntry | CustomScriptError {
    // Before the allow-list, so the refusal says why: these change how the whole page behaves.
    if ('http-equiv' in attrs || 'charset' in attrs) return fail('meta', 'http-equiv');
    const error = checkAttributes(attrs, META_ATTRIBUTES, false);
    if (error) return error;
    const name = (attrs.name ?? attrs.property ?? '').trim().toLowerCase();
    if (!name || attrs.content === undefined || META_REFUSED.includes(name))
        return fail('meta', name || 'name');
    return { kind: 'meta', attrs };
}

function checkNoscriptItem(
    tag: string,
    input: Attrs,
): { tag: 'img' | 'iframe'; attrs: Attrs } | CustomScriptError {
    if (tag !== 'img' && tag !== 'iframe') return fail('tag', tag.slice(0, 40));
    const attrs = Object.fromEntries(
        Object.entries(input).filter(([name]) => !NOSCRIPT_DROPPED.includes(name)),
    );
    const error = checkAttributes(attrs, NOSCRIPT_ATTRIBUTES, false);
    if (error) return error;
    const src = httpsUrl(attrs.src ?? '');
    return src ? { tag, attrs: { ...attrs, src } } : fail('url', 'src');
}

const ENTITIES: Record<string, string> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
};
const decode = (value: string) => value.replace(/&(?:amp|lt|gt|quot|#39);/g, entity => ENTITIES[entity]!);

const OPEN_TAG = /^<([a-zA-Z][a-zA-Z0-9]*)/;
const ATTRIBUTE = /^\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/;
const TAG_END = /^\s*\/?>/;

/** Reads `<tag a="b" c>` at the start of `text`: the tag, its attributes and how long it was. */
function readTag(text: string): { tag: string; attrs: Attrs; length: number } | CustomScriptError {
    const open = OPEN_TAG.exec(text);
    if (!open) return fail(text.startsWith('<') ? 'malformed' : 'text');
    const tag = open[1]!.toLowerCase();
    const attrs: Attrs = {};
    let at = open[0].length;
    for (;;) {
        const end = TAG_END.exec(text.slice(at));
        if (end) return { tag, attrs, length: at + end[0].length };
        const attribute = ATTRIBUTE.exec(text.slice(at));
        if (!attribute) return fail('malformed', tag.slice(0, 40));
        attrs[attribute[1]!.toLowerCase()] = decode(attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
        at += attribute[0].length;
    }
}

/** Skips white space and HTML comments. Null: a comment that never ends. */
function skipFiller(text: string): string | null {
    let rest = text.trimStart();
    while (rest.startsWith('<!--')) {
        const end = rest.indexOf('-->');
        if (end < 0) return null;
        rest = rest.slice(end + 3).trimStart();
    }
    return rest;
}

/** Up to `</tag>`: what is inside, and what comes after. Null without a closing tag. */
function untilClose(text: string, tag: string): { inner: string; rest: string } | null {
    const close = new RegExp(`</${tag}\\s*>`, 'i').exec(text);
    return close
        ? { inner: text.slice(0, close.index), rest: text.slice(close.index + close[0].length) }
        : null;
}

function readNoscript(inner: string): CustomScriptEntry | CustomScriptError {
    const items: Array<{ tag: 'img' | 'iframe'; attrs: Attrs }> = [];
    let rest = skipFiller(inner);
    while (rest) {
        const read = readTag(rest);
        if (isError(read)) return read;
        const item = checkNoscriptItem(read.tag, read.attrs);
        if (isError(item)) return item;
        items.push(item);
        rest = rest.slice(read.length).replace(/^\s*<\/iframe\s*>/i, '');
        rest = skipFiller(rest);
    }
    if (rest === null) return fail('unclosed', 'comment');
    if (!items.length) return fail('empty');
    return items.length > CUSTOM_SCRIPT_LIMITS.noscriptItems ? fail('tooMany') : { kind: 'noscript', items };
}

export type ParseCustomScriptResult =
    { ok: true; entries: CustomScriptEntry[] } | { ok: false; error: CustomScriptError };

/**
 * A pasted snippet → entries. Anything that is not a `<script>`, `<noscript>`, `<meta>`, a comment
 * or white space refuses the whole paste, as do event-handler attributes, `javascript:` addresses,
 * scripts not served over https, `<base>` and `<meta http-equiv>`.
 */
export function parseCustomScriptHtml(html: string): ParseCustomScriptResult {
    const refuse = (error: CustomScriptError): ParseCustomScriptResult => ({ ok: false, error });
    if (html.length > CUSTOM_SCRIPT_LIMITS.html) return refuse(fail('tooLong'));
    const entries: CustomScriptEntry[] = [];
    let rest = skipFiller(html);
    while (rest) {
        const read = readTag(rest);
        if (isError(read)) return refuse(read);
        rest = rest.slice(read.length);
        let entry: CustomScriptEntry | CustomScriptError;
        if (read.tag === 'meta') entry = checkMeta(read.attrs);
        else if (read.tag === 'script' || read.tag === 'noscript') {
            const element = untilClose(rest, read.tag);
            if (!element) return refuse(fail('unclosed', read.tag));
            rest = element.rest;
            entry =
                read.tag === 'script' ? checkScript(read.attrs, element.inner) : readNoscript(element.inner);
        } else entry = fail('tag', read.tag.slice(0, 40));
        if (isError(entry)) return refuse(entry);
        entries.push(entry);
        if (entries.length > CUSTOM_SCRIPT_LIMITS.entries) return refuse(fail('tooMany'));
        rest = skipFiller(rest);
    }
    if (rest === null) return refuse(fail('unclosed', 'comment'));
    return entries.length ? { ok: true, entries } : refuse(fail('empty'));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const asAttrs = (value: unknown): Attrs => (isRecord(value) ? (value as Attrs) : { '!': '' });

/**
 * A stored entry checked again with the parser's own rules: what the storefront may use. Null for
 * anything that would not pass a paste today (a hand-edited database row, an older rule).
 */
export function checkStoredCustomScript(input: unknown): StoredCustomScript | null {
    if (!isRecord(input) || typeof input.uid !== 'string' || !/^[\w-]{1,40}$/.test(input.uid)) return null;
    const position = CUSTOM_SCRIPT_POSITIONS.find(value => value === input.position);
    if (!position) return null;
    let entry: CustomScriptEntry | CustomScriptError;
    if (input.kind === 'script')
        entry = checkScript(asAttrs(input.attrs), typeof input.body === 'string' ? input.body : '');
    else if (input.kind === 'meta') entry = checkMeta(asAttrs(input.attrs));
    else if (input.kind === 'noscript' && Array.isArray(input.items) && input.items.length) {
        const items = input.items.map((item: unknown) =>
            isRecord(item) ? checkNoscriptItem(String(item.tag), asAttrs(item.attrs)) : fail('malformed'),
        );
        const bad = items.find(isError);
        entry = bad ?? { kind: 'noscript', items: items as Array<{ tag: 'img' | 'iframe'; attrs: Attrs }> };
    } else return null;
    return isError(entry) ? null : { ...entry, uid: input.uid, position };
}

/**
 * A domain the CSP may allow: a host name, optionally with one leading `*.`. No scheme, path, port,
 * address, keyword or bare top-level wildcard. Lower-cased; null when it isn't one.
 */
export function parseScriptDomain(input: string): string | null {
    const value = input.trim().toLowerCase();
    const host = value.startsWith('*.') ? value.slice(2) : value;
    if (host.length > 253 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host))
        return null;
    // An address, not a name (`10.0.0.1`).
    if (/^[\d.]+$/.test(host)) return null;
    return value;
}

/** True when a listed domain lets the CSP load from `host`. */
export function scriptDomainCovers(domain: string, host: string): boolean {
    return domain.startsWith('*.') ? host.endsWith(domain.slice(1)) : domain === host;
}

/** The CSP source of a listed domain: https only. */
export const scriptDomainSource = (domain: string) => `https://${domain}`;

export interface CustomScriptsCost {
    /** `<script>` entries that run code (data blocks such as JSON-LD don't). */
    scripts: number;
    /** Characters of inline script the page carries. */
    inlineBytes: number;
    /** Addresses of the scripts loaded from elsewhere. */
    external: string[];
    /** Every host the entries load from. */
    hosts: string[];
    /** Hosts the entries load from that no listed domain covers: the CSP will block them. */
    uncovered: string[];
}

/** What the entries cost a page, as far as it can be known without fetching anything. */
export function customScriptsCost(entries: CustomScriptEntry[], domains: string[]): CustomScriptsCost {
    const scripts = entries.filter(
        (entry): entry is Extract<CustomScriptEntry, { kind: 'script' }> => entry.kind === 'script',
    );
    const external = scripts.flatMap(entry => (entry.attrs.src ? [entry.attrs.src] : []));
    const framed = entries.flatMap(entry =>
        entry.kind === 'noscript' ? entry.items.map(item => item.attrs.src!) : [],
    );
    const hosts = [...new Set([...external, ...framed].map(address => new URL(address).hostname))];
    return {
        scripts: scripts.filter(entry => !/json/.test(entry.attrs.type ?? '')).length,
        inlineBytes: scripts.reduce((sum, entry) => sum + entry.body.length, 0),
        external,
        hosts,
        uncovered: hosts.filter(host => !domains.some(domain => scriptDomainCovers(domain, host))),
    };
}
