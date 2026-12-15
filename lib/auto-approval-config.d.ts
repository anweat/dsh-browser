/**
 * Configuration of the two opt-in ways a `script.evaluate` call may run without a prompt: `evaluateGrants` (an exact
 * session + origin list) and `autoReview` (a model judges the call first). Both are read from the profile config file
 * only: neither key is `.volatile()`, so the settings card cannot write them, and no browser action can either.
 *
 * A value that cannot be used is dropped and reported; it never widens anything, so the call asks as before. The
 * warnings name the entry by position and never repeat its text, which may hold an account in a pasted URL.
 * @module dsh-browser/auto-approval-config
 */
/** One operator grant: this DSH session may run `script.evaluate` on this origin unasked. */
export interface EvaluateGrant {
    /** Exact DSH session id. */
    session: string;
    /** Exact origin: scheme + host + port. */
    origin: string;
}
export interface AutoReviewInput {
    enabled?: boolean;
    /** How long one review may take before the call falls back to asking the user, 1000-120000 ms. Default 30000. */
    timeoutMs?: number;
    /** How long a passed review is reused for the same session, origin, action, script and task, 0-3600000 ms (0 = never). Default 600000. */
    reuseMs?: number;
}
export interface AutoReviewPolicy {
    enabled: boolean;
    timeoutMs: number;
    reuseMs: number;
}
/** The http(s) origin of a URL text; undefined for anything else (about:blank, file:, an unreadable URL). */
export declare function httpOrigin(url: unknown): string | undefined;
export declare function resolveEvaluateGrants(value: unknown): {
    grants: EvaluateGrant[];
    warnings: string[];
};
export declare function resolveAutoReview(value: unknown): {
    policy: AutoReviewPolicy;
    warnings: string[];
};
