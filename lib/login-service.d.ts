/**
 * The login-profile part of the `browser` service: the view the settings card and Web Search Pro read, the profile
 * lookup for a platform, the outcome reports and the user-triggered check. {@link BrowserService} delegates to it.
 *
 * Nothing here visits a site by itself: the only OpenCLI process it asks for is the `whoami` of an explicit check, and
 * it asks through the service's governed `opencli()` so the usual pacing applies.
 * @module dsh-browser/login-service
 */
import type { ResolvedConfig } from './config.ts';
import type { CliResult } from './deps.ts';
import { type AliasFile, type Connected, type FetchLike } from './login-connectivity.ts';
import { Lease } from './lease.ts';
import { type LoginHelp } from './login-help.ts';
import type { AuthProfileConfig } from './auth-profiles.ts';
import { type LoginPlan } from './login-routing.ts';
import { type SiteTurn, type TurnClock } from './site-turns.ts';
import { type LoginAction, type LoginOutcome, type LoginStatusRow } from './login-status.ts';
export type { LoginPlan, LoginPlanCandidate } from './login-routing.ts';
export type { SiteTurn } from './site-turns.ts';
export type { LoginHelp } from './login-help.ts';
export type { ProbeResult } from './login-probe.ts';
/** The quick check (`auth status`) before a search: how long it may take in all, queue time included. */
export declare const PROBE_TIMEOUT_MS = 10000;
/** How long the card's "open login page" waits for the person to log in, and how often it asks the quick check meanwhile. */
export declare const LOGIN_WAIT_MS = 300000;
export declare const LOGIN_POLL_INTERVAL_MS = 3000;
export interface LoginProfileView {
    id: string;
    label: string;
    opencliProfile?: string;
    platforms: string[];
    /** Platforms whose strategy names this profile and that are not in `platforms` (sorted); their status rows are in `status` too. */
    strategyPlatforms: string[];
    default: boolean;
    connected: Connected;
    contextId?: string;
    status: LoginStatusRow[];
    /** Per listed or strategy platform: where to log in and whether the card can open the login page (the saved configuration). */
    help: Record<string, {
        loginUrl?: string;
        registerUrl?: string;
        canOpenLogin: boolean;
        muted: boolean;
    }>;
}
export interface LoginProfilesView {
    defaultProfile?: string;
    profiles: LoginProfileView[];
    /** Login files (AuthProfiles) that platforms were used with, and what was seen; only the ones that exist now. Added by the service. */
    authLogins?: AuthLoginView[];
}
/** The profile name under which a login file's platforms are recorded: `auth:<AuthProfile id>`. */
export declare const AUTH_PROFILE_PREFIX = "auth:";
/** What searches and reads last saw of the platforms used with one login file. */
export interface AuthLoginView {
    /** The AuthProfile id. */
    id: string;
    platforms: string[];
    status: LoginStatusRow[];
}
/** What the card's "check" button gets back. `state` is set only when the check settled the state. */
export interface LoginCheckResult {
    ok: boolean;
    state?: 'ready' | 'needs_login';
    result: 'ready' | 'needs_login' | 'not_connected' | 'unsupported' | 'error' | 'refused';
    message: string;
}
/** What `loginProbe` answers: the quick check's verdict, never an identity. */
export interface LoginProbeResult {
    result: 'not_logged_in' | 'cookie_present' | 'unknown' | 'unsupported' | 'not_connected' | 'error';
    message?: string;
}
/** What the card's "open login page" button gets back. */
export interface LoginOpenResult {
    ok: boolean;
    /** `needs_login`: there are cookies, but the site says nobody is logged in; the window stays open. */
    result: 'login_complete' | 'needs_login' | 'opened' | 'timeout' | 'not_connected' | 'unsupported' | 'busy' | 'refused' | 'error';
    /** In Chinese, for the card. */
    message: string;
    /** For `unsupported` and `refused`: the address to open by hand, when there is one. */
    loginUrl?: string;
}
/** Seams for tests; the plugin passes none. */
export interface LoginSeams {
    fetch?: FetchLike;
    aliases?: () => AliasFile;
    now?: () => Date;
    log?: (message: string) => void;
    /** 0 writes the status file at once. */
    writeDelayMs?: number;
    /** Time and timers of the site turns and the warm-tab release. */
    clock?: TurnClock;
    /** The wait for a daemon read in `loginPlan`, in ms (default 800). */
    planBudgetMs?: number;
    /** Randomness of the spacing between two searches (0 to 1). */
    random?: () => number;
    /** The OpenCLI site name of a platform, when it differs from the platform id. */
    siteName?: (platform: string) => string;
}
export declare class LoginService {
    private readonly config;
    private readonly run;
    private readonly seams;
    /** The browser service's life: work that finishes after it ended records nothing. */
    private readonly life;
    /** The effective login files (AuthProfiles); the service passes its live store. */
    private readonly authProfile;
    private store?;
    private readonly daemon;
    private turns?;
    private warmTabs?;
    /** Sites whose quick check turned out not to exist (this run only): no later plan asks for a probe for them. */
    private readonly noQuickCheck;
    /** Profiles with an "open login page" waiting for the person (one at a time per profile): what stops it, and when it is over. */
    private readonly openLogins;
    /** Login windows left open for the person (the site has no quick check), released by `close()`. */
    private readonly keptLogins;
    private loginSeq;
    /** `run` is the governed OpenCLI path (pacing and the shared concurrency limit apply). */
    constructor(config: ResolvedConfig, run: (args: string[], opts: {
        timeoutMs: number;
        signal?: AbortSignal;
    }) => Promise<CliResult>, seams?: LoginSeams, 
    /** The browser service's life: work that finishes after it ended records nothing. */
    life?: () => Lease, 
    /** The effective login files (AuthProfiles); the service passes its live store. */
    authProfile?: (id: string) => AuthProfileConfig | undefined);
    private statusStore;
    /** The configured profiles with their connection and last-seen states. Always answers, even with the service or OpenCLI off. */
    view(): Promise<LoginProfilesView>;
    /** The login files with recorded platforms, by id; rows of a login file that no longer exists stay in the file but are not shown. */
    private authLogins;
    profileFor(input: {
        platform: string;
    }): {
        id: string;
        label: string;
        opencliProfile?: string;
    } | undefined;
    private log;
    private opencliOn;
    /**
     * How to run a platform search: the candidates in the order to try, each marked when it should be skipped, and the
     * scope that applies. Async only for one thing: when the daemon's connection state is not cached (or the cache is
     * older than 5 s) it awaits one daemon read, sharing the in-flight read with concurrent plans, but never longer than
     * 800 ms. On timeout or failure it falls back to what is cached (at most two minutes old), else `unknown`, which
     * skips nothing. The plan itself is built by the pure `buildLoginPlan`.
     */
    plan(input: {
        platform: string;
        scope?: string[];
    }): Promise<LoginPlan>;
    /** The OpenCLI site name of a platform. */
    private site;
    /**
     * The quick check before a search: `opencli [--profile X] auth status --site <site> -f json --timeout 8`, through the
     * governed path, given 10 seconds in all (waiting for a turn included). Quick mode reads the site's key cookies and
     * does not navigate. Never throws. See `interpretAuthStatus` for the mapping; the row updates are in
     * `LoginStatusStore.probed`. No identity is read into the result or stored.
     */
    probe(input: {
        profile: string;
        platform: string;
        signal?: AbortSignal;
    }): Promise<LoginProbeResult>;
    /** The quick check; `record: false` asks and answers without touching any status row (the login page's polling). */
    private quickCheck;
    /**
     * Where to log in, where to register, whether the card can open the login page, which profile to use, and whether
     * the user muted suggestions for this platform. Synchronous; pure configuration, nothing is run.
     */
    help(input: {
        profile?: string;
        platform: string;
        loginUrl?: string;
        domains?: string[];
    }): LoginHelp;
    /** The help of a platform used with a login file: no button (OpenCLI is not involved), and the command that saves the login file when the caller says where to log in. */
    private authHelp;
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
    openLogin(input: {
        profile: string;
        platform: string;
    }): Promise<LoginOpenResult>;
    /** The contextId to send for a login profile: none without an `opencliProfile` (the daemon's default); else the alias resolved like `connectivityOf` does. */
    private loginContext;
    /** One command to the login window's session `site:<site>-login`. Never throws. */
    private daemonLoginCommand;
    /** Close the login window of a site, best effort: a failure is only logged. */
    private releaseLoginWindow;
    /**
     * Ask the quick check every {@link LOGIN_POLL_INTERVAL_MS} until the cookies show up, the site turns out to have no
     * quick check, the profile disconnects, the wait of {@link LOGIN_WAIT_MS} is over or the login is cancelled. No row is
     * written by the polling; a transient error is simply asked again.
     */
    private waitForLogin;
    /** A pause on the injected clock that ends early when `signal` aborts. */
    private sleep;
    /** One daemon read (the 5 s cache and the in-flight read are shared), given up on after the plan budget. */
    private freshDaemon;
    /** The daemon's last answer, unless it is too old to go by. */
    private recentDaemon;
    private aliasFile;
    private warm;
    private siteTurns;
    /** Wait for this profile's turn on this platform (one at a time, spaced); `release()` it when the search is done. */
    turn(input: {
        platform: string;
        profile: string;
        signal?: AbortSignal;
    }): Promise<SiteTurn>;
    /** Record what a search found. Synchronous and never throws; an unknown profile or bad input is ignored. */
    report(input: {
        profile: string;
        platform: string;
        action: LoginAction;
        outcome: LoginOutcome;
        code?: string;
    }): void;
    /** The user's "check": `opencli [--profile X] <platform> whoami -f json`, read for the login flag only. */
    check(input: {
        profile: string;
        platform: string;
    }): Promise<LoginCheckResult>;
    /** Reject waiting searches, close the warm tabs and write what is pending. The service can be used again afterwards. */
    close(): Promise<void>;
}
