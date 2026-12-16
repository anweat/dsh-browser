/**
 * BrowserService — the `browser` service provided by dsh-browser and injected
 * by consumers (web-search-pro).
 *
 * - Playwright (bundled chromium) is resolved from this plugin's own
 *   node_modules and launched lazily; the browser is reused for the plugin
 *   lifetime and disposed on unload.
 * - render / snapshot / searchResults are the drop-in replacements for
 *   web-search-pro's former PlaywrightManager (rules-aware page extraction and
 *   platform search-page list extraction run in the page itself).
 * - opencli(...) runs @jackwener/opencli when it is installed (optional, see deps.ts).
 * - The interactive surface (open/click/type/hover/setFiles/evaluate/scroll/read/screenshot/closePage)
 *   drives ONE persistent context+page, giving the model multi-step browsing.
 *
 * The page-side extractors are raw JS strings, not closures: tsx/esbuild would
 * inject a __name helper into compiled closures, which does not exist in the
 * page context. Strings pass through unevaluated. Regex escapes are written
 * doubled (\\s) so the evaluated page code sees a correct \s.
 * @module dsh-browser/browser-service
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { browserRuntimeCliPath, loadBrowserRuntime, opencliMajor, opencliMissingMessage, opencliSupport, runOpencli, runNode } from "./deps.js";
import { browserInstallAdvice, detectSystemBrowsers, planBrowser } from "./system-browser.js";
import { AuthProfileStore, hostAllowed } from "./auth-profiles.js";
import { StateFileError, readContextState, readStateFile, scopeState, writeBackStateWithRetry } from "./auth-state.js";
import { AnswerRecord, StateQueue, answerOfSearch, lostCookies, stateFileKey, withoutLosses } from "./state-use.js";
import { applyRuleSteps, resolveRulePack, rulePackMatches } from "./rule-packs.js";
import { runRecipe } from "./automation.js";
import { BUILTIN_SCRIPTS, builtinScript, executeUserscript, validateUserscript } from "./scripts.js";
import { configuredBrowserActions, configuredBrowserTools } from "./freedom.js";
import { describeOpencliError, filterOpencliCatalog, parseOpencliCatalog, parseOpencliCatalogPage, parseOpencliFailure, parseOpencliHelp } from "./opencli-catalog.js";
import { UsageGovernor } from "./usage-policy.js";
import { DEFAULT_SEARCH_TIMEOUT_MS, MAX_RESULTS, POLL_MS, SearchJudge, navigationFailure, normalizeSample, signalsExpression, landedUrl } from "./search-signals.js";
import { LoginService } from "./login-service.js";
import { PolicyOverlayStore, domainBase } from "./policy-overlay.js";
import { installDialogGuard } from "./dialogs.js";
import { Lease } from "./lease.js";
import { httpOrigin } from "./auto-approval-config.js";
import { OriginChangedError } from "./actions/errors.js";
import { TargetStaleError, resolveLocator, withStrictLocator } from "./locator.js";
import { SENSITIVE_NAME, SessionJournal } from "./journal.js";
import { describeScan, fitObservation, normalizeObserve, scanPage, scopeBase } from "./observe.js";
import { contextSources, describeContextOptions, differingContextOptions, effectiveContextOptions, resolveCallOptions, toPlaywrightOptions } from "./context-options.js";
import { DOWNLOAD_HISTORY_LIMIT, DownloadLimitError, claimDownloadPath, contentDispositionFilename, removeQuietly, resolveDownloadFilename, sanitizeDownloadName, streamToFile, temporaryDownloadPath, writeBufferToFile, } from "./downloads.js";
/**
 * How many sessions may hold a browser context+page at once. Past this, the
 * least-recently-used session is closed, so a long-lived profile cannot
 * accumulate contexts until the browser dies.
 */
const DEFAULT_MAX_SESSIONS = 8;
/** How long opening a profile waits for a closing session that is still saving the same login state. */
const WRITE_BACK_WAIT_MS = 5_000;
/** How long a one-off operation waits for those before it on the same login state file. */
const STATE_TURN_WAIT_MS = 60_000;
/** How long `close()` waits for login states being saved and pages being opened before it closes the browser anyway. */
const SHUTDOWN_WAIT_MS = 10_000;
function assertHttpUrl(url) {
    if (!['http:', 'https:'].includes(new URL(url).protocol))
        throw new Error('browser navigation requires an HTTP(S) URL');
}
/** `url` when it is an HTTP(S) address. */
function httpAddress(url) {
    try {
        return ['http:', 'https:'].includes(new URL(String(url)).protocol) ? String(url) : undefined;
    }
    catch {
        return undefined;
    }
}
/** Wait for all promises to settle, at most `ms`. Never rejects; false when the time ran out. */
async function settleWithin(promises, ms) {
    if (!promises.length)
        return true;
    let timer;
    const settled = await Promise.race([
        Promise.allSettled(promises).then(() => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); }),
    ]);
    clearTimeout(timer);
    return settled;
}
/** How long one look at a page may take: a script that never returns must not hold a login file. */
const PAGE_READ_MS = 5_000;
/** The same for reading the whole content of a page. */
const PAGE_CONTENT_MS = 30_000;
/** `page.evaluate` has no time limit of its own. */
const evaluateWithin = (page, expression, ms) => answerWithin(page.evaluate(expression), ms);
/** What a page was asked, or an error when it does not answer in time. */
async function answerWithin(asked, ms) {
    let timer;
    const read = Promise.resolve(asked);
    read.catch(() => { });
    try {
        return await Promise.race([read, new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('the page did not answer in time')), ms); })]);
    }
    finally {
        clearTimeout(timer);
    }
}
function downloadResult(record, requestedUrl) {
    return {
        id: record.id,
        url: requestedUrl,
        ...record.url !== redactCaptureUrl(requestedUrl) ? { finalUrl: record.url } : {},
        path: record.path,
        filename: path.basename(record.path),
        bytes: record.bytes,
        sha256: record.sha256,
        suggestedFilename: record.suggestedFilename,
        source: record.source,
    };
}
/** Rules-aware content extractor (runs in the page). */
const EXTRACTOR_FN = `(ruleList) => {
  const doc = document
  const title = doc.title ? doc.title.trim() : ''
  let host = ''
  try { host = location.hostname } catch (e) {}
  const norm = (h) => { const x = h.toLowerCase(); return x.startsWith('www.') ? x.slice(4) : x }
  let rule = null
  for (const r of ruleList) {
    const rh = norm(r.hostname)
    if (host === rh || host.endsWith('.' + rh)) rule = r
  }
  const pick = (selectors) => {
    for (const sel of selectors) {
      try {
        const el = doc.querySelector(sel)
        if (el && (el.textContent || '').trim().length > 40) return el
      } catch (e) {}
    }
    return null
  }
  const content = rule ? pick(rule.contentSelectors) : (pick(['article', 'main', '[role="main"]']) || doc.body)
  if (content && rule && rule.removeSelectors) {
    for (const sel of rule.removeSelectors) {
      try { content.querySelectorAll(sel).forEach((el) => el.remove()) } catch (e) {}
    }
  }
  const text = content ? (content.innerText || content.textContent || '') : ''
  return { title, text, html: doc.documentElement.outerHTML.slice(0, 2000000), usedRule: rule ? rule.hostname : null }
}`;
const CRAWL_EXTRACTOR = `(maxChars) => {
  const root = document.querySelector('article, main, [role="main"]') || document.body
  const text = ((root && (root.innerText || root.textContent)) || '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, maxChars)
  const links = []
  for (const anchor of document.querySelectorAll('a[href]')) {
    try {
      const url = new URL(anchor.href, location.href)
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !links.includes(url.href)) links.push(url.href)
      if (links.length >= 500) break
    } catch (e) {}
  }
  return { title: document.title || '', text, links }
}`;
function uid() {
    return crypto.randomUUID();
}
function capText(text, maxChars) {
    if (text.length <= maxChars)
        return text;
    return text.slice(0, maxChars) + '\n\n(Content truncated at ' + maxChars + ' characters.)';
}
function evaluateExtractor(page, rules) {
    return evaluateWithin(page, '(' + EXTRACTOR_FN + ')(' + JSON.stringify(rules) + ')', PAGE_CONTENT_MS);
}
function storageStateOptions(statePath, label, allowMissing = false) {
    if (!statePath)
        return {};
    if (!fs.existsSync(statePath)) {
        if (allowMissing)
            return {};
        throw new Error(`dsh-browser: ${label} storageState file does not exist`);
    }
    if (!fs.statSync(statePath).isFile())
        throw new Error(`dsh-browser: ${label} storageState path is not a file`);
    return { storageState: statePath };
}
function boundedString(value, label, max) {
    if (!value || value.length > max)
        throw new Error(`${label} must contain 1 to ${max} characters`);
    return value;
}
function boundedTimeout(value, label) {
    const resolved = value ?? 15_000;
    if (!Number.isFinite(resolved) || resolved < 1 || resolved > 30_000)
        throw new Error(`${label} must be between 1 and 30,000 ms`);
    return resolved;
}
function redactCaptureText(value, max = 2_000) {
    return value
        .replace(/\b(authorization|cookie|set-cookie|password|passwd|secret|token|api[-_]?key|session[-_]?id)\b\s*[:=]\s*([^\s,;]+)/gi, '$1=[redacted]')
        .slice(0, max);
}
function redactCaptureUrl(value) {
    try {
        const parsed = new URL(value);
        for (const key of [...parsed.searchParams.keys()]) {
            if (/token|key|auth|session|cookie|password|secret/i.test(key))
                parsed.searchParams.set(key, '[redacted]');
        }
        return parsed.toString().slice(0, 2_000);
    }
    catch {
        return redactCaptureText(value);
    }
}
/** The part of an action's options that concerns the call itself. */
const callOptions = ({ session, signal, deadlineAt }) => ({ session, signal, deadlineAt });
/** `ms`, or less when the caller's deadline is nearer. Ends a little before it, so that the action cannot outlast the report. */
function timeLeft(ms, opts) {
    return opts.deadlineAt === undefined ? ms : Math.max(1, Math.min(ms, opts.deadlineAt - Date.now() - 100));
}
/** Hosts of a recipe's goto steps. */
function gotoHosts(steps) {
    return steps.flatMap(step => {
        if (step?.type !== 'goto' || typeof step.url !== 'string')
            return [];
        try {
            return [new URL(step.url).hostname];
        }
        catch {
            return [];
        }
    });
}
function newSessionState(service) {
    return {
        lease: new Lease(service),
        pages: [],
        nextTarget: 1,
        generationClock: 0,
        downloads: [],
        nextDownload: 1,
        downloadJobs: new WeakMap(),
        captureConsole: false,
        captureNetwork: false,
        capturedConsole: [],
        capturedRequests: [],
        lastUsed: 0,
    };
}
/** Bucket for callers that carry no agent identity. */
const SHARED_SESSION = 'shared';
/**
 * Session key for a tool execution.
 *
 * `ToolExecution.agent` is documented as "the agent on whose behalf the call
 * runs (set by the agent loop)". Two session identities hang off it and BOTH are
 * the session, not the turn:
 *
 * - `agent.session.id` — the live `Agent` face exposes `readonly session:
 *   Session`, and `Session.id` is a `SessionId`. This is the path the
 *   automation-asset recorder already uses in production, so it is tried first.
 * - `agent.id` — the base `Agent` contract documents `readonly id: SessionId`
 *   as "Session-backed Agent identity". Used as a fallback.
 *
 * On DSH 0.2.0-rc.2 both are present and equal (the agent loop documents `id` as the
 * "shared agent/session identity"). `ToolExecution.agent` is typed as the base `Agent`,
 * whose only guaranteed member is `id`, so reading the live face first and the base
 * contract second is a type-level hedge rather than an old-host adaptation.
 *
 * A session therefore keeps ONE page across all of its turns, and two
 * concurrent sessions never share one. Calls carrying no agent at all
 * (automation-asset replays, non-agent dispatchers) land in one shared bucket,
 * which is the pre-existing single-session behaviour rather than a new hazard.
 */
export function sessionKeyFor(agent) {
    const live = agent?.session?.id;
    if (typeof live === 'string' && live)
        return `session:${live}`;
    const own = agent?.id;
    if (typeof own === 'string' && own)
        return `session:${own}`;
    return SHARED_SESSION;
}
/**
 * Run a script only if the page's document is of `origin`. The handle ties the check and the script to one JavaScript
 * context: a navigation in between destroys that context, so the script fails instead of running in the next document.
 */
async function evaluateOnOrigin(page, script, origin, check) {
    const document = await page.evaluateHandle('document');
    try {
        if (await document.evaluate('location.origin') !== origin)
            throw new OriginChangedError(origin);
        check();
        return await document.evaluate(script);
    }
    finally {
        await document.dispose().catch(() => { });
    }
}
/**
 * The key of the one method only the settings card's RPC may call (the login page opener). A symbol that is not
 * exported from the package entry, so the `browser` service other plugins hold has no method by that name.
 */
