/**
 * What the plugin has seen of each login profile's logins: one row per profile, platform and action, written when a
 * platform search (through the service's `reportLoginOutcome`) or the user's own "check" button finds something out.
 *
 * The file holds states and times only: never an account name, identity, cookie or page text. It lives in the plugin's
 * data directory as `login-status.json`, is written atomically (temporary file, then rename; on Windows the rename is
 * retried while another process has the file open), and a write that fails is logged and never reaches the caller. Another process (or the plugin before a reload) may write the same file, so every write keeps the
 * rows of the file that are newer than its own.
 * @module dsh-browser/login-status
 */
/** Seams for the write (tests inject them); the defaults are the real file system and clock. */
export interface WriteIo {
    rename?: (from: string, to: string) => void | Promise<void>;
    sleep?: (ms: number) => Promise<void>;
    platform?: NodeJS.Platform;
}
/** `read` is only recorded for internal platforms (`auth:<login file>` profiles); OpenCLI profiles only have `search`. */
export type LoginAction = 'search' | 'read';
export type LoginState = 'ready' | 'needs_login' | 'unverified' | 'blocked' | 'unknown';
export type LoginOutcome = 'ok' | 'needs_login' | 'empty_unconfirmed' | 'blocked' | 'rate_limited' | 'profile_disconnected' | 'error';
export interface LoginStatusRow {
    platform: string;
    action: LoginAction;
    state: LoginState;
    /** `observed`: a real search saw it; `checked`: the user pressed "check" (or finished a login); `probed`: the quick cookie check before a search. */
    evidence: 'observed' | 'checked' | 'probed';
    at: string;
    lastOkAt?: string;
    /** When a quick check (`auth status`) last looked, whatever it found. */
    probedAt?: string;
    code?: string;
}
export declare const LOGIN_OUTCOMES: readonly LoginOutcome[];
export declare const LOGIN_ACTIONS: readonly LoginAction[];
export declare const MAX_STATUS_ROWS = 2000;
export interface LoginStatusStoreOptions {
    file: string;
    now?: () => Date;
    log?: (message: string) => void;
    maxRows?: number;
    io?: WriteIo;
    /** 0 writes at once (tests); the default debounces bursts of outcomes into one write. */
    delayMs?: number;
}
export declare class LoginStatusStore {
    private readonly options;
    private readonly rows;
    private timer?;
    private writing;
    private dirty;
    private badKept;
    constructor(options: LoginStatusStoreOptions);
    private now;
    private log;
    private load;
    /** Take the file's rows over where this store has none or an older one. Throws when it is not a login status file. */
    private take;
    /** Keep the corrupt file once as `.bad` (a second corrupt file does not replace the first). */
    private keepBad;
    /** Record what one operation found. Unknown input is ignored; this never throws. */
    report(input: {
        profile: string;
        platform: string;
        action: LoginAction;
        outcome: LoginOutcome;
        code?: string;
    }, evidence?: 'observed' | 'checked'): void;
    /**
     * Record what a quick check (`auth status`, cookies only) found. Never throws.
     * - `not_logged_in`: the state becomes `needs_login`, evidence `probed`.
     * - `cookie_present`: the cookies are there, which does not prove a login works. A `ready` (or `blocked`) row keeps
     *   its state and only gets `probedAt`; any other row, or none, becomes `unverified`.
     * - `error`: the state is kept (unknown without a row), the code is set, and `probedAt` is set so a failing check is
     *   not repeated before every search.
     */
    probed(input: {
        profile: string;
        platform: string;
        result: 'not_logged_in' | 'cookie_present' | 'error';
        code?: string;
    }): void;
    /** One row, for the plan. */
    rowOf(profile: string, platform: string, action?: LoginAction): LoginStatusRow | undefined;
    private trim;
    /** The rows of one profile, newest platform order as stored (callers sort for display). */
    rowsFor(profile: string): LoginStatusRow[];
    /** The rows of every profile whose name starts with `prefix` (callers sort for display). */
    rowsWithPrefix(prefix: string): (LoginStatusRow & {
        profile: string;
    })[];
    size(): number;
    private schedule;
    /** Write now (serialized after any write in flight). Resolves when the file is up to date; never rejects. */
    flush(): Promise<void>;
    private write;
    /** Stop the debounce timer and write what is pending. */
    close(): Promise<void>;
}
