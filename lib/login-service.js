/**
 * The login-profile part of the `browser` service: the view the settings card and Web Search Pro read, the profile
 * lookup for a platform, the outcome reports and the user-triggered check. {@link BrowserService} delegates to it.
 *
 * Nothing here visits a site by itself: the only OpenCLI process it asks for is the `whoami` of an explicit check, and
 * it asks through the service's governed `opencli()` so the usual pacing applies.
 * @module dsh-browser/login-service
 */
import { LOGIN_PLATFORM_ID } from "./config-rules.js";
import { DaemonReader, connectivityOf, readAliasFile } from "./login-connectivity.js";
import { interpretWhoami } from "./login-check.js";
import { pickLoginProfile } from "./login-profiles.js";
import { buildLoginPlan, rateFor } from "./login-routing.js";
import { SiteTurns } from "./site-turns.js";
import { WarmTabs } from "./warm-tabs.js";
import { LoginStatusStore } from "./login-status.js";
/** A cached daemon read older than this is treated as cold by `loginPlan` (a long-gone "not connected" must not skip a profile). */
const PLAN_CACHE_MAX_AGE_MS = 120_000;
/** How long `loginPlan` waits for a fresh daemon read. */
const PLAN_BUDGET_MS = 800;
export class LoginService {
    config;
    run;
    seams;
    store;
    daemon;
    turns;
    warmTabs;
    constructor(config, run, seams = {}) {
        this.config = config;
        this.run = run;
        this.seams = seams;
        this.daemon = new DaemonReader({ fetch: seams.fetch, ...seams.now ? { now: () => seams.now().getTime() } : {} });
    }
    statusStore() {
        return this.store ??= new LoginStatusStore({
            file: this.config.loginStatusFile, now: this.seams.now, delayMs: this.seams.writeDelayMs,
            log: this.seams.log ?? (message => { try {
                console.warn('dsh-browser: ' + message);
            }
            catch { /* ignore */ } }),
        });
    }
    /** The configured profiles with their connection and last-seen states. Always answers, even with the service or OpenCLI off. */
    async view() {
        const resolved = this.config.login.current();
        const strategies = this.config.routing.current().strategies;
        const ids = Object.keys(resolved.profiles).sort();
        if (ids.length === 0)
            return { profiles: [] };
        const opencliOn = this.config.enabled && this.config.opencliEnabled;
        const daemon = opencliOn ? (await this.daemon.read()).profiles : undefined;
        const aliases = opencliOn ? (this.seams.aliases?.() ?? readAliasFile()) : { aliases: {} };
        const profiles = ids.map((id) => {
            const profile = resolved.profiles[id];
            const link = opencliOn ? connectivityOf(profile.opencliProfile, aliases, daemon) : { connected: 'unknown' };
            const strategyPlatforms = Object.keys(strategies).filter(platform => strategies[platform].profiles.includes(id) && !profile.platforms.includes(platform)).sort();
            return {
                id, label: profile.label, ...profile.opencliProfile ? { opencliProfile: profile.opencliProfile } : {}, platforms: [...profile.platforms], strategyPlatforms,
                default: resolved.defaultProfile === id,
                connected: link.connected, ...'contextId' in link && link.contextId ? { contextId: link.contextId } : {},
                // Only rows of platforms the profile lists, or a strategy names it for, are shown; rows of removed ones stay in the file.
                status: this.statusStore().rowsFor(id).filter(row => profile.platforms.includes(row.platform) || strategyPlatforms.includes(row.platform)),
            };
        });
        return { ...resolved.defaultProfile ? { defaultProfile: resolved.defaultProfile } : {}, profiles };
    }
    profileFor(input) {
        try {
            if (!input || typeof input.platform !== 'string')
                return undefined;
            return pickLoginProfile(this.config.login.current(), input.platform);
        }
        catch {
            return undefined;
        }
    }
    log(message) {
        if (this.seams.log)
            this.seams.log(message);
        else {
            try {
                console.warn(message);
            }
            catch { /* ignore */ }
        }
    }
    opencliOn() { return this.config.enabled && this.config.opencliEnabled; }
    /**
     * How to run a platform search: the candidates in the order to try, each marked when it should be skipped, and the
     * scope that applies. Async only for one thing: when the daemon's connection state is not cached (or the cache is
     * older than 5 s) it awaits one daemon read, sharing the in-flight read with concurrent plans, but never longer than
     * 800 ms. On timeout or failure it falls back to what is cached (at most two minutes old), else `unknown`, which
     * skips nothing. The plan itself is built by the pure `buildLoginPlan`.
     */
    async plan(input) {
        const resolved = this.config.login.current();
        const routing = this.config.routing.current();
        const platform = typeof input?.platform === 'string' ? input.platform : '';
        const on = this.opencliOn() && Object.keys(resolved.profiles).length > 0;
        if (on)
            await this.freshDaemon();
        const cached = on ? this.daemon.peek() : undefined;
        const daemon = cached && cached.ageMs <= PLAN_CACHE_MAX_AGE_MS ? cached.view.profiles : undefined;
        let aliases = { aliases: {} };
        if (daemon) {
            try {
                aliases = this.seams.aliases?.() ?? readAliasFile();
            }
            catch { /* no aliases */ }
        }
        return buildLoginPlan({
            profiles: resolved, routing, platform, modelScope: input?.scope,
            connected: id => daemon ? connectivityOf(resolved.profiles[id]?.opencliProfile, aliases, daemon).connected : 'unknown',
            lastSearch: id => this.statusStore().rowsFor(id).find(row => row.platform === platform && row.action === 'search'),
            now: (this.seams.now?.() ?? new Date()).getTime(),
        });
    }
    /** One daemon read (the 5 s cache and the in-flight read are shared), given up on after the plan budget. */
    async freshDaemon() {
        let timer;
        const budget = new Promise(resolve => { timer = setTimeout(resolve, this.seams.planBudgetMs ?? PLAN_BUDGET_MS); timer.unref?.(); });
        try {
            await Promise.race([this.daemon.read().then(() => { }, () => { }), budget]);
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    warm() {
        return this.warmTabs ??= new WarmTabs({
            clock: this.seams.clock, fetch: this.seams.fetch, log: message => this.log(message), siteName: this.seams.siteName,
            enabled: () => this.opencliOn() && this.config.routing.current().warm.enabled,
            opencliOn: () => this.opencliOn(),
            idleSeconds: () => this.config.routing.current().warm.idleSeconds,
            contextOf: async (profile) => {
                const opencliProfile = this.config.login.current().profiles[profile]?.opencliProfile;
                const aliases = this.seams.aliases?.() ?? readAliasFile();
                return connectivityOf(opencliProfile, aliases, (await this.daemon.read()).profiles).contextId;
            },
        });
    }
    siteTurns() {
        return this.turns ??= new SiteTurns({
            clock: this.seams.clock, random: this.seams.random, log: message => this.log(message),
            rate: platform => rateFor(this.config.routing.current(), platform),
            labelOf: id => this.config.login.current().profiles[id]?.label ?? id,
            onStart: (profile, platform) => this.warm().started(profile, platform),
            onEnd: (profile, platform) => this.warm().ended(profile, platform),
        });
    }
    /** Wait for this profile's turn on this platform (one at a time, spaced); `release()` it when the search is done. */
    turn(input) {
        if (!input || typeof input.platform !== 'string' || typeof input.profile !== 'string' || !input.platform || !input.profile)
            return Promise.reject(new TypeError('siteTurn needs a platform and a profile'));
        return this.siteTurns().turn(input);
    }
    /** Record what a search found. Synchronous and never throws; an unknown profile or bad input is ignored. */
    report(input) {
        try {
            if (!input || typeof input !== 'object' || typeof input.profile !== 'string' || typeof input.platform !== 'string')
                return;
            const resolved = this.config.login.current();
            if (!Object.hasOwn(resolved.profiles, input.profile))
                return;
            this.statusStore().report(input, 'observed');
        }
        catch { /* a report never breaks a search */ }
    }
    /** The user's "check": `opencli [--profile X] <platform> whoami -f json`, read for the login flag only. */
    async check(input) {
        const refused = (message) => ({ ok: false, result: 'refused', message });
        const resolved = this.config.login.current();
        const profile = typeof input?.profile === 'string' && Object.hasOwn(resolved.profiles, input.profile) ? resolved.profiles[input.profile] : undefined;
        if (!profile)
            return refused('unknown login profile');
        if (typeof input.platform !== 'string' || !LOGIN_PLATFORM_ID.test(input.platform) || !profile.platforms.includes(input.platform))
            return refused('this platform is not listed for the profile');
        const args = [...profile.opencliProfile ? ['--profile', profile.opencliProfile] : [], input.platform, 'whoami', '-f', 'json'];
        let verdict;
        try {
            verdict = interpretWhoami(await this.run(args, { timeoutMs: 60_000 }));
        }
        catch (error) {
            verdict = { kind: 'error', code: 'run_failed', message: String(error instanceof Error ? error.message : error).slice(0, 200) };
        }
        const where = `"${profile.label}"`;
        const record = (outcome, code) => { try {
            this.statusStore().report({ profile: input.profile, platform: input.platform, action: 'search', outcome, ...code ? { code } : {} }, 'checked');
        }
        catch { /* ignore */ } };
        switch (verdict.kind) {
            case 'logged_in':
                record('ok');
                return { ok: true, state: 'ready', result: 'ready', message: `Logged in on ${input.platform} in ${where}.` };
            case 'logged_out':
            case 'needs_login':
                record('needs_login', verdict.code);
                return { ok: true, state: 'needs_login', result: 'needs_login', message: `Not logged in on ${input.platform} in ${where}.` };
            case 'not_connected': return { ok: false, result: 'not_connected', message: `Chrome profile ${where} is not connected to OpenCLI${verdict.message ? ` (${verdict.message})` : ''}. Open it in Chrome with the OpenCLI Browser Bridge extension, then check again.` };
            case 'unsupported': return { ok: false, result: 'unsupported', message: `OpenCLI has no whoami for ${input.platform}, so it cannot be checked here; a search will show its state.` };
            default:
                record('error', verdict.code);
                return { ok: false, result: 'error', message: `The check failed${verdict.code ? ` (${verdict.code})` : ''}${verdict.message ? `: ${verdict.message}` : ''}.` };
        }
    }
    async close() {
        try {
            this.turns?.close();
        }
        catch { /* never throws */ }
        try {
            await this.warmTabs?.releaseAll();
        }
        catch { /* never throws */ }
        try {
            await this.store?.close();
        }
        catch { /* never throws */ }
    }
}
//# sourceMappingURL=login-service.js.map