export const CARD_OPEN_LOGIN = Symbol('dsh-browser.card-open-login');
export class BrowserService {
    config;
    probe;
    browser;
    launching;
    /** Per-session interactive state. Replaces the former global activePage. */
    sessions = new Map();
    /** The tracked entry (target id, generation) of every page the service created. */
    pageEntries = new WeakMap();
    clock = 0;
    authProfiles;
    usageGovernor;
    /** The managed policy overlay merged over the configured authProfiles and usagePolicy (see policy-overlay.ts). */
    policyStore;
    opencliCatalogCache;
    opencliCatalogLoading;
    /** Commands whose rows came without arguments (OpenCLI 2.x): their `--help -f json` fills them in on demand. */
    opencliNeedsHelp = new Set();
    /** Per command: what `--help -f json` said (a failure is not remembered). */
    opencliHelpCache = new Map();
    /** How every context of this service was created and ended. */
    held = new WeakMap();
    /** The contexts that are not being ended yet, one-off ones included: `close()` has to save and close them. */
    contexts = new Set();
    /** Login states being saved. A save whose lease has ended writes nothing and reports nothing any more. */
    saves = new Map();
    /** Turns of one-off operations on a state file, from reading it until their own save is done. */
    stateTurns = new StateQueue();
    /** Order in which contexts were ended, and per state file which of its entries the saves under way have changed. */
    saveClock = 0;
    ledgers = new Map();
    /** Calls that open or navigate, those of sessions that are gone included; `close()` waits for them. */
    running = new Set();
    /** Ends at `close()`, with the lease of every session; a new one follows when the shutdown is done. */
    life = new Lease();
    shutdown;
    shutdownWaitMs = SHUTDOWN_WAIT_MS;
    writeBackWaitMs = WRITE_BACK_WAIT_MS;
    stateTurnWaitMs = STATE_TURN_WAIT_MS;
    /** Last save per auth profile id, for `runtime.status`. */
    lastWriteBack = new Map();
    /** Per-session exploration journals (see src/journal.ts). Released with the session, never written to disk. */
    journals = new Map();
    /** How many sessions may hold a context+page at once before LRU eviction. */
    sessionLimit;
    /** OpenCLI login profiles: which Chrome profile a platform runs in, and what was seen of its logins. */
    login;
    /**
     * `probe` replaces what the service reads from the machine (system browsers, file existence); tests use it, the
     * plugin never passes it.
     */
    constructor(config, probe = {}) {
        this.config = config;
        this.probe = probe;
        this.policyStore = new PolicyOverlayStore({
            file: config.policyOverlayFile,
            authDir: config.authDir,
            snapshotDir: config.snapshotDir,
            downloadDir: config.downloadDir,
            allowPrivateHosts: config.allowPrivateHosts,
            baseline: { authProfiles: config.authProfiles, usagePolicy: config.usagePolicy },
        });
        const effective = this.policyStore.effective();
        this.authProfiles = new AuthProfileStore(effective.authProfiles);
        this.usageGovernor = new UsageGovernor(effective.usagePolicy);
        this.login = new LoginService(config, (args, opts) => this.opencli(args, opts), probe.login, () => this.life, id => this.liveAuthProfile(id));
        this.sessionLimit = Math.max(1, Number.isInteger(config.maxSessions) ? config.maxSessions : DEFAULT_MAX_SESSIONS);
    }
    available() {
        return this.config.enabled;
    }
    // -- policy overlay: restriction settings an agent may edit ---------------------------------
    /** Pick up an overlay file that changed on disk (another process, the panel). Cheap: one stat. */
    /** A login profile (AuthProfile) by its own id, with the policy changes another process has made since. */
    liveAuthProfile(id) {
        this.refreshPolicy();
        return this.authProfiles.get(id);
    }
    refreshPolicy() {
        if (this.policyStore.refresh())
            this.applyEffectivePolicy();
    }
    applyEffectivePolicy() {
        const effective = this.policyStore.effective();
        this.authProfiles.replace(effective.authProfiles);
        this.usageGovernor.setPolicy(effective.usagePolicy);
    }
    /** What a policy change would do, without doing it; `ok: false` carries why it is invalid. */
    previewPolicyChange(change) {
        try {
            this.refreshPolicy();
            const planned = this.policyStore.plan(change);
            return { ok: true, direction: planned.diff.direction, lines: planned.diff.lines };
        }
        catch (error) {
            return { ok: false, message: String(error instanceof Error ? error.message : error) };
        }
    }
    /**
     * Apply a policy change: validated, written atomically with an audit entry, effective at once. Sessions whose
     * context holds a login state this change took away are closed, so a revoked domain stops working immediately
     * instead of at the next page load.
     */
    async changePolicy(change, meta) {
        this.assertEnabled();
        this.refreshPolicy();
        const applied = this.policyStore.apply(change, meta);
        this.applyEffectivePolicy();
        let closed = 0;
        for (const state of [...this.sessions.values()]) {
            const profile = state.profile;
            if (!profile)
                continue;
            if (this.profileLost(profile)) {
                await this.closePage(state).catch(() => { });
                closed++;
            }
        }
        const summary = (policy) => ({
            authProfiles: Object.fromEntries(applied.diff.profiles.map(entry => [entry.id, policy.authProfiles[entry.id] ? { allowedDomains: policy.authProfiles[entry.id].allowedDomains, persistState: policy.authProfiles[entry.id].persistState ?? false } : null])),
            usagePolicy: Object.fromEntries(applied.diff.usage.map(entry => [entry.key, policy.usagePolicy[entry.key]])),
        });
        return { revision: applied.revision, direction: applied.diff.direction, diff: applied.diff, audit: applied.audit, sessionsClosed: closed, before: summary(applied.before), after: summary(applied.after) };
    }
    /** Whether a context that holds this login state may no longer have it: removed, moved to another file, or cut to fewer domains. */
    profileLost(profile) {
        const now = this.authProfiles.get(profile.id);
        return !now
            || now.storageStatePath !== profile.storageStatePath
            || profile.allowedDomains.some(domain => !hostAllowed(domainBase(domain), now.allowedDomains));
    }
    /** The warnings found at startup, plus those of a login-profile edit saved since (the live settings are read again). */
    configWarnings() {
        return [...new Set([...this.config.configWarnings, ...this.config.login.current().warnings, ...this.config.routing.current().warnings, ...this.config.help.current().warnings])];
    }
    /** The effective policy, where each value comes from, and the newest audit entries. */
    policyReport(opts = {}) {
        this.refreshPolicy();
        const overlay = this.policyStore.current();
        const effective = this.policyStore.effective();
        const baseline = this.policyStore.baseline;
        const profiles = Object.entries(effective.authProfiles).sort(([a], [b]) => a.localeCompare(b)).map(([id, profile]) => {
            const entry = overlay.authProfiles[id];
            const origin = !baseline.authProfiles[id] ? 'overlay-created' : entry ? 'overlay-changed' : 'baseline';
            return {
                id, origin,
                allowedDomains: profile.allowedDomains,
                persistState: profile.persistState ?? false,
                // Only a path the overlay chose (or one inside the auth directory) is shown: a baseline path is the user's own layout.
                ...entry?.storageStatePath || profile.storageStatePath.startsWith(this.config.authDir) ? { storageStatePath: profile.storageStatePath } : {},
                ...entry ? { overriddenFields: Object.keys(entry) } : {},
            };
        });
        const limit = Math.min(Math.max(Math.trunc(opts.auditLimit ?? 10), 1), 50);
        return {
            revision: overlay.revision,
            ...overlay.revision > 0 ? { updatedAt: overlay.updatedAt } : {},
            overlayActive: Object.keys(overlay.authProfiles).length > 0 || Object.keys(overlay.usagePolicy).length > 0,
            ...this.policyStore.warning ? { warning: this.policyStore.warning } : {},
            allowPrivateHosts: this.config.allowPrivateHosts,
            authDir: this.config.authDir,
            ...this.configWarnings().length ? { configWarnings: this.configWarnings() } : {},
            authProfiles: profiles,
            removedByOverlay: Object.entries(overlay.authProfiles).filter(([, entry]) => entry === null).map(([id]) => id).sort(),
            usagePolicy: Object.fromEntries(Object.entries(effective.usagePolicy).map(([key, value]) => [key, { value, baseline: baseline.usagePolicy[key], overridden: Object.hasOwn(overlay.usagePolicy, key) }])),
            // An agent sees which session made a change only for its own; the settings card (no viewer) sees all.
            audit: overlay.audit.slice(-limit).map(entry => opts.viewerSession === undefined || entry.session === undefined || entry.session === opts.viewerSession
                ? entry
                : { ...entry, session: 'another session' }),
        };
    }
    /**
     * This session's exploration journal, created on first use. It outlives `target.close` (the session is
     * still the same) and is released when the session is evicted or the service closes. A session that never
     * records anything costs nothing: journals are only created by the action dispatcher.
     */
    journalFor(session) {
        let journal = this.journals.get(session);
        if (!journal) {
            journal = new SessionJournal();
            this.journals.set(session, journal);
            // Bounded like the sessions themselves: a journal whose session is long gone cannot pile up.
            while (this.journals.size > this.sessionLimit * 4)
                this.journals.delete(this.journals.keys().next().value);
        }
        return journal;
    }
    /** The active page of a session as `{targetId, generation, url}`, without opening or creating anything. */
    pageStamp(session) {
        const page = this.sessions.get(session)?.page;
        if (!page || page.isClosed?.())
            return undefined;
        let url;
        try {
            url = page.url();
        }
        catch { /* mid-navigation */ }
        return { ...this.stamp(page), ...url ? { url } : {} };
    }
    /**
     * Whether the control a fill/type would hit is a secret field (password, one-time code, name that says so).
     * Best effort and quick: any trouble (no page, several matches, a slow page) answers false, and the journal
     * still treats secret-looking values and secret-looking locators as sensitive.
     */
    async inputSensitivity(target, opts = {}) {
        const page = this.sessions.get(opts.session ?? SHARED_SESSION)?.page;
        if (!page || page.isClosed?.())
            return false;
        try {
            return await resolveLocator(page, target).evaluate((element, source) => {
                const hints = [element.getAttribute('name'), element.id, element.getAttribute('autocomplete'), element.getAttribute('aria-label'), element.getAttribute('placeholder'), element.getAttribute('data-testid')];
                const type = String(element.type ?? '').toLowerCase();
                const auto = String(element.getAttribute('autocomplete') ?? '').toLowerCase();
                const named = new RegExp(source, 'i');
                return type === 'password' || type === 'hidden' || /password|one-time-code|cc-/.test(auto)
                    || hints.some((hint) => hint && named.test(hint.replace(/([a-z])([A-Z])/g, '$1 $2')));
            }, SENSITIVE_NAME.source, { timeout: 1_500 }) === true;
        }
        catch {
            return false;
        }
    }
    /**
     * The state bucket belonging to a tool execution's session.
     *
     * Tools use this for the few operations that act on the bucket itself
     * (`target.close`) rather than passing a key into a method.
     */
    sessionState(agent) {
        return this.peek(sessionKeyFor(agent));
    }
    assertEnabled() {
        if (!this.config.enabled)
            throw new Error('dsh-browser: browser service is disabled');
    }
    browserConnected(browser = this.browser) {
        return !!browser && (typeof browser.isConnected !== 'function' || browser.isConnected());
    }
    /**
     * The state bucket for one session, created on demand.
     *
     * Eviction is least-recently-used and never touches the caller's own bucket,
     * so a session cannot have its page closed out from under it by a burst of
     * other sessions.
     */
    state(session = SHARED_SESSION) {
        const existing = this.sessions.get(session);
        if (existing) {
            existing.lastUsed = ++this.clock;
            return existing;
        }
        const state = newSessionState(this.life);
        state.lastUsed = ++this.clock;
        this.sessions.set(session, state);
        void this.evictSessions(session);
        return state;
    }
    /**
     * Look up an existing bucket WITHOUT creating one and WITHOUT evicting.
     *
     * Queries (`runtime.status`, `inspect.console`, `inspect.requests`) must go
     * through this, not {@link state}. Creating a bucket for a session that only
     * *asks* a question would both leak a slot and push a live session past the
     * limit, so a read could evict the very page it was trying to describe.
     */
    peek(session = SHARED_SESSION) {
        const existing = this.sessions.get(session);
        if (existing)
            existing.lastUsed = ++this.clock;
        return existing;
    }
    /**
     * Close the least-recently-used sessions that exceed the limit, saving a `persistState` login like `target.close` does.
     * Runs beside the open that caused it; a save that fails is reported by `runtime.status`, not to that other session.
     */
    async evictSessions(keep) {
        while (this.sessions.size > this.sessionLimit) {
            let victim;
            let oldest = Number.POSITIVE_INFINITY;
            for (const [key, value] of this.sessions) {
                if (key === keep)
                    continue;
                if (value.lastUsed < oldest) {
                    oldest = value.lastUsed;
                    victim = key;
                }
            }
            if (victim === undefined)
                return;
            const state = this.sessions.get(victim);
            state?.lease.end(this.sessionClosedError('other sessions needed its place (maxSessions)'));
            this.sessions.delete(victim);
            this.journals.delete(victim);
            if (state)
                await this.releasePage(state).catch(() => { });
        }
    }
    /** Drop all per-session state after a browser-level failure. */
    clearActiveState() {
        // A session in the middle of opening keeps its bucket: that call goes on in the next browser, or fails by itself.
        for (const [key, state] of [...this.sessions]) {
            if (state.queue)
                continue;
            state.lease.end(this.sessionClosedError('the browser exited'));
            this.sessions.delete(key);
        }
        for (const key of [...this.journals.keys()])
            if (!this.sessions.has(key))
                this.journals.delete(key);
    }
    closedError() {
        return new Error('dsh-browser: the browser service has been closed');
    }
    sessionClosedError(why) {
        return new Error(`dsh-browser: this session has been closed while this call was running: ${why}. Open the page again.`);
    }
    handleBrowserDisconnected(browser) {
        // A late event from an older process must not invalidate its replacement.
        if (this.browser !== browser)
            return;
        this.browser = undefined;
        this.launching = undefined;
        this.clearActiveState();
    }
    trackBrowser(browser) {
        this.browser = browser;
        browser.on?.('disconnected', () => this.handleBrowserDisconnected(browser));
        // Any dialog opened while this browser is live is auto-closed by the guard instead of
        // by playwright-core's unhandled auto-dismiss promise (see dialogs.ts).
        installDialogGuard(browser);
        return browser;
    }
    async ensure() {
        this.assertEnabled();
        const { life } = this;
        life.check();
        if (this.browserConnected())
            return this.browser;
        if (this.browser)
            this.handleBrowserDisconnected(this.browser);
        if (!this.launching) {
            this.launching = (async () => {
                const pw = loadBrowserRuntime(this.config.browserRuntime);
                const plan = this.browserPlan(pw);
                const launchOptions = { headless: this.config.headless, ...plan.launch };
                const args = [...(this.config.args ?? [])];
                if (this.config.cdpPort) {
                    args.push(`--remote-debugging-port=${this.config.cdpPort}`);
                }
                if (args.length > 0) {
                    launchOptions.args = args;
                }
                const launch = async () => {
                    life.check();
                    const browser = await pw.chromium.launch(launchOptions);
                    if (!life.ended)
                        return this.trackBrowser(browser);
                    // The service was closed while the browser started: nobody is left to close it.
                    await browser.close().catch(() => { });
                    life.check();
                };
                try {
                    return await launch();
                }
                catch (error) {
                    const msg = String(error);
                    if (/Executable doesn't exist|playwright install|not found|distribution .* is not found/i.test(msg)) {
                        // Only the default Playwright Chromium can be downloaded; a configured channel / executablePath is the user's own choice.
                        if (this.config.autoInstall && plan.source === 'playwright-chromium') {
                            await this.installChromium();
                            return await launch();
                        }
                        throw new Error('dsh-browser: ' + this.launchFailure(plan, msg));
                    }
                    else {
                        throw error;
                    }
                }
            })();
        }
        const launching = this.launching;
        try {
            return await launching;
        }
        finally {
            if (this.launching === launching)
                this.launching = undefined;
        }
    }
    systemBrowsers() {
        return this.probe.systemBrowsers ? this.probe.systemBrowsers() : detectSystemBrowsers();
    }
    /** What a launch would use right now. `pw` is the loaded runtime; without it (not installed) the Playwright Chromium path is unknown. */
    browserPlan(pw) {
        let bundledPath;
        try {
            const expected = pw?.chromium?.executablePath?.();
            if (typeof expected === 'string' && expected.trim())
                bundledPath = expected;
        }
        catch { /* an unsupported platform has no bundled path */ }
        return planBrowser({
            channel: this.config.channel,
            ...this.config.executablePath ? { executablePath: this.config.executablePath } : {},
            ...bundledPath ? { bundledPath } : {},
            autoInstall: this.config.autoInstall,
            systemBrowsers: this.systemBrowsers(),
            exists: this.probe.exists ?? (file => { try {
                return fs.existsSync(file);
            }
            catch {
                return false;
            } }),
        });
    }
    /** The message for a launch that found no browser. Says which setting was wrong when the user chose one. */
    launchFailure(plan, cause) {
        if (plan.source === 'system-browser')
            return `${plan.note ?? 'A system browser is used.'} It could not be started${cause ? `: ${cause.split('\n')[0]}` : ''}. Install Playwright Chromium instead (run the runtime.install action), or set executablePath to a working Chrome / Chromium.`;
        if (plan.source === 'custom-executable')
            return `executablePath does not exist or is not a browser: ${this.config.executablePath}. Fix or clear executablePath in the browser plugin settings.`;
        if (plan.source === 'channel')
            return `channel is ${this.config.channel} but that browser is not installed. Install it, or set channel to chromium (and run runtime.install, or let Google Chrome / Microsoft Edge be picked up automatically).`;
        let cliPath;
        try {
            cliPath = browserRuntimeCliPath(this.config.browserRuntime);
        }
        catch { /* runtime not installed */ }
        return browserInstallAdvice({ runtime: this.config.browserRuntime, ...cliPath ? { cliPath } : {}, ...process.env.PLAYWRIGHT_BROWSERS_PATH ? { browsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH } : {} });
    }
    /** Run `playwright install chromium` from the bundled playwright CLI. */
    installChromium() {
        this.assertEnabled();
        return runNode(browserRuntimeCliPath(this.config.browserRuntime), ['install', 'chromium'], { timeoutMs: 600_000, signal: undefined, maxOutput: 256 * 1024 });
    }
    /**
     * `pacedBy: 'caller'` is honored only with an `authProfile` whose `allowedDomains` cover the URL's host (the user's own
     * login scope); anything else is ignored. A caller-paced call keeps the global concurrency slot and the success
     * bookkeeping, but skips the per-host delay, burst and cooldown, and never retries 429 / 5xx: the caller backs off itself.
     */
    callerPaced(url, opts) {
        if (opts.pacedBy !== 'caller' || typeof opts.authProfile !== 'string' || !opts.authProfile)
            return false;
        try {
            const profile = this.liveAuthProfile(opts.authProfile);
            return !!profile && hostAllowed(new URL(url).hostname, profile.allowedDomains ?? []);
        }
        catch {
            return false;
        }
    }
    /** `claim` is checked when the site's turn has come, and for every retry: the wait can be long. */
    async navigate(page, url, options, claim, signal, pacing) {
        let callerPaced = !!pacing;
        const ended = signal ? AbortSignal.any([signal, claim.signal]) : claim.signal;
        const go = () => { claim.check(); claim.answer?.opening(url); return page.goto(url, options); };
        let response;
        /** Where the last attempt ended: the host whose answer it was, not always the one that was asked. */
        let landed;
        for (let attempt = 0; attempt <= this.usageGovernor.policy.retryLimit; attempt++) {
            try {
                response = await this.usageGovernor.run(url, go, ended, { skipHost: callerPaced, ...landed ? { leadsTo: landed } : {} });
            }
            catch (error) {
                claim.check();
                throw error;
            }
            const status = Number(response?.status?.() ?? 0);
            claim.answer?.document(status);
            landed = httpAddress(response?.url?.());
            if (status >= 200 && status < 400)
                this.usageGovernor.noteLanding(url, landed, status);
            // A redirect that ends outside the login file's domains is not the caller's to pace: from here on the usual limits apply.
            if (pacing && callerPaced) {
                if (this.callerPaced(landed ?? url, pacing))
                    return response;
                callerPaced = false;
            }
            if (![429, 502, 503, 504].includes(status))
                return response;
            const rawRetryAfter = String(response?.headers?.()?.['retry-after'] ?? '');
            const retryAfterMs = /^\d+(?:\.\d+)?$/.test(rawRetryAfter)
                ? Number(rawRetryAfter) * 1000
                : (Number.isFinite(Date.parse(rawRetryAfter)) ? Math.max(Date.parse(rawRetryAfter) - Date.now(), 0) : undefined);
            this.usageGovernor.noteLanding(url, landed, status, retryAfterMs);
            if (attempt === this.usageGovernor.policy.retryLimit)
                return response;
        }
        return response;
    }
    /**
     * `newContext()` arguments that do not depend on the login state: the configured viewport, user agent, locale,
     * time zone and proxy (or the per-call override that replaced them), plus downloads for interactive contexts.
     *
     * Proxy: Playwright applies `proxy` at context level on its own. Measured on Chromium 1243 (headless shell) with
     * Playwright 1.62 and Patchright 1.62, a context created with `proxy` and a browser launched WITHOUT any launch
     * `proxy` sent both page navigation and `context.request` through the proxy, so no `proxy: { server: 'per-context' }`
     * launch option is set. (Chromium bypasses the proxy for loopback hosts regardless; that is the browser's rule.)
     */
    contextCreationOptions(options, interactive) {
        return { ...toPlaywrightOptions(options), ...interactive ? { acceptDownloads: true } : {} };
    }
    /**
     * A context with the login state and rule pack the options resolve to. Without a `url` (a page opened blank) there is
     * no host to check the profile against: its state is loaded all the same, still cut to its domains, and the first
     * navigation through the service checks the host. It is created for `lease`, which is checked after every wait, as is
     * whether the profile is still what it was; a context that exists by then is closed. `signal` cancels the call.
     *
     * One-off operations (not `interactive`) on a `persistState` file take turns: the turn starts before the file is read
     * and ends when {@link endContext} has saved the state, so two of them never use the same one-time token. It is taken
     * before any slot of the usage governor, which navigation asks for later.
     */
    async transientContext(url, opts = {}) {
        if (url !== undefined)
            assertHttpUrl(url);
        const lease = new Lease(opts.lease ?? this.life, opts.signal);
        lease.check();
        this.refreshPolicy();
        const profileId = opts.anonymous ? undefined : (opts.authProfile ?? this.config.defaultAuthProfile);
        let profile = profileId ? this.authProfiles.resolve(profileId, url) : undefined;
        const check = () => {
            lease.check();
            if (profile && this.profileLost(profile))
                throw new Error(`auth profile ${profile.id} has been changed or removed while this call was running; nothing more is done with its login state`);
        };
        const rulePack = url === undefined ? undefined : resolveRulePack(this.config.rulePacks, opts.rulePack, url);
        let release = () => { };
        try {
            // The policy may change during each wait, and with it the file.
            const resolveAgain = () => {
                lease.check();
                this.refreshPolicy();
                profile = this.authProfiles.resolve(profile.id, url);
            };
            while (opts.interactive !== true && profile?.persistState) {
                const { id } = profile;
                const key = stateFileKey(profile.storageStatePath);
                release = await this.stateTurns.take(key, lease, this.stateTurnWaitMs, () => Object.assign(new Error(`dsh-browser: the login state of auth profile ${id} is in use by other operations for more than ${Math.round(this.stateTurnWaitMs / 1000)} s; try again when they have finished`), { code: 'RATE_LIMITED' }));
                resolveAgain();
                if (profile.persistState && stateFileKey(profile.storageStatePath) === key)
                    break;
                release();
                release = () => { };
            }
            if (profile?.persistState && await this.savesSettled(profile.storageStatePath))
                resolveAgain();
            const stateOptions = profile
                ? storageStateOptions(profile.storageStatePath, `auth profile ${profile.id}`, profile.persistState)
                : (!opts.anonymous ? storageStateOptions(this.config.storageStatePath, 'global') : {});
            let scopedState;
            if (profile && stateOptions.storageState) {
                try {
                    scopedState = scopeState(readStateFile(profile.storageStatePath), profile.allowedDomains);
                }
                catch (error) {
                    throw error instanceof StateFileError ? new Error(`auth profile ${profile.id} storageState file ${error.message}`) : error;
                }
            }
            const applied = opts.context ?? this.config.contextDefaults;
            const contextOptions = { ...stateOptions, ...(scopedState ? { storageState: scopedState } : {}), ...this.contextCreationOptions(applied, opts.interactive === true) };
            let context;
            for (let attempt = 0; attempt < 2; attempt++) {
                check();
                const browser = await this.ensure();
                check();
                try {
                    context = await browser.newContext(contextOptions);
                    break;
                }
                catch (error) {
                    check();
                    if (attempt > 0 || this.browserConnected(browser))
                        throw error;
                    this.handleBrowserDisconnected(browser);
                }
            }
            if (!context)
                throw new Error('dsh-browser: browser context could not be created after reconnecting');
            const held = { ...profile ? { profile } : {}, ...!opts.interactive && profile?.persistState ? { answer: new AnswerRecord() } : {}, release };
            try {
                check();
                if (rulePack?.initScriptPath)
                    await context.addInitScript({ path: rulePack.initScriptPath });
                if (profile?.persistState) {
                    // The cookies as the browser took them: it drops expired ones and adjusts others, which is no change of ours.
                    const cookies = await context.cookies();
                    held.baseline = scopeState({ cookies, origins: scopedState?.origins }, profile.allowedDomains);
                }
                if (held.answer)
                    this.watchAnswers(context, held.answer, profile);
                check();
            }
            catch (error) {
                await context.close().catch(() => { });
                throw error;
            }
            this.held.set(context, held);
            this.contexts.add(context);
            return { context, contextOptions: applied, claim: { check, signal: lease.signal, ...held.answer ? { answer: held.answer } : {} }, ...profile ? { profile } : {}, ...rulePack ? { rulePack } : {} };
        }
        catch (error) {
            release();
            throw error;
        }
    }
    /** The page of a one-off context. */
    async firstPage({ context, claim }) {
        try {
            return await context.newPage();
        }
        catch (error) {
            await this.endContext(context).catch(() => { });
            claim.check();
            throw error;
        }
    }
    /**
     * Note every answer the site gives a one-off operation, the moment it arrives: also those of navigations that the page,
     * a script or a recipe step starts, and whatever becomes of the operation afterwards. What counts is the main document
     * of the operation's own page, and of a popup when the login covers its host (a popup elsewhere says nothing about it).
     */
    watchAnswers(context, answer, profile) {
        let own;
        context.on('page', (page) => {
            if (own)
                return;
            own = page;
            page.on('framenavigated', (frame) => { if (frame === page.mainFrame())
                answer.movedTo(String(frame.url())); });
        });
        context.on('response', (response) => {
            try {
                if (!response.request().isNavigationRequest())
                    return;
                let frame;
                // The first document of a popup comes before its page; the call throws then.
                try {
                    frame = response.frame();
                }
                catch { /* a popup */ }
                if (frame?.parentFrame())
                    return;
                if (frame?.page() === own || hostAllowed(new URL(response.url()).hostname, profile.allowedDomains ?? []))
                    answer.document(Number(response.status()));
            }
            catch { /* the page is gone */ }
        });
    }
    /**
     * The last look of a one-off operation that ran to its end: where the page is, and whether it is a login or captcha wall
     * (only read when there is a login to lose). An operation that does not get here was broken off.
     */
    async finishAnswer(context, page, signal) {
        const { answer, baseline } = this.held.get(context) ?? {};
        if (!answer)
            return;
        answer.movedTo(String(page.url?.() ?? ''));
        if (baseline?.cookies.length && answer.note.kind !== 'refused') {
            try {
                const sample = normalizeSample(await evaluateWithin(page, signalsExpression({ item: 'dsh-browser-none', title: '', link: '' }), PAGE_READ_MS));
                if (sample && (sample.captcha || sample.login))
                    answer.add({ kind: 'normal', wall: true });
            }
            catch { /* the page is gone or moving: what it answered has to do */ }
        }
        if (!signal?.aborted)
            answer.finish();
    }
    /**
     * End a context, once: save the login state if it holds one (see {@link save}), then close it. A failed save rejects, so
     * it is never reported as success; the context is closed all the same.
     */
    endContext(context, page) {
        const held = this.held.get(context) ?? {};
        if (held.ended)
            return held.ended;
        this.held.set(context, held);
        this.contexts.delete(context);
        const { profile } = held;
        const saved = profile?.persistState ? this.save(context, profile, held, page) : Promise.resolve(page?.close()).catch(() => { });
        held.ended = (async () => {
            try {
                await saved;
            }
            finally {
                held.release?.();
                await context.close().catch(() => { });
            }
        })();
        // Whoever waits for it gets the failure; nobody has to.
        held.ended.catch(() => { });
        return held.ended;
    }
    /**
     * Merge what a `persistState` context changed into the state file (see auth-state.ts). A failure leaves the file as it
     * was. Settles when the state is saved, which is all that other openings and `close()` have to wait for.
     *
     * For a one-off operation the site's answer decides (see {@link AnswerRecord}): refused, nothing is written; a temporary
     * failure, only new values are; a login or captcha page that took cookies away counts as refused.
     *
     * Each save has its own lease: once `close()` has given it up and said so, it must not write, retry or report.
     */
    save(context, profile, { baseline = { cookies: [], origins: [] }, answer: record }, page) {
        const lease = new Lease();
        const file = path.resolve(profile.storageStatePath);
        const key = stateFileKey(file);
        const ledger = this.ledgers.get(key) ?? new Map();
        this.ledgers.set(key, ledger);
        const report = (outcome, reason) => void this.lastWriteBack.set(profile.id, { outcome, at: new Date().toISOString(), ...reason ? { reason } : {} });
        const turn = { order: ++this.saveClock, ledger };
        const done = (async () => {
            if (page)
                await page.close().catch(() => { });
            // A page whose script never returns would hold up the reading of the state, and with it the file. Closed, it cannot answer anything new either.
            if (record)
                await Promise.all((context.pages?.() ?? []).map((open) => open.close().catch(() => { })));
            const answer = record?.note ?? { kind: 'normal' };
            if (answer.kind === 'refused')
                return report('skipped', answer.reason);
            let state;
            try {
                const read = await readContextState(context);
                state = { ...scopeState(read.state, profile.allowedDomains), databasesRead: read.databasesRead };
            }
            catch (error) {
                lease.check();
                // A crashed browser cannot provide state. That must not stop the session from opening again, so it is only recorded;
                // a shutdown reports it too.
                const closed = /target page, context or browser has been closed|browser has been closed|browser disconnected/i.test(String(error));
                const failure = this.saveFailed(profile.id, closed ? 'the browser had closed before its state was read' : 'the browser did not return its state');
                if (closed && !this.life.ended)
                    return;
                throw failure;
            }
            lease.check();
            if (answer.kind === 'normal' && answer.wall && lostCookies(baseline, state))
                return report('skipped', 'a login or captcha page, and the state lost cookies');
            if (answer.kind === 'failed')
                state = withoutLosses(baseline, state);
            try {
                const outcome = await writeBackStateWithRetry(file, profile.allowedDomains, baseline, state, { turn, check: () => lease.check() });
                report(outcome, answer.kind === 'failed' ? `only new values are saved: ${answer.reason}` : undefined);
            }
            catch (error) {
                lease.check();
                throw this.saveFailed(profile.id, error instanceof StateFileError ? 'the state file ' + error.message : 'unexpected error');
            }
        })();
        this.saves.set(done, { profile: profile.id, key, lease });
        const forget = () => {
            this.saves.delete(done);
            // Only a save that is still under way can land late; one that starts from here on is the newest.
            if (this.ledgers.get(key) === ledger && ![...this.saves.values()].some(save => save.key === key))
                this.ledgers.delete(key);
        };
        done.then(forget, forget);
        return done;
    }
    /** Record a login state that was not saved. `reason` is ours: never a browser or file system message, which may hold paths or values. */
    saveFailed(profileId, reason) {
        this.lastWriteBack.set(profileId, { outcome: 'failed', at: new Date().toISOString(), reason });
        return new Error(`dsh-browser: the login state of auth profile ${profileId} was not saved: ${reason}`);
    }
    /** Wait (bounded) for login states being saved to one file. Says whether there was anything to wait for. */
    async savesSettled(file) {
        const key = stateFileKey(file);
        const pending = [...this.saves].filter(([, save]) => save.key === key).map(([done]) => done);
        await settleWithin(pending, this.writeBackWaitMs);
        return pending.length > 0;
    }
    // ── render / snapshot / searchResults (web-search-pro contract) ──────────
    async render(url, rules, opts = {}) {
        const paced = this.callerPaced(url, opts);
        const session = await this.transientContext(url, opts);
        const page = await this.firstPage(session);
        const signal = opts.signal;
        const onAbort = () => void page.close().catch(() => { });
        if (signal?.aborted)
            onAbort();
        else
            signal?.addEventListener('abort', onAbort);
        try {
            page.setDefaultTimeout(20_000);
            const response = await this.navigate(page, url, { waitUntil: 'domcontentloaded', timeout: 25_000 }, session.claim, signal, paced ? opts : undefined);
            await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => { });
            await applyRuleSteps(page, session.rulePack);
            if (opts.waitMs)
                await page.waitForTimeout(opts.waitMs);
            const data = await evaluateExtractor(page, rules);
            const finalUrl = landedUrl(page);
            const status = Number(response?.status?.() ?? 0);
            await this.finishAnswer(session.context, page, signal);
            return {
                title: String(data.title ?? ''),
                text: capText(String(data.text ?? '').replace(/\n{3,}/g, '\n\n').trim(), opts.maxChars ?? 200_000),
                html: String(data.html ?? ''),
                ...data.usedRule ? { usedRule: String(data.usedRule) } : {},
                ...paced && status ? { status } : {},
                ...finalUrl ? { finalUrl } : {},
            };
        }
        catch (error) {
            throw new Error('browser render failed for ' + url + ': ' + String(error).slice(0, 300));
        }
        finally {
            signal?.removeEventListener('abort', onAbort);
            await this.endContext(session.context);
        }
    }
    async snapshot(url, rules, opts) {
        const paced = this.callerPaced(url, opts);
        const session = await this.transientContext(url, opts);
        const page = await this.firstPage(session);
        const signal = opts.signal;
        const onAbort = () => void page.close().catch(() => { });
        if (signal?.aborted)
            onAbort();
        else
            signal?.addEventListener('abort', onAbort);
        const stamp = Date.now() + '-' + uid().slice(0, 8);
        const screenshotPath = opts.screenshot === false ? undefined : path.join(opts.outDir, stamp + '.png');
        const htmlPath = path.join(opts.outDir, stamp + '.html');
        try {
            fs.mkdirSync(opts.outDir, { recursive: true });
            page.setDefaultTimeout(25_000);
            await this.navigate(page, url, { waitUntil: 'domcontentloaded', timeout: 30_000 }, session.claim, signal, paced ? opts : undefined);
            await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => { });
            await applyRuleSteps(page, session.rulePack);
            if (screenshotPath)
                await page.screenshot({ path: screenshotPath, fullPage: true });
            const html = await answerWithin(page.content(), PAGE_CONTENT_MS);
            fs.writeFileSync(htmlPath, html, 'utf8');
            const data = await evaluateExtractor(page, rules);
            const finalUrl = landedUrl(page);
            await this.finishAnswer(session.context, page, signal);
            return {
                title: String(data.title ?? ''),
                text: capText(String(data.text ?? '').replace(/\n{3,}/g, '\n\n').trim(), opts.maxChars ?? 200_000),
                ...screenshotPath ? { screenshotPath } : {},
                htmlPath,
                ...data.usedRule ? { usedRule: String(data.usedRule) } : {},
                ...finalUrl ? { finalUrl } : {},
            };
        }
        catch (error) {
            throw new Error('browser snapshot failed for ' + url + ': ' + String(error).slice(0, 300));
        }
        finally {
            signal?.removeEventListener('abort', onAbort);
            await this.endContext(session.context);
        }
    }
    /**
     * A platform search page with a state instead of a guess (the contract with web-search-pro). Waiting is a race between
     * signals, not a fixed sleep: the first decisive reading ends it. Cancellation, a service that was closed and
     * configuration errors (unknown profile, domain not allowed) throw; everything a site or the network does comes back
     * as `state`.
     */
    async searchPage(url, spec, opts = {}) {
        const started = Date.now();
        const paced = this.callerPaced(url, opts);
        const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS, 1_000), 120_000);
        const want = Math.min(Math.max(opts.count ?? 8, 1), MAX_RESULTS);
        if (opts.failFastOnCooldown !== false && !paced) {
            const held = this.usageGovernor.cooldownRemainingMs(url);
            if (held > timeoutMs) {
                return { state: 'rate_limited', items: [], tookMs: Date.now() - started, detail: `the usage governor holds this host for another ${Math.ceil(held / 1000)} s after an earlier error (cooldown), longer than the ${Math.round(timeoutMs / 1000)} s limit`, ...opts.authProfile ? { authProfile: opts.authProfile } : {} };
            }
        }
        const session = await this.transientContext(url, opts);
        const { signal } = opts;
        /** Whoever waited may find the service closed, the login profile taken away or the call cancelled: none of that is the site's doing. */
        const check = () => { session.claim.check(); signal?.throwIfAborted(); };
        if (opts.cookies?.length)
            await session.context.addCookies(opts.cookies).catch(() => { });
        const page = await this.firstPage(session);
        const onAbort = () => void page.close().catch(() => { });
        if (signal?.aborted)
            onAbort();
        else
            signal?.addEventListener('abort', onAbort);
        const finish = (verdict, items = [], status) => {
            const finalUrl = page.isClosed?.() ? undefined : landedUrl(page);
            return { state: verdict.state, items, tookMs: Date.now() - started, ...status ? { status } : {}, ...finalUrl ? { finalUrl } : {}, detail: verdict.detail, ...session.profile ? { authProfile: session.profile.id } : {} };
        };
        try {
            page.setDefaultTimeout(25_000);
            let status = 0;
            try {
                const response = await this.navigate(page, url, { waitUntil: 'domcontentloaded', timeout: Math.max(opts.navigationTimeoutMs ?? timeoutMs, timeoutMs) }, session.claim, signal, paced ? opts : undefined);
                status = Number(response?.status?.() ?? 0);
            }
            catch (error) {
                check();
                const failure = navigationFailure(error);
                session.claim.answer?.add(answerOfSearch(failure.state));
                return finish(failure);
            }
            check();
            await applyRuleSteps(page, session.rulePack);
            if (opts.waitMs)
                await page.waitForTimeout(opts.waitMs);
            // The judge's budget starts here, when navigation (and any wait the governor imposed on it) is over.
            const deadlineAt = Date.now() + timeoutMs;
            const judge = new SearchJudge({ ...status ? { status } : {}, startedAt: Date.now(), deadlineAt });
            const expression = signalsExpression(spec);
            let verdict = judge.immediate();
            let items = [];
            while (!verdict) {
                check();
                if (page.isClosed?.()) {
                    verdict = { state: 'empty_unconfirmed', detail: 'the page was closed before it settled' };
                    break;
                }
                let raw;
                try {
                    raw = await evaluateWithin(page, expression, Math.max(deadlineAt - Date.now(), 500));
                }
                catch (error) {
                    // A navigation in flight destroys the execution context: read again. A selector the page cannot parse is the caller's mistake.
                    if (/not a valid selector|SyntaxError|is not a valid/i.test(String(error)))
                        throw new Error('browser platform search selector is invalid: ' + String(error).slice(0, 200));
                }
                const sample = normalizeSample(raw);
                verdict = judge.observe(sample, Date.now());
                if (verdict?.state === 'ok')
                    items = sample.items;
                if (!verdict)
                    await new Promise(resolve => setTimeout(resolve, POLL_MS));
            }
            if (verdict.state === 'ok' && items.length < want) {
                // Lazy lists load on scroll: one scroll, then read again and keep the longer list.
                await page.mouse?.wheel(0, 2000).catch(() => { });
                await page.waitForTimeout(800);
                try {
                    const more = normalizeSample(await evaluateWithin(page, expression, PAGE_READ_MS));
                    if (more && more.items.length >= items.length)
                        items = more.items;
                }
                catch { /* keep what was read before the scroll */ }
            }
            check();
            // The state shows results first; what is saved also goes by the HTTP status and the page, whichever is stricter.
            session.claim.answer?.add(answerOfSearch(verdict.state));
            await this.finishAnswer(session.context, page, signal);
            check();
            return finish(verdict, verdict.state === 'ok' ? items.slice(0, want) : [], status);
        }
        catch (error) {
            throw new Error('browser platform search failed for ' + url + ': ' + String(error).slice(0, 300));
        }
        finally {
            signal?.removeEventListener('abort', onAbort);
            await this.endContext(session.context);
        }
    }
    /** The items of {@link searchPage}: an empty list for any page that has none, and a throw when the page could not be loaded. */
    async searchResults(url, spec, opts = {}) {
        const found = await this.searchPage(url, spec, { ...opts, navigationTimeoutMs: 30_000, failFastOnCooldown: false });
        if (found.state === 'network' || found.state === 'timeout')
            throw new Error('browser platform search failed for ' + url + ': ' + (found.detail ?? found.state));
        return found.items;
    }
    // ── opencli (optional) ───────────────────────────────────────────────────────
    opencliAvailable() {
        if (!this.config.enabled || !this.config.opencliEnabled)
            return false;
        return opencliSupport().state === 'ok';
    }
    opencli(args, opts = {}) {
        // OpenCLI adapters can issue real site traffic outside Playwright, so they
        // share the same approval-independent concurrency and burst buffer.
        // A command that is still waiting for its turn is dropped when the service closes; one that runs is left to finish.
        return this.runOpencliChecked(args, opts, async (run) => {
            const { life } = this;
            life.check();
            try {
                return await this.usageGovernor.run('https://opencli.local/', () => { life.check(); return run(); }, opts.signal ? AbortSignal.any([life.signal, opts.signal]) : life.signal);
            }
            catch (error) {
                life.check();
                throw error;
            }
        });
    }
    /** `list` and `--help`: local metadata, no site traffic, so they do not queue behind (or use up) the site pacing. */
    opencliLocal(args, opts = {}) {
        return this.runOpencliChecked(args, opts, run => run());
    }
    runOpencliChecked(args, opts, schedule) {
        const refused = (message) => Promise.resolve({ code: -1, stdout: '', stderr: 'dsh-browser: ' + message, timedOut: false });
        if (!this.config.enabled)
            return refused('browser service is disabled');
        if (!this.config.opencliEnabled)
            return refused('OpenCLI is disabled');
        const support = opencliSupport();
        if (support.state !== 'ok')
            return refused(support.state === 'unsupported' ? support.message : opencliMissingMessage());
        if (args.length < 1 || args.length > 40 || args.some(arg => typeof arg !== 'string' || arg.length > 2_000)) {
            return refused('OpenCLI requires 1 to 40 arguments, each at most 2000 characters');
        }
        return schedule(() => runOpencli(args, { ...opts, signal: opts.signal }));
    }
    // ── OpenCLI login profiles ───────────────────────────────────────────────────
    /** The configured login profiles with their connection and last-seen states. Answers with the service or OpenCLI off (connected is then `unknown`). */
    loginProfiles() { return this.login.view(); }
    /** The login profile a platform search should run in, or undefined when none is configured. Synchronous, no I/O. */
    loginProfileFor(input) { return this.login.profileFor(input); }
    /**
     * How to run a platform search: candidates in try order (each marked when it should be skipped and why), the scope
     * that applies and where it came from, and whether warm tabs are on. Async, with a budget: when the connection state is
     * not cached (or older than 5 s) it awaits one shared daemon read for at most 800 ms, then falls back to the cache
     * (at most two minutes old), else unknown (nothing skipped).
     * Unknown profile ids in `scope`, and ids outside the user's `loginScope`, are ignored (see `scope.ignored`). When no
     * profile of the scope in effect exists, the one candidate is marked `missing` and `skip`: nothing may be searched with.
     */
    loginPlan(input) { return this.login.plan(input); }
    /**
     * Wait for this login profile's turn on this platform: one search at a time, in arrival order, and no sooner than the
     * platform's `siteRates` spacing (default 2-4 s) after the previous start. Call `release()` when done (idempotent;
     * a turn not released within 5 minutes is released by force). Rejects with code `SITE_BUSY` after 60 s of waiting, or
     * with an AbortError when `signal` aborts.
     */
    siteTurn(input) { return this.login.turn(input); }
    /**
     * Record what a search found for a login profile. Synchronous, never throws, ignores unknown profiles and bad input.
     * A platform used with a login file (AuthProfile) reports as `profile: 'auth:<AuthProfile id>'`, `platform: '<platform id>'`
     * (`[a-z0-9_-]{1,32}`), action `search` or `read`; it is recorded when that AuthProfile exists. OpenCLI profiles only have `search`.
     */
    reportLoginOutcome(input) { this.login.report(input); }
    /** The settings card's "check": runs `whoami` for one platform of one login profile, only when the user asks. */
    loginCheck(input) { return this.login.check(input); }
    /**
     * The quick check before a search: `opencli auth status --site <site>` for one login profile, 10 seconds at most,
     * through the governed OpenCLI path. It reads the site's key cookies and does not open the site. Results:
     * `not_logged_in` (recorded: state `needs_login`), `cookie_present` (recorded as `unverified`, a `ready` row is kept),
     * `unsupported` (the site has no quick check; it is not asked again this run), `not_connected`, `error`; `unknown`
     * is reserved. Never throws; an unknown profile id is `error` and runs nothing. No account name or identity is
     * returned or stored. Meant for Web Search Pro; the agent has no action for it.
     */
    loginProbe(input) { return this.login.probe(input); }
    /**
     * Where to log in or register for a platform, whether the settings card can open the login page, which profile to
     * use, and whether the user muted suggestions for it. Synchronous. The built-in addresses are common ones, not
     * checked one by one; the `loginPages` setting overrides them.
     */
    loginHelp(input) { return this.login.help(input); }
    /**
     * What a login file (AuthProfile) allows, without secrets: its id, `allowedDomains`, and whether it has a state file path.
     * Never returns cookies, file contents or the path. Synchronous; undefined for an unknown id.
     */
    authProfileView(id) {
        const profile = typeof id === 'string' ? this.liveAuthProfile(id) : undefined;
        if (!profile)
            return undefined;
        return { id, allowedDomains: [...profile.allowedDomains ?? []], hasStorageState: typeof profile.storageStatePath === 'string' && profile.storageStatePath.trim() !== '' };
    }
    /** The card's "open login page" button, under {@link CARD_OPEN_LOGIN}: no agent action and no named method. That keeps it out of the model's reach; it does not stop another plugin of this process that goes looking for it. */
    [CARD_OPEN_LOGIN](input) { return this.login.openLogin(input); }
    opencliDoctor(signal) {
        return this.opencli(['doctor'], { timeoutMs: 30_000, signal });
    }
    /** Every adapter OpenCLI lists, once: 1.8 as one array, 2.x page by page (25 is the default page, 100 the most). A failing or malformed page is an error, never a short catalog. */
    async loadOpencliCatalog(version, life) {
        const list = async (args) => {
            const result = await this.opencliLocal(['list', '-f', 'json', ...args], { timeoutMs: 60_000, signal: life.signal });
            life.check();
            return result;
        };
        if ((opencliMajor(version) ?? 1) < 2) {
            const result = await list([]);
            if (result.code !== 0 || result.timedOut)
                throw new Error('OpenCLI catalog failed: ' + (result.stderr || result.stdout).slice(0, 500));
            const items = parseOpencliCatalog(result.stdout);
            this.opencliNeedsHelp = new Set();
            return items;
        }
        const PAGE = 100;
        const MAX_PAGES = 60;
        const items = [];
        let offset = 0;
        let total;
        for (let page = 0; page < MAX_PAGES; page++) {
            const result = await list(['--limit', String(PAGE), '--offset', String(offset)]);
            if (result.timedOut)
                throw new Error(`OpenCLI catalog failed: page at offset ${offset} timed out`);
            if (result.code !== 0) {
                const failure = parseOpencliFailure(result.stdout);
                throw new Error('OpenCLI catalog failed: ' + (failure ? describeOpencliError(failure) : (result.stderr || result.stdout).slice(0, 500)));
            }
            const parsed = parseOpencliCatalogPage(result.stdout);
            items.push(...parsed.items);
            total = parsed.total ?? total;
            if (parsed.nextOffset === undefined) {
                if (total !== undefined && items.length < total)
                    throw new Error(`OpenCLI catalog ended early: ${items.length} of ${total} commands`);
                this.opencliNeedsHelp = new Set(items.map(item => item.command));
                return items.slice(0, 10_000);
            }
            if (parsed.nextOffset <= offset || parsed.items.length === 0)
                throw new Error(`OpenCLI catalog paging did not advance at offset ${offset}`);
            offset = parsed.nextOffset;
        }
        throw new Error(`OpenCLI catalog has more than ${MAX_PAGES * PAGE} commands; stopped`);
    }
    /** Arguments, domain and example of one command from `<site> <name> --help -f json` (same fields in 1.8 and 2.x). A failure leaves the item as it is. */
    async fillOpencliHelp(item, signal) {
        let help = this.opencliHelpCache.get(item.command);
        if (!help) {
            try {
                const words = [item.site, ...item.name.split(/\s+/)].filter(Boolean);
                const result = await this.opencliLocal([...words, '--help', '-f', 'json'], { timeoutMs: 20_000, signal });
                const parsed = result.code === 0 && !result.timedOut ? parseOpencliHelp(result.stdout) : undefined;
                if (parsed) {
                    help = parsed;
                    this.opencliHelpCache.set(item.command, parsed);
                }
            }
            catch { /* this item stays without arguments */ }
        }
        return help ? { ...item, args: help.args, ...help.domain ? { domain: help.domain } : {}, ...help.example ? { example: help.example } : {} } : item;
    }
    async opencliCatalog(filter = {}, signal) {
        if (!this.config.opencliEnabled)
            throw new Error('dsh-browser: OpenCLI is disabled');
        const support = opencliSupport();
        if (support.state === 'unsupported')
            throw new Error('dsh-browser: ' + support.message);
        // Each caller stops its own waiting when it is cancelled or the service closes.
        const call = new Lease(this.life, signal);
        call.check();
        if (!this.opencliCatalogCache) {
            // One load is shared by every caller, so no caller's signal may end it; only the service closing does.
            let loading = this.opencliCatalogLoading;
            if (!loading) {
                const own = this.loadOpencliCatalog(support.state === 'ok' ? support.version : undefined, this.life)
                    .then(items => (this.opencliCatalogCache = items))
                    .finally(() => { if (this.opencliCatalogLoading === own)
                    this.opencliCatalogLoading = undefined; });
                own.catch(() => { });
                loading = this.opencliCatalogLoading = own;
            }
            await call.race(loading).catch((error) => {
                throw signal?.aborted ? new Error('dsh-browser: aborted while waiting for the OpenCLI catalog') : error;
            });
        }
        const found = filterOpencliCatalog(this.opencliCatalogCache ?? [], filter);
        // 2.x rows carry no arguments and the model needs them: for a short answer they come from the command's own help, three at a time.
        if (found.length === 0 || found.length > 10 || !found.some(item => this.opencliNeedsHelp.has(item.command)))
            return found;
        const filled = [];
        for (let start = 0; start < found.length; start += 3) {
            call.check();
            filled.push(...await Promise.all(found.slice(start, start + 3).map(item => this.opencliNeedsHelp.has(item.command) ? this.fillOpencliHelp(item, call.signal) : item)));
        }
        call.check();
        return filled;
    }
    async crawl(startUrls, opts = {}) {
        if (startUrls.length < 1 || startUrls.length > 5)
            throw new Error('browser crawl requires 1 to 5 start URLs');
        const normalized = startUrls.map(value => {
            const url = new URL(value);
            if (!['http:', 'https:'].includes(url.protocol))
                throw new Error('browser crawl only supports HTTP(S) URLs');
            url.hash = '';
            return url.href;
        });
        this.refreshPolicy();
        const limits = this.usageGovernor.policy;
        const maxPages = opts.maxPages ?? limits.maxPagesPerRun;
        const maxDepth = opts.maxDepth ?? limits.maxDepth;
        if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > limits.maxPagesPerRun) {
            throw new Error('browser crawl maxPages must be from 1 to configured usagePolicy.maxPagesPerRun (' + limits.maxPagesPerRun + ')');
        }
        if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > limits.maxDepth) {
            throw new Error('browser crawl maxDepth must be from 0 to configured usagePolicy.maxDepth (' + limits.maxDepth + ')');
        }
        const maxCharsPerPage = Math.min(Math.max(opts.maxCharsPerPage ?? 20_000, 1_000), 50_000);
        const sameOrigin = opts.sameOrigin ?? true;
        const allowedOrigins = new Set(normalized.map(value => new URL(value).origin));
        const queue = normalized.map(url => ({ url, depth: 0 }));
        const seen = new Set(normalized);
        const pages = [];
        const errors = [];
        const before = this.usageGovernor.snapshot();
        const started = Date.now();
        const session = await this.transientContext(normalized[0], { anonymous: true });
        try {
            while (queue.length && pages.length + errors.length < maxPages) {
                if (opts.signal?.aborted)
                    throw new Error('browser crawl aborted');
                session.claim.check();
                const item = queue.shift();
                const page = await session.context.newPage();
                try {
                    page.setDefaultTimeout(30_000);
                    const response = await this.navigate(page, item.url, { waitUntil: 'domcontentloaded', timeout: 30_000 }, session.claim, opts.signal);
                    const status = Number(response?.status?.() ?? 0);
                    if (sameOrigin && !allowedOrigins.has(new URL(page.url()).origin)) {
                        errors.push({ url: item.url, depth: item.depth, status, error: 'cross-origin redirect blocked: ' + page.url() });
                        continue;
                    }
                    if (status >= 400) {
                        errors.push({ url: item.url, depth: item.depth, status, error: 'HTTP ' + status });
                        continue;
                    }
                    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => { });
                    const data = await page.evaluate('(' + CRAWL_EXTRACTOR + ')(' + maxCharsPerPage + ')');
                    pages.push({ url: page.url(), title: String(data.title ?? ''), text: String(data.text ?? ''), depth: item.depth, status });
                    if (item.depth >= maxDepth)
                        continue;
                    for (const rawLink of Array.isArray(data.links) ? data.links : []) {
                        let link;
                        try {
                            link = new URL(rawLink);
                            link.hash = '';
                        }
                        catch {
                            continue;
                        }
                        if (sameOrigin && !allowedOrigins.has(link.origin))
                            continue;
                        const href = link.href;
                        if (seen.has(href) || seen.size >= maxPages * 25)
                            continue;
                        seen.add(href);
                        queue.push({ url: href, depth: item.depth + 1 });
                    }
                }
                catch (error) {
                    errors.push({ url: item.url, depth: item.depth, error: String(error).slice(0, 500) });
                }
                finally {
                    await page.close().catch(() => { });
                }
            }
        }
        finally {
            await this.endContext(session.context);
        }
        const after = this.usageGovernor.snapshot();
        return {
            pages,
            errors,
            stats: {
                pagesVisited: pages.length + errors.length,
                queued: queue.length,
                elapsedMs: Date.now() - started,
                waitMs: after.totalWaitMs - before.totalWaitMs,
                backoffEvents: after.backoffEvents - before.backoffEvents,
            },
            warnings: [
                'Bounded crawl: respect each site\'s terms, robots directives, copyright, privacy, and applicable law.',
                'No-approval mode skips human confirmation only; concurrency, burst, page/depth budgets, and server-pressure backoff remain active.',
            ],
        };
    }
    scriptCatalog() {
        return BUILTIN_SCRIPTS.map(script => ({
            id: script.id,
            name: script.name,
            description: script.description,
            sha256: validateUserscript(script.source).sha256,
        }));
    }
    validateUserscript(source, targetUrl) {
        return validateUserscript(source, targetUrl);
    }
    async runScript(url, source, opts = {}) {
        const validation = validateUserscript(source, url);
        if (!validation.valid)
            throw new Error('userscript validation failed: ' + validation.errors.join('; '));
        const session = await this.transientContext(url, opts);
        const page = await this.firstPage(session);
        const signal = opts.signal;
        const onAbort = () => void page.close().catch(() => { });
        if (signal?.aborted)
            onAbort();
        else
            signal?.addEventListener('abort', onAbort);
        let timer;
        try {
            page.setDefaultTimeout(30_000);
            await this.navigate(page, url, { waitUntil: 'domcontentloaded', timeout: 30_000 }, session.claim, signal);
            await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => { });
            await applyRuleSteps(page, session.rulePack);
            const finalValidation = validateUserscript(source, page.url());
            if (!finalValidation.valid)
                throw new Error('userscript redirected outside its allowed match: ' + finalValidation.errors.join('; '));
            const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 15_000, 1_000), 30_000);
            const timeout = new Promise((_resolve, reject) => {
                timer = setTimeout(() => {
                    void page.close().catch(() => { });
                    reject(new Error('userscript timed out after ' + timeoutMs + 'ms'));
                }, timeoutMs);
            });
            const executed = await Promise.race([executeUserscript(page, source, 100_000, opts.inputs), timeout]);
            await this.finishAnswer(session.context, page, signal);
            return {
                url: page.url(),
                name: validation.metadata.name,
                sha256: validation.sha256,
                capabilities: validation.capabilities,
                resultJson: executed.resultJson,
                truncated: executed.truncated,
            };
        }
        finally {
            if (timer)
                clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            await this.endContext(session.context);
        }
    }
    runBuiltinScript(url, id, opts = {}) {
        return this.runScript(url, builtinScript(id).source, opts);
    }
    runUserscript(url, source, opts = {}) {
        return this.runScript(url, source, opts);
    }
    // ── interactive surface (one context + page PER SESSION) ──────────────────
    /**
     * Run a call that opens or navigates on a session. Such calls take turns, until their page has settled: two at a time
     * would interrupt each other's navigation and read each other's page. A queued call must not enter the queue itself.
     *
     * The call belongs to the session as it is now. When the session is closed, evicted or shut down, the caller hears of
     * it at once, whatever the call is waiting for; nobody waits for the call itself, so it must check `lease` after every
     * wait. Its successors have a new lease and a new queue, and do not wait for it either.
     */
    async inSession(opts, work) {
        this.life.check();
        opts.signal?.throwIfAborted();
        const state = this.state(opts.session);
        return this.queued(state, state.lease, opts.signal, call => work(state, call));
    }
    /**
     * `work` gets a lease of its own, which ends with the session's or when `signal` cancels this call. A call that is
     * cancelled while it waits for its turn leaves at once and does nothing; the calls behind it still wait for those in
     * front of it.
     */
    queued(state, lease, signal, work) {
        const turn = lease.ended ? undefined : state.queue;
        const call = new Lease(lease, signal);
        const run = (async () => {
            if (turn)
                await call.race(turn);
            call.check();
            try {
                return await work(call);
            }
            catch (error) {
                // What broke under the call when the session went is not the reason.
                lease.check();
                throw error;
            }
        })();
        const settled = Promise.all([turn, run.then(() => { }, () => { })]).then(() => { });
        if (!lease.ended)
            state.queue = settled;
        this.running.add(settled);
        void settled.then(() => {
            this.running.delete(settled);
            if (state.queue === settled)
                state.queue = undefined;
        });
        return lease.race(run);
    }
    /**
     * Return the calling session's live page, creating one when needed.
     *
     * `session` is the key from {@link sessionKeyFor}. Every read and write below
     * is confined to that bucket, which is what stops one session from observing
     * or mutating another's page, cookies, console or network log.
     */
    async ensureActivePage(targetUrl, opts = {}) {
        const { page } = await this.ensurePage(targetUrl, opts);
        opts.signal?.throwIfAborted();
        return page;
    }
    async ensurePage(targetUrl, opts = {}) {
        if (targetUrl)
            assertHttpUrl(targetUrl);
        return this.inSession(opts, (state, call) => this.ensurePageIn(state, call, targetUrl, opts));
    }
    /** Navigate a session's page and let it settle, rule steps included. `landed` runs before any rule does. */
    async load(page, url, state, lease, opts = {}) {
        const { answer } = this.held.get(state.context) ?? {};
        await this.navigate(page, url, { waitUntil: 'domcontentloaded', timeout: 30_000 }, { check: () => lease.check(), signal: lease.signal, ...answer ? { answer } : {} }, opts.signal);
        lease.check();
        opts.landed?.();
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => { });
        lease.check();
        await applyRuleSteps(page, state.rulePack);
        if (opts.waitMs)
            await page.waitForTimeout(opts.waitMs);
        lease.check();
    }
    /**
     * {@link ensureActivePage} plus what it had to do to the session's context. `context` carries the per-call creation
     * options of `target.open`: an option the call leaves out keeps what the live context has (a context is only
     * rebuilt for a value that is different, never because a later call said nothing), and a new context starts from
     * the configured defaults. `rebuilt` names what differed when a live page was closed to make room for the new context.
     *
     * `authProfile` and `rulePack` follow the same rule, within their domains: left out, a live context keeps its own. When
     * the one in use does not cover `targetUrl` it is left behind (`dropped` says so): the page opens in a new context
     * that resolves like a first open, so a login state never reaches a host outside its `allowedDomains`. `hosts` are
     * further hosts the caller is going to visit (a recipe's goto steps): what is carried over must cover them too.
     *
     * Runs inside {@link inSession}, which supplies `state` and `lease`.
     */
    async ensurePageIn(state, lease, targetUrl, opts) {
        this.refreshPolicy();
        if (state.page && (state.page.isClosed() || !this.browserConnected())) {
            await this.releasePage(state);
            lease.check();
        }
        let rebuilt;
        const dropped = [];
        let profileId = opts.authProfile ?? this.config.defaultAuthProfile;
        let rulePackId = opts.rulePack;
        let wanted = effectiveContextOptions(this.config.contextDefaults, opts.context);
        if (state.page && !state.page.isClosed()) {
            if (!targetUrl)
                return { page: state.page };
            const applied = state.contextOptions ?? this.config.contextDefaults;
            wanted = { ...applied, ...opts.context };
            // The login state a context holds was cut to the profile's domains when the context was created. A policy
            // change that widened the profile (or moved its state file) afterwards is not in that context, so the next open
            // starts a new one; narrowing already closed the session in changePolicy.
            const liveProfile = state.profile ? this.authProfiles.get(state.profile.id) : undefined;
            const scopeChanged = !!state.profile && !!liveProfile
                && (liveProfile.storageStatePath !== state.profile.storageStatePath
                    || [...liveProfile.allowedDomains ?? []].sort().join('\n') !== [...state.profile.allowedDomains ?? []].sort().join('\n'));
            const hosts = [new URL(targetUrl).hostname, ...opts.hosts ?? []];
            if (opts.authProfile === undefined) {
                const outside = liveProfile && hosts.find(host => !hostAllowed(host, liveProfile.allowedDomains ?? []));
                if (!state.profile || (liveProfile && outside === undefined))
                    profileId = state.profile?.id;
                else if (outside !== undefined)
                    dropped.push(`auth profile ${state.profile.id} is not allowed for ${outside}`);
            }
            if (opts.rulePack === undefined && state.rulePack) {
                const { id } = state.rulePack;
                const outside = hosts.find(host => !rulePackMatches(this.config.rulePacks, id, host));
                if (outside === undefined)
                    rulePackId = id;
                else
                    dropped.push(`rule pack ${id} is not allowed for ${outside}`);
            }
            // Resolved before anything is closed: a profile or pack that cannot be used here must not cost the session its page.
            if (profileId)
                this.authProfiles.resolve(profileId, targetUrl);
            resolveRulePack(this.config.rulePacks, rulePackId, targetUrl);
            const sameProfile = (profileId || undefined) === state.profile?.id;
            const sameRulePack = (rulePackId || undefined) === state.rulePack?.id;
            const changedOptions = differingContextOptions(applied, wanted);
            if (sameProfile && sameRulePack && !scopeChanged && changedOptions.length === 0)
                return { page: state.page };
            rebuilt = [
                ...changedOptions,
                ...sameProfile ? [] : ['authProfile'],
                ...scopeChanged && sameProfile ? ['authProfileScope'] : [],
                ...sameRulePack ? [] : ['rulePack'],
            ];
            await this.releasePage(state);
            lease.check();
        }
        // An empty id says "none" to transientContext, where leaving it out would mean the default profile.
        const created = await this.transientContext(targetUrl, { authProfile: profileId ?? '', ...rulePackId ? { rulePack: rulePackId } : {}, context: wanted, interactive: true, lease });
        // Until here the context is this call's to end; once it is in the bucket, whoever closes the session ends it.
        const { context } = created;
        try {
            created.claim.check();
        }
        catch (error) {
            await this.endContext(context).catch(() => { });
            throw error;
        }
        state.context = context;
        state.profile = created.profile;
        state.rulePack = created.rulePack;
        state.contextOptions = created.contextOptions;
        // A popup (window.open, target=_blank) joins this session's page list; it never takes over the active page by itself.
        context.on('page', (opened) => { if (state.context === context)
            this.trackPage(state, opened); });
        let page;
        try {
            page = await context.newPage();
        }
        catch (error) {
            if (state.context === context)
                await this.releasePage(state).catch(() => { });
            lease.check();
            throw error;
        }
        if (state.context !== context) {
            lease.check();
            throw new Error('dsh-browser: this session has been closed while its page was being opened; open the page again.');
        }
        state.page = page;
        this.trackPage(state, page);
        return { page, ...rebuilt ? { rebuilt } : {}, ...dropped.length ? { dropped } : {} };
    }
    /**
     * Add a page to the session's list and wire its capture and close handling.
     * Idempotent: the context 'page' event and the explicit call both land here.
     */
    trackPage(state, page) {
        if (state.pages.some(entry => entry.page === page))
            return;
        const entry = { id: 't' + state.nextTarget++, page, generation: ++state.generationClock };
        state.pages.push(entry);
        this.pageEntries.set(page, entry);
        // Any committed navigation of the MAIN frame outdates what was observed: Playwright emits framenavigated for
        // cross-document loads, reloads and history moves and for same-document ones (pushState, hash). Subframes do not count.
        page.on('framenavigated', (frame) => {
            if (frame === page.mainFrame?.())
                entry.generation = ++state.generationClock;
        });
        const gone = () => {
            state.pages = state.pages.filter(entry => entry.page !== page);
            // A page that was not the active one just leaves the list.
            if (state.page !== page)
                return;
            // The active page closed: fall back to another open page of the same context before giving up the session.
            const fallback = state.pages[0]?.page;
            if (fallback && !fallback.isClosed?.()) {
                state.page = fallback;
                return;
            }
            const context = state.context;
            state.page = undefined;
            state.context = undefined;
            state.profile = undefined;
            state.rulePack = undefined;
            state.contextOptions = undefined;
            if (!context)
                return;
            void this.endContext(context).catch(() => { });
        };
        page.on('close', gone);
        page.on('crash', gone);
        // The listener lives and dies with the page (and so with the context); the record goes to this session's own list.
        page.on('download', (download) => { state.downloadJobs.set(download, this.saveBrowserDownload(state, download)); });
        page.on('console', (message) => {
            if (!state.captureConsole)
                return;
            const location = message.location?.();
            state.capturedConsole.push({
                type: String(message.type?.() ?? 'log').slice(0, 40),
                text: redactCaptureText(String(message.text?.() ?? '')),
                ...location?.url ? { url: redactCaptureUrl(location.url) } : {},
                timestamp: new Date().toISOString(),
            });
            if (state.capturedConsole.length > 200)
                state.capturedConsole.splice(0, state.capturedConsole.length - 200);
        });
        page.on('response', (response) => {
            if (!state.captureNetwork)
                return;
            const status = Number(response.status?.() ?? 0);
            if (status < 400)
                return;
            const request = response.request?.();
            state.capturedRequests.push({
                method: String(request?.method?.() ?? 'GET').slice(0, 20),
                url: redactCaptureUrl(String(response.url?.() ?? '')),
                status,
                timestamp: new Date().toISOString(),
            });
            if (state.capturedRequests.length > 200)
                state.capturedRequests.splice(0, state.capturedRequests.length - 200);
        });
        page.on('requestfailed', (request) => {
            if (!state.captureNetwork)
                return;
            state.capturedRequests.push({
                method: String(request.method?.() ?? 'GET').slice(0, 20),
                url: redactCaptureUrl(String(request.url?.() ?? '')),
                failure: redactCaptureText(String(request.failure?.()?.errorText ?? 'request failed'), 500),
                timestamp: new Date().toISOString(),
            });
            if (state.capturedRequests.length > 200)
                state.capturedRequests.splice(0, state.capturedRequests.length - 200);
        });
    }
    resetCapture(state, capture = []) {
        state.captureConsole = capture.includes('console');
        state.captureNetwork = capture.includes('network');
        state.capturedConsole = [];
        state.capturedRequests = [];
    }
    resolveTarget(page, target) {
        return resolveLocator(page, target);
    }
    /**
     * Run an action on a strict locator. More than one match performs nothing and
     * fails with LOCATOR_AMBIGUOUS plus a summary of the first candidates.
     */
    async onTarget(page, target, opts, run) {
        opts.signal?.throwIfAborted();
        return withStrictLocator(this.resolveTarget(page, target), run);
    }
    screenshotFile(options) {
        const filename = options.filename ?? `shot-${Date.now()}-${uid().slice(0, 8)}.${options.format === 'jpeg' ? 'jpg' : 'png'}`;
        if (filename !== path.basename(filename) || !/^[\w.() -]{1,160}$/.test(filename)) {
            throw new Error('observe.screenshot filename must be a plain file name inside snapshotDir');
        }
        const extension = path.extname(filename).toLowerCase();
        const inferred = extension === '.jpg' || extension === '.jpeg' ? 'jpeg' : extension === '.png' ? 'png' : undefined;
        const format = options.format ?? inferred ?? 'png';
        if (inferred && inferred !== format)
            throw new Error('observe.screenshot filename extension does not match format');
        if (!inferred)
            throw new Error('observe.screenshot filename must end in .png, .jpg, or .jpeg');
        return { file: path.join(this.config.snapshotDir, filename), format };
    }
    async captureScreenshot(page, options = {}) {
        fs.mkdirSync(this.config.snapshotDir, { recursive: true });
        if (options.target && options.clip)
            throw new Error('observe.screenshot cannot combine target and clip');
        if (options.target && options.fullPage)
            throw new Error('observe.screenshot cannot combine target and fullPage');
        if (options.quality !== undefined && (!Number.isInteger(options.quality) || options.quality < 0 || options.quality > 100)) {
            throw new Error('observe.screenshot quality must be an integer from 0 to 100');
        }
        const { file, format } = this.screenshotFile(options);
        if (format === 'png' && options.quality !== undefined)
            throw new Error('observe.screenshot quality is only supported for jpeg');
        const screenshotOptions = {
            path: file,
            type: format,
            ...options.quality !== undefined ? { quality: options.quality } : {},
        };
        if (options.clip) {
            const { x, y, width, height } = options.clip;
            if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 || width > 20_000 || height > 20_000) {
                throw new Error('observe.screenshot clip must use finite non-negative coordinates and dimensions from 1 to 20,000');
            }
            screenshotOptions.clip = options.clip;
        }
        else if (!options.target) {
            screenshotOptions.fullPage = options.fullPage ?? true;
        }
        if (options.target)
            await this.onTarget(page, options.target, options, locator => locator.screenshot(screenshotOptions));
        else
            await page.screenshot(screenshotOptions);
        return file;
    }
    /** `{targetId, generation}` of a tracked page (empty for a page the service does not track). */
    stamp(page) {
        const entry = this.pageEntries.get(page);
        return entry ? { targetId: entry.id, generation: entry.generation } : {};
    }
    /**
     * Refuse to act when the page's generation is not the one the caller observed. Nothing has been done yet
     * at this point, so the caller only needs to observe again.
     */
    assertGeneration(page, expected) {
        if (expected === undefined)
            return;
        const entry = this.pageEntries.get(page);
        if (!entry || entry.generation === expected)
            return;
        throw new TargetStaleError(`The page ${entry.id} is at generation ${entry.generation}, not ${expected}: it navigated since it was observed, so nothing was done.`, { targetId: entry.id, generation: entry.generation });
    }
    async readState(page, includeScreenshot) {
        const data = await evaluateExtractor(page, []);
        const state = {
            url: page.url(),
            title: String(data.title ?? ''),
            text: capText(String(data.text ?? '').replace(/\n{3,}/g, '\n\n').trim(), 100_000),
            ...this.stamp(page),
        };
        if (includeScreenshot)
            state.screenshotPath = await this.captureScreenshot(page);
        return state;
    }
    async open(url, opts = {}) {
        // Checked before anything is created or closed: a bad option must not cost the session its page.
        const wanted = resolveCallOptions(opts);
        assertHttpUrl(url);
        return this.inSession(opts, async (state, lease) => {
            const { page, rebuilt, dropped } = await this.ensurePageIn(state, lease, url, { ...opts, context: wanted });
            this.resetCapture(state, opts.capture);
            page.setDefaultTimeout(30_000);
            await this.load(page, url, state, lease, opts.waitMs ? { waitMs: opts.waitMs } : {});
            const result = await this.readState(page, true);
            lease.check();
            return {
                ...result,
                // The whole parameter set in effect, always: the configured defaults with what this call (or the context from an
                // earlier call) changed, each value tagged with where it came from.
                contextOptions: describeContextOptions(state.contextOptions ?? {}),
                contextSources: contextSources(state.contextOptions ?? {}, this.config.contextDefaults, wanted),
                ...rebuilt ? { contextRebuilt: {
                        changed: rebuilt,
                        note: 'The session\'s previous context was closed and a new one created because ' + rebuilt.join(', ') + ' changed; its pages (popups included) are gone and cookies not kept in an auth profile were dropped.' + (dropped ? ' Not carried over: ' + dropped.join('; ') + '.' : ''),
                    } } : {},
            };
        });
    }
    async click(target, opts = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        await this.onTarget(page, target, opts, locator => locator.click({ timeout: timeLeft(boundedTimeout(opts.timeoutMs, 'act.click timeoutMs'), opts) }));
        // The click may have closed the page it hit (a popup's own close button). That is a success, not TARGET_CLOSED.
        await page.waitForTimeout(opts.waitMs ?? 500).catch((error) => { if (!page.isClosed())
            throw error; });
        if (page.isClosed()) {
            const fallback = this.peek(opts.session)?.page;
            if (!fallback || fallback.isClosed())
                return { url: '', title: '', text: '', closedPage: true };
            return { ...await this.readState(fallback, true), closedPage: true };
        }
        return this.readState(page, true);
    }
    async type(target, text, opts = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        await this.onTarget(page, target, opts, locator => locator.fill(text, { timeout: timeLeft(boundedTimeout(opts.timeoutMs, 'act.fill timeoutMs'), opts) }));
        return this.readState(page, false);
    }
    /** Type key by key (pressSequentially), so per-key handlers fire; unlike `type`, which replaces the whole value. */
    async typeKeys(target, text, opts = {}) {
        const value = boundedString(text, 'act.type text', 10_000);
        const delay = opts.delayMs ?? 0;
        if (!Number.isFinite(delay) || delay < 0 || delay > 1_000)
            throw new Error('act.type delayMs must be between 0 and 1,000');
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        const timeout = timeLeft(boundedTimeout(opts.timeoutMs, 'act.type timeoutMs'), opts);
        await this.onTarget(page, target, opts, locator => locator.pressSequentially(value, { delay, timeout }));
        return this.readState(page, false);
    }
    async clear(target, opts = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        const timeout = timeLeft(boundedTimeout(opts.timeoutMs, 'act.clear timeoutMs'), opts);
        await this.onTarget(page, target, opts, locator => locator.clear({ timeout }));
        return this.readState(page, false);
    }
    async wait(target, opts = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        const modes = [target !== undefined, opts.urlPattern !== undefined, opts.networkIdle === true, opts.timeMs !== undefined].filter(Boolean);
        if (modes.length !== 1)
            throw new Error('act.wait requires exactly one target, urlPattern, networkIdle=true, or timeMs');
        const timeout = timeLeft(boundedTimeout(opts.timeoutMs, 'act.wait timeoutMs'), opts);
        if (target !== undefined)
            await this.onTarget(page, target, opts, locator => locator.waitFor({ state: opts.state ?? 'visible', timeout }));
        else if (opts.urlPattern !== undefined)
            await page.waitForURL(boundedString(opts.urlPattern, 'urlPattern', 2_000), { timeout });
        else if (opts.networkIdle)
            await page.waitForLoadState('networkidle', { timeout });
        else {
            const timeMs = opts.timeMs;
            if (!Number.isFinite(timeMs) || timeMs < 0 || timeMs > 10_000)
                throw new Error('act.wait timeMs must be between 0 and 10,000');
            await page.waitForTimeout(timeMs);
        }
        return this.readState(page, false);
    }
    async press(target, key, opts = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        const value = boundedString(key, 'act.press key', 100);
        if (target !== undefined)
            await this.onTarget(page, target, opts, locator => locator.press(value, { timeout: timeLeft(boundedTimeout(opts.timeoutMs, 'act.press timeoutMs'), opts) }));
        else
            await page.keyboard.press(value);
        return this.readState(page, false);
    }
    async select(target, values, opts = {}) {
        if (values.length < 1 || values.length > 20)
            throw new Error('act.select requires 1 to 20 values');
        values.forEach(value => boundedString(value, 'act.select value', 2_000));
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        await this.onTarget(page, target, opts, locator => locator.selectOption([...values], { timeout: timeLeft(boundedTimeout(opts.timeoutMs, 'act.select timeoutMs'), opts) }));
        return this.readState(page, false);
    }
    async check(target, checked = true, opts = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        const timeout = timeLeft(boundedTimeout(opts.timeoutMs, 'act.check timeoutMs'), opts);
        await this.onTarget(page, target, opts, locator => checked ? locator.check({ timeout }) : locator.uncheck({ timeout }));
        return this.readState(page, false);
    }
    async hover(target, opts = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        const timeoutMs = timeLeft(boundedTimeout(opts.timeoutMs, 'act.hover timeoutMs'), opts);
        const waitMs = Math.min(Math.max(opts.waitMs ?? 300, 0), timeoutMs);
        await this.onTarget(page, target, opts, locator => locator.hover({ timeout: timeoutMs }));
        await page.waitForTimeout(waitMs);
        return this.readState(page, true);
    }
    async setFiles(target, files, opts = {}) {
        if (files.length === 0 || files.length > 20)
            throw new Error('act.upload requires 1 to 20 files');
        const resolved = files.map(file => {
            if (!path.isAbsolute(file))
                throw new Error('act.upload requires absolute file paths: ' + file);
            const real = fs.realpathSync(file);
            if (!fs.statSync(real).isFile())
                throw new Error('act.upload path is not a file: ' + file);
            return real;
        });
        const totalBytes = resolved.reduce((total, file) => total + fs.statSync(file).size, 0);
        if (totalBytes > 512 * 1024 * 1024)
            throw new Error('act.upload total upload size exceeds 512 MiB');
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        await this.onTarget(page, target, opts, locator => locator.setInputFiles(resolved, { timeout: timeLeft(boundedTimeout(opts.timeoutMs, 'act.upload timeoutMs'), opts) }));
        return { ...await this.readState(page, true), files: resolved.map(file => path.basename(file)) };
    }
    /**
     * `expectOrigin`: run only in a document of exactly this origin, in `expectPage` (default: the page this session has
     * now); throws {@link OriginChangedError} and runs nothing otherwise.
     */
    async evaluate(expression, opts = {}) {
        const source = expression.trim();
        if (!source)
            throw new Error('script.evaluate requires a JavaScript expression');
        if (source.length > 20_000)
            throw new Error('script.evaluate expression exceeds 20,000 characters');
        const expected = opts.expectOrigin;
        // Checked before ensureActivePage, which would open a blank page for a session that lost its own.
        if (expected !== undefined && httpOrigin(this.pageStamp(opts.session ?? SHARED_SESSION)?.url) !== expected)
            throw new OriginChangedError(expected);
        const approved = opts.expectPage ?? this.sessions.get(opts.session ?? SHARED_SESSION)?.page;
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        // Another page of the same origin is not what was approved: its context can hold another login state.
        if (expected !== undefined && page !== approved)
            throw new OriginChangedError(expected);
        const timeoutMs = timeLeft(Math.min(Math.max(opts.timeoutMs ?? 15_000, 1_000), 30_000), opts);
        let timer;
        let timedOut = false;
        const timeout = new Promise((_resolve, reject) => {
            timer = setTimeout(() => {
                timedOut = true;
                void (async () => {
                    try {
                        const session = await page.context().newCDPSession(page);
                        try {
                            await session.send('Runtime.terminateExecution');
                        }
                        finally {
                            await session.detach().catch(() => { });
                        }
                        reject(new Error('script.evaluate timed out after ' + timeoutMs + 'ms; page JavaScript was terminated and the active page remains open'));
                    }
                    catch (error) {
                        reject(new Error('script.evaluate timed out after ' + timeoutMs + 'ms; unable to terminate page JavaScript without closing the active page: ' + String(error).slice(0, 200)));
                    }
                })();
            }, timeoutMs);
        });
        try {
            const script = `(async () => {\nconst value = await (${source}\n);\nconst json = JSON.stringify(value);\nif (json === undefined) throw new Error('expression result is not JSON-serializable');\nreturn { resultJson: json.slice(0, 100000), truncated: json.length > 100000 };\n})()`;
            let result;
            try {
                result = await Promise.race([expected === undefined ? page.evaluate(script) : evaluateOnOrigin(page, script, expected, () => {
                        if (timedOut)
                            throw new Error('the script was not sent in time');
                        opts.signal?.throwIfAborted();
                    }), timeout]);
            }
            catch (error) {
                if (timedOut)
                    throw new Error('script.evaluate timed out after ' + timeoutMs + 'ms; page JavaScript was terminated and the active page remains open');
                throw error;
            }
            return {
                url: page.url(),
                resultJson: result.resultJson,
                truncated: result.truncated,
                capabilities: ['dom', 'page-javascript', 'page-network', 'page-storage'],
                warnings: [
                    'The expression runs with the current page origin and login state. It can mutate the page, access non-HttpOnly cookies and browser storage, and issue requests allowed by the browser.',
                    'Use this capability according to the target site rules and applicable requirements. The caller/operator is responsible for that decision; dsh-browser only executes approved browser operations.',
                    'The expression has no Node.js or direct host-filesystem access. Downloads are not persisted or returned by this tool.',
                ],
            };
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    /**
     * The pages this session holds: the one it opened plus any popup that page
     * (or a later one) opened in the same context. Pure query: it never creates
     * a bucket and never changes the active page.
     */
    async listTargets(opts = {}) {
        const state = this.peek(opts.session);
        if (!state || !this.browserConnected())
            return { targets: [] };
        const targets = [];
        for (const entry of [...state.pages]) {
            if (entry.page.isClosed())
                continue;
            let title = '';
            try {
                title = String(await entry.page.title()).slice(0, 200);
            }
            catch { /* a page that is mid-navigation has no title yet */ }
            targets.push({ id: entry.id, url: entry.page.url(), title, active: entry.page === state.page, generation: entry.generation });
        }
        return { targets };
    }
    /** Make one of this session's pages the active page: every later action, read, and screenshot targets it. */
    async selectTarget(id, opts = {}) {
        const state = this.peek(opts.session);
        const entry = state?.pages.find(candidate => candidate.id === id && !candidate.page.isClosed());
        if (!state || !entry)
            throw new Error(`no active page with target id ${JSON.stringify(id)} in this session; target.list shows the open pages`);
        state.page = entry.page;
        await entry.page.bringToFront().catch(() => { });
        await entry.page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => { });
        return { id, ...await this.readState(entry.page, false) };
    }
    async scroll(deltaY, opts = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        this.assertGeneration(page, opts.expectGeneration);
        await page.mouse?.wheel(0, deltaY || 2000).catch(() => { });
        await page.waitForTimeout(opts.waitMs ?? 500);
        return this.readState(page, false);
    }
    async read(opts = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        return this.readingNavigation(page, () => this.readState(page, false));
    }
    /**
     * Run a read of the page. If the page navigates under it ("Execution context was destroyed"), the read is
     * tried once more on the new document; if that fails the same way the page is still moving, which is a
     * stale observation (TARGET_STALE), not a failed action. Nothing a read does changes the page.
     */
    async readingNavigation(page, run) {
        const destroyed = (error) => /Execution context was destroyed|Cannot find context with specified id|Frame was detached|frame got detached/i.test(error instanceof Error ? error.message : String(error));
        try {
            return await run();
        }
        catch (error) {
            if (!destroyed(error))
                throw error;
        }
        await page.waitForLoadState?.('domcontentloaded', { timeout: 5_000 }).catch(() => { });
        try {
            return await run();
        }
        catch (error) {
            if (!destroyed(error))
                throw error;
            const stamp = this.stamp(page);
            throw new TargetStaleError(`The page ${stamp.targetId ?? ''} navigated while it was being read (Execution context was destroyed, twice): the observation is stale and nothing was changed.`, { targetId: stamp.targetId ?? '', generation: stamp.generation ?? 0 });
        }
    }
    /**
     * Structured observation of the active page (or of one element's subtree): readable text, controls, links,
     * and tables, each section bounded by `maxItems` and the whole record by `maxBytes` (see src/observe.ts).
     * With only the default `content` section, no scope and no limits it is exactly {@link read}.
     */
    async observe(opts = {}) {
        const request = normalizeObserve(opts);
        const page = await this.ensureActivePage(undefined, callOptions(opts));
        return this.readingNavigation(page, () => this.observeOnce(page, request, opts));
    }
    async observeOnce(page, request, opts) {
        const base = scopeBase(request.target);
        const structured = request.sections.some(section => section !== 'content');
        const wantsText = request.sections.includes('content');
        if (!structured && request.target === undefined && opts.maxBytes === undefined && opts.maxItems === undefined)
            return { ...await this.readState(page, false) };
        const generationBefore = this.stamp(page).generation;
        let title = '';
        let url = page.url();
        let text;
        if (wantsText) {
            if (request.target === undefined) {
                const state = await this.readState(page, false);
                title = state.title;
                url = state.url;
                text = state.text;
            }
            else {
                const locator = resolveLocator(page, request.target);
                text = capText(String(await withStrictLocator(locator, l => l.innerText({ timeout: request.timeoutMs }))).replace(/\n{3,}/g, '\n\n').trim(), 100_000);
            }
        }
        if (!title)
            title = String(await page.title().catch(() => '')).slice(0, 500);
        const raw = structured ? await scanPage(page, request, base) : undefined;
        const described = raw ? await describeScan(page, raw, request, base) : undefined;
        const stamp = this.stamp(page);
        const limits = [...described?.limits ?? []];
        if (generationBefore !== stamp.generation)
            limits.push('the page navigated while it was being observed; observe again');
        const head = {
            url, title,
            ...stamp.targetId !== undefined ? { targetId: stamp.targetId } : {},
            // The generation from before the scan: if the page moved meanwhile, a guarded action based on this fails stale.
            ...generationBefore !== undefined ? { generation: generationBefore } : {},
            ...described && Object.keys(described.counts).length ? { counts: described.counts } : {},
            ...raw && raw.shadowRoots > 0 ? { scanned: { shadowRoots: raw.shadowRoots } } : {},
            ...described?.frames ? { frames: described.frames } : {},
            ...limits.length ? { limits } : {},
        };
        const fitted = fitObservation({
            head,
            ...text !== undefined ? { text } : {},
            ...described?.controls ? { controls: described.controls } : {},
            ...described?.links ? { links: described.links } : {},
            ...described?.tables ? { tables: described.tables } : {},
        }, request.maxBytes, raw?.counts ?? {}, request.maxItems);
        return { ...fitted.record, ...fitted.truncation ? { truncation: fitted.truncation } : {} };
    }
    // ── downloads (state is per session; files go only to config.downloadDir) ─────────────────
    pushDownload(state, record) {
        state.downloads.push(record);
        if (state.downloads.length > DOWNLOAD_HISTORY_LIMIT)
            state.downloads.splice(0, state.downloads.length - DOWNLOAD_HISTORY_LIMIT);
        return record;
    }
    failedDownload(state, url, suggestedFilename, source, error) {
        return this.pushDownload(state, {
            id: 'd' + state.nextDownload++, url: redactCaptureUrl(url), status: 'failed', source, suggestedFilename,
            error: redactCaptureText(String(error instanceof Error ? error.message : error), 500), timestamp: new Date().toISOString(),
        });
    }
    /**
     * Save one browser download event (navigation to an attachment, a click, a script-created link) into the
     * download directory and record the outcome in the session that owns the page. Never rejects: a failure is a
     * `failed` record with the partial file removed, so nothing half-written is ever reported as a result.
     */
    async saveBrowserDownload(state, download) {
        const requested = state.downloadFilename;
        state.downloadFilename = undefined;
        const url = String(download.url?.() ?? '');
        const suggested = String(download.suggestedFilename?.() ?? '');
        const dir = this.config.downloadDir;
        let temporary;
        try {
            fs.mkdirSync(dir, { recursive: true });
            const name = resolveDownloadFilename({ ...requested !== undefined ? { requested } : {}, suggested, url });
            temporary = temporaryDownloadPath(dir);
            const source = await download.createReadStream();
            if (!source)
                throw new Error('the browser did not provide the downloaded bytes: ' + String(await download.failure?.() ?? 'unknown reason'));
            const { bytes, sha256 } = await streamToFile(source, temporary, this.config.downloadMaxBytes);
            const failure = await download.failure?.();
            if (failure)
                throw new Error('the download failed: ' + String(failure));
            if (bytes === 0)
                throw new Error('the download produced zero bytes; nothing was saved');
            const saved = claimDownloadPath(dir, name, temporary);
            temporary = undefined;
            return this.pushDownload(state, {
                id: 'd' + state.nextDownload++, url: redactCaptureUrl(url), status: 'saved', source: 'browser', suggestedFilename: suggested || name,
                path: saved, bytes, sha256, timestamp: new Date().toISOString(),
            });
        }
        catch (error) {
            removeQuietly(temporary);
            if (error instanceof DownloadLimitError)
                await download.cancel?.().catch(() => { });
            return this.failedDownload(state, url, suggested, 'browser', error);
        }
    }
    /**
     * `target.download`: save a URL into the download directory.
     *
     * First an HTTP request made through the session's own context (its cookies and login state, its proxy and
     * user agent); if that does not produce bytes, the URL is opened in a throwaway page of the same context and the
     * attachment download that navigation triggers is captured. A request that returns nothing is an error, never a
     * zero-byte file. The session's own page is not navigated.
     */
    async download(url, opts = {}) {
        this.assertEnabled();
        let parsed;
        try {
            parsed = new URL(url);
        }
        catch {
            throw new Error('target.download requires an HTTP(S) URL');
        }
        if (!['http:', 'https:'].includes(parsed.protocol))
            throw new Error('target.download requires an HTTP(S) URL');
        // Both are checked before anything is fetched or created.
        const requested = opts.filename !== undefined ? sanitizeDownloadName(opts.filename, true) : undefined;
        const timeoutMs = opts.timeoutMs ?? 60_000;
        if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 150_000)
            throw new Error('target.download timeoutMs must be between 1,000 and 150,000 ms');
        const maxBytes = this.config.downloadMaxBytes;
        const dir = this.config.downloadDir;
        this.refreshPolicy();
        this.life.check();
        const state = this.state(opts.session);
        const { lease } = state;
        if (state.page && !state.page.isClosed() && this.browserConnected()) {
            // The session's login state may only be sent where its auth profile is allowed to go; open() applies the same rule.
            if (state.profile)
                this.authProfiles.resolve(state.profile.id, url);
        }
        else {
            await this.ensurePage(url, { session: opts.session, signal: opts.signal });
            lease.check();
        }
        const { context, profile } = state;
        if (!context)
            throw new Error('dsh-browser: no browser context is available for the download');
        // The download belongs to the context it started in, with the login state that one holds.
        const check = () => {
            lease.check();
            opts.signal?.throwIfAborted();
            if (state.context !== context)
                throw new Error('target.download was stopped: the session\'s context has been closed or replaced meanwhile');
        };
        const deadline = Date.now() + timeoutMs;
        const signal = opts.signal;
        let requestFailure = '';
        fs.mkdirSync(dir, { recursive: true });
        // 1. A request with the session's cookies.
        let temporary;
        try {
            const response = await this.usageGovernor.run(url, () => { check(); return context.request.get(url, { timeout: timeoutMs, failOnStatusCode: false }); }, signal);
            const status = Number(response.status?.() ?? 0);
            const landed = httpAddress(response.url?.());
            if (status >= 200 && status < 400)
                this.usageGovernor.noteLanding(url, landed, status);
            else if ([429, 502, 503, 504].includes(status)) {
                const retryAfter = String(response.headers?.()?.['retry-after'] ?? '');
                this.usageGovernor.noteLanding(url, landed, status, /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : undefined);
            }
            if (!response.ok())
                throw new Error(`the server answered HTTP ${status}`);
            const finalUrl = String(response.url?.() ?? url);
            const final = new URL(finalUrl);
            if (!['http:', 'https:'].includes(final.protocol))
                throw new Error('the request ended on a non-HTTP(S) URL');
            if (profile)
                this.authProfiles.resolve(profile.id, finalUrl);
            const headers = response.headers?.() ?? {};
            const declared = Number(headers['content-length']);
            if (Number.isFinite(declared) && declared > maxBytes)
                throw new DownloadLimitError(maxBytes);
            const body = await response.body();
            check();
            if (body.length === 0)
                throw new Error('the response body was empty (zero bytes)');
            const suggested = contentDispositionFilename(headers['content-disposition']);
            const name = resolveDownloadFilename({ ...requested !== undefined ? { requested } : {}, suggested, url: finalUrl });
            temporary = temporaryDownloadPath(dir);
            const { bytes, sha256 } = writeBufferToFile(body, temporary, maxBytes);
            const saved = claimDownloadPath(dir, name, temporary);
            temporary = undefined;
            const record = this.pushDownload(state, {
                id: 'd' + state.nextDownload++, url: redactCaptureUrl(finalUrl), status: 'saved', source: 'request',
                suggestedFilename: suggested || name, path: saved, bytes, sha256, timestamp: new Date().toISOString(),
            });
            return downloadResult(record, url);
        }
        catch (error) {
            removeQuietly(temporary);
            if (signal?.aborted)
                throw error;
            check();
            // A size or policy failure is final: another route would meet the same limit or send the login state where it must not go.
            if (error instanceof DownloadLimitError) {
                this.failedDownload(state, url, '', 'request', error);
                throw error;
            }
            if (/auth profile .* is not allowed/.test(String(error))) {
                this.failedDownload(state, url, '', 'request', error);
                throw error;
            }
            requestFailure = String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 300);
        }
        // 2. Navigation: the attachment download the URL triggers, captured from a page of the same context.
        const remaining = Math.max(deadline - Date.now(), 5_000);
        const page = await context.newPage();
        try {
            check();
        }
        catch (error) {
            await page.close().catch(() => { });
            throw error;
        }
        this.trackPage(state, page);
        state.downloadFilename = requested;
        let recorded = false;
        try {
            page.setDefaultTimeout(remaining);
            const waiting = page.waitForEvent('download', { timeout: remaining }).then((value) => value, () => undefined);
            let navigation = {};
            const navigated = this.usageGovernor.run(url, () => { check(); return page.goto(url, { waitUntil: 'commit', timeout: remaining }); }, signal)
                .then((response) => { navigation = { response }; }, (error) => { navigation = { error }; });
            // A download makes goto fail with "Download is starting"; a page that simply loaded leaves a short grace for the event.
            const download = await Promise.race([
                waiting,
                navigated.then(() => Promise.race([waiting, new Promise(resolve => setTimeout(() => resolve(undefined), 1_500))])),
            ]);
            if (signal?.aborted)
                throw new Error('target.download aborted');
            if (!download) {
                const reason = navigation.error
                    ? 'navigation failed: ' + String(navigation.error?.message ?? navigation.error).split('\n')[0].slice(0, 200)
                    : `the URL loaded as a page (HTTP ${Number(navigation.response?.status?.() ?? 0)}) and did not start a download`;
                throw new Error(`could not download ${redactCaptureUrl(url)}: request failed (${requestFailure}); ${reason}`);
            }
            const job = state.downloadJobs.get(download);
            const record = job ? await job : undefined;
            // The download listener records what it saw, failures included; only a failure it never saw is recorded below.
            recorded = !!record;
            if (!record)
                throw new Error(`could not download ${redactCaptureUrl(url)}: the browser download was not captured`);
            if (record.status !== 'saved')
                throw new Error(`could not download ${redactCaptureUrl(url)}: request failed (${requestFailure}); ${record.error ?? 'download failed'}`);
            return downloadResult(record, url);
        }
        catch (error) {
            if (!recorded)
                this.failedDownload(state, url, '', 'request', error);
            throw error;
        }
        finally {
            state.downloadFilename = undefined;
            await page.close().catch(() => { });
        }
    }
    /** `inspect.downloads`: this session's download records (newest last); reading never creates a session bucket. */
    downloadRecords(opts = {}) {
        const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 20), 1), DOWNLOAD_HISTORY_LIMIT);
        const state = this.peek(opts.session);
        const all = state?.downloads ?? [];
        const records = all.slice(-limit).map(record => ({ ...record }));
        if (opts.clear && state)
            state.downloads = [];
        return { downloadDir: this.config.downloadDir, records, total: all.length };
    }
    consoleMessages(opts = {}) {
        const severities = ['debug', 'log', 'info', 'warning', 'error'];
        const threshold = opts.level ? severities.indexOf(opts.level) : 0;
        if (opts.level && threshold < 0)
            throw new Error('inspect.console level must be debug, log, info, warning, or error');
        const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 200);
        // A session that never captured has nothing to report; reading must not
        // mint it a bucket, or `inspect.console` would evict someone's page.
        const state = this.peek(opts.session) ?? newSessionState(this.life);
        const records = state.capturedConsole.filter(record => {
            const index = severities.indexOf(record.type === 'warn' ? 'warning' : record.type);
            return index < 0 || index >= threshold;
        }).slice(-limit);
        if (opts.clear)
            state.capturedConsole = [];
        return { enabled: state.captureConsole, records };
    }
    networkRequests(opts = {}) {
        const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 200);
        const state = this.peek(opts.session) ?? newSessionState(this.life);
        const records = state.capturedRequests.slice(-limit);
        if (opts.clear)
            state.capturedRequests = [];
        return { enabled: state.captureNetwork, records };
    }
    async screenshot(options = {}) {
        const page = await this.ensureActivePage(undefined, callOptions(options));
        return { path: await this.captureScreenshot(page, options) };
    }
    /**
     * Run a recipe on the session's page.
     *
     * A business failure comes back as a value (`executionStatus`, `failedStep`,
     * `completedSteps`, `effects`), never as an exception; only problems before
     * any step ran (no page, navigation failure, a malformed recipe) throw.
     *
     * Cancelling stops this recipe only: the session page stays open and usable.
     * A step that is already running cannot be interrupted, so the call returns
     * once that step has returned. The caller therefore still holds the session
     * (browser_call is serialized per agent) until the page is quiet again.
     */
    async recipe(steps, opts = {}) {
        if (opts.isolated)
            return this.isolatedRecipe(steps, opts);
        const existing = this.peek(opts.session)?.page;
        if (!opts.url && (!existing || existing.isClosed()))
            throw new Error('browser recipe requires url or an active target.open page');
        if (opts.url)
            assertHttpUrl(opts.url);
        const { state, lease, page } = await this.inSession(opts, async (state, call) => {
            const { lease } = state;
            const { page } = await this.ensurePageIn(state, call, opts.url, { ...opts, hosts: gotoHosts(steps) });
            await this.startRecipe(page, state, lease, opts);
            return { state, lease, page };
        });
        return this.runRecipeOn(page, state, lease, steps, opts);
    }
    /** A recipe in its own context: nothing of the caller's session (page, cookies, storage, journal) is shared or changed. */
    async isolatedRecipe(steps, opts) {
        if (!opts.url)
            throw new Error('an isolated recipe run requires url');
        const state = newSessionState(this.life);
        const { lease } = state;
        const created = await this.transientContext(opts.url, { ...opts, lease });
        state.context = created.context;
        state.profile = created.profile;
        state.rulePack = created.rulePack;
        try {
            state.context.on('page', (opened) => { if (state.context)
                this.trackPage(state, opened); });
            state.page = await state.context.newPage();
            this.trackPage(state, state.page);
            const { context, page } = state;
            await this.startRecipe(page, state, lease, opts);
            const result = await this.runRecipeOn(page, state, lease, steps, opts);
            // A recipe that failed or was cancelled comes back as a value too.
            if (result.executionStatus === 'completed')
                await this.finishAnswer(context, page, opts.signal);
            return result;
        }
        finally {
            await this.releasePage(state).catch(() => { });
        }
    }
    /** Throws when the login state or the rule pack of a session's context may not be used on a URL. */
    assertContextCovers(state, url) {
        this.refreshPolicy();
        if (state.profile)
            this.authProfiles.resolve(state.profile.id, url);
        const { hostname } = new URL(url);
        if (state.rulePack && !rulePackMatches(this.config.rulePacks, state.rulePack.id, hostname))
            throw new Error(`rule pack ${state.rulePack.id} is not allowed for ${hostname}`);
    }
    async startRecipe(page, state, lease, opts) {
        if (!opts.url)
            return;
        page.setDefaultTimeout(30_000);
        await this.load(page, opts.url, state, lease, opts);
    }
    async runRecipeOn(page, state, lease, steps, opts) {
        const options = { legacy: opts.legacyRecipe };
        if (opts.schemaVersion === 2) {
            let startOrigin;
            try {
                startOrigin = new URL(page.url()).origin;
            }
            catch { /* about:blank has no origin */ }
            Object.assign(options, {
                schemaVersion: 2,
                ...opts.postconditions ? { postconditions: opts.postconditions } : {},
                ...opts.outputSchema ? { outputSchema: opts.outputSchema } : {},
                ...opts.allowedDomains ? { allowedDomains: opts.allowedDomains } : {},
                ...opts.gotoSameOrigin && startOrigin && startOrigin !== 'null' ? { sameOrigin: startOrigin } : {},
                // Same navigation path as target.open: the session's queue, usage governor, settle, rule steps.
                // The context keeps its login state and rule pack for the whole recipe, so goto stays where both are allowed:
                // refused before anything is requested, and again for the host a redirect landed on, before its rules run.
                goto: (target) => this.queued(state, lease, opts.signal, async () => {
                    // Another call on the session may have had its turn since the last step and replaced the page.
                    if (page.isClosed())
                        throw new Error('the page of this recipe has been closed');
                    this.assertContextCovers(state, target);
                    await this.load(page, target, state, lease, { signal: opts.signal, landed: () => this.assertContextCovers(state, page.url()) });
                }),
            });
        }
        const run = await runRecipe(page, steps, () => this.captureScreenshot(page), opts.signal, options);
        const result = await this.readState(page, false).catch(() => ({ url: page.isClosed() ? '' : page.url(), title: '', text: '' }));
        return { ...result, ...run, steps: run.completedSteps };
    }
    /**
     * Close one session's page.
     *
     * `session` is the caller's bucket: a tool call closes only the page that
     * session opened. Only a caller with no session (a service consumer outside
     * the agent loop) reaches the shared bucket, which preserves the historical
     * behaviour for those consumers.
     */
    async closePage(session) {
        if (!session)
            return;
        // Calls that are still opening or navigating are cancelled, not waited for; what comes next starts afresh.
        session.lease.end(this.sessionClosedError('its page was closed'));
        session.lease = new Lease(this.life);
        session.queue = undefined;
        const { releasing } = session;
        await this.releasePage(session);
        // A rebuild that was just cancelled may still be saving the context it replaced: the caller hears how that went.
        await releasing;
    }
    /** Empty the bucket and end its context. The caller decides what becomes of the calls that use the session. */
    async releasePage(session) {
        const { page, context } = session;
        session.page = undefined;
        session.pages = [];
        session.context = undefined;
        session.profile = undefined;
        session.rulePack = undefined;
        session.contextOptions = undefined;
        session.capturedConsole = [];
        session.capturedRequests = [];
        if (!context)
            return;
        const ended = this.endContext(context, page);
        session.releasing = ended;
        try {
            await ended;
        }
        finally {
            if (session.releasing === ended)
                session.releasing = undefined;
        }
    }
    async status(opts = {}) {
        let chromiumInstalled = false;
        let chromiumExecutablePath;
        try {
            const pw = loadBrowserRuntime(this.config.browserRuntime);
            const expectedPath = this.config.executablePath || pw.chromium.executablePath();
            if (typeof expectedPath === 'string' && expectedPath.trim()) {
                chromiumExecutablePath = path.resolve(expectedPath);
                chromiumInstalled = fs.existsSync(chromiumExecutablePath);
            }
        }
        catch {
            chromiumInstalled = false;
        }
        const support = opencliSupport();
        const opencli = support.state === 'missing' ? undefined : support.location;
        const opencliInstalled = opencli !== undefined;
        const resolvedOpencliEntryPath = opencli ? path.resolve(opencli.entry) : undefined;
        const runtimeWarnings = this.config.browserRuntime === 'patchright'
            ? [
                'Patchright is Chromium-only and disables Playwright console APIs to avoid Runtime.enable detection.',
                ...(this.config.channel !== 'chrome' || this.config.headless
                    ? ['Patchright stealth is strongest with channel=chrome and headless=false; current settings favor automation/test compatibility.']
                    : []),
            ]
            : [];
        let plan;
        try {
            plan = this.browserPlan(loadBrowserRuntime(this.config.browserRuntime));
        }
        catch {
            plan = this.browserPlan(undefined);
        }
        if (!plan.ready && (this.config.channel === 'chromium' || !!this.config.executablePath)) {
            runtimeWarnings.push(`Expected Chromium executable is missing: ${chromiumExecutablePath ?? '(unknown)'}. ${this.launchFailure(plan)}`);
        }
        // OpenCLI is optional (it is not a dependency of this package), so its absence is reported as a hint, not a warning.
        // A version this plugin does not support is a warning: it is installed and enabled, and every opencli.* action refuses it.
        if (this.config.opencliEnabled && support.state === 'unsupported')
            runtimeWarnings.push(support.message);
        runtimeWarnings.push(...this.configWarnings());
        this.refreshPolicy();
        if (this.policyStore.warning)
            runtimeWarnings.push(this.policyStore.warning);
        return {
            enabled: this.config.enabled,
            channel: this.config.channel,
            browserRuntime: this.config.browserRuntime,
            runtimeWarnings,
            headless: this.config.headless,
            opencliEnabled: this.config.opencliEnabled,
            opencliInstalled,
            ...resolvedOpencliEntryPath ? { opencliEntryPath: resolvedOpencliEntryPath } : {},
            ...opencli ? { opencliSource: opencli.source } : {},
            ...support.state !== 'missing' && support.version ? { opencliVersion: support.version } : {},
            ...support.state === 'unsupported' ? { opencliUnsupported: support.message } : {},
            ...this.config.opencliEnabled && !opencliInstalled ? { opencliInstallHint: opencliMissingMessage() } : {},
            automationMode: this.config.automationMode,
            exposedTools: configuredBrowserTools(this.config.automationMode, this.config.automationAssets, this.config.enabled, this.config.toolSurface),
            exposedActions: configuredBrowserActions(this.config.automationMode, this.config.automationAssets, this.config.enabled),
            directInteractionPolicy: !this.config.enabled || this.config.automationMode === 'read-only' ? 'deny' : this.config.automationMode === 'standard' ? 'ask' : 'allow',
            mutatingRecipePolicy: !this.config.enabled || this.config.automationMode === 'read-only' ? 'deny' : this.config.automationMode === 'standard' ? 'ask' : 'allow',
            externalUserscriptPolicy: !this.config.enabled || this.config.automationMode === 'read-only' ? 'deny' : this.config.automationMode === 'unrestricted' ? 'allow' : 'ask',
            pageEvaluatePolicy: !this.config.enabled || this.config.automationMode === 'read-only' ? 'deny' : this.config.automationMode === 'unrestricted' ? 'allow' : 'ask',
            fileUploadPolicy: !this.config.enabled || this.config.automationMode === 'read-only' ? 'deny' : this.config.automationMode === 'unrestricted' ? 'allow' : 'ask',
            downloadPolicy: !this.config.enabled || this.config.automationMode === 'read-only' ? 'deny' : this.config.automationMode === 'unrestricted' ? 'allow' : 'ask',
            downloadDir: this.config.downloadDir,
            downloadMaxBytes: this.config.downloadMaxBytes,
            contextDefaults: describeContextOptions(this.config.contextDefaults),
            opencliRunPolicy: !this.config.enabled || this.config.automationMode === 'read-only' ? 'deny' : this.config.automationMode === 'unrestricted' ? 'allow' : 'ask',
            chromiumInstalled,
            ...chromiumExecutablePath ? { chromiumExecutablePath } : {},
            browser: {
                ready: plan.ready,
                source: plan.source,
                ...plan.path ? { path: plan.path } : {},
                ...plan.note ? { note: plan.note } : {},
                ...!plan.ready ? { installAdvice: this.launchFailure(plan) } : {},
            },
            systemBrowsers: this.systemBrowsers().map(({ channel, name, path: file }) => ({ channel, name, path: file })),
            usagePolicy: this.usageGovernor.policy,
            usageGovernor: this.usageGovernor.snapshot(),
            authProfiles: this.authProfiles.list().map(profile => {
                const writeBack = this.lastWriteBack.get(profile.id);
                return writeBack ? { ...profile, writeBack } : profile;
            }),
            rulePacks: Object.keys(this.config.rulePacks).sort(),
            builtinScripts: BUILTIN_SCRIPTS.map(script => script.id),
            externalUserscriptsRequireApproval: ['standard', 'autonomous'].includes(this.config.automationMode),
            mutatingRecipesRequireApproval: this.config.automationMode === 'standard',
            ...(() => {
                // Report only the caller's own page, so one session cannot observe that
                // another session currently has a page open. `peek` keeps this a pure
                // query: asking about a session never creates or evicts a bucket.
                const own = this.peek(opts.session);
                if (!this.browserConnected() || !own?.page || own.page.isClosed())
                    return {};
                return {
                    activeUrl: own.page.url(),
                    ...own.profile ? { activeAuthProfile: own.profile.id } : {},
                };
            })(),
        };
    }
    /**
     * Close every session (saving `persistState` logins) and the browser. Work that is still being set up is cancelled.
     * Rejects when a login state was not saved, after everything has been closed. The service can be used again afterwards.
     */
    close() {
        return this.shutdown ??= this.shutDown().finally(() => { this.shutdown = undefined; });
    }
    async shutDown() {
        this.life.end(this.closedError());
        let failure;
        const failed = (error) => { failure ??= error; };
        const login = this.login.close();
        try {
            const states = [...this.sessions.values()];
            this.sessions.clear();
            this.journals.clear();
            const ends = states.map(state => this.releasePage(state).catch(() => { }));
            // The rest are one-off contexts (render, scripts, isolated recipes) that are in use.
            for (const context of [...this.contexts])
                ends.push(this.endContext(context).catch(() => { }));
            // Counts saves that were already running (an evicted session's) as well, and no context that is merely slow to close.
            for (const save of this.saves.keys())
                save.catch(failed);
            await settleWithin([...ends, ...this.saves.keys(), ...this.running, ...this.launching ? [this.launching] : []], this.shutdownWaitMs);
            for (const { profile, lease } of this.saves.values()) {
                const error = this.saveFailed(profile, 'the browser was closed before that was done');
                lease.end(error);
                failed(error);
            }
            this.saves.clear();
            this.ledgers.clear();
            // A turn that was never given back (a save that hangs) has no say any more: what it might write has been called off.
            this.stateTurns = new StateQueue();
            await login;
            const b = this.browser;
            this.browser = undefined;
            this.launching = undefined;
            if (b) {
                try {
                    await b.close();
                }
                catch { /* already closed */ }
            }
        }
        finally {
            this.life = new Lease();
        }
        if (failure)
            throw failure;
    }
}
//# sourceMappingURL=browser-service.js.map