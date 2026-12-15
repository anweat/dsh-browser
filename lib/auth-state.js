/**
 * Write-back of a `persistState` auth profile's storageState file.
 *
 * Several sessions can hold a context made from the same file, so a closing context never saves its whole state over
 * it. What is written is the context's DELTA (what it changed against the state it was given) merged into the file as it
 * is now. Reading, merging and writing happen in one synchronous step, so two contexts of this process cannot
 * interleave; another process that writes the same file in those milliseconds can still be overwritten.
 *
 * Errors thrown here carry no path, cookie name or cookie value.
 * @module dsh-browser/auth-state
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hostAllowed } from "./auth-profiles.js";
/** Cookie identity: name, domain, path and partition. The leading dot of a domain matters (host-only vs domain cookie). */
function cookieKey(cookie) {
    return JSON.stringify([cookie.name, cookie.domain.toLowerCase(), cookie.path ?? '/', cookie.partitionKey ?? '']);
}
const expired = (cookie, now) => typeof cookie.expires === 'number' && cookie.expires > 0 && cookie.expires * 1000 <= now;
function live(cookies, now) {
    return cookies.filter(cookie => cookie.value !== '' && !expired(cookie, now)).length;
}
/** The part of a state a profile may see: cookies and origins of its allowed domains. */
export function scopeState(state, domains) {
    const list = (value) => Array.isArray(value) ? value : [];
    return {
        cookies: list(state?.cookies).filter(cookie => typeof cookie?.domain === 'string' && hostAllowed(cookie.domain.replace(/^\./, ''), domains)),
        origins: list(state?.origins).filter(origin => {
            try {
                return hostAllowed(new URL(origin.origin).hostname, domains);
            }
            catch {
                return false;
            }
        }),
    };
}
/** Read a state file; undefined when it does not exist. The error names neither the path nor the content (JSON.parse would quote it). */
export function readStateFile(file) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    }
    catch (error) {
        const code = error.code;
        if (code === 'ENOENT')
            return undefined;
        throw new StateFileError('could not be read', code);
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch { /* reported below */ }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new StateFileError('is not valid JSON');
    return parsed;
}
export class StateFileError extends Error {
    code;
    constructor(problem, code) {
        super(problem + (code ? ` (${code})` : ''));
        this.name = 'StateFileError';
        if (code)
            this.code = code;
    }
}
function changes(before, after) {
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    return [
        ...[...after].filter(([key, value]) => !before.has(key) || !same(before.get(key), value)).map(([key, value]) => ({ key, ...before.has(key) ? { before: before.get(key) } : {}, after: value })),
        ...[...before].filter(([key]) => !after.has(key)).map(([key, value]) => ({ key, before: value })),
    ];
}
const cookieMap = (cookies) => new Map(cookies.map(cookie => [cookieKey(cookie), cookie]));
const entryMap = (origin) => new Map((origin?.localStorage ?? []).map(entry => [entry.name, entry.value]));
/**
 * What a context changed. `baseline` is what it really loaded (an expired cookie of the file is not in it), both sides
 * cut to the profile's domains. A cookie that merely ran out meanwhile is not a deletion. Playwright reports every
 * origin that has localStorage, so an origin missing from `current` was cleared.
 */
export function computeDelta(baseline, current, now = Date.now()) {
    const cookies = changes(cookieMap(baseline.cookies), cookieMap(current.cookies)).filter(change => change.after || !expired(change.before, now));
    const before = new Map(baseline.origins.map(origin => [origin.origin, origin]));
    const after = new Map(current.origins.map(origin => [origin.origin, origin]));
    const origins = [...new Set([...before.keys(), ...after.keys()])]
        .map(origin => ({ origin, entries: changes(entryMap(before.get(origin)), entryMap(after.get(origin))) }))
        .filter(change => change.entries.length > 0);
    return { cookies, origins };
}
/**
 * Apply changes to the current entries. A value the context itself received (added or replaced) is written. A deletion,
 * or an update that left the value alone (a renewed expiry), only applies while the file still holds the value the context
 * started from: otherwise another session has replaced or deleted that entry since, and that newer fact stands.
 */
