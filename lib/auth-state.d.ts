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
}
/** `kept`: the context had no usable cookie left, or the merge would have left none, so the file's cookies were kept. */
export type WriteBackOutcome = 'written' | 'unchanged' | 'kept';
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
    }[];
}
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
 * origin that has localStorage, so an origin missing from `current` was cleared.
 */
export declare function computeDelta(baseline: StorageState, current: StorageState, now?: number): StateDelta;
/** The file's content with a delta merged in; everything the delta does not name (other domains, expired cookies, IndexedDB) is carried over. */
export declare function applyDelta(file: Record<string, unknown> | undefined, delta: StateDelta, yields?: boolean, now?: number): Record<string, unknown>;
/**
 * Merge what a closing context changed into its state file.
 *
 * A good login is not given up (`kept`): when the file has usable cookies for the profile's domains and either the
 * context has none left (it was logged out, wiped, or bounced to a login page) or the merge would leave none (two
 * sessions each dropped a part), the file's cookies stay and only new localStorage keys are added. Otherwise all changes
 * are merged. Nothing is written when nothing changed. A file that does not exist yet is created; one that cannot be
 * read as a storageState is left as it is, and so is its backup. `overtaken`: a context that ended later has been saved
 * already; what it changed stands.
 */
export declare function writeBackState(file: string, domains: readonly string[], baseline: StorageState, current: StorageState, overtaken?: boolean): WriteBackOutcome;
/**
 * {@link writeBackState}, retried for up to two seconds on Windows while the file is busy. Each try merges into the file
 * as it is then, after `check`, which throws when the save is no longer wanted and says whether it has been overtaken.
 */
export declare function writeBackStateWithRetry(file: string, domains: readonly string[], baseline: StorageState, current: StorageState, check?: () => boolean): Promise<WriteBackOutcome>;
export {};
