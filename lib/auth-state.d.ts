/**
 * Write-back of a `persistState` auth profile's storageState file.
 *
 * Several sessions can hold a context made from the same file, so a closing context never saves its whole state over
 * it. What is written is the context's DELTA (what it changed against the state it was given) merged into the file as it
 * is now. Reading, merging and writing happen in one synchronous step, so two contexts of this process cannot
 * interleave; another process that writes the same file in those milliseconds can still be overwritten.
 *
 * Errors thrown here carry no path, cookie name or cookie value.
 * @module dsh-browser/auth-state
 */
export interface StorageCookie {
    name: string;
    value: string;
    domain: string;
    path?: string;
    expires?: number;
    partitionKey?: unknown;
    [key: string]: unknown;
}
export interface StorageOrigin {
    origin: string;
    localStorage?: {
        name: string;
        value: string;
    }[];
    indexedDB?: unknown[];
    [key: string]: unknown;
}
export interface StorageState {
    cookies: StorageCookie[];
    origins: StorageOrigin[];
    /** Set on a context's state that was read with its IndexedDB. Without it, databases that are missing here say nothing about the file's. */
    databasesRead?: boolean;
    /** Set when this state is that of a failed operation: a database only replaces the file's when it still holds every record the file has by then. */
    keepRecords?: boolean;
}
/** `kept`: the context had no usable cookie left, or the merge would have left none, so the file's cookies were kept. */
export type WriteBackOutcome = 'written' | 'unchanged' | 'kept';
/**
 * Who changed an entry last, for saves of one file that overlap: per entry, the turn of the save that last changed
 * (or deleted) its value, and of the one that last renewed it without changing the value (a cookie's expiry).
 */
export type SaveLedger = Map<string, {
    changed: number;
    renewed: number;
}>;
/** One save's place: contexts that ended later have a higher `order`. */
export interface SaveTurn {
    order: number;
    ledger: SaveLedger;
}
interface Change<T> {
    key: string;
    before?: T;
    after?: T;
}
export interface StateDelta {
    cookies: Change<StorageCookie>[];
    origins: {
        origin: string;
        entries: Change<string>[];
        databases: Change<unknown>[];
    }[];
    keepRecords?: boolean;
}
/** Cookie identity: name, domain, path and partition. The leading dot of a domain matters (host-only vs domain cookie). */
export declare function cookieKey(cookie: StorageCookie): string;
/** The part of a state a profile may see: cookies and origins of its allowed domains. */
export declare function scopeState(state: {
    cookies?: unknown;
    origins?: unknown;
} | undefined, domains: readonly string[]): StorageState;
/** Read a state file; undefined when it does not exist. The error names neither the path nor the content (JSON.parse would quote it). */
export declare function readStateFile(file: string): Record<string, unknown> | undefined;
export declare class StateFileError extends Error {
    readonly code?: string;
    constructor(problem: string, code?: string);
}
/**
 * What a context changed. `baseline` is what it really loaded (an expired cookie of the file is not in it), both sides
 * cut to the profile's domains. A cookie that merely ran out meanwhile is not a deletion. Playwright reports every
 * origin that has localStorage, so an origin missing from `current` was cleared. IndexedDB goes by whole databases, and
 * only when the context's was read (`databasesRead`).
 */
export declare function computeDelta(baseline: StorageState, current: StorageState, now?: number): StateDelta;
interface Applied {
    entry: string;
    renewal: boolean;
}
/** The file's content with a delta merged in; everything the delta does not name (other domains, expired cookies, databases that were not read) is carried over. */
export declare function applyDelta(file: Record<string, unknown> | undefined, delta: StateDelta, turn?: SaveTurn, done?: Applied[]): Record<string, unknown>;
/**
 * Merge what a closing context changed into its state file.
 *
 * A good login is not given up (`kept`): when the file has usable cookies for the profile's domains and either the
 * context has none left (it was logged out, wiped, or bounced to a login page) or the merge would leave none (two
 * sessions each dropped a part), the file's cookies stay and only new localStorage keys are added. Otherwise all changes
 * are merged. Nothing is written when nothing changed. A file that does not exist yet is created; one that cannot be
 * read as a storageState is left as it is, and so is its backup. `turn` is read
 * and updated here, in one step with the write: nothing can run between the two.
 */
export declare function writeBackState(file: string, domains: readonly string[], baseline: StorageState, current: StorageState, turn?: SaveTurn): WriteBackOutcome;
export declare const databaseName: (database: unknown) => string;
/**
 * Whether `after` may lack a record that `before` has. Goes by the records' keys: a deleted record and a new one leave
 * the count as it was. A record whose key cannot be told counts as lost, unless the same record is there unchanged.
 */
export declare function lostRecords(before: unknown, after: unknown): boolean;
/**
 * {@link writeBackState}, retried for up to two seconds on Windows while the file is busy. Each try merges into the file
 * as it is then, after `check`, which throws when the save is no longer wanted.
 */
export declare function writeBackStateWithRetry(file: string, domains: readonly string[], baseline: StorageState, current: StorageState, opts?: {
    turn?: SaveTurn;
    check?: () => void;
}): Promise<WriteBackOutcome>;
/** Above this, the IndexedDB of a context is not saved; what the file holds stays. */
export declare const INDEXEDDB_LIMIT_BYTES: number;
/** The state of a context with its IndexedDB, or without it when the browser cannot give it or it is too large. */
export declare function readContextState(context: {
    storageState(options?: {
        indexedDB?: boolean;
    }): Promise<unknown>;
}): Promise<{
    state: {
        cookies?: unknown;
        origins?: unknown;
    };
    databasesRead: boolean;
}>;
export {};