function merge(current, delta, valueOf) {
    for (const { key, before, after } of delta) {
        const now = current.get(key);
        const untouched = before !== undefined && now !== undefined && valueOf(now) === valueOf(before);
        if (after === undefined) {
            if (untouched)
                current.delete(key);
        }
        else if (before === undefined || valueOf(after) !== valueOf(before) || untouched)
            current.set(key, after);
    }
}
/** The file's content with a delta merged in; everything the delta does not name (other domains, expired cookies, IndexedDB) is carried over. */
export function applyDelta(file, delta) {
    const all = Array.isArray(file?.cookies) ? file.cookies : [];
    const known = all.filter(cookie => typeof cookie?.domain === 'string');
    const cookies = cookieMap(known);
    merge(cookies, delta.cookies, cookie => cookie.value);
    let origins = (Array.isArray(file?.origins) ? file.origins : []);
    for (const change of delta.origins) {
        const target = origins.find(origin => origin?.origin === change.origin);
        const entries = entryMap(target);
        merge(entries, change.entries, value => value);
        const next = { ...target ?? { origin: change.origin }, localStorage: [...entries].map(([name, value]) => ({ name, value })) };
        const empty = entries.size === 0 && !next.indexedDB?.length;
        origins = target ? origins.flatMap(origin => origin !== target ? [origin] : empty ? [] : [next]) : empty ? origins : [...origins, next];
    }
    return { ...file, cookies: [...all.filter(cookie => !known.includes(cookie)), ...cookies.values()], origins };
}
function atomicWrite(file, content) {
    const temporary = file + '.tmp-' + crypto.randomUUID().slice(0, 8);
    try {
        fs.writeFileSync(temporary, content, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(temporary, file);
    }
    catch (error) {
        try {
            fs.rmSync(temporary, { force: true });
        }
        catch { /* best effort */ }
        throw error;
    }
}
/**
 * Merge what a closing context changed into its state file.
 *
 * The file is left alone (`kept`) when it has usable cookies for the profile's domains, the context has none left, and
 * writing would take cookies away: a context that was logged out, wiped or bounced to a login page is no reason to lose
 * the only good login. Otherwise the previous content is first saved as `<file>.bak` (one generation, same mode), then
 * the file is replaced atomically. Nothing is written when nothing changed. A file that does not exist yet is created.
 */
export function writeBackState(file, domains, baseline, current) {
    const existing = readStateFile(file);
    const now = Date.now();
    const delta = computeDelta(baseline, current, now);
    if (delta.cookies.length > 0 && live(current.cookies, now) === 0 && live(scopeState(existing, domains).cookies, now) > 0)
        return 'kept';
    if (existing && delta.cookies.length === 0 && delta.origins.length === 0)
        return 'unchanged';
    const merged = applyDelta(existing, delta);
    if (existing && JSON.stringify(merged) === JSON.stringify(applyDelta(existing, { cookies: [], origins: [] })))
        return 'unchanged';
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (existing)
            atomicWrite(file + '.bak', fs.readFileSync(file, 'utf8'));
        atomicWrite(file, JSON.stringify(merged, null, 2));
    }
    catch (error) {
        throw new StateFileError('could not be written', error.code ?? 'unknown error');
    }
    return 'written';
}
/** Windows refuses to replace a file another program has open (a virus scanner, a sync tool); that usually passes quickly. */
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** {@link writeBackState}, retried for up to two seconds on Windows while the file is busy. Each try merges into the file as it is then. */
export async function writeBackStateWithRetry(...args) {
    for (let delay = 50;; delay *= 2) {
        try {
            return writeBackState(...args);
        }
        catch (error) {
            if (process.platform !== 'win32' || delay > 1_000 || !BUSY_CODES.has(error.code ?? ''))
                throw error;
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
}
//# sourceMappingURL=auth-state.js.map