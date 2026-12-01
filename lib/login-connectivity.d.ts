/**
 * Whether the Chrome profile behind a login profile is connected to OpenCLI: a read-only look at the OpenCLI daemon's
 * `/status` and at OpenCLI's own alias file. Nothing is written, no site is visited and no `opencli` process is run.
 * @module dsh-browser/login-connectivity
 */
export declare const DAEMON_STATUS_URL = "http://127.0.0.1:19825/status";
export type Connected = 'yes' | 'no' | 'unknown';
export interface DaemonProfile {
    contextId: string;
    extensionConnected: boolean;
}
/** `undefined` profiles = the daemon could not be read. */
export interface DaemonView {
    profiles?: DaemonProfile[];
}
export interface AliasFile {
    aliases: Record<string, string>;
    defaultContextId?: string;
}
export type FetchLike = (url: string, init: {
    headers: Record<string, string>;
    signal: AbortSignal;
    method?: string;
    body?: string;
}) => Promise<{
    ok: boolean;
    json(): Promise<unknown>;
}>;
/** The daemon's profiles from its `/status` JSON: the `profiles` list (current) or the top-level pair (older daemons). */
export declare function parseDaemonStatus(body: unknown): DaemonProfile[] | undefined;
/** OpenCLI's alias file, read-only. Absent or garbage is "no aliases". */
export declare function readAliasFile(env?: NodeJS.ProcessEnv, home?: string): AliasFile;
/** The contextId an `opencliProfile` (alias or contextId; absent = the default) stands for, when it can be told. */
export declare function resolveContextId(opencliProfile: string | undefined, aliases: AliasFile, daemon: readonly DaemonProfile[] | undefined): string | undefined;
/** Whether a context is connected, and which contextId it was. */
export declare function connectivityOf(opencliProfile: string | undefined, aliases: AliasFile, daemon: readonly DaemonProfile[] | undefined): {
    connected: Connected;
    contextId?: string;
};
/** Reads the daemon at most once per 5 seconds. */
export declare class DaemonReader {
    private readonly options;
    private cached?;
    private pending?;
    constructor(options?: {
        fetch?: FetchLike;
        now?: () => number;
        url?: string;
        timeoutMs?: number;
    });
    /**
     * What is cached, without waiting: the view and how old it is, or undefined when nothing was read yet. A caller that
     * must not block (the login plan) uses this and calls {@link prime} to have it refreshed in the background.
     */
    peek(): {
        view: DaemonView;
        ageMs: number;
    } | undefined;
    /** Start a read in the background when the cache is cold or older than its lifetime. Never throws, never waits. */
    prime(): void;
    read(): Promise<DaemonView>;
    private fetchOnce;
}
