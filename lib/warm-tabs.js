/**
 * Warm-tab release. A search through OpenCLI with `--site-session persistent` keeps its tab ("warm") so the next
 * search on that site starts at once. A tab that nobody uses for a while is closed again: after `idleSeconds` without
 * a turn the daemon is asked to `close-window` for the session `site:<site>` of that Chrome profile.
 *
 * Failures are logged and never thrown. A session with a turn in progress, or one that
 * started while a release was being prepared, is never released by the idle timer.
 * @module dsh-browser/warm-tabs
 */
import { realClock } from "./site-turns.js";
export const DAEMON_COMMAND_URL = 'http://127.0.0.1:19825/command';
const POST_TIMEOUT_MS = 3_000;
/**
 * One POST to the OpenCLI daemon's `/command`: the one HTTP path both the warm-tab release and the login page use.
 * Resolves with the HTTP verdict and the JSON body (undefined when it is not JSON); rejects on a network error, on the
 * time limit, or when `signal` aborts. The timeout also bounds a fetch that ignores its signal.
 */
export async function postDaemonCommand(fetcher, body, timeoutMs, signal) {
    const send = fetcher ?? globalThis.fetch;
    const control = new AbortController();
    const onOuter = () => control.abort();
    let timer;
    if (signal?.aborted)
        throw new Error('aborted');
    signal?.addEventListener('abort', onOuter, { once: true });
    try {
        const stop = new Promise((_resolve, reject) => {
            timer = setTimeout(() => { control.abort(); reject(new Error('timeout')); }, timeoutMs);
            control.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
        stop.catch(() => { });
        const read = (async () => {
            const response = await send(DAEMON_COMMAND_URL, { method: 'POST', headers: { 'X-OpenCLI': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: control.signal });
            let data;
            try {
                data = await response.json();
            }
            catch {
                data = undefined;
            }
            return { ok: response.ok, data };
        })();
        read.catch(() => { });
        return await Promise.race([read, stop]);
    }
    finally {
        if (timer)
            clearTimeout(timer);
        signal?.removeEventListener('abort', onOuter);
    }
}
/** Platforms whose OpenCLI site name differs from the platform id (none today). */
export const SITE_NAMES = {};
export const siteOf = (platform) => SITE_NAMES[platform] ?? platform;
export class WarmTabs {
    options;
    entries = new Map();
    clock;
    seq = 0;
    constructor(options) {
        this.options = options;
        this.clock = options.clock ?? realClock;
    }
    key = (profile, platform) => `${profile}\u0000${platform}`;
    /** A turn began: the session is in use, so its idle timer stops. */
    started(profile, platform) {
        const key = this.key(profile, platform);
        // A tab that is already being looked after is in use now, even when warm tabs have been switched off since.
        if (!this.entries.has(key) && !this.options.enabled())
            return;
        const entry = this.entries.get(key) ?? { profile, platform, active: false };
        if (entry.timer !== undefined) {
            this.clock.clearTimeout(entry.timer);
            entry.timer = undefined;
        }
        entry.active = true;
        this.entries.set(key, entry);
    }
    /** A turn ended: the idle timer starts over. */
    ended(profile, platform) {
        const entry = this.entries.get(this.key(profile, platform));
        if (!entry)
            return;
        entry.active = false;
        if (entry.timer !== undefined)
            this.clock.clearTimeout(entry.timer);
        entry.timer = this.clock.setTimeout(() => { entry.timer = undefined; void this.idle(entry); }, this.options.idleSeconds() * 1000);
    }
    async idle(entry) {
        if (entry.active)
            return;
        this.entries.delete(this.key(entry.profile, entry.platform));
        await this.release(entry, () => this.entries.has(this.key(entry.profile, entry.platform)));
    }
    /** Release every session that was used (the service is closing). */
    async releaseAll() {
        const all = [...this.entries.values()];
        this.entries.clear();
        for (const entry of all)
            if (entry.timer !== undefined) {
                this.clock.clearTimeout(entry.timer);
                entry.timer = undefined;
            }
        await Promise.all(all.map(entry => this.release(entry)));
    }
    /** `taken`: whether a new turn has the session again, asked right before the command is sent. */
    async release(entry, taken = () => false) {
        const log = this.options.log ?? (() => { });
        if (!this.options.opencliOn() || !this.options.known(entry.profile))
            return;
        const site = (this.options.siteName ?? siteOf)(entry.platform);
        try {
            let contextId;
            try {
                contextId = await this.options.contextOf(entry.profile);
            }
            catch {
                contextId = undefined;
            }
            if (taken() || !this.options.opencliOn() || !this.options.known(entry.profile))
                return;
            const body = {
                id: `cmd_dshb_release_${Date.now()}_${++this.seq}`,
                action: 'close-window',
                ...contextId ? { contextId } : {},
                session: `site:${site}`,
                surface: 'adapter',
                siteSession: 'persistent',
                windowMode: 'background',
                timeout: 10,
            };
            const response = await postDaemonCommand(this.options.fetch, body, POST_TIMEOUT_MS);
            if (!response.ok)
                log(`dsh-browser: releasing the warm tab of ${entry.platform} (profile ${entry.profile}) was refused by the OpenCLI daemon`);
        }
        catch (error) {
            log(`dsh-browser: releasing the warm tab of ${entry.platform} (profile ${entry.profile}) failed: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`);
        }
    }
    /** Stop all idle timers without releasing anything. */
    dispose() {
        for (const entry of this.entries.values())
            if (entry.timer !== undefined)
                this.clock.clearTimeout(entry.timer);
        this.entries.clear();
    }
}
//# sourceMappingURL=warm-tabs.js.map