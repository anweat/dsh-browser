/**
 * Turns an `ask` for `script.evaluate` into an allow when the operator opted in: by an exact `evaluateGrants` entry, or
 * by a passed `autoReview`. It only ever sees an `ask`; a `deny` never reaches it, and whatever does not clearly match
 * leaves the `ask` as it was.
 *
 * An allowed call is bound to the page and the origin that were checked, as they were when the check began: `originFor`
 * hands both to the executor, which runs the script only in that page, in a document of that origin (see `BrowserService.evaluate`).
 *
 * Every automatic decision is written to `auto-approval.jsonl` in the plugin data directory before the call runs. If
 * the record cannot be written, the call asks.
 * @module dsh-browser/auto-approval
 */
import type { BrowserPolicyDecision } from './approval-policy.ts';
import { type AutoReviewPolicy, type EvaluateGrant } from './auto-approval-config.ts';
import { type ReviewLlm } from './auto-review.ts';
/** The only action either way covers. */
export declare const AUTO_APPROVED_ACTION = "script.evaluate";
export interface AutoApprovalRecord {
    at: string;
    session: string;
    origin: string;
    action: string;
    /** `grant`: an evaluateGrants entry; `review`: a model answer; `review-reused`: an earlier passed answer. */
    by: 'grant' | 'review' | 'review-reused';
    /** `blocked`: allowed, then not run because the page had left the origin. */
    outcome: 'allowed' | 'asked' | 'blocked';
    reason: string;
}
export interface AutoApprovalDeps {
    grants: readonly EvaluateGrant[];
    autoReview: AutoReviewPolicy;
    /** Append-only record file. */
    logFile: string;
    /** The session's live page: the object itself, which tells it from any later one, and its URL if that can be read. Must not create anything. */
    livePage(session: string): {
        page: unknown;
        url?: string;
    } | undefined;
    /** Whether the session's page holds a saved login state (an auth profile or the global state file). */
    usesSavedLogin(session: string): boolean;
    llm(): ReviewLlm | undefined;
    /** The session's DSH approval policy. Anything but `ask` already refuses the call, so nothing here applies. */
    approvalPolicy(agent: unknown): unknown;
    now?(): number;
}
/** A pending call as the Host hook sees it. */
export interface PendingCall {
    agent?: unknown;
    signal?: AbortSignal;
}
/** What the executor needs to hold an automatic approval to its origin. */
export interface ApprovedOrigin {
    origin: string; /** The page that was open when the check began. */
    page: unknown;
    blocked(): void;
}
export declare class AutoApproval {
    private readonly deps;
    private readonly approved;
    /** Passed reviews and when they expire. Memory only: a restart forgets them. */
    private readonly passed;
    private readonly recent;
    private readonly lifecycle;
    constructor(deps: AutoApprovalDeps);
    /** Stop running reviews; their calls fall back to asking. */
    dispose(): void;
    /** Decide what becomes of an `ask`. Returns the same decision, the same with a note for the user, or an allow. */
    resolve(exec: PendingCall, action: string, args: unknown, ask: Extract<BrowserPolicyDecision, {
        kind: 'ask';
    }>): Promise<BrowserPolicyDecision>;
    /** The origin an automatically allowed call is bound to; undefined for every other call. */
    originFor(exec: unknown): ApprovedOrigin | undefined;
    /** What `inspect.policy` shows. Undefined while both ways are off. A session reads other sessions' ids as such, like the policy audit. */
    report(viewer: string): Record<string, unknown> | undefined;
    private reviewed;
    private reviewWithin;
    private allow;
    private record;
}
