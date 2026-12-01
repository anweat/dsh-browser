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
import { LoginStatusStore } from "./login-status.js";
export class LoginService {
    config;
    run;
    seams;
    store;
    daemon;
    constructor(config, run, seams = {}) {
        this.config = config;
        this.run = run;
        this.seams = seams;
        this.daemon = new DaemonReader({ fetch: seams.fetch });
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
        const ids = Object.keys(resolved.profiles).sort();
        if (ids.length === 0)
            return { profiles: [] };
        const opencliOn = this.config.enabled && this.config.opencliEnabled;
        const daemon = opencliOn ? (await this.daemon.read()).profiles : undefined;
        const aliases = opencliOn ? (this.seams.aliases?.() ?? readAliasFile()) : { aliases: {} };
        const profiles = ids.map((id) => {
            const profile = resolved.profiles[id];
            const link = opencliOn ? connectivityOf(profile.opencliProfile, aliases, daemon) : { connected: 'unknown' };
            return {
                id, label: profile.label, ...profile.opencliProfile ? { opencliProfile: profile.opencliProfile } : {}, platforms: [...profile.platforms],
                default: resolved.defaultProfile === id,
                connected: link.connected, ...'contextId' in link && link.contextId ? { contextId: link.contextId } : {},
                // Only rows of platforms the profile still lists are shown; rows of removed ones stay in the file.
                status: this.statusStore().rowsFor(id).filter(row => profile.platforms.includes(row.platform)),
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
            await this.store?.close();
        }
        catch { /* never throws */ }
    }
}
//# sourceMappingURL=login-service.js.map