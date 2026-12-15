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
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { httpOrigin } from "./auto-approval-config.js";
import { MAX_TASK_CHARS, REVIEW_FAILURES, REVIEW_REASONS, ReviewDeadline, review, userTask } from "./auto-review.js";
/** The only action either way covers. */
export const AUTO_APPROVED_ACTION = 'script.evaluate';
const MAX_LOG_BYTES = 1_000_000;
const RECENT = 50;
const MAX_REUSE_ENTRIES = 200;
/**
 * Scripts the review never sees, because they name credentials or browser storage, or use a common way to hide a name.
 * It is a cheap first filter, not a proof: the reviewer is told to refuse the same things.
 */
const HELD_BACK = [
    /cookie|localStorage|sessionStorage|indexedDB|password|passwd|credential|authorization|token/i,
    /\beval\b|\bFunction\b|\batob\b|fromCharCode|\\x[\dA-Fa-f]{2}|\\u[\dA-Fa-f{]/,
];
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const failed = (reason) => ({ result: { pass: false, reason }, reused: false });
function sessionIdOf(agent) {
    const live = agent;
    return [live?.session?.id, live?.id].find((id) => typeof id === 'string' && id !== '');
}
export class AutoApproval {
    deps;
    approved = new WeakMap();
    /** Passed reviews and when they expire. Memory only: a restart forgets them. */
    passed = new Map();
    recent = [];
    lifecycle = new AbortController();
    constructor(deps) {
        this.deps = deps;
    }
    /** Stop running reviews; their calls fall back to asking. */
    dispose() { this.lifecycle.abort(); }
    /** Decide what becomes of an `ask`. Returns the same decision, the same with a note for the user, or an allow. */
    async resolve(exec, action, args, ask) {
        const { grants, autoReview } = this.deps;
        if (action !== AUTO_APPROVED_ACTION || (grants.length === 0 && !autoReview.enabled))
            return ask;
        const session = sessionIdOf(exec.agent);
        const script = args?.expression;
        if (!session || typeof script !== 'string')
            return ask;
        let live;
        let origin;
        let policy;
        try {
            // Taken once, before anything waits: whatever is decided is decided for this page.
            live = this.deps.livePage(session);
            origin = httpOrigin(live?.url);
            policy = this.deps.approvalPolicy(exec.agent);
        }
        catch {
            return ask;
        }
        if (!live || !origin || policy !== 'ask')
            return ask;
        const { page } = live;
        if (grants.some(grant => grant.session === session && grant.origin === origin)) {
            return this.allow(exec, page, { session, origin, action, by: 'grant', reason: 'matches an evaluateGrants entry' }) ?? ask;
        }
        if (!autoReview.enabled)
            return ask;
        const noted = (reason) => ({ kind: 'ask', reason: `${ask.reason}. Not approved automatically: ${reason}` });
        // Using a saved login, and anything about credentials, stays the user's decision.
        if (this.deps.usesSavedLogin(session))
            return noted('the page uses a saved login');
        if (HELD_BACK.some(rule => rule.test(script)))
            return noted('the script mentions credentials or storage, or hides a name');
        const { result, reused } = await this.reviewed(exec, session, origin, action, script);
        const record = { session, origin, action, by: reused ? 'review-reused' : 'review', reason: result.reason };
        // The review takes seconds. What would have kept the call from being reviewed may be true by now.
        if (result.pass) {
            try {
                policy = this.deps.approvalPolicy(exec.agent);
            }
            catch {
                return ask;
            }
            if (policy !== 'ask')
                return ask;
        }
        if (result.pass && this.deps.usesSavedLogin(session)) {
            this.record({ ...record, outcome: 'asked', reason: 'the page uses a saved login' });
            return noted('the page uses a saved login');
        }
        if (result.pass)
            return this.allow(exec, page, record) ?? noted('the approval record could not be written');
        this.record({ ...record, outcome: 'asked' });
        return noted(({ ...REVIEW_REASONS, ...REVIEW_FAILURES })[result.reason]);
    }
    /** The origin an automatically allowed call is bound to; undefined for every other call. */
    originFor(exec) {
        return typeof exec === 'object' && exec !== null ? this.approved.get(exec) : undefined;
    }
    /** What `inspect.policy` shows. Undefined while both ways are off. A session reads other sessions' ids as such, like the policy audit. */
    report(viewer) {
        const { grants, autoReview, logFile } = this.deps;
        if (grants.length === 0 && !autoReview.enabled)
            return undefined;
        const mask = (entry) => entry.session === viewer ? entry : { ...entry, session: 'another session' };
        return {
            action: AUTO_APPROVED_ACTION,
            evaluateGrants: grants.map(mask),
            autoReview,
            recent: this.recent.slice(-10).map(mask),
            logFile,
            note: 'Set by the operator in the profile config file; no browser action can change it.',
        };
    }
    async reviewed(exec, session, origin, action, script) {
        const live = exec.agent?.session;
        const llm = this.deps.llm();
        if (!llm || !live)
            return failed('no_model');
        const { timeoutMs, reuseMs } = this.deps.autoReview;
        // Started before the session log is read: the read and the model call share the limit, and a cancel ends either.
        const deadline = new ReviewDeadline(timeoutMs, exec.signal ? [exec.signal, this.lifecycle.signal] : [this.lifecycle.signal]);
        try {
            return await this.reviewWithin(deadline, llm, live, { session, origin, action, script, reuseMs });
        }
        finally {
            deadline.release();
        }
    }
    async reviewWithin(deadline, llm, live, call) {
        const { session, origin, action, script, reuseMs } = call;
        let task;
        try {
            task = await deadline.race(userTask(live));
        }
        catch {
            return failed(deadline.stopped() ?? 'error');
        }
        if (!task)
            return failed('no_task');
        if (task.reduce((sum, text) => sum + text.length, 0) > MAX_TASK_CHARS)
            return failed('task_too_long');
        // The script and the user's messages are part of the key: a changed script, or anything new the user says, is reviewed again.
        const key = JSON.stringify([session, origin, action, sha256(script), sha256(JSON.stringify(task))]);
        const now = this.deps.now ?? Date.now;
        if ((this.passed.get(key) ?? 0) > now())
            return { result: { pass: true, reason: 'needed_for_task' }, reused: true };
        this.passed.delete(key);
        const result = await review({ llm, session: live, task, action, origin, script, deadline });
        if (result.pass && reuseMs > 0) {
            this.passed.set(key, now() + reuseMs);
            if (this.passed.size > MAX_REUSE_ENTRIES)
                this.passed.delete(this.passed.keys().next().value);
        }
        return { result, reused: false };
    }
    allow(exec, page, entry) {
        if (!this.record({ ...entry, outcome: 'allowed' }))
            return undefined;
        this.approved.set(exec, {
            origin: entry.origin, page,
            blocked: () => { this.record({ ...entry, outcome: 'blocked', reason: 'the page left the approved origin or was replaced' }); },
        });
        return { kind: 'allow' };
    }
    record(entry) {
        const { session, origin, action, by, outcome, reason } = entry;
        const record = { at: new Date((this.deps.now ?? Date.now)()).toISOString(), session, origin, action, by, outcome, reason };
        const file = this.deps.logFile;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            // One older file is kept, so the record stays bounded.
            if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG_BYTES)
                fs.renameSync(file, file + '.1');
            fs.appendFileSync(file, JSON.stringify(record) + '\n', { mode: 0o600 });
        }
        catch {
            return false;
        }
        this.recent.push(record);
        if (this.recent.length > RECENT)
            this.recent.shift();
        return true;
    }
}
//# sourceMappingURL=auto-approval.js.map