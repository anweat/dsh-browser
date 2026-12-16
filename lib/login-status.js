/**
 * What the plugin has seen of each login profile's logins: one row per profile, platform and action, written when a
 * platform search (through the service's `reportLoginOutcome`) or the user's own "check" button finds something out.
 *
 * The file holds states and times only: never an account name, identity, cookie or page text. It lives in the plugin's
 * data directory as `login-status.json`, is written atomically (temporary file, then rename; on Windows the rename is
 * retried while another process has the file open), and a write that fails is logged and never reaches the caller. Another process (or the plugin before a reload) may write the same file, so every write keeps the
 * rows of the file that are newer than its own.
 * @module dsh-browser/login-status
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
/** On Windows a rename onto a file that any other process has open fails with these codes until it is closed. */
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_BUDGET_MS = 2_000;
async function renameWithRetry(from, to, io) {
    const rename = io.rename ?? fs.renameSync;
    const sleep = io.sleep ?? ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
    const retry = (io.platform ?? process.platform) === 'win32';
    for (let delay = 10, waited = 0;; delay = Math.min(delay * 2, 250)) {
        try {
            await rename(from, to);
            return;
        }
        catch (error) {
            if (!retry || !BUSY_CODES.has(error?.code) || waited >= RENAME_BUDGET_MS)
                throw error;
            await sleep(delay);
            waited += delay;
        }
    }
}
export const LOGIN_OUTCOMES = ['ok', 'needs_login', 'empty_unconfirmed', 'blocked', 'rate_limited', 'profile_disconnected', 'error'];
export const LOGIN_ACTIONS = ['search', 'read'];
export const MAX_STATUS_ROWS = 2000;
const WRITE_DELAY_MS = 200;
const keyOf = (profile, platform, action) => `${profile}|${platform}|${action}`;
/** What an outcome does to the state: `undefined` = keep the previous state (unknown if there is none). */
const OUTCOME_STATE = {
    ok: 'ready', needs_login: 'needs_login', empty_unconfirmed: 'unverified', blocked: 'blocked',
    rate_limited: undefined, error: undefined,
    // Connectivity is shown from the daemon, not remembered here.
    profile_disconnected: null,
};
const SHORT = /^[A-Za-z0-9_.:-]{1,64}$/;
const STATES = ['ready', 'needs_login', 'unverified', 'blocked', 'unknown'];
export class LoginStatusStore {
    options;
    rows = new Map();
    timer;
    writing = Promise.resolve();
    dirty = false;
    badKept = false;
    constructor(options) {
        this.options = options;
        this.load();
    }
    now() { return (this.options.now?.() ?? new Date()).toISOString(); }
    log(message) { try {
        this.options.log?.(message);
    }
    catch { /* logging never throws */ } }
    load() {
        let text;
        try {
            text = fs.readFileSync(this.options.file, 'utf8');
        }
        catch (error) {
            if (error?.code !== 'ENOENT')
                this.log(`login status file could not be read (${String(error?.code ?? 'error')}); starting empty`);
            return;
        }
        try {
            const parsed = JSON.parse(text);
            this.take(parsed);
        }
        catch {
            this.rows.clear();
            this.keepBad();
            this.log('login status file is not valid and was set aside as .bad; starting empty');
        }
    }
    /** Take the file's rows over where this store has none or an older one. Throws when it is not a login status file. */
    take(parsed) {
        const list = parsed?.rows;
        if (!Array.isArray(list))
            throw new Error('not a login status file');
        for (const raw of list) {
            const row = cleanRow(raw);
            if (!row)
                continue;
            const key = keyOf(row.profile, row.platform, row.action);
            const own = this.rows.get(key);
            if (!own || seenAt(own) < seenAt(row))
                this.rows.set(key, row);
        }
    }
    /** Keep the corrupt file once as `.bad` (a second corrupt file does not replace the first). */
    keepBad() {
        if (this.badKept)
            return;
        this.badKept = true;
        const bad = this.options.file + '.bad';
        try {
            if (!fs.existsSync(bad))
                fs.copyFileSync(this.options.file, bad);
        }
        catch { /* best effort */ }
    }
    /** Record what one operation found. Unknown input is ignored; this never throws. */
    report(input, evidence = 'observed') {
        try {
            const { profile, platform, action, outcome } = input;
            if (typeof profile !== 'string' || typeof platform !== 'string' || !LOGIN_ACTIONS.includes(action) || !LOGIN_OUTCOMES.includes(outcome))
                return;
            if (!profile || !platform)
                return;
            const next = OUTCOME_STATE[outcome];
            if (next === null)
                return;
            const key = keyOf(profile, platform, action);
            const before = this.rows.get(key);
            const at = this.now();
            const code = typeof input.code === 'string' && SHORT.test(input.code) ? input.code : undefined;
            const state = next ?? before?.state ?? 'unknown';
            const row = {
                profile, platform, action, state, evidence, at,
                ...next === 'ready' ? { lastOkAt: at } : before?.lastOkAt ? { lastOkAt: before.lastOkAt } : {},
                ...before?.probedAt ? { probedAt: before.probedAt } : {},
                ...code ? { code } : {},
            };
            this.rows.set(key, row);
            this.trim();
            this.schedule();
        }
        catch (error) {
            this.log(`login status was not recorded: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
        }
    }
    /**
     * Record what a quick check (`auth status`, cookies only) found. Never throws.
     * - `not_logged_in`: the state becomes `needs_login`, evidence `probed`.
     * - `cookie_present`: the cookies are there, which does not prove a login works. A `ready` (or `blocked`) row keeps
     *   its state and only gets `probedAt`; any other row, or none, becomes `unverified`.
     * - `error`: the state is kept (unknown without a row), the code is set, and `probedAt` is set so a failing check is
     *   not repeated before every search.
     */
    probed(input) {
        try {
            const { profile, platform, result } = input;
            if (typeof profile !== 'string' || typeof platform !== 'string' || !profile || !platform)
                return;
            const key = keyOf(profile, platform, 'search');
            const before = this.rows.get(key);
            const at = this.now();
            const code = typeof input.code === 'string' && SHORT.test(input.code) ? input.code : undefined;
            let row;
            if (result === 'not_logged_in') {
                row = { profile, platform, action: 'search', state: 'needs_login', evidence: 'probed', at, probedAt: at, ...before?.lastOkAt ? { lastOkAt: before.lastOkAt } : {} };
            }
            else if (result === 'cookie_present') {
                if (before && (before.state === 'ready' || before.state === 'blocked'))
                    row = { ...before, probedAt: at };
                else
                    row = { profile, platform, action: 'search', state: 'unverified', evidence: 'probed', at, probedAt: at, ...before?.lastOkAt ? { lastOkAt: before.lastOkAt } : {} };
            }
            else {
                row = before
                    ? { ...before, probedAt: at, ...code ? { code } : {} }
                    : { profile, platform, action: 'search', state: 'unknown', evidence: 'probed', at, probedAt: at, ...code ? { code } : {} };
            }
            this.rows.set(key, row);
            this.trim();
            this.schedule();
        }
        catch (error) {
            this.log(`login probe was not recorded: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
        }
    }
    /** One row, for the plan. */
    rowOf(profile, platform, action = 'search') {
        const row = this.rows.get(keyOf(profile, platform, action));
        if (!row)
            return undefined;
        const { profile: _profile, ...rest } = row;
        return rest;
    }
    trim() {
        const max = this.options.maxRows ?? MAX_STATUS_ROWS;
        if (this.rows.size <= max)
            return;
        const oldest = [...this.rows.entries()].sort(([, a], [, b]) => a.at.localeCompare(b.at));
        for (const [key] of oldest.slice(0, this.rows.size - max))
            this.rows.delete(key);
    }
    /** The rows of one profile, newest platform order as stored (callers sort for display). */
    rowsFor(profile) {
        return [...this.rows.values()].filter(row => row.profile === profile).map(({ profile: _profile, ...row }) => row)
            .sort((a, b) => a.platform.localeCompare(b.platform) || a.action.localeCompare(b.action));
    }
    /** The rows of every profile whose name starts with `prefix` (callers sort for display). */
    rowsWithPrefix(prefix) {
        return [...this.rows.values()].filter(row => row.profile.startsWith(prefix))
            .sort((a, b) => a.profile.localeCompare(b.profile) || a.platform.localeCompare(b.platform) || a.action.localeCompare(b.action));
    }
    size() { return this.rows.size; }
    schedule() {
        this.dirty = true;
        if (this.timer)
            return;
        const delay = this.options.delayMs ?? WRITE_DELAY_MS;
        this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, delay);
        this.timer.unref?.();
    }
    /** Write now (serialized after any write in flight). Resolves when the file is up to date; never rejects. */
    flush() {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        this.writing = this.writing.then(() => this.write()).catch(() => { });
        return this.writing;
    }
    async write() {
        if (!this.dirty)
            return;
        this.dirty = false;
        const file = this.options.file;
        const temporary = file + '.tmp-' + crypto.randomUUID().slice(0, 8);
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
            try {
                this.take(JSON.parse(fs.readFileSync(file, 'utf8')));
                this.trim();
            }
            catch { /* no file, or not one of ours: it is replaced */ }
            const rows = [...this.rows.values()].sort((a, b) => a.profile.localeCompare(b.profile) || a.platform.localeCompare(b.platform) || a.action.localeCompare(b.action));
            fs.writeFileSync(temporary, JSON.stringify({ version: 1, rows }, null, 2), { encoding: 'utf8', mode: 0o600 });
            await renameWithRetry(temporary, file, this.options.io ?? {});
        }
        catch (error) {
            this.dirty = true;
            try {
                fs.rmSync(temporary, { force: true });
            }
            catch { /* best effort */ }
            this.log(`login status could not be written (${String(error?.code ?? 'error')}); it is kept in memory`);
        }
    }
    /** Stop the debounce timer and write what is pending. */
    async close() {
        await this.flush();
    }
}
const seenAt = (row) => Date.parse(row.at);
function cleanRow(raw) {
    if (!raw || typeof raw !== 'object')
        return undefined;
    const row = raw;
    const text = (value, max = 64) => typeof value === 'string' && value.length >= 1 && value.length <= max ? value : undefined;
    // `auth:<login file id>` is up to 45 characters.
    const profile = text(row.profile, 64), platform = text(row.platform, 32);
    const at = text(row.at, 40);
    if (!profile || !platform || !at || Number.isNaN(Date.parse(at)))
        return undefined;
    if (!LOGIN_ACTIONS.includes(row.action) || !STATES.includes(row.state))
        return undefined;
    if (row.evidence !== 'observed' && row.evidence !== 'checked' && row.evidence !== 'probed')
        return undefined;
    const lastOkAt = text(row.lastOkAt, 40);
    const probedAt = text(row.probedAt, 40);
    const code = typeof row.code === 'string' && SHORT.test(row.code) ? row.code : undefined;
    return { profile, platform, action: row.action, state: row.state, evidence: row.evidence, at, ...lastOkAt && !Number.isNaN(Date.parse(lastOkAt)) ? { lastOkAt } : {}, ...probedAt && !Number.isNaN(Date.parse(probedAt)) ? { probedAt } : {}, ...code ? { code } : {} };
}
//# sourceMappingURL=login-status.js.map