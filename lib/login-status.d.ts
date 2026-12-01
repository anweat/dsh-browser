/**
 * What the plugin has seen of each login profile's logins: one row per profile, platform and action, written when a
 * platform search (through the service's `reportLoginOutcome`) or the user's own "check" button finds something out.
 *
 * The file holds states and times only: never an account name, identity, cookie or page text. It lives in the plugin's
 * data directory as `login-status.json`, is written atomically (temporary file, then rename; on Windows the rename is
 * retried like the login state files), and a write that fails is logged and never reaches the caller.
 * @module dsh-browser/login-status
 */
import { type WriteIo } from './auth-state.ts';
export type LoginAction = 'search';
export type LoginState = 'ready' | 'needs_login' | 'unverified' | 'blocked' | 'unknown';
export type LoginOutcome = 'ok' | 'needs_login' | 'empty_unconfirmed' | 'blocked' | 'rate_limited' | 'profile_disconnected' | 'error';
export interface LoginStatusRow {
    platform: string;
    action: LoginAction;
    state: LoginState;
    /** `observed`: a real search saw it; `checked`: the user pressed "check". */
    evidence: 'observed' | 'checked';
    at: string;
    lastOkAt?: string;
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
    private trim;
    /** The rows of one profile, newest platform order as stored (callers sort for display). */
    rowsFor(profile: string): LoginStatusRow[];
    size(): number;
    private schedule;
    /** Write now (serialized after any write in flight). Resolves when the file is up to date; never rejects. */
    flush(): Promise<void>;
    private write;
    /** Stop the debounce timer and write what is pending. */
    close(): Promise<void>;
}
