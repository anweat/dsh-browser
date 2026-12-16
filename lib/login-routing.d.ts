/**
 * OpenCLI login routing: which login profiles a platform search may try and in which order (`loginStrategies`,
 * `loginScope`), how fast one profile may search one site (`siteRates`) and whether warm tabs are kept (`warmTabs`).
 * Pure rules, no I/O: reading the four settings, and building a {@link LoginPlan} from them plus what is known of each
 * candidate.
 *
 * Failover never switches on a captcha, a risk-control page or a rate limit: another account would only be a way
 * around the site's protection. Only "not connected" and "needs login" move on to the next candidate, and that
 * switching is done by the caller (Web Search Pro) from the plan this module builds.
 * @module dsh-browser/login-routing
 */
import { type LoginStrategyMode } from './config-rules.ts';
import type { Connected } from './login-connectivity.ts';
import { type ResolvedLoginProfiles } from './login-profiles.ts';
export interface LoginStrategy {
    mode: LoginStrategyMode;
    profiles: string[];
}
export interface SiteRate {
    minIntervalMs: number;
    maxIntervalMs: number;
}
export interface WarmTabsConfig {
    enabled: boolean;
    idleSeconds: number;
}
export interface ResolvedLoginRouting {
    strategies: Record<string, LoginStrategy>;
    /** The user's default scope (profile ids that exist); empty = none. */
    scope: string[];
    /** The ids of a `loginScope` in which not one profile exists. That is a limit nothing meets, not the absence of one. */
    missingScope?: string[];
    rates: Record<string, SiteRate>;
    warm: WarmTabsConfig;
    warnings: string[];
}
export interface LoginRoutingInput {
    strategies?: unknown;
    scope?: unknown;
    rates?: unknown;
    warm?: unknown;
}
/**
 * Read the four settings against the profiles that exist. Never throws: an entry that is refused is dropped and
 * reported in `warnings`; ids that name no profile are dropped.
 */
export declare function resolveLoginRouting(input: LoginRoutingInput, profileIds: readonly string[]): ResolvedLoginRouting;
/** The pacing of a platform: its own entry, else the default. */
export declare function rateFor(routing: ResolvedLoginRouting, platform: string): SiteRate;
/** How long a "needs login" seen by a search or a check keeps a candidate out of the plan. */
export declare const NEEDS_LOGIN_SKIP_MS: number;
/** A "unknown" or "unverified" state is looked at again by a quick check after this long. */
export declare const PROBE_RECHECK_MS: number;
/** A search that worked this recently makes a quick check pointless. */
export declare const PROBE_FRESH_OK_MS: number;
/** The id of the implicit candidate: no login profile serves the platform, so OpenCLI's own default Chrome profile is used. Never a configured profile id (those cannot contain `@`). */
export declare const IMPLICIT_PROFILE_ID = "@default";
export declare const IMPLICIT_PROFILE_LABEL = "OpenCLI \u9ED8\u8BA4";
export interface LoginPlanCandidate {
    id: string;
    label: string;
    opencliProfile?: string;
    /** No login profile serves this platform: OpenCLI's own default Chrome profile, no --profile; only for kept tabs and pacing, never probed or reported. */
    implicit?: true;
    skip?: {
        reason: 'disconnected' | 'needs_login';
        since?: string;
    };
    /** Stands for a scope in which no profile exists: always skipped, and the only candidate. Nothing may be searched with. */
    missing?: true;
    /** The caller should run `loginProbe` for this candidate before searching (never set together with `skip`). */
    probe?: true;
}
export interface LoginPlan {
    /** `single` = the platform has no strategy: the profile the M1 rule picks. */
    mode: 'fixed' | 'failover' | 'single';
    /** In the order to try; empty when no profile is configured. */
    candidates: LoginPlanCandidate[];
    scope: {
        source: 'user' | 'model' | 'none';
        profiles: string[]; /** Ids the model gave that were not used (outside the user's scope, or unknown). */
        ignored?: string[];
    };
    /** Whether warm tabs are on (`warmTabs.enabled`). */
    warm: boolean;
    note?: string;
}
export interface PlanFacts {
    profiles: ResolvedLoginProfiles;
    routing: ResolvedLoginRouting;
    platform: string;
    /** The scope the model asked for (not trusted: unknown ids and ids outside the user's scope are ignored). */
    modelScope?: unknown;
    connected: (profile: string) => Connected;
    /** The state a search or check last saw for (profile, platform, search). */
    lastSearch: (profile: string) => {
        state: string;
        at: string;
        lastOkAt?: string;
        probedAt?: string;
    } | undefined;
    now: number;
    /** Whether a quick check can be asked for at all: OpenCLI is on and the site is not known (this run) to have no quick check. */
    probeable?: boolean;
}
/** Whether a candidate with this last-seen row should be quick-checked before a search. */
export declare function needsProbe(seen: {
    state: string;
    at: string;
    lastOkAt?: string;
    probedAt?: string;
} | undefined, now: number): boolean;
export declare function buildLoginPlan(facts: PlanFacts): LoginPlan;
