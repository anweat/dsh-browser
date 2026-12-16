/**
 * Warm-tab release. A search through OpenCLI with `--site-session persistent` keeps its tab ("warm") so the next
 * search on that site starts at once. A tab that nobody uses for a while is closed again: after `idleSeconds` without
 * a turn the daemon is asked to `close-window` for the session `site:<site>` of that Chrome profile.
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
    /** The contextId of a login profile, when it can be told (read when the release is sent). */
    contextOf: (profile: string) => Promise<string | undefined> | string | undefined;
    /** Whether the login profile is still configured: without it, the release would go to OpenCLI's default profile. */
    known: (profile: string) => boolean;
    siteName?: (platform: string) => string;
    log?: (message: string) => void;
}
export declare class WarmTabs {
    private readonly options;
    private readonly entries;
    private readonly clock;
    private seq;
    constructor(options: WarmTabsOptions);
    private key;
    /** A turn began: the session is in use, so its idle timer stops. */
    started(profile: string, platform: string): void;
    /** A turn ended: the idle timer starts over. */
    ended(profile: string, platform: string): void;
    private idle;
    /** Release every session that was used (the service is closing). */
    releaseAll(): Promise<void>;
    /** `taken`: whether a new turn has the session again, asked right before the command is sent. */
    private release;
    /** Stop all idle timers without releasing anything. */
    dispose(): void;
}
