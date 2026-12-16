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
import type { FetchLike } from './login-connectivity.ts';
import { type TurnClock } from './site-turns.ts';
export declare const DAEMON_COMMAND_URL = "http://127.0.0.1:19825/command";
/**
 * One POST to the OpenCLI daemon's `/command`: the one HTTP path both the warm-tab release and the login page use.
 * Resolves with the HTTP verdict and the JSON body (undefined when it is not JSON); rejects on a network error, on the
 * time limit, or when `signal` aborts. The timeout also bounds a fetch that ignores its signal.
 */
export declare function postDaemonCommand(fetcher: FetchLike | undefined, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<{
    ok: boolean;
    data: unknown;
}>;
/** Platforms whose OpenCLI site name differs from the platform id (none today). */
export declare const SITE_NAMES: Readonly<Record<string, string>>;
export declare const siteOf: (platform: string) => string;
export interface WarmTabsOptions {
    clock?: TurnClock;
    fetch?: FetchLike;
    /** Whether the idle release applies at all: OpenCLI is on and `warmTabs.enabled`. Read at each turn start/end. */
    enabled: () => boolean;
    /** Whether OpenCLI is on: checked again when the release is about to be sent. */
    opencliOn: () => boolean;
    idleSeconds: () => number;
    /** The contextId a login profile stands for now, without waiting. Undefined only for OpenCLI's default Chrome profile, when nothing tells which one that is yet. */
    contextOf: (profile: string) => string | undefined;
    /** The same for the default Chrome profile, asked after a turn (the daemon runs by then). Undefined when it still cannot be told. */
    defaultContext: () => Promise<string | undefined>;
    /** Whether a login profile is configured when its turn starts: the tab of an unknown one could only be taken for the default's. */
    known: (profile: string) => boolean;
    siteName?: (platform: string) => string;
    log?: (message: string) => void;
}
export declare class WarmTabs {
    private readonly options;
    private readonly tabs;
    /** The tab each running turn uses. */
    private readonly running;
    private readonly clock;
    private seq;
    constructor(options: WarmTabsOptions);
    private key;
    private stopTimer;
    /** A turn began: the tab is in use, so its idle timer stops. */
    started(profile: string, platform: string): void;
    /** A turn ended: the idle timer starts over. */
    ended(profile: string, platform: string): void;
    private idle;
    /** Release every tab that was used (the service is closing). */
    releaseAll(): Promise<void>;
    private release;
    /** Stop all idle timers without releasing anything. */
    dispose(): void;
}
