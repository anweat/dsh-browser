/**
 * Warm-tab release. A search through OpenCLI with `--site-session persistent` keeps its tab ("warm") so the next
 * search on that site starts at once. A tab that nobody uses for a while is closed again: after `idleSeconds` without
 * a turn the daemon is asked to `close-window` for the session `site:<site>` of that Chrome profile.
 *
 * Failures are logged and never thrown. A session with a turn in progress is never released by the idle timer.
 * @module dsh-browser/warm-tabs
 */
import { realClock } from "./site-turns.js";
export const DAEMON_COMMAND_URL = 'http://127.0.0.1:19825/command';
const POST_TIMEOUT_MS = 3_000;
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
        if (!this.options.enabled())
            return;
        const key = this.key(profile, platform);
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
        await this.release(entry);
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
    async release(entry) {
        const log = this.options.log ?? (() => { });
        if (!this.options.opencliOn())
            return;
        const site = (this.options.siteName ?? siteOf)(entry.platform);
        const control = new AbortController();
        let timer;
        try {
            let contextId;
            try {
                contextId = await this.options.contextOf(entry.profile);
            }
            catch {
                contextId = undefined;
            }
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
            const fetcher = this.options.fetch ?? globalThis.fetch;
            const timeout = new Promise((_resolve, reject) => { timer = setTimeout(() => { control.abort(); reject(new Error('timeout')); }, POST_TIMEOUT_MS); });
            const send = fetcher(DAEMON_COMMAND_URL, { method: 'POST', headers: { 'X-OpenCLI': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: control.signal });
            send.catch(() => { });
            const response = await Promise.race([send, timeout]);
            if (!response.ok)
                log(`dsh-browser: releasing the warm tab of ${entry.platform} (profile ${entry.profile}) was refused by the OpenCLI daemon`);
        }
        catch (error) {
            log(`dsh-browser: releasing the warm tab of ${entry.platform} (profile ${entry.profile}) failed: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`);
        }
        finally {
            if (timer)
                clearTimeout(timer);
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