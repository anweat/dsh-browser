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
import { type LoginAction, type LoginOutcome, type LoginStatusRow } from './login-status.ts';
export interface LoginProfileView {
    id: string;
    label: string;
    opencliProfile?: string;
    platforms: string[];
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
}
export declare class LoginService {
    private readonly config;
    private readonly run;
    private readonly seams;
    private store?;
    private readonly daemon;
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
