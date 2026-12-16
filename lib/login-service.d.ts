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
import { type LoginPlan } from './login-routing.ts';
import { type SiteTurn, type TurnClock } from './site-turns.ts';
import { type LoginAction, type LoginOutcome, type LoginStatusRow } from './login-status.ts';
export type { LoginPlan, LoginPlanCandidate } from './login-routing.ts';
export type { SiteTurn } from './site-turns.ts';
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
}
export interface LoginProfilesView {
    defaultProfile?: string;
    profiles: LoginProfileView[];
}
/** What the card's "check" button gets back. `state` is set only when the check settled the state. */
export interface LoginCheckResult {
    ok: boolean;
    state?: 'ready' | 'needs_login';
    result: 'ready' | 'needs_login' | 'not_connected' | 'unsupported' | 'error' | 'refused';
    message: string;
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
    private store?;
    private readonly daemon;
    private turns?;
    private warmTabs?;
    constructor(config: ResolvedConfig, run: (args: string[], opts: {
        timeoutMs: number;
    }) => Promise<CliResult>, seams?: LoginSeams);
    private statusStore;
    /** The configured profiles with their connection and last-seen states. Always answers, even with the service or OpenCLI off. */
    view(): Promise<LoginProfilesView>;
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
    /** One daemon read (the 5 s cache and the in-flight read are shared), given up on after the plan budget. */
    private freshDaemon;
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
    close(): Promise<void>;
}
