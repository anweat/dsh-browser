/**
 * The login-profile part of the `browser` service: the view the settings card and Web Search Pro read, the profile
 * lookup for a platform, the outcome reports and the user-triggered check. {@link BrowserService} delegates to it.
 *
 * Nothing here visits a site by itself: the only OpenCLI process it asks for is the `whoami` of an explicit check, and
 * it asks through the service's governed `opencli()` so the usual pacing applies.
 * @module dsh-browser/login-service
 */
import { LOGIN_PLATFORM_ID } from "./config-rules.js";
import { DaemonReader, connectivityOf, readAliasFile, resolveContextId } from "./login-connectivity.js";
import { interpretWhoami } from "./login-check.js";
import { Lease } from "./lease.js";
import { buildLoginHelp, saveLoginCommand } from "./login-help.js";
import { interpretAuthStatus } from "./login-probe.js";
import { pickLoginProfile } from "./login-profiles.js";
import { IMPLICIT_PROFILE_ID, IMPLICIT_PROFILE_LABEL, buildLoginPlan, rateFor } from "./login-routing.js";
import { SiteTurns, realClock } from "./site-turns.js";
import { WarmTabs, postDaemonCommand, siteOf } from "./warm-tabs.js";
import { LoginStatusStore } from "./login-status.js";
/** A cached daemon read older than this is treated as cold by `loginPlan` (a long-gone "not connected" must not skip a profile). */
const PLAN_CACHE_MAX_AGE_MS = 120_000;
/** How long `loginPlan` waits for a fresh daemon read. */
const PLAN_BUDGET_MS = 800;
/** An error code of the daemon that is safe to read and compare (a short token). */
const SAFE_ERROR_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
/** A platform id that is safe to hand to OpenCLI as a site name: a valid id that cannot be read as an option (`--help`). */
const siteSafe = (platform) => typeof platform === 'string' && LOGIN_PLATFORM_ID.test(platform) && !platform.startsWith('-');
/** The quick check (`auth status`) before a search: how long it may take in all, queue time included. */
export const PROBE_TIMEOUT_MS = 10_000;
/** How long the card's "open login page" waits for the person to log in, and how often it asks the quick check meanwhile. */
export const LOGIN_WAIT_MS = 300_000;
export const LOGIN_POLL_INTERVAL_MS = 3_000;
/** The daemon's `navigate` answers when the page has loaded; a slow site gets this long. */
const LOGIN_NAVIGATE_TIMEOUT_MS = 30_000;
/** The release of the login window. */
const LOGIN_RELEASE_TIMEOUT_MS = 3_000;
/** The profile name under which a login file's platforms are recorded: `auth:<AuthProfile id>`. */
export const AUTH_PROFILE_PREFIX = 'auth:';
const AUTH_PLATFORM_ID = /^[a-z0-9_-]{1,32}$/;
export class LoginService {
    config;
    run;
    seams;
    life;
    authProfile;
    store;
    daemon;
    turns;
    warmTabs;
    /** Sites whose quick check turned out not to exist (this run only): no later plan asks for a probe for them. */
    noQuickCheck = new Set();
    /** Profiles with an "open login page" waiting for the person (one at a time per profile): what stops it, and when it is over. */
    openLogins = new Map();
    /** Login windows left open for the person (the site has no quick check), released by `close()`. */
    keptLogins = new Map();
    loginSeq = 0;
    /** `run` is the governed OpenCLI path (pacing and the shared concurrency limit apply). */
    constructor(config, run, seams = {}, 
    /** The browser service's life: work that finishes after it ended records nothing. */
    life = () => new Lease(), 
    /** The effective login files (AuthProfiles); the service passes its live store. */
    authProfile = id => config.authProfiles[id]) {
        this.config = config;
        this.run = run;
        this.seams = seams;
        this.life = life;
        this.authProfile = authProfile;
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
        const authLogins = this.authLogins();
        const extra = authLogins.length ? { authLogins } : {};
        if (ids.length === 0)
            return { profiles: [], ...extra };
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
                help: Object.fromEntries([...new Set([...profile.platforms, ...strategyPlatforms])].map(platform => {
                    const { loginUrl, registerUrl, canOpenLogin, muted } = this.help({ platform, profile: id });
                    return [platform, { ...loginUrl ? { loginUrl } : {}, ...registerUrl ? { registerUrl } : {}, canOpenLogin, muted }];
                })),
            };
        });
        return { ...resolved.defaultProfile ? { defaultProfile: resolved.defaultProfile } : {}, profiles, ...extra };
    }
    /** The login files with recorded platforms, by id; rows of a login file that no longer exists stay in the file but are not shown. */
    authLogins() {
        try {
            const rows = this.statusStore().rowsWithPrefix(AUTH_PROFILE_PREFIX);
            const byId = new Map();
            for (const row of rows) {
                const id = row.profile.slice(AUTH_PROFILE_PREFIX.length);
                if (!this.authProfile(id))
                    continue;
                const { profile: _profile, ...rest } = row;
                byId.set(id, [...byId.get(id) ?? [], rest]);
            }
            return [...byId.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, list]) => ({
                id, platforms: [...new Set(list.map(row => row.platform))].sort(), status: list,
            }));
        }
        catch {
            return [];
        }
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
        const platform = typeof input?.platform === 'string' ? input.platform : '';
        const asks = () => this.opencliOn() && Object.keys(this.config.login.current().profiles).length > 0;
        if (asks())
            await this.freshDaemon();
        // Read only now: the settings may have changed during the wait.
        const resolved = this.config.login.current();
        const routing = this.config.routing.current();
        const on = asks();
        const daemon = on ? this.recentDaemon() : undefined;
        const aliases = daemon ? this.aliasFile() : { aliases: {} };
        const plan = buildLoginPlan({
            profiles: resolved, routing, platform, modelScope: input?.scope,
            connected: id => daemon ? connectivityOf(resolved.profiles[id]?.opencliProfile, aliases, daemon).connected : 'unknown',
            lastSearch: id => this.statusStore().rowOf(id, platform, 'search'),
            now: (this.seams.now?.() ?? new Date()).getTime(),
            probeable: this.opencliOn() && !this.noQuickCheck.has(this.site(platform)),
        });
        // A kept tab is only asked for when this plugin can release it: persistent site sessions never expire on their own.
        return this.opencliOn() ? plan : { ...plan, warm: false };
    }
    /** The OpenCLI site name of a platform. */
    site(platform) { return (this.seams.siteName ?? siteOf)(platform); }
    /**
     * The quick check before a search: `opencli [--profile X] auth status --site <site> -f json --timeout 8`, through the
     * governed path, given 10 seconds in all (waiting for a turn included). Quick mode reads the site's key cookies and
     * does not navigate. Never throws. See `interpretAuthStatus` for the mapping; the row updates are in
     * `LoginStatusStore.probed`. No identity is read into the result or stored.
     */
    async probe(input) { return this.quickCheck(input, true); }
    /** The quick check; `record: false` asks and answers without touching any status row (the login page's polling). */
    async quickCheck(input, record) {
        try {
            const resolved = this.config.login.current();
            const profile = typeof input?.profile === 'string' && Object.hasOwn(resolved.profiles, input.profile) ? resolved.profiles[input.profile] : undefined;
            if (!profile)
                return { result: 'error', message: 'unknown login profile' };
            if (!siteSafe(input.platform))
                return { result: 'error', message: 'not a platform id' };
            if (!this.opencliOn())
                return { result: 'error', message: 'OpenCLI is off' };
            const site = this.site(input.platform);
            if (this.noQuickCheck.has(site))
                return { result: 'unsupported' };
            const args = [...profile.opencliProfile ? ['--profile', profile.opencliProfile] : [], 'auth', 'status', '--site', site, '-f', 'json', '--timeout', '8'];
            const clock = this.seams.clock ?? realClock;
            // Ends with the service, the caller's signal, and when the time is up.
            const call = new Lease(this.life(), input.signal);
            const run = new Lease(call);
            if (call.ended)
                return { result: 'error', message: 'cancelled' };
            let timer;
            let verdict;
            try {
                const finished = new Promise(resolve => { timer = clock.setTimeout(() => { resolve('timeout'); run.end(new Error('timeout')); }, PROBE_TIMEOUT_MS); });
                const ran = this.run(args, { timeoutMs: PROBE_TIMEOUT_MS, signal: run.signal });
                ran.catch(() => { });
                const raced = await call.race(Promise.race([finished, ran]));
                verdict = raced === 'timeout' ? { result: 'error', code: 'timeout', message: 'the quick check took too long' } : interpretAuthStatus(raced, site);
            }
            catch (error) {
                verdict = { result: 'error', code: 'run_failed', message: String(error instanceof Error ? error.message : error).slice(0, 200) };
            }
            finally {
                if (timer !== undefined)
                    clock.clearTimeout(timer);
            }
            if (call.ended)
                return { result: 'error', message: 'cancelled' };
            const where = { profile: input.profile, platform: input.platform };
            switch (verdict.result) {
                case 'not_logged_in':
                case 'cookie_present':
                    if (record)
                        this.statusStore().probed({ ...where, result: verdict.result });
                    return { result: verdict.result };
                case 'unsupported':
                    this.noQuickCheck.add(site);
                    return { result: 'unsupported' };
                case 'unknown':
                    this.noQuickCheck.add(site);
                    return { result: 'unsupported' };
                case 'not_connected': return { result: 'not_connected', ...verdict.message ? { message: verdict.message } : {} };
                default:
                    if (record)
                        this.statusStore().probed({ ...where, result: 'error', ...verdict.code ? { code: verdict.code } : {} });
                    return { result: 'error', ...verdict.message ? { message: verdict.message } : {} };
            }
        }
        catch (error) {
            return { result: 'error', message: String(error instanceof Error ? error.message : error).slice(0, 200) };
        }
    }
    /**
     * Where to log in, where to register, whether the card can open the login page, which profile to use, and whether
     * the user muted suggestions for this platform. Synchronous; pure configuration, nothing is run.
     */
    help(input) {
        const platform = typeof input?.platform === 'string' ? input.platform : '';
        try {
            if (typeof input?.profile === 'string' && input.profile.startsWith(AUTH_PROFILE_PREFIX))
                return this.authHelp(input.profile.slice(AUTH_PROFILE_PREFIX.length), platform, input);
            const resolved = this.config.login.current();
            let profile;
            if (typeof input?.profile === 'string' && Object.hasOwn(resolved.profiles, input.profile))
                profile = { id: input.profile, label: resolved.profiles[input.profile].label };
            else if (platform) {
                const first = buildLoginPlan({ profiles: resolved, routing: this.config.routing.current(), platform, connected: () => 'unknown', lastSearch: () => undefined, now: 0 }).candidates[0];
                if (first && !first.implicit && !first.missing)
                    profile = { id: first.id, label: first.label };
            }
            return buildLoginHelp({ platform, ...profile ? { profile } : {}, config: this.config.help.current(), opencliOn: this.opencliOn() });
        }
        catch {
            return { platform, canOpenLogin: false, muted: false };
        }
    }
    /** The help of a platform used with a login file: no button (OpenCLI is not involved), and the command that saves the login file when the caller says where to log in. */
    authHelp(id, platform, input) {
        const loginUrl = typeof input.loginUrl === 'string' && input.loginUrl.trim() ? input.loginUrl.trim() : undefined;
        const domains = Array.isArray(input.domains) ? input.domains.filter((domain) => typeof domain === 'string' && domain.trim() !== '').map(domain => domain.trim()) : [];
        const storage = this.authProfile(id)?.storageStatePath;
        return {
            platform, auth: true, ...loginUrl ? { loginUrl } : {}, canOpenLogin: false,
            muted: this.config.help.current().muted.includes(platform),
            ...loginUrl && domains.length && storage ? { saveLoginCommand: saveLoginCommand({ loginUrl, domains, storageStatePath: storage }) } : {},
        };
    }
    /**
     * The card's "open login page" button. It asks the OpenCLI daemon to open the login address in a FOREGROUND window of
     * that Chrome profile with the extension's plain `navigate` command, and sends nothing else to that session: no
     * `exec`, no `cdp`. `opencli <site> login` is not used because it attaches the debugger and injects a stealth script
     * that replaces `Function`, `eval` and `Function.prototype.toString`, which breaks the request signing of sites such as
     * zhihu (error 10001) while the person logs in; `navigate` detaches the debugger and opens the page with a plain tab
     * update. The person types the account and password; nothing here does.
     *
     * While the person logs in it asks the quick check (`auth status`, through the governed path, no row written) every
     * 3 seconds, up to 5 minutes. Cookies present: the `whoami` check confirms it and records the row, then the window is
     * released; if it says nobody is logged in, that is the answer and the window stays. A site with no quick check is not polled: the window stays for the person (`opened`) until `close()`.
     * Only the card calls this. It does not hold a usage-governor slot while waiting (each quick check takes one briefly),
     * and one login at a time per profile is allowed.
     */
    async openLogin(input) {
        const refused = (message, loginUrl) => ({ ok: false, result: 'refused', message, ...loginUrl ? { loginUrl } : {} });
        const resolved = this.config.login.current();
        const profile = typeof input?.profile === 'string' && Object.hasOwn(resolved.profiles, input.profile) ? resolved.profiles[input.profile] : undefined;
        if (!profile)
            return refused('没有这个登录 profile。');
        if (!siteSafe(input.platform))
            return refused('平台名不对。');
        const platform = input.platform;
        const site = this.site(platform);
        const page = this.help({ profile: input.profile, platform }).loginUrl;
        const where = `「${profile.label}」`;
        if (!this.opencliOn())
            return refused('OpenCLI 没有启用，打不开登录页。', page);
        if (!page)
            return { ok: false, result: 'unsupported', message: `没有「${platform}」的登录页地址。可以在设置“登录页地址”里添加，或自己在 Chrome profile${where}里打开它的登录页。` };
        const life = this.life();
        if (life.ended)
            return refused('插件正在关闭。');
        if (this.openLogins.has(input.profile))
            return { ok: false, result: 'busy', message: `Chrome profile${where}里已经有一个登录页在等你，先登完或等它超时。` };
        const lease = new Lease(life);
        let finish;
        const done = new Promise(resolve => { finish = resolve; });
        this.openLogins.set(input.profile, { lease, done });
        const keptKey = `${input.profile}\u0000${site}`;
        let contextId;
        let navigated = false;
        try {
            const context = await this.loginContext(profile.opencliProfile);
            lease.check();
            if (context.refusal)
                return { ok: false, result: 'not_connected', message: `Chrome profile${where}没有连接到 OpenCLI（${context.refusal}）。请在 Chrome 里打开这个 profile（装有 OpenCLI Browser Bridge 扩展），再试一次。` };
            contextId = context.contextId;
            this.keptLogins.delete(keptKey);
            navigated = true;
            const opened = await this.daemonLoginCommand({ action: 'navigate', windowMode: 'foreground', url: page }, site, contextId, LOGIN_NAVIGATE_TIMEOUT_MS, lease.signal);
            lease.check();
            if (!opened.ok) {
                navigated = opened.code !== 'profile_disconnected' && opened.code !== 'unreachable';
                if (opened.code === 'profile_disconnected')
                    return { ok: false, result: 'not_connected', message: `Chrome profile${where}没有连接到 OpenCLI。请在 Chrome 里打开这个 profile（装有 OpenCLI Browser Bridge 扩展），再试一次。` };
                return { ok: false, result: 'error', message: `打开登录页失败${opened.message ? `：${opened.message}` : ''}。` };
            }
            const waited = await this.waitForLogin(input.profile, platform, lease.signal);
            lease.check();
            const keepWindow = () => { navigated = false; this.keptLogins.set(keptKey, { site, ...contextId ? { contextId } : {} }); };
            if (waited === 'unsupported') {
                keepWindow();
                return { ok: true, result: 'opened', message: `已在 Chrome profile${where}里打开登录页，登完后在卡片上点「检查」。` };
            }
            if (waited === 'not_connected')
                return { ok: false, result: 'not_connected', message: `Chrome profile${where}没有连接到 OpenCLI。请在 Chrome 里打开这个 profile（装有 OpenCLI Browser Bridge 扩展），再试一次。` };
            if (waited === 'timeout')
                return { ok: false, result: 'timeout', message: '等了 5 分钟还没登录，登录页已不再等待。需要时再点一次。' };
            // The cookies are there: the whoami check settles it and records that; only if it cannot tell, the row is "unverified".
            const confirmed = await lease.race(this.check({ profile: input.profile, platform }));
            lease.check();
            if (confirmed.result === 'ready')
                return { ok: true, result: 'login_complete', message: `登录完成：${platform}（${where}）。` };
            if (confirmed.result === 'needs_login') {
                // The check has recorded it. Cookies of an old login are found at the first look, so the person may still be at it.
                keepWindow();
                return { ok: false, result: 'needs_login', message: `${platform} 说 Chrome profile${where}还没有登录（找到的可能是旧的登录信息）。登录页留着，登完后在卡片上点「检查」。` };
            }
            try {
                this.statusStore().probed({ profile: input.profile, platform, result: 'cookie_present' });
            }
            catch { /* ignore */ }
            return { ok: true, result: 'login_complete', message: `登录页上已经有 ${platform} 的登录信息，但暂时没法当场确认；下一次搜索会再确认一次。` };
        }
        catch (error) {
            if (lease.ended)
                return { ok: false, result: 'error', message: '已取消。' };
            return { ok: false, result: 'error', message: `打开登录页失败：${String(error instanceof Error ? error.message : error).slice(0, 200)}。` };
        }
        finally {
            // Whatever ended the wait, the window is released unless it was left open for the person.
            if (navigated)
                await this.releaseLoginWindow(site, contextId);
            if (this.openLogins.get(input.profile)?.lease === lease)
                this.openLogins.delete(input.profile);
            finish();
        }
    }
    /** The contextId to send for a login profile: none without an `opencliProfile` (the daemon's default); else the alias resolved like `connectivityOf` does. */
    async loginContext(opencliProfile) {
        if (!opencliProfile)
            return {};
        const aliases = this.aliasFile();
        const daemon = (await this.daemon.read()).profiles;
        const contextId = resolveContextId(opencliProfile, aliases, daemon);
        // The daemon was read and does not know this context at all: the alias is wrong or the profile never connected.
        if (daemon && !daemon.some(entry => entry.contextId === contextId) && !(daemon.length === 1 && daemon[0].contextId === ''))
            return { refusal: `OpenCLI 里没有「${opencliProfile}」这个 profile` };
        return { contextId };
    }
    /** One command to the login window's session `site:<site>-login`. Never throws. */
    async daemonLoginCommand(command, site, contextId, timeoutMs, signal) {
        const body = {
            id: `cmd_dshb_login_${Date.now()}_${++this.loginSeq}`,
            ...command,
            ...contextId ? { contextId } : {},
            session: `site:${site}-login`,
            surface: 'adapter',
            siteSession: 'persistent',
        };
        try {
            const response = await postDaemonCommand(this.seams.fetch, body, timeoutMs, signal);
            const data = response.data && typeof response.data === 'object' ? response.data : undefined;
            if (data?.ok === true)
                return { ok: true };
            const code = typeof data?.errorCode === 'string' && SAFE_ERROR_CODE.test(data.errorCode) ? data.errorCode : 'refused';
            const message = typeof data?.error === 'string' ? data.error.replace(/\s+/g, ' ').trim().slice(0, 200) : undefined;
            return { ok: false, code, ...message ? { message } : {} };
        }
        catch (error) {
            return { ok: false, code: 'unreachable', message: String(error instanceof Error ? error.message : error).slice(0, 120) };
        }
    }
    /** Close the login window of a site, best effort: a failure is only logged. */
    async releaseLoginWindow(site, contextId) {
        if (!this.opencliOn())
            return;
        const released = await this.daemonLoginCommand({ action: 'close-window' }, site, contextId, LOGIN_RELEASE_TIMEOUT_MS);
        if (!released.ok)
            this.log(`dsh-browser: releasing the login window of ${site} failed (${released.code})`);
    }
    /**
     * Ask the quick check every {@link LOGIN_POLL_INTERVAL_MS} until the cookies show up, the site turns out to have no
     * quick check, the profile disconnects, the wait of {@link LOGIN_WAIT_MS} is over or the login is cancelled. No row is
     * written by the polling; a transient error is simply asked again.
     */
    async waitForLogin(profile, platform, signal) {
        const clock = this.seams.clock ?? realClock;
        const deadline = clock.now() + LOGIN_WAIT_MS;
        for (;;) {
            const left = deadline - clock.now();
            if (left <= 0)
                return 'timeout';
            await this.sleep(Math.min(LOGIN_POLL_INTERVAL_MS, left), signal);
            if (signal.aborted)
                return 'aborted';
            if (clock.now() >= deadline)
                return 'timeout';
            const verdict = await this.quickCheck({ profile, platform, signal }, false);
            if (signal.aborted)
                return 'aborted';
            if (verdict.result === 'cookie_present' || verdict.result === 'unsupported' || verdict.result === 'not_connected')
                return verdict.result;
        }
    }
    /** A pause on the injected clock that ends early when `signal` aborts. */
    sleep(ms, signal) {
        const clock = this.seams.clock ?? realClock;
        return new Promise(resolve => {
            if (signal.aborted)
                return resolve();
            const onAbort = () => { clock.clearTimeout(timer); resolve(); };
            const timer = clock.setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
            signal.addEventListener('abort', onAbort, { once: true });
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
    /** The daemon's last answer, unless it is too old to go by. */
    recentDaemon() {
        const cached = this.daemon.peek();
        return cached && cached.ageMs <= PLAN_CACHE_MAX_AGE_MS ? cached.view.profiles : undefined;
    }
    aliasFile() {
        try {
            return this.seams.aliases?.() ?? readAliasFile();
        }
        catch {
            return { aliases: {} };
        }
    }
    warm() {
        return this.warmTabs ??= new WarmTabs({
            clock: this.seams.clock, fetch: this.seams.fetch, log: message => this.log(message), siteName: this.seams.siteName,
            enabled: () => this.opencliOn() && this.config.routing.current().warm.enabled,
            opencliOn: () => this.opencliOn(),
            idleSeconds: () => this.config.routing.current().warm.idleSeconds,
            contextOf: profile => {
                // `@default` (no login profile serves the platform) is OpenCLI's default context, like a profile without `opencliProfile`.
                const opencliProfile = profile === IMPLICIT_PROFILE_ID ? undefined : this.config.login.current().profiles[profile]?.opencliProfile;
                return resolveContextId(opencliProfile, this.aliasFile(), this.recentDaemon());
            },
            known: profile => profile === IMPLICIT_PROFILE_ID || Object.hasOwn(this.config.login.current().profiles, profile),
            defaultContext: async () => resolveContextId(undefined, this.aliasFile(), (await this.daemon.read()).profiles),
        });
    }
    siteTurns() {
        return this.turns ??= new SiteTurns({
            clock: this.seams.clock, random: this.seams.random, log: message => this.log(message),
            rate: platform => rateFor(this.config.routing.current(), platform),
            labelOf: id => id === IMPLICIT_PROFILE_ID ? IMPLICIT_PROFILE_LABEL : this.config.login.current().profiles[id]?.label ?? id,
            onStart: (profile, platform) => this.warm().started(profile, platform),
            onEnd: (profile, platform) => this.warm().ended(profile, platform),
        });
    }
    /** Wait for this profile's turn on this platform (one at a time, spaced); `release()` it when the search is done. */
    turn(input) {
        if (!input || typeof input.platform !== 'string' || typeof input.profile !== 'string' || !input.platform || !input.profile)
            return Promise.reject(new TypeError('siteTurn needs a platform and a profile'));
        const life = this.life();
        if (life.ended)
            return Promise.reject(life.signal.reason);
        return this.siteTurns().turn(input);
    }
    /** Record what a search found. Synchronous and never throws; an unknown profile or bad input is ignored. */
    report(input) {
        try {
            if (!input || typeof input !== 'object' || typeof input.profile !== 'string' || typeof input.platform !== 'string')
                return;
            if (input.profile.startsWith(AUTH_PROFILE_PREFIX)) {
                // A platform used with a login file: only for a login file that exists, a plain platform id, and `search` or `read`.
                if (!this.authProfile(input.profile.slice(AUTH_PROFILE_PREFIX.length)) || !AUTH_PLATFORM_ID.test(input.platform))
                    return;
                if (input.action !== 'search' && input.action !== 'read')
                    return;
                this.statusStore().report(input, 'observed');
                return;
            }
            if (input.action !== 'search')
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
        // A platform the profile lists, or one a strategy names it for (its views show both).
        const strategy = typeof input.platform === 'string' && Object.hasOwn(this.config.routing.current().strategies, input.platform) ? this.config.routing.current().strategies[input.platform] : undefined;
        const serves = typeof input.platform === 'string' && (profile.platforms.includes(input.platform) || !!strategy?.profiles.includes(input.profile));
        if (typeof input.platform !== 'string' || !LOGIN_PLATFORM_ID.test(input.platform) || !serves)
            return refused('this platform is neither listed for the profile nor in a strategy that names it');
        const args = [...profile.opencliProfile ? ['--profile', profile.opencliProfile] : [], input.platform, 'whoami', '-f', 'json'];
        const life = this.life();
        let verdict;
        try {
            verdict = interpretWhoami(await this.run(args, { timeoutMs: 60_000 }));
        }
        catch (error) {
            verdict = { kind: 'error', code: 'run_failed', message: String(error instanceof Error ? error.message : error).slice(0, 200) };
        }
        if (life.ended)
            return { ok: false, result: 'error', message: 'The browser service was closed before the check finished; nothing was recorded.' };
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
    /** Reject waiting searches, close the warm tabs and write what is pending. The service can be used again afterwards. */
    async close() {
        const reason = this.life().ended ? this.life().signal.reason : new Error('dsh-browser: the browser service has been closed');
        try {
            this.turns?.close(reason);
        }
        catch { /* never throws */ }
        for (const { lease } of this.openLogins.values())
            lease.end(reason);
        // A waiting login releases its own window once it sees that; the ones left open for the person are released here.
        await Promise.all([...this.openLogins.values()].map(entry => entry.done));
        const kept = [...this.keptLogins.values()];
        this.keptLogins.clear();
        for (const entry of kept) {
            try {
                await this.releaseLoginWindow(entry.site, entry.contextId);
            }
            catch { /* never throws */ }
        }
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