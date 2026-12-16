/**
 * One-off operations (render, snapshot, searchPage, scripts, isolated recipes) on a `persistState` login file.
 *
 * Two things the merge in auth-state.ts cannot do on its own. A site that hands out one-time tokens revokes the login
 * when two operations start from the same one, so these operations take turns per file ({@link StateQueue}). And what a
 * site answers when it refuses a request is not what the login looks like, so the answer decides how much of the
 * context's state may reach the file ({@link AnswerRecord}). Interactive sessions do neither: they are long-lived, and a
 * person may log out on purpose.
 * @module dsh-browser/state-use
 */
import { type StorageState } from './auth-state.ts';
import { Lease } from './lease.ts';
import { type SearchPageState } from './search-signals.ts';
/**
 * One key per state file, however its path is spelled: the real path, or the directory's when the file does not exist
 * yet. `realpathSync.native` because the JS version keeps the spelling it was given on Windows (case, 8.3 names) and on
 * case-insensitive macOS volumes. On Windows the key is case-folded too; elsewhere a volume may be case-sensitive.
 */
export declare function stateFileKey(file: string, platform?: NodeJS.Platform): string;
/** Turns on state files, first come first served per key. */
export declare class StateQueue {
    private readonly tails;
    /**
     * Wait for the turn on `key`, at most `waitMs`; the caller calls what it gets back when it is done with the file. One
     * that leaves early (cancelled, timed out, its `lease` ended) gives up only its own place: those behind it go on
     * waiting for those in front of it.
     */
    take(key: string, lease: Lease, waitMs: number, busy: () => Error): Promise<() => void>;
    /** Number of files in use or waited for (tests). */
    get size(): number;
}
/**
 * What the site's answer means for the login state.
 * - `normal`: save what changed. With `wall` the page asked for a login or a captcha: if the context also lost cookies, it is `refused`.
 * - `refused`: the site did not accept the login (401, 403, a jump to a login address, a login or captcha verdict of a search). Nothing is saved.
 * - `failed`: a temporary failure, or the operation did not finish. The site may have handed out a new token before that,
 *   and then the old one is void, so new values are saved; what disappeared is not deleted from the file.
 */
export type AnswerNote = {
    kind: 'normal';
    wall?: boolean;
} | {
    kind: 'refused' | 'failed';
    reason: string;
};
/**
 * What the site answered during one one-off operation, collected while it runs. Everything that can tell something about
 * the login reports here at the moment it is known: every main document the page receives, where the page ended up, the
 * verdict of a search. Nothing takes a stricter finding back, so neither a later page, nor results on an error page, nor
 * an error in our own code afterwards makes a refused answer look normal. Until {@link finish} the operation counts as broken off.
 */
export declare class AnswerRecord {
    private refused?;
    private failed?;
    private wall;
    private finished;
    private asked?;
    private at?;
    /** The operation is about to open `url` itself. */
    opening(url: string): void;
    /** A main document arrived. */
    document(status: number): void;
    /** The page is at `url` now, by whatever way. Only where it is last counts: a login form that led back to the site is a login that worked. */
    movedTo(url: string): void;
    add(note: AnswerNote): void;
    /** The operation ran to its end. */
    finish(): void;
    get note(): AnswerNote;
}
/** Whether a page that was opened at `asked` is at a login address now. One that was opened at a login address was not sent there. */
export declare function sentToLogin(asked: string, at: string): boolean;
/** What the HTTP status of a main document says about the login. */
export declare function answerOfStatus(status: number): AnswerNote;
export declare function answerOfSearch(state: SearchPageState): AnswerNote;
/** Whether a cookie the context started with is gone or blank. One that merely ran out meanwhile is not lost. */
export declare function lostCookies(baseline: StorageState, current: StorageState, now?: number): boolean;
/** `current` with everything it lost or blanked put back from `baseline`, so that only new values are left as changes. */
export declare function withoutLosses(baseline: StorageState, current: StorageState): StorageState;
