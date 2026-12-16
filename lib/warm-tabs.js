/**
 * Warm-tab release. A search through OpenCLI with `--site-session persistent` keeps its tab ("warm") so the next
 * search on that site starts at once. A tab that nobody uses for a while is closed again: after `idleSeconds` without
 * a turn the daemon is asked to `close-window` for the session `site:<site>` of that Chrome profile.
 *
 * Which Chrome profile that is gets fixed when the tab is used: a login profile that is pointed at another one, or
 * removed, meanwhile must neither close a tab there nor leave this one open. So a tab is known by its contextId, and
 * two login profiles that share a Chrome profile share its tab.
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
    tabs = new Set();
    /** The tab each running turn uses. */
    running = new Map();
    clock;
    seq = 0;
    constructor(options) {
        this.options = options;
        this.clock = options.clock ?? realClock;
    }
    key = (profile, platform) => `${profile}\u0000${platform}`;
    stopTimer(tab) {
        if (tab.timer !== undefined) {
            this.clock.clearTimeout(tab.timer);
            tab.timer = undefined;
        }
    }
    /** A turn began: the tab is in use, so its idle timer stops. */
    started(profile, platform) {
        if (!this.options.known(profile))
            return;
        let contextId;
        try {
            contextId = this.options.contextOf(profile) || undefined;
        }
        catch { /* the default, as far as can be told */ }
        let tab = [...this.tabs].find(entry => entry.platform === platform && entry.contextId === contextId);
        if (!tab) {
            // A tab that is already being looked after is in use now, even when warm tabs have been switched off since.
            if (!this.options.enabled())
                return;
            tab = { profile, platform, ...contextId ? { contextId } : {}, turns: 0 };
            this.tabs.add(tab);
        }
        this.stopTimer(tab);
        tab.turns++;
        this.running.set(this.key(profile, platform), tab);
    }
    /** A turn ended: the idle timer starts over. */
    ended(profile, platform) {
        const key = this.key(profile, platform);
        const tab = this.running.get(key);
        if (!tab)
            return;
        this.running.delete(key);
        tab.turns--;
        if (!tab.contextId)
            tab.asking ??= this.options.defaultContext().then(contextId => { if (contextId)
                tab.contextId = contextId; }, () => { }).finally(() => { tab.asking = undefined; });
        if (tab.turns > 0)
            return;
        this.stopTimer(tab);
        tab.timer = this.clock.setTimeout(() => { tab.timer = undefined; void this.idle(tab); }, this.options.idleSeconds() * 1000);
    }
    async idle(tab) {
        await tab.asking;
        // A turn may have taken the tab up again during the wait.
        if (tab.turns > 0 || tab.timer !== undefined || !this.tabs.delete(tab))
            return;
        // It turned out to be a tab that is looked after under its contextId.
        if (tab.contextId && [...this.tabs].some(entry => entry.platform === tab.platform && entry.contextId === tab.contextId))
            return;
        await this.release(tab);
    }
    /** Release every tab that was used (the service is closing). */
    async releaseAll() {
        const all = [...this.tabs];
        this.tabs.clear();
        this.running.clear();
        for (const tab of all)
            this.stopTimer(tab);
        await Promise.all(all.map(tab => tab.asking));
        const sent = new Set();
        await Promise.all(all.map(tab => {
            const key = this.key(tab.contextId ?? '', tab.platform);
            if (sent.has(key))
                return undefined;
            sent.add(key);
            return this.release(tab);
        }));
    }
    async release({ profile, platform, contextId }) {
        const log = this.options.log ?? (() => { });
        if (!this.options.opencliOn())
            return;
        const site = (this.options.siteName ?? siteOf)(platform);
        try {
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
                log(`dsh-browser: releasing the warm tab of ${platform} (profile ${profile}) was refused by the OpenCLI daemon`);
        }
        catch (error) {
            log(`dsh-browser: releasing the warm tab of ${platform} (profile ${profile}) failed: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`);
        }
    }
    /** Stop all idle timers without releasing anything. */
    dispose() {
        for (const tab of this.tabs)
            this.stopTimer(tab);
        this.tabs.clear();
        this.running.clear();
    }
}
//# sourceMappingURL=warm-tabs.js.map