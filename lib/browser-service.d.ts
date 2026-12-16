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
import { type CliResult, type OpencliSource } from './deps.ts';
import { type BrowserPlan, type SystemBrowser } from './system-browser.ts';
import type { ResolvedConfig } from './config.ts';
import { type ResolvedAuthProfile } from './auth-profiles.ts';
import { type WriteBackOutcome } from './auth-state.ts';
import { type ResolvedRulePack } from './rule-packs.ts';
import { type AnyRecipeStep, type RecipeRunResult, type RecipeStepResult } from './automation.ts';
import type { OutputSpec, Postcondition } from './automation-v2.ts';
import { type UserscriptValidation } from './scripts.ts';
import { type AutomationMode } from './freedom.ts';
import { type OpencliCatalogFilter, type OpencliCatalogItem } from './opencli-catalog.ts';
import { UsageGovernor } from './usage-policy.ts';
import { type PlatformSpec, type SearchItem, type SearchPageResult } from './search-signals.ts';
import { type LoginCheckResult, type LoginHelp, type LoginOpenResult, type LoginPlan, type LoginProbeResult, type LoginProfilesView, type LoginSeams, type SiteTurn } from './login-service.ts';
import type { LoginAction, LoginOutcome } from './login-status.ts';
import { type AuditEntry, type ChangeMeta, type Direction, type PolicyChange, type PolicyDiff } from './policy-overlay.ts';
import { Lease } from './lease.ts';
import { type BrowserTarget } from './locator.ts';
import { SessionJournal } from './journal.ts';
import { type ObserveRegion, type ObserveSection } from './observe.ts';
import { type CallContextInput, type ContextOptions } from './context-options.ts';
import { type DownloadRecord } from './downloads.ts';
export interface RenderRule {
    hostname: string;
    contentSelectors: string[];
    removeSelectors?: string[];
}
export interface RenderResult {
    title: string;
    text: string;
    html: string;
    usedRule?: string;
    /** The HTTP status that ended the navigation: after redirects that of the host they led to, which need not be the one that was asked; a page that moved on by script afterwards (`finalUrl`) does not change it. An error page is returned, not thrown. Only present for a call honored as `pacedBy: 'caller'`, so the usual result shape is unchanged. */
    status?: number;
    /** See {@link landedUrl}. */
    finalUrl?: string;
}
export interface SnapshotResult {
    title: string;
    text: string;
    screenshotPath?: string;
    htmlPath: string;
    usedRule?: string;
    /** See {@link landedUrl}. */
    finalUrl?: string;
}
export type { PlatformSpec, SearchItem, SearchPageState, SearchPageResult } from './search-signals.ts';
export interface InteractiveState {
    url: string;
    title: string;
    text: string;
    /** The session page this state describes (`t1`, `t2`, ...). Absent only when the page is already gone. */
    targetId?: string;
    /**
     * The page's generation when this state was read. It changes whenever the page's main frame navigates
     * (see {@link SessionState.generationClock}); pass it back as `expectGeneration` to refuse acting on a page
     * that moved on since it was observed.
     */
    generation?: number;
    screenshotPath?: string;
    /** The page the action ran on closed itself (a popup's own close button): url/title/text describe the page the session fell back to, or are empty. */
    closedPage?: true;
    /** target.open only: the context options in effect, when the call set any or the context was rebuilt. */
    contextOptions?: Record<string, unknown>;
    /** target.open only: where each value of `contextOptions` comes from: `call` (this call), `session` (an earlier call kept by the context), `default` (configuration). */
    contextSources?: Record<string, 'call' | 'session' | 'default'>;
    /** target.open only: the session's context was replaced because the call needed different options (or login state); its pages are gone. */
    contextRebuilt?: {
        changed: string[];
        note: string;
    };
}
/** The page state after a recipe, plus what the run did ({@link RecipeRunResult}). */
export interface RecipeServiceResult extends InteractiveState, RecipeRunResult {
    /** Same array as `completedSteps`; kept for service consumers written before B2. */
    steps: RecipeStepResult[];
}
export interface ScriptRunResult {
    url: string;
    name: string;
    sha256: string;
    capabilities: string[];
    resultJson: string;
    truncated: boolean;
}
export interface EvaluateResult {
    url: string;
    resultJson: string;
    truncated: boolean;
    capabilities: string[];
    warnings: string[];
}
export interface FileUploadResult extends InteractiveState {
    files: string[];
}
/** The outcome of `target.download`: where the file is and what it is. */
export interface DownloadResult {
    id: string;
    /** The URL that was asked for. */
    url: string;
    /** The URL the bytes finally came from (after redirects), when it differs. */
    finalUrl?: string;
    /** Absolute path of the saved file, inside `downloadDir`. */
    path: string;
    /** The saved file's name (may carry a `-1` style suffix when the name was taken). */
    filename: string;
    bytes: number;
    sha256: string;
    suggestedFilename: string;
    source: 'request' | 'browser';
}
export type { BrowserFrameSpec, BrowserLocatorSpec, BrowserTarget } from './locator.ts';
export interface BrowserConsoleRecord {
    type: string;
    text: string;
    url?: string;
    timestamp: string;
}
export interface BrowserRequestRecord {
    method: string;
    url: string;
    status?: number;
    failure?: string;
    timestamp: string;
}
export interface BrowserScreenshotOptions {
    target?: BrowserTarget;
    clip?: {
        x: number;
        y: number;
        width: number;
        height: number;
    };
    fullPage?: boolean;
    format?: 'png' | 'jpeg';
    quality?: number;
    filename?: string;
}
export interface CrawlPage {
    url: string;
    title: string;
    text: string;
    depth: number;
    status: number;
}
export interface CrawlResult {
    pages: CrawlPage[];
    errors: {
        url: string;
        depth: number;
        error: string;
        status?: number;
    }[];
    stats: {
        pagesVisited: number;
        queued: number;
        elapsedMs: number;
        waitMs: number;
        backoffEvents: number;
    };
    warnings: string[];
}
export interface BrowserStatus {
    enabled: boolean;
    channel: string;
    browserRuntime: 'playwright' | 'patchright';
    runtimeWarnings: string[];
    headless: boolean;
    opencliEnabled: boolean;
    opencliInstalled: boolean;
    /** Version read from the installed OpenCLI's package.json. */
    opencliVersion?: string;
    /** Set when the installed OpenCLI is a version this plugin does not support (3.x): every opencli.* action refuses it with this text. */
    opencliUnsupported?: string;
    opencliEntryPath?: string;
    /** Where OpenCLI was found (`plugin`, `path`, `global-npm`, ...). Absent when it is not installed. */
    opencliSource?: OpencliSource;
    /** Present while OpenCLI is enabled but not installed: how to install it. OpenCLI is optional; this is not a warning. */
    opencliInstallHint?: string;
    automationMode: AutomationMode;
    /** Tool names registered for the model under the configured toolSurface. */
    exposedTools: string[];
    /** Browser actions (`group.action`) the model can run. */
    exposedActions: string[];
    directInteractionPolicy: 'deny' | 'ask' | 'allow';
    mutatingRecipePolicy: 'deny' | 'ask' | 'allow';
    externalUserscriptPolicy: 'deny' | 'ask' | 'allow';
    pageEvaluatePolicy: 'deny' | 'ask' | 'allow';
    fileUploadPolicy: 'deny' | 'ask' | 'allow';
    downloadPolicy: 'deny' | 'ask' | 'allow';
    /** Directory downloads are saved to, and the size cap of one download. */
    downloadDir: string;
    downloadMaxBytes: number;
    /** Context options applied to every context (viewport, user agent, locale, time zone, proxy server); only the ones that are set. */
    contextDefaults: Record<string, unknown>;
    opencliRunPolicy: 'deny' | 'ask' | 'allow';
    chromiumInstalled: boolean;
    chromiumExecutablePath?: string;
    /**
     * The browser a launch will use, decided without launching one. `ready: false` means nothing can be launched yet and
     * `installAdvice` says what to do; `source: system-browser` means the Playwright Chromium is missing and Chrome / Edge is used instead.
     */
    browser: {
        ready: boolean;
        source: BrowserPlan['source'];
        path?: string;
        note?: string;
        installAdvice?: string;
    };
    /** System Chrome / Edge found on this machine (what the automatic fallback can use). */
    systemBrowsers: {
        channel: string;
        name: string;
        path: string;
    }[];
    usagePolicy: ResolvedConfig['usagePolicy'];
    usageGovernor: ReturnType<UsageGovernor['snapshot']>;
    /**
     * `writeBack` is the last save of a `persistState` profile in this process: `kept` means the closing context had lost
     * every cookie, so the file was left alone; `skipped` that a one-off operation got an answer that refused the login, so
     * nothing was saved. It never holds cookie names, values or paths.
     */
    authProfiles: {
        id: string;
        allowedDomains: string[];
        persistState: boolean;
        writeBack?: WriteBackReport;
    }[];
    rulePacks: string[];
    builtinScripts: string[];
    externalUserscriptsRequireApproval: boolean;
    mutatingRecipesRequireApproval: boolean;
    activeUrl?: string;
    activeAuthProfile?: string;
}
/** The last save of a login state. `reason` says why it failed or was skipped, or why only new values were saved. */
export interface WriteBackReport {
    outcome: WriteBackOutcome | 'skipped' | 'failed';
    at: string;
    reason?: string;
}
/**
 * The interactive page state owned by ONE session.
 *
 * A single `BrowserService` instance is provided to every consumer, so before
 * this existed two concurrent sessions shared one `activePage`: whichever
 * session called `target.open` last owned the page, and the other session's
 * `observe.read` / `script.evaluate` / `inspect.console` then operated on a
 * page it never opened — including the other session's cookies and DOM.
 *
 * State is therefore keyed by session. The browser PROCESS stays shared on
 * purpose: launching N Chromium processes costs hundreds of MB each, while one
 * process with N `BrowserContext`s is what Chromium itself does for N profiles
 * and is properly isolated (separate cookies, storage, cache, permissions).
 * "Different tabs" would not be enough — pages in the SAME context share
 * cookies and storage, so each session gets its own context, not just its own
 * page.
 */
interface SessionState {
    context?: any;
    /** The ACTIVE page: the one every action targets. Always one of `pages` while set. */
    page?: any;
    /** Every open page of this session's context (the page it opened plus popups), in the order they appeared. */
    pages: SessionPage[];
    /** Counter behind the `t1`, `t2`, ... target ids of this session. */
    nextTarget: number;
    /**
     * Source of page generations. A page takes the next value when it is tracked and again on every main-frame
     * navigation (cross-document, reload, history back/forward, `location` assignment, `pushState`/`replaceState`,
     * hash changes), so values only grow and never repeat inside a session, not even across pages: an
     * `expectGeneration` from one page can never match another page by coincidence. Subframe navigation and
     * DOM re-rendering do not change it.
     */
    generationClock: number;
    profile?: ResolvedAuthProfile;
    rulePack?: ResolvedRulePack;
    /** Creation options of the live context (viewport, user agent, locale, time zone, proxy); compared on the next target.open. */
    contextOptions?: ContextOptions;
    /** Downloads this session saved or failed to save, newest last, capped. Memory only; the files are on disk. */
    downloads: DownloadRecord[];
    /** Counter behind the `d1`, `d2`, ... download ids of this session. */
    nextDownload: number;
    /** Save jobs of browser download events, so target.download can wait for the one its navigation triggered. */
    downloadJobs: WeakMap<object, Promise<DownloadRecord>>;
    /** Filename a running target.download wants for the download its navigation triggers (consumed by that one event). */
    downloadFilename?: string;
    captureConsole: boolean;
    captureNetwork: boolean;
    capturedConsole: BrowserConsoleRecord[];
    capturedRequests: BrowserRequestRecord[];
    /** Monotonic tick of last use, for least-recently-used eviction. */
    lastUsed: number;
    /** Held by every call that works on this session (see {@link Lease}). Closing the session ends it and puts a new one here. */
    lease: Lease;
    /** The end of the queue of calls that open or navigate under `lease`; the next one waits for it. Never rejects. */
    queue?: Promise<void>;
    /** The close of this session's last context, while it runs. Never rejects. */
    releasing?: Promise<void>;
}
/** One tracked page of a session. */
interface SessionPage {
    id: string;
    page: any;
    generation: number;
}
/** Whom a call on a session is for and how long it may take. */
export interface CallOptions {
    session?: string;
    /** Cancels this one call: it does nothing that it has not begun. The session and the calls behind it go on. */
    signal?: AbortSignal;
    /** When the caller stops waiting (epoch ms): waiting for an element or a script ends before that. */
    deadlineAt?: number;
}
interface SearchOptions {
    signal?: AbortSignal;
    count?: number;
    waitMs?: number;
    cookies?: {
        name: string;
        value: string;
        domain: string;
        path: string;
    }[];
    authProfile?: string;
    rulePack?: string; /** `'caller'`: the caller paces this host; honored only with an `authProfile` that covers the host. */
    pacedBy?: 'caller';
}
export interface SearchPageOptions extends SearchOptions {
    /** How long to wait for a verdict once navigation is over (default 12 s); also the navigation limit. */
    timeoutMs?: number;
    /** Navigation limit when it should be longer than `timeoutMs` (searchResults keeps its 30 s). */
    navigationTimeoutMs?: number;
    /** Answer `rate_limited` at once, instead of waiting, when the usage governor holds this host longer than `timeoutMs` because of an earlier error. searchResults turns this off. */
    failFastOnCooldown?: boolean;
}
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
export declare function sessionKeyFor(agent: SessionIdentity | undefined): string;
/** The two shapes a live Agent presents for session identity. */
export interface SessionIdentity {
    readonly id?: unknown;
    readonly session?: {
        readonly id?: unknown;
    };
}
/**
 * The key of the one method only the settings card's RPC may call (the login page opener). A symbol that is not
 * exported from the package entry, so the `browser` service other plugins hold has no method by that name.
 */
export declare const CARD_OPEN_LOGIN: unique symbol;
export declare class BrowserService {
    private readonly config;
    private readonly probe;
    private browser;
    private launching?;
    /** Per-session interactive state. Replaces the former global activePage. */
    private readonly sessions;
    /** The tracked entry (target id, generation) of every page the service created. */
    private readonly pageEntries;
    private clock;
    private readonly authProfiles;
    private readonly usageGovernor;
    /** The managed policy overlay merged over the configured authProfiles and usagePolicy (see policy-overlay.ts). */
    private readonly policyStore;
    private opencliCatalogCache?;
    private opencliCatalogLoading?;
    /** Commands whose rows came without arguments (OpenCLI 2.x): their `--help -f json` fills them in on demand. */
    private opencliNeedsHelp;
    /** Per command: what `--help -f json` said (a failure is not remembered). */
    private readonly opencliHelpCache;
    /** How every context of this service was created and ended. */
    private readonly held;
    /** The contexts that are not being ended yet, one-off ones included: `close()` has to save and close them. */
    private readonly contexts;
    /** Login states being saved. A save whose lease has ended writes nothing and reports nothing any more. */
    private readonly saves;
    /** Turns of one-off operations on a state file, from reading it until their own save is done. */
    private stateTurns;
    /** Order in which contexts were ended, and per state file which of its entries the saves under way have changed. */
    private saveClock;
    private readonly ledgers;
    /** Calls that open or navigate, those of sessions that are gone included; `close()` waits for them. */
    private readonly running;
    /** Ends at `close()`, with the lease of every session; a new one follows when the shutdown is done. */
    private life;
    private shutdown?;
    private readonly shutdownWaitMs;
    private readonly writeBackWaitMs;
    private readonly stateTurnWaitMs;
    /** Last save per auth profile id, for `runtime.status`. */
    private readonly lastWriteBack;
    /** Per-session exploration journals (see src/journal.ts). Released with the session, never written to disk. */
    private readonly journals;
    /** How many sessions may hold a context+page at once before LRU eviction. */
    private readonly sessionLimit;
    /** OpenCLI login profiles: which Chrome profile a platform runs in, and what was seen of its logins. */
    private readonly login;
    /**
     * `probe` replaces what the service reads from the machine (system browsers, file existence); tests use it, the
     * plugin never passes it.
     */
    constructor(config: ResolvedConfig, probe?: {
        systemBrowsers?: () => SystemBrowser[];
        exists?: (file: string) => boolean;
        login?: LoginSeams;
    });
    available(): boolean;
    /** Pick up an overlay file that changed on disk (another process, the panel). Cheap: one stat. */
    /** A login profile (AuthProfile) by its own id, with the policy changes another process has made since. */
    private liveAuthProfile;
    private refreshPolicy;
    private applyEffectivePolicy;
    /** What a policy change would do, without doing it; `ok: false` carries why it is invalid. */
    previewPolicyChange(change: PolicyChange): {
        ok: true;
        direction: Direction;
        lines: string[];
    } | {
        ok: false;
        message: string;
    };
    /**
     * Apply a policy change: validated, written atomically with an audit entry, effective at once. Sessions whose
     * context holds a login state this change took away are closed, so a revoked domain stops working immediately
     * instead of at the next page load.
     */
    changePolicy(change: PolicyChange, meta: ChangeMeta): Promise<{
        revision: number;
        direction: Direction;
        diff: PolicyDiff;
        audit: AuditEntry;
        sessionsClosed: number;
        before: Record<string, unknown>;
        after: Record<string, unknown>;
    }>;
    /** Whether a context that holds this login state may no longer have it: removed, moved to another file, or cut to fewer domains. */
    private profileLost;
    /** The warnings found at startup, plus those of a login-profile edit saved since (the live settings are read again). */
    private configWarnings;
    /** The effective policy, where each value comes from, and the newest audit entries. */
    policyReport(opts?: {
        auditLimit?: number;
        viewerSession?: string;
    }): Record<string, unknown>;
    /**
     * This session's exploration journal, created on first use. It outlives `target.close` (the session is
     * still the same) and is released when the session is evicted or the service closes. A session that never
     * records anything costs nothing: journals are only created by the action dispatcher.
     */
    journalFor(session: string): SessionJournal;
    /** The active page of a session as `{targetId, generation, url}`, without opening or creating anything. */
    pageStamp(session: string): {
        targetId?: string;
        generation?: number;
        url?: string;
    } | undefined;
    /**
     * Whether the control a fill/type would hit is a secret field (password, one-time code, name that says so).
     * Best effort and quick: any trouble (no page, several matches, a slow page) answers false, and the journal
     * still treats secret-looking values and secret-looking locators as sensitive.
     */
    inputSensitivity(target: BrowserTarget, opts?: {
        session?: string;
    }): Promise<boolean>;
    /**
     * The state bucket belonging to a tool execution's session.
     *
     * Tools use this for the few operations that act on the bucket itself
     * (`target.close`) rather than passing a key into a method.
     */
    sessionState(agent: SessionIdentity | undefined): SessionState | undefined;
    private assertEnabled;
    private browserConnected;
    /**
     * The state bucket for one session, created on demand.
     *
     * Eviction is least-recently-used and never touches the caller's own bucket,
     * so a session cannot have its page closed out from under it by a burst of
     * other sessions.
     */
    private state;
    /**
     * Look up an existing bucket WITHOUT creating one and WITHOUT evicting.
     *
     * Queries (`runtime.status`, `inspect.console`, `inspect.requests`) must go
     * through this, not {@link state}. Creating a bucket for a session that only
     * *asks* a question would both leak a slot and push a live session past the
     * limit, so a read could evict the very page it was trying to describe.
     */
    private peek;
    /**
     * Close the least-recently-used sessions that exceed the limit, saving a `persistState` login like `target.close` does.
     * Runs beside the open that caused it; a save that fails is reported by `runtime.status`, not to that other session.
     */
    private evictSessions;
    /** Drop all per-session state after a browser-level failure. */
    private clearActiveState;
    private closedError;
    private sessionClosedError;
    private handleBrowserDisconnected;
    private trackBrowser;
    private ensure;
    private systemBrowsers;
    /** What a launch would use right now. `pw` is the loaded runtime; without it (not installed) the Playwright Chromium path is unknown. */
    private browserPlan;
    /** The message for a launch that found no browser. Says which setting was wrong when the user chose one. */
    private launchFailure;
    /** Run `playwright install chromium` from the bundled playwright CLI. */
    installChromium(): Promise<CliResult>;
    /**
     * `pacedBy: 'caller'` is honored only with an `authProfile` whose `allowedDomains` cover the URL's host (the user's own
     * login scope); anything else is ignored. A caller-paced call keeps the global concurrency slot and the success
     * bookkeeping, but skips the per-host delay, burst and cooldown, and never retries 429 / 5xx: the caller backs off itself.
     */
    private callerPaced;
    /** `claim` is checked when the site's turn has come, and for every retry: the wait can be long. */
    private navigate;
    /**
     * `newContext()` arguments that do not depend on the login state: the configured viewport, user agent, locale,
     * time zone and proxy (or the per-call override that replaced them), plus downloads for interactive contexts.
     *
     * Proxy: Playwright applies `proxy` at context level on its own. Measured on Chromium 1243 (headless shell) with
     * Playwright 1.62 and Patchright 1.62, a context created with `proxy` and a browser launched WITHOUT any launch
     * `proxy` sent both page navigation and `context.request` through the proxy, so no `proxy: { server: 'per-context' }`
     * launch option is set. (Chromium bypasses the proxy for loopback hosts regardless; that is the browser's rule.)
     */
    private contextCreationOptions;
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
    private transientContext;
    /** The page of a one-off context. */
    private firstPage;
    /**
     * Note every answer the site gives a one-off operation, the moment it arrives: also those of navigations that the page,
     * a script or a recipe step starts, and whatever becomes of the operation afterwards. What counts is the main document
     * of the operation's own page, and of a popup when the login covers its host (a popup elsewhere says nothing about it).
     */
    private watchAnswers;
    /**
     * The last look of a one-off operation that ran to its end: where the page is, and whether it is a login or captcha wall
     * (only read when there is a login to lose). An operation that does not get here was broken off.
     */
    private finishAnswer;
    /**
     * End a context, once: save the login state if it holds one (see {@link save}), then close it. A failed save rejects, so
     * it is never reported as success; the context is closed all the same.
     */
    private endContext;
    /**
     * Merge what a `persistState` context changed into the state file (see auth-state.ts). A failure leaves the file as it
     * was. Settles when the state is saved, which is all that other openings and `close()` have to wait for.
     *
     * For a one-off operation the site's answer decides (see {@link AnswerRecord}): refused, nothing is written; a temporary
     * failure, only new values are; a login or captcha page that took cookies away counts as refused.
     *
     * Each save has its own lease: once `close()` has given it up and said so, it must not write, retry or report.
     */
    private save;
    /** Record a login state that was not saved. `reason` is ours: never a browser or file system message, which may hold paths or values. */
    private saveFailed;
    /** Wait (bounded) for login states being saved to one file. Says whether there was anything to wait for. */
    private savesSettled;
    render(url: string, rules: readonly RenderRule[], opts?: {
        signal?: AbortSignal;
        maxChars?: number;
        waitMs?: number;
        authProfile?: string;
        rulePack?: string; /** `'caller'`: the caller paces this host (see {@link BrowserService.callerPaced}); honored only with an `authProfile` that covers the host. */
        pacedBy?: 'caller';
    }): Promise<RenderResult>;
    snapshot(url: string, rules: readonly RenderRule[], opts: {
        signal?: AbortSignal;
        outDir: string;
        maxChars?: number;
        authProfile?: string;
        rulePack?: string;
        screenshot?: boolean; /** As for {@link render}. */
        pacedBy?: 'caller';
    }): Promise<SnapshotResult>;
    /**
     * A platform search page with a state instead of a guess (the contract with web-search-pro). Waiting is a race between
     * signals, not a fixed sleep: the first decisive reading ends it. Cancellation, a service that was closed and
     * configuration errors (unknown profile, domain not allowed) throw; everything a site or the network does comes back
     * as `state`.
     */
    searchPage(url: string, spec: PlatformSpec, opts?: SearchPageOptions): Promise<SearchPageResult>;
    /** The items of {@link searchPage}: an empty list for any page that has none, and a throw when the page could not be loaded. */
    searchResults(url: string, spec: PlatformSpec, opts?: SearchOptions): Promise<SearchItem[]>;
    opencliAvailable(): boolean;
    opencli(args: string[], opts?: {
        timeoutMs?: number;
        signal?: AbortSignal;
    }): Promise<CliResult>;
    /** `list` and `--help`: local metadata, no site traffic, so they do not queue behind (or use up) the site pacing. */
    private opencliLocal;
    private runOpencliChecked;
    /** The configured login profiles with their connection and last-seen states. Answers with the service or OpenCLI off (connected is then `unknown`). */
    loginProfiles(): Promise<LoginProfilesView>;
    /** The login profile a platform search should run in, or undefined when none is configured. Synchronous, no I/O. */
    loginProfileFor(input: {
        platform: string;
    }): {
        id: string;
        label: string;
        opencliProfile?: string;
    } | undefined;
    /**
     * How to run a platform search: candidates in try order (each marked when it should be skipped and why), the scope
     * that applies and where it came from, and whether warm tabs are on. Async, with a budget: when the connection state is
     * not cached (or older than 5 s) it awaits one shared daemon read for at most 800 ms, then falls back to the cache
     * (at most two minutes old), else unknown (nothing skipped).
     * Unknown profile ids in `scope`, and ids outside the user's `loginScope`, are ignored (see `scope.ignored`). When no
     * profile of the scope in effect exists, the one candidate is marked `missing` and `skip`: nothing may be searched with.
     */
    loginPlan(input: {
        platform: string;
        scope?: string[];
    }): Promise<LoginPlan>;
    /**
     * Wait for this login profile's turn on this platform: one search at a time, in arrival order, and no sooner than the
     * platform's `siteRates` spacing (default 2-4 s) after the previous start. Call `release()` when done (idempotent;
     * a turn not released within 5 minutes is released by force). Rejects with code `SITE_BUSY` after 60 s of waiting, or
     * with an AbortError when `signal` aborts.
     */
    siteTurn(input: {
        platform: string;
        profile: string;
        signal?: AbortSignal;
    }): Promise<SiteTurn>;
    /**
     * Record what a search found for a login profile. Synchronous, never throws, ignores unknown profiles and bad input.
     * A platform used with a login file (AuthProfile) reports as `profile: 'auth:<AuthProfile id>'`, `platform: '<platform id>'`
     * (`[a-z0-9_-]{1,32}`), action `search` or `read`; it is recorded when that AuthProfile exists. OpenCLI profiles only have `search`.
     */
    reportLoginOutcome(input: {
        profile: string;
        platform: string;
        action: LoginAction;
        outcome: LoginOutcome;
        code?: string;
    }): void;
    /** The settings card's "check": runs `whoami` for one platform of one login profile, only when the user asks. */
    loginCheck(input: {
        profile: string;
        platform: string;
    }): Promise<LoginCheckResult>;
    /**
     * The quick check before a search: `opencli auth status --site <site>` for one login profile, 10 seconds at most,
     * through the governed OpenCLI path. It reads the site's key cookies and does not open the site. Results:
     * `not_logged_in` (recorded: state `needs_login`), `cookie_present` (recorded as `unverified`, a `ready` row is kept),
     * `unsupported` (the site has no quick check; it is not asked again this run), `not_connected`, `error`; `unknown`
     * is reserved. Never throws; an unknown profile id is `error` and runs nothing. No account name or identity is
     * returned or stored. Meant for Web Search Pro; the agent has no action for it.
     */
    loginProbe(input: {
        profile: string;
        platform: string;
        signal?: AbortSignal;
    }): Promise<LoginProbeResult>;
    /**
     * Where to log in or register for a platform, whether the settings card can open the login page, which profile to
     * use, and whether the user muted suggestions for it. Synchronous. The built-in addresses are common ones, not
     * checked one by one; the `loginPages` setting overrides them.
     */
    loginHelp(input: {
        profile?: string;
        platform: string;
        loginUrl?: string;
        domains?: string[];
    }): LoginHelp;
    /**
     * What a login file (AuthProfile) allows, without secrets: its id, `allowedDomains`, and whether it has a state file path.
     * Never returns cookies, file contents or the path. Synchronous; undefined for an unknown id.
     */
    authProfileView(id: string): {
        id: string;
        allowedDomains: string[];
        hasStorageState: boolean;
    } | undefined;
    /** The card's "open login page" button, under {@link CARD_OPEN_LOGIN}: no agent action and no named method. That keeps it out of the model's reach; it does not stop another plugin of this process that goes looking for it. */
    [CARD_OPEN_LOGIN](input: {
        profile: string;
        platform: string;
    }): Promise<LoginOpenResult>;
    opencliDoctor(signal?: AbortSignal): Promise<CliResult>;
    /** Every adapter OpenCLI lists, once: 1.8 as one array, 2.x page by page (25 is the default page, 100 the most). A failing or malformed page is an error, never a short catalog. */
    private loadOpencliCatalog;
    /** Arguments, domain and example of one command from `<site> <name> --help -f json` (same fields in 1.8 and 2.x). A failure leaves the item as it is. */
    private fillOpencliHelp;
    opencliCatalog(filter?: OpencliCatalogFilter, signal?: AbortSignal): Promise<OpencliCatalogItem[]>;
    crawl(startUrls: readonly string[], opts?: {
        maxPages?: number;
        maxDepth?: number;
        sameOrigin?: boolean;
        maxCharsPerPage?: number;
        signal?: AbortSignal;
    }): Promise<CrawlResult>;
    scriptCatalog(): {
        id: string;
        name: string;
        description: string;
        sha256: string;
    }[];
    validateUserscript(source: string, targetUrl?: string): UserscriptValidation;
    private runScript;
    runBuiltinScript(url: string, id: string, opts?: {
        signal?: AbortSignal;
        timeoutMs?: number;
        authProfile?: string;
        rulePack?: string;
    }): Promise<ScriptRunResult>;
    runUserscript(url: string, source: string, opts?: {
        signal?: AbortSignal;
        timeoutMs?: number;
        authProfile?: string;
        rulePack?: string;
        inputs?: Record<string, string>;
    }): Promise<ScriptRunResult>;
    /**
     * Run a call that opens or navigates on a session. Such calls take turns, until their page has settled: two at a time
     * would interrupt each other's navigation and read each other's page. A queued call must not enter the queue itself.
     *
     * The call belongs to the session as it is now. When the session is closed, evicted or shut down, the caller hears of
     * it at once, whatever the call is waiting for; nobody waits for the call itself, so it must check `lease` after every
     * wait. Its successors have a new lease and a new queue, and do not wait for it either.
     */
    private inSession;
    /**
     * `work` gets a lease of its own, which ends with the session's or when `signal` cancels this call. A call that is
     * cancelled while it waits for its turn leaves at once and does nothing; the calls behind it still wait for those in
     * front of it.
     */
    private queued;
    /**
     * Return the calling session's live page, creating one when needed.
     *
     * `session` is the key from {@link sessionKeyFor}. Every read and write below
     * is confined to that bucket, which is what stops one session from observing
     * or mutating another's page, cookies, console or network log.
     */
    private ensureActivePage;
    private ensurePage;
    /** Navigate a session's page and let it settle, rule steps included. `landed` runs before any rule does. */
    private load;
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
    private ensurePageIn;
    /**
     * Add a page to the session's list and wire its capture and close handling.
     * Idempotent: the context 'page' event and the explicit call both land here.
     */
    private trackPage;
    private resetCapture;
    private resolveTarget;
    /**
     * Run an action on a strict locator. More than one match performs nothing and
     * fails with LOCATOR_AMBIGUOUS plus a summary of the first candidates.
     */
    private onTarget;
    private screenshotFile;
    private captureScreenshot;
    /** `{targetId, generation}` of a tracked page (empty for a page the service does not track). */
    private stamp;
    /**
     * Refuse to act when the page's generation is not the one the caller observed. Nothing has been done yet
     * at this point, so the caller only needs to observe again.
     */
    private assertGeneration;
    private readState;
    open(url: string, opts?: {
        waitMs?: number;
        authProfile?: string;
        rulePack?: string;
        capture?: readonly ('console' | 'network')[];
    } & CallOptions & CallContextInput): Promise<InteractiveState>;
    click(target: BrowserTarget, opts?: {
        expectGeneration?: number;
        timeoutMs?: number;
        waitMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    type(target: BrowserTarget, text: string, opts?: {
        expectGeneration?: number;
        timeoutMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    /** Type key by key (pressSequentially), so per-key handlers fire; unlike `type`, which replaces the whole value. */
    typeKeys(target: BrowserTarget, text: string, opts?: {
        expectGeneration?: number;
        delayMs?: number;
        timeoutMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    clear(target: BrowserTarget, opts?: {
        expectGeneration?: number;
        timeoutMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    wait(target: BrowserTarget | undefined, opts?: {
        urlPattern?: string;
        networkIdle?: boolean;
        timeMs?: number;
        state?: 'visible' | 'hidden' | 'attached' | 'detached';
        timeoutMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    press(target: BrowserTarget | undefined, key: string, opts?: {
        expectGeneration?: number;
        timeoutMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    select(target: BrowserTarget, values: readonly string[], opts?: {
        expectGeneration?: number;
        timeoutMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    check(target: BrowserTarget, checked?: boolean, opts?: {
        expectGeneration?: number;
        timeoutMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    hover(target: BrowserTarget, opts?: {
        expectGeneration?: number;
        timeoutMs?: number;
        waitMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    setFiles(target: BrowserTarget, files: readonly string[], opts?: {
        expectGeneration?: number;
        timeoutMs?: number;
    } & CallOptions): Promise<FileUploadResult>;
    /**
     * `expectOrigin`: run only in a document of exactly this origin, in `expectPage` (default: the page this session has
     * now); throws {@link OriginChangedError} and runs nothing otherwise.
     */
    evaluate(expression: string, opts?: {
        timeoutMs?: number;
        expectOrigin?: string;
        expectPage?: unknown;
    } & CallOptions): Promise<EvaluateResult>;
    /**
     * The pages this session holds: the one it opened plus any popup that page
     * (or a later one) opened in the same context. Pure query: it never creates
     * a bucket and never changes the active page.
     */
    listTargets(opts?: {
        session?: string;
    }): Promise<{
        targets: {
            id: string;
            url: string;
            title: string;
            active: boolean;
            generation: number;
        }[];
    }>;
    /** Make one of this session's pages the active page: every later action, read, and screenshot targets it. */
    selectTarget(id: string, opts?: {
        session?: string;
    }): Promise<InteractiveState & {
        id: string;
    }>;
    scroll(deltaY: number, opts?: {
        expectGeneration?: number;
        waitMs?: number;
    } & CallOptions): Promise<InteractiveState>;
    read(opts?: CallOptions): Promise<InteractiveState>;
    /**
     * Run a read of the page. If the page navigates under it ("Execution context was destroyed"), the read is
     * tried once more on the new document; if that fails the same way the page is still moving, which is a
     * stale observation (TARGET_STALE), not a failed action. Nothing a read does changes the page.
     */
    private readingNavigation;
    /**
     * Structured observation of the active page (or of one element's subtree): readable text, controls, links,
     * and tables, each section bounded by `maxItems` and the whole record by `maxBytes` (see src/observe.ts).
     * With only the default `content` section, no scope and no limits it is exactly {@link read}.
     */
    observe(opts?: {
        sections?: readonly ObserveSection[];
        target?: BrowserTarget;
        region?: ObserveRegion;
        maxItems?: number;
        maxBytes?: number;
        includeValues?: boolean;
        timeoutMs?: number;
    } & CallOptions): Promise<Record<string, unknown>>;
    private observeOnce;
    private pushDownload;
    private failedDownload;
    /**
     * Save one browser download event (navigation to an attachment, a click, a script-created link) into the
     * download directory and record the outcome in the session that owns the page. Never rejects: a failure is a
     * `failed` record with the partial file removed, so nothing half-written is ever reported as a result.
     */
    private saveBrowserDownload;
    /**
     * `target.download`: save a URL into the download directory.
     *
     * First an HTTP request made through the session's own context (its cookies and login state, its proxy and
     * user agent); if that does not produce bytes, the URL is opened in a throwaway page of the same context and the
     * attachment download that navigation triggers is captured. A request that returns nothing is an error, never a
     * zero-byte file. The session's own page is not navigated.
     */
    download(url: string, opts?: {
        filename?: string;
        timeoutMs?: number;
        signal?: AbortSignal;
        session?: string;
    }): Promise<DownloadResult>;
    /** `inspect.downloads`: this session's download records (newest last); reading never creates a session bucket. */
    downloadRecords(opts?: {
        limit?: number;
        clear?: boolean;
        session?: string;
    }): {
        downloadDir: string;
        records: DownloadRecord[];
        total: number;
    };
    consoleMessages(opts?: {
        level?: string;
        limit?: number;
        clear?: boolean;
        session?: string;
    }): {
        enabled: boolean;
        records: BrowserConsoleRecord[];
    };
    networkRequests(opts?: {
        limit?: number;
        clear?: boolean;
        session?: string;
    }): {
        enabled: boolean;
        records: BrowserRequestRecord[];
    };
    screenshot(options?: BrowserScreenshotOptions & CallOptions): Promise<{
        path: string;
    }>;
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
    recipe(steps: readonly AnyRecipeStep[], opts?: {
        url?: string;
        waitMs?: number;
        authProfile?: string;
        rulePack?: string;
        signal?: AbortSignal;
        session?: string;
        legacyRecipe?: boolean;
        /** 2: strict LocatorSpec steps, goto/clear, postconditions (see src/automation-v2.ts). Default 1. */
        schemaVersion?: 1 | 2;
        postconditions?: readonly Postcondition[];
        outputSchema?: readonly OutputSpec[];
        /** v2 goto may land on these domains. */
        allowedDomains?: readonly string[];
        /** v2 goto may also stay on the origin the recipe started on (inline recipes; stored assets are limited to their domains). */
        gotoSameOrigin?: boolean;
        /** Run in a brand-new BrowserContext (its own cookies and storage) that is closed afterwards; the session's page is not touched. Needs `url`. */
        isolated?: boolean;
    }): Promise<RecipeServiceResult>;
    /** A recipe in its own context: nothing of the caller's session (page, cookies, storage, journal) is shared or changed. */
    private isolatedRecipe;
    /** Throws when the login state or the rule pack of a session's context may not be used on a URL. */
    private assertContextCovers;
    private startRecipe;
    private runRecipeOn;
    /**
     * Close one session's page.
     *
     * `session` is the caller's bucket: a tool call closes only the page that
     * session opened. Only a caller with no session (a service consumer outside
     * the agent loop) reaches the shared bucket, which preserves the historical
     * behaviour for those consumers.
     */
    closePage(session?: SessionState): Promise<void>;
    /** Empty the bucket and end its context. The caller decides what becomes of the calls that use the session. */
    private releasePage;
    status(opts?: {
        session?: string;
    }): Promise<BrowserStatus>;
    /**
     * Close every session (saving `persistState` logins) and the browser. Work that is still being set up is cancelled.
     * Rejects when a login state was not saved, after everything has been closed. The service can be used again afterwards.
     */
    close(): Promise<void>;
    private shutDown;
}
