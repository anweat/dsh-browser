/**
 * dsh-browser plugin configuration (schemastery) and the resolved runtime shape.
 * @module dsh-browser/config
 */

import path from 'node:path'
import os from 'node:os'
import z from '@deepseek-ai/schemastery'
import type { AuthProfileConfig } from './auth-profiles.ts'
import type { RulePackConfig } from './rule-packs.ts'
import { resolveAutoReview, resolveEvaluateGrants, type AutoReviewInput, type AutoReviewPolicy, type EvaluateGrant } from './auto-approval-config.ts'
import { resolveAutomationMode, resolveToolSurface, type AutomationMode, type ToolSurface } from './freedom.ts'
import { resolveUsagePolicy, type UsagePolicy, type UsagePolicyInput } from './usage-policy.ts'
import { PROMPT_LIMITS } from './prompt-limits.ts'
import { promptsSource, type PromptsSource } from './prompts.ts'
import { resolveAutomationAssetPolicy, type AutomationAssetPolicy, type AutomationAssetPolicyInput } from './automation-assets.ts'
import { VIEWPORT_LIMITS, VIEWPORT_MODES, configProblem, resolveContextDefaults, type ContextOptions, type ViewportMode } from './context-options.ts'
import { MAX_DOWNLOAD_BYTES_LIMIT, checkAbsoluteDirectory } from './config-rules.ts'
import { resolveLoginProfiles, type LoginProfileConfig, type ResolvedLoginProfiles } from './login-profiles.ts'
import { resolveLoginRouting, type ResolvedLoginRouting } from './login-routing.ts'
import { resolveLoginHelpConfig, type ResolvedLoginHelpConfig } from './login-help.ts'
export { MAX_DOWNLOAD_BYTES_LIMIT }

/** Schema keys that are not settings (see {@link MISPLACED_KEYS}); the settings card has no control for them. */
export const MISPLACED_CONFIG_KEYS: readonly string[] = ['viewport', 'proxy', 'contextOptions', 'download', 'downloads']

export const DEFAULT_DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024

export const BROWSER_RUNTIMES = ['playwright', 'patchright'] as const
export type BrowserRuntime = typeof BROWSER_RUNTIMES[number]

export function resolveBrowserRuntime(value: unknown): BrowserRuntime {
  const runtime = value ?? 'playwright'
  if (typeof runtime !== 'string' || !BROWSER_RUNTIMES.includes(runtime as BrowserRuntime)) {
    throw new Error('browserRuntime must be one of: ' + BROWSER_RUNTIMES.join(', '))
  }
  return runtime as BrowserRuntime
}

/** The `prompts` configuration (see `src/prompts.ts`). Unknown keys are tolerated at parse time and reported as diagnostics. */
export interface PromptsInput {
  tools?: { browser_index?: { description?: string }; browser_call?: { description?: string } }
  rootGuide?: string
  rootNote?: string
  groups?: Record<string, { summary?: string }>
  actions?: Record<string, { summary?: string; notes?: string }>
  errorHints?: Record<string, string>
  skill?: { enabled?: boolean; description?: string; bodyFile?: string; append?: string }
}

export interface Config {
  /** Whether the browser service is active. */
  enabled: boolean
  /** Browser channel: 'chromium' (Playwright's Chromium; a system Chrome / Edge stands in when it is not installed), 'chrome' or 'msedge' (always that browser). */
  channel: string
  /** Browser driver/runtime implementation. Patchright is Chromium-only. */
  browserRuntime?: BrowserRuntime
  headless: boolean
  /** Path to a Playwright storageState JSON (persisted login state). */
  storageStatePath?: string
  /** Named, domain-scoped reusable login states. */
  authProfiles?: Record<string, AuthProfileConfig>
  /** Optional named profile used when a caller does not select one. */
  defaultAuthProfile?: string
  /**
   * OpenCLI login profiles: which Chrome profile (as OpenCLI knows it) each platform search runs in, by id. Not the
   * storageState `authProfiles`. Empty (default) = the feature is off.
   */
  loginProfiles?: Record<string, LoginProfileConfig>
  /** The login profile used for a platform no profile lists; must name an existing profile (the only profile is the default). */
  defaultLoginProfile?: string
  /** Per platform: which login profiles a search may try and in which order. `fixed` uses the first only; `failover` tries them in order. */
  loginStrategies?: Record<string, { mode: string; profiles: string[] }>
  /** The user's default scope: login profile ids a search may use. Empty = not limited. */
  loginScope?: string[]
  /** Per platform: the spacing between two searches of one profile on one site (default 2000-4000 ms; 0 and 0 = none). */
  siteRates?: Record<string, { minIntervalMs: number; maxIntervalMs?: number }>
  /** Warm tabs: keep an OpenCLI site tab between searches, and release it after `idleSeconds` without a search. */
  warmTabs?: { enabled?: boolean; idleSeconds?: number }
  /** Per platform: the login and register addresses to show (https only); a field left out uses the built-in address. */
  loginPages?: Record<string, { loginUrl?: string; registerUrl?: string }>
  /** Login suggestions: `muted` lists platforms the user does not want to be reminded to log in to. */
  loginSuggestions?: { muted?: string[] }
  /** Domain-scoped, hash-pinned browser enhancement packs. */
  rulePacks?: Record<string, RulePackConfig>
  /** Explicit browser executable path override (rare). */
  executablePath?: string
  /** Whether OpenCLI (optional, installed separately) is used; with no OpenCLI installed this only affects what status reports. */
  opencliEnabled: boolean
  /** Model-facing tool exposure and approval level. */
  automationMode: AutomationMode
  /**
   * How browser capabilities reach the model: `indexed` (default) exposes two
   * small tools, `browser_index` + `browser_call`; `flat` registers one tool per
   * action (a much larger always-on context cost).
   */
  toolSurface?: ToolSurface
  /**
   * Operator grants: in exactly this DSH session, on exactly this origin, `script.evaluate` runs without asking.
   * Config file only. Default: none.
   */
  evaluateGrants?: EvaluateGrant[]
  /** Let a model judge a `script.evaluate` call before the user is asked; only a clear yes skips the prompt. Config file only. Off by default. */
  autoReview?: AutoReviewInput
  /** Approval-independent traffic buffering and bounded crawl budgets. */
  usagePolicy?: UsagePolicyInput
  /** Reusable automation capture, review, activation, and retrieval policy. */
  automationAssets?: AutomationAssetPolicyInput
  /**
   * Deployment overrides of the model-facing text (tool descriptions, root guide, catalog summaries and notes,
   * error hints, the skill). Every field is optional; the settings card button Export default text (or `prompts:dump`) shows the full structure with defaults.
   */
  prompts?: PromptsInput
  /** Lazily run `playwright install chromium` when the browser is missing. */
  autoInstall: boolean
  /** Directory for browser screenshots; defaults to $DSH_HOME/data/browser/snapshots. */
  snapshotDir?: string
  /**
   * Whether a policy change made through the agent actions may name localhost, `.local`/`.internal` names and
   * loopback or private-network IPv4 addresses as allowed domains. Off by default; cloud metadata and link-local
   * addresses are refused regardless.
   */
  allowPrivateHosts?: boolean
  /** Directory the downloads of `target.download` and browser-triggered downloads are saved to; defaults to $DSH_HOME/data/browser/downloads. */
  downloadDir?: string
  /** Largest single download in bytes; a bigger one is stopped and removed. Default 100 MiB. */
  downloadMaxBytes?: number
  /**
   * Viewport of every context the plugin creates: `window` (default, Playwright's own default size),
   * `720p` (1280x720), `1080p` (1920x1080) or `custom` (viewportWidth x viewportHeight).
   */
  viewportMode?: ViewportMode
  /** Custom viewport width in CSS pixels; only read with viewportMode=custom. */
  viewportWidth?: number
  /** Custom viewport height in CSS pixels; only read with viewportMode=custom. */
  viewportHeight?: number
  /** User agent of every context; unset keeps the browser's own. */
  userAgent?: string
  /** BCP 47 locale of every context (en-US, zh-CN); unset keeps the browser's own. */
  locale?: string
  /** IANA time zone of every context (Asia/Shanghai); unset keeps the machine's. */
  timezoneId?: string
  /** Proxy of every context: `http://host:port`, `socks5://host:port`. No account or password is supported. */
  proxyServer?: string
  /** Comma-separated hosts that skip the proxy (`example.com,.internal.test`); needs proxyServer. */
  proxyBypass?: string
  verbose: boolean
  /** Optional remote debugging port to expose CDP for external tools (e.g. 9222). */
  cdpPort?: number
  /** Additional Chromium CLI launch arguments. */
  args?: string[]
  /**
   * How many sessions may hold a browser context+page at once. Past this the
   * least-recently-used session is closed. One shared browser process serves
   * them all, so this bounds contexts, not processes.
   */
  maxSessions?: number
}

// The `as unknown as z<Config>` is required because a `.volatile()` field
// resolves to a live `Volatile<T>` handle rather than a plain `T`, so the
// schema's inferred output no longer overlaps `Config` structurally. The cast
// is honest about that: `resolveConfig` still normalizes handles to plain
// values at the boundary every consumer reads through.
export const Config = z.object({
  // `.volatile()` is what makes a field appear on the generated settings page:
  // `volatileForm(schema)` keeps only fields with a marked nearest volatile
  // ancestor and returns undefined for a whole schema with none, in which case
  // the entry is skipped entirely and no page exists. Fields left unmarked stay
  // composition-only (not editable live), which is deliberate for the ones
  // carrying hash-pinned scripts.
  enabled: z.boolean().default(true).volatile(),
  channel: z.string().default('chromium').volatile(),
  browserRuntime: z.string().default('playwright').volatile(),
  headless: z.boolean().default(true).volatile(),
  storageStatePath: z.string().volatile(),
  authProfiles: z.dict(z.object({
    storageStatePath: z.string(),
    allowedDomains: z.array(z.string()).default([]),
    persistState: z.boolean().default(false),
  })).volatile(),
  defaultAuthProfile: z.string().volatile(),
  loginProfiles: z.dict(z.object({
    label: z.string(),
    opencliProfile: z.string(),
    platforms: z.array(z.string()).default([]),
  })).description('OpenCLI login profiles: id -> { label, opencliProfile (OpenCLI alias or contextId; empty = OpenCLI\'s default), platforms }. Empty = off. Not the storageState authProfiles.').volatile(),
  defaultLoginProfile: z.string().description('Login profile used for a platform no profile lists; must name one of loginProfiles').volatile(),
  loginStrategies: z.dict(z.object({
    mode: z.string(),
    profiles: z.array(z.string()).default([]),
  })).description('Per platform: { mode: "fixed" | "failover", profiles: [1 to 8 login profile ids] }. fixed uses the first only; failover tries them in order (never on a captcha, risk control or rate limit).').volatile(),
  loginScope: z.array(z.string()).description('Login profile ids a search may use; empty = not limited').volatile(),
  siteRates: z.dict(z.object({
    minIntervalMs: z.number(),
    maxIntervalMs: z.number(),
  })).description('Per platform: the spacing between two searches of one profile on one site, in ms (default 2000-4000; 0 and 0 = none)').volatile(),
  warmTabs: z.object({
    enabled: z.boolean().default(true),
    idleSeconds: z.number().default(300),
  }).description('Keep an OpenCLI site tab between searches and release it after idleSeconds (30 to 3600) without a search').volatile(),
  loginPages: z.dict(z.object({
    loginUrl: z.string(),
    registerUrl: z.string(),
  })).description('Per platform: { loginUrl, registerUrl } (https, at most 300 characters each) shown in login help; a field left out uses the built-in address (not verified one by one)').volatile(),
  loginSuggestions: z.object({
    muted: z.array(z.string()).default([]),
  }).description('{ muted: [platform ids] }: platforms for which login suggestions are not given').volatile(),
  rulePacks: z.dict(z.object({
    matches: z.array(z.string()).default([]),
    initScriptPath: z.string(),
    initScriptSha256: z.string(),
    steps: z.array(z.object({
      type: z.string(),
      selector: z.string(),
      timeoutMs: z.number(),
      optional: z.boolean(),
      deltaY: z.number(),
      repeat: z.number(),
      waitMs: z.number(),
    })).default([]),
  })),
  executablePath: z.string().volatile(),
  opencliEnabled: z.boolean().default(true).volatile(),
  automationMode: z.string().default('standard').volatile(),
  toolSurface: z.string().default('indexed').volatile(),
  // Not volatile, so neither the settings card nor a settings save can write them: only the profile config file can.
  // `any`: a wrong value must not stop the plugin from loading; `resolveConfig` drops it and reports it.
  evaluateGrants: z.any(),
  autoReview: z.any(),
  usagePolicy: z.object({
    minDelayMs: z.number().default(750),
    maxConcurrency: z.number().default(2),
    burst: z.number().default(3),
    maxPagesPerRun: z.number().default(20),
    maxDepth: z.number().default(2),
    retryLimit: z.number().default(2),
    backoffBaseMs: z.number().default(1000),
    cooldownMs: z.number().default(30000),
  }).volatile(),
  automationAssets: z.object({
    enabled: z.boolean().default(true),
    directory: z.string(),
    persistenceMode: z.string().default('suggest'),
    activationMode: z.string().default('manual'),
    minSuccessfulRuns: z.number().default(3),
    minDistinctSessions: z.number().default(2),
    successWindowDays: z.number().default(14),
    minSuccessRate: z.number().default(0.8),
    maxCandidates: z.number().default(20),
    candidateTtlDays: z.number().default(14),
    maxSuggestionsPerDay: z.number().default(2),
    maxDrafts: z.number().default(10),
    maxActiveAssets: z.number().default(50),
    retrievalTopK: z.number().default(5),
    catalogTokenBudget: z.number().default(800),
    modelDevelopmentEnabled: z.boolean().default(true),
    maxModelDraftWritesPerSession: z.number().default(3),
    maxTestCredentials: z.number().default(5),
    minInputSetsForActivation: z.number().default(2),
  }).volatile(),
  prompts: z.object({
    tools: z.object({
      browser_index: z.object({ description: z.string().description(`Replaces the browser_index tool description. At most ${PROMPT_LIMITS.description} characters. Applies after a restart (tool descriptions are fixed at registration).`) }),
      browser_call: z.object({ description: z.string().description(`Replaces the browser_call tool description; the compliance notice is always appended. At most ${PROMPT_LIMITS.description} characters. Applies after a restart.`) }),
    }),
    rootGuide: z.string().description(`Replaces the compact guide the browser_index root shows when no skill is available. At most ${PROMPT_LIMITS.rootGuide} characters.`),
    rootNote: z.string().description(`Your own advice, appended at the end of the browser_index root (also when the skill is available). At most ${PROMPT_LIMITS.rootNote} characters.`),
    groups: z.dict(z.object({ summary: z.string().description(`Replaces the group summary. At most ${PROMPT_LIMITS.summary} characters.`) })).description('Keyed by group name (runtime, target, observe, act, inspect, script, automation, crawl, opencli). Unknown names are ignored.'),
    actions: z.dict(z.object({
      summary: z.string().description(`Replaces the one-line summary. At most ${PROMPT_LIMITS.summary} characters.`),
      notes: z.string().description(`Replaces the extra guidance shown in the action detail. At most ${PROMPT_LIMITS.notes} characters (${PROMPT_LIMITS.topicText} for a detail topic, where it replaces the whole page text).`),
    })).description('Keyed by group.action, group.action.sub (automation.develop.save) or group.action.topic (observe.read.controls). Unknown keys are ignored.'),
    errorHints: z.dict(z.string()).description(`Keyed by error code; replaces the hint that comes with it. At most ${PROMPT_LIMITS.errorHint} characters each. Only codes with a fixed hint can be replaced; others are ignored.`),
    skill: z.object({
      enabled: z.boolean().default(true).description('false: the dsh-browser skill is not registered and the root shows the compact guide instead.'),
      description: z.string().description(`Replaces the skill description. At most ${PROMPT_LIMITS.skillDescription} characters.`),
      bodyFile: z.string().description(`Absolute path of a Markdown file replacing the SKILL.md body (at most ${PROMPT_LIMITS.skillBodyFile} characters). A missing or unreadable file falls back to the packaged body.`),
      append: z.string().description(`Text appended to the end of the skill body. At most ${PROMPT_LIMITS.skillAppend} characters.`),
    }),
  }).description('Overrides of the model-facing text. The settings card button Export default text (or `pnpm prompts:dump` in a repository checkout) prints every key with its default. Values over the length limits and unknown keys are ignored and reported by runtime.status. Tool descriptions apply after a restart; everything else applies on the next call.').volatile(),
  autoInstall: z.boolean().default(false).volatile(),
  snapshotDir: z.string().volatile(),
  allowPrivateHosts: z.boolean().default(false).description('Let agent policy changes name localhost, .local/.internal names and private-network IPv4 addresses as allowed domains').volatile(),
  downloadDir: z.string().description('Absolute directory downloads are saved to; defaults to $DSH_HOME/data/browser/downloads').volatile(),
  downloadMaxBytes: z.number().default(DEFAULT_DOWNLOAD_MAX_BYTES).description('Largest single download in bytes (default 100 MiB); a bigger one is stopped and removed').volatile(),
  viewportMode: z.string().default('window').description(`Viewport of every context: ${VIEWPORT_MODES.join(' | ')} (window = the browser default)`).volatile(),
  viewportWidth: z.number().description(`Custom viewport width, ${VIEWPORT_LIMITS.minWidth}-${VIEWPORT_LIMITS.maxWidth}; only with viewportMode=custom`).volatile(),
  viewportHeight: z.number().description(`Custom viewport height, ${VIEWPORT_LIMITS.minHeight}-${VIEWPORT_LIMITS.maxHeight}; only with viewportMode=custom`).volatile(),
  userAgent: z.string().description('User agent of every context; unset keeps the browser\'s own').volatile(),
  locale: z.string().description('BCP 47 locale such as en-US or zh-CN').volatile(),
  timezoneId: z.string().description('IANA time zone such as Asia/Shanghai').volatile(),
  proxyServer: z.string().description('Proxy such as http://127.0.0.1:7890 or socks5://127.0.0.1:1080; accounts and passwords are not supported').volatile(),
  proxyBypass: z.string().description('Comma-separated hosts that skip the proxy; needs proxyServer').volatile(),
  // The ranges of the numbers above are NOT part of the schema on purpose: schema parsing rejects a value outside a
  // range with an error that stops the plugin from loading, while `resolveConfig` reports it and falls back (the
  // settings card enforces the same ranges before a save).
  // Not settings: these names exist so that the nested shape people expect fails loudly in `resolveConfig`
  // instead of being dropped by schema parsing, which is how a nested `viewport` was once ignored without a word.
  viewport: z.any(),
  proxy: z.any(),
  contextOptions: z.any(),
  download: z.any(),
  downloads: z.any(),
  verbose: z.boolean().default(false).volatile(),
  cdpPort: z.number().min(1).max(65_535).step(1).description('Optional remote debugging port to expose CDP for external tools (e.g. 9222)').volatile(),
  args: z.array(z.string()).default([]).description('Additional Chromium CLI launch arguments').volatile(),
  maxSessions: z.number().min(1).max(64).step(1).default(8).description('Sessions that may hold a browser page at once; the least-recently-used one is closed past this. One browser process is shared by all of them.').volatile(),
}) as unknown as z<Config>

export interface ResolvedConfig {
  enabled: boolean
  channel: string
  browserRuntime: BrowserRuntime
  headless: boolean
  storageStatePath?: string
  authProfiles: Record<string, AuthProfileConfig>
  defaultAuthProfile?: string
  /** Live view of `loginProfiles` / `defaultLoginProfile` (a settings save applies without a restart): `current()` reads them at call time. */
  login: { current(): ResolvedLoginProfiles }
  /** Live view of `loginStrategies`, `loginScope`, `siteRates` and `warmTabs`, checked against the current login profiles. */
  routing: { current(): ResolvedLoginRouting }
  /** Live view of `loginPages` and `loginSuggestions`. */
  help: { current(): ResolvedLoginHelpConfig }
  rulePacks: Record<string, RulePackConfig>
  executablePath?: string
  opencliEnabled: boolean
  automationMode: AutomationMode
  toolSurface: ToolSurface
  evaluateGrants: EvaluateGrant[]
  autoReview: AutoReviewPolicy
  usagePolicy: UsagePolicy
  automationAssets: AutomationAssetPolicy
  /** Live view of the `prompts` overrides: `current()` reads the configuration at call time. */
  prompts: PromptsSource
  autoInstall: boolean
  snapshotDir: string
  downloadDir: string
  downloadMaxBytes: number
  allowPrivateHosts: boolean
  /** `$DSH_HOME/data/browser`: where the plugin keeps the policy overlay and its auth state directory. */
  dataDir: string
  /** The only directory an agent-set storageStatePath may live in. */
  authDir: string
  /** The managed policy overlay file (see policy-overlay.ts). */
  policyOverlayFile: string
  /** `login-status.json`: what searches and checks have seen of each login profile (states and times only). */
  loginStatusFile: string
  /** Context options applied to every context the plugin creates (viewport, user agent, locale, time zone, proxy). */
  contextDefaults: ContextOptions
  /** Settings that were read but have no effect, shown in `runtime.status`. */
  configWarnings: string[]
  verbose: boolean
  cdpPort?: number
  args: string[]
  maxSessions: number
}

/**
 * Where each nested spelling people try belongs, for the error that replaces silently ignoring it. These names are
 * in the schema only so schema parsing keeps them long enough for `resolveConfig` to refuse them; they are not settings.
 */
const MISPLACED_KEYS: Record<string, string> = {
  viewport: 'viewportMode (window | 720p | 1080p | custom), viewportWidth and viewportHeight',
  proxy: 'proxyServer and proxyBypass (flat keys; proxy accounts are not supported)',
  contextOptions: 'the flat keys viewportMode, viewportWidth, viewportHeight, userAgent, locale, timezoneId, proxyServer, proxyBypass',
  download: 'downloadDir and downloadMaxBytes',
  downloads: 'downloadDir and downloadMaxBytes',
}

export function defaultSnapshotDir(): string {
  const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
  return path.join(home, 'data', 'browser', 'snapshots')
}

export function defaultBrowserDataDir(): string {
  const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
  return path.join(home, 'data', 'browser')
}

export function defaultDownloadDir(): string {
  const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
  return path.join(home, 'data', 'browser', 'downloads')
}

/**
 * `downloadDir` must be an absolute path: a relative one would depend on the host process's working directory.
 * A wrong value falls back to the default and is reported, never thrown: see {@link resolveConfig}.
 */
export function resolveDownloadDir(value: unknown): { dir: string; warning?: string } {
  if (value === undefined || value === null || value === '') return { dir: defaultDownloadDir() }
  const problem = (reason: string) => ({ dir: defaultDownloadDir(), warning: configProblem('downloadDir', value, reason, `the default ${defaultDownloadDir()} is used`, 'give an absolute directory path, or clear the field') })
  if (typeof value !== 'string') return problem('it is not a string')
  try { checkAbsoluteDirectory(value, 'downloadDir', message => { throw new Error(message) }) } catch (error) { return problem((error as Error).message) }
  if (!path.isAbsolute(value)) return problem('it is not an absolute path on this system')
  return { dir: path.normalize(value) }
}

export function resolveDownloadMaxBytes(value: unknown): { bytes: number; warning?: string } {
  if (value === undefined || value === null) return { bytes: DEFAULT_DOWNLOAD_MAX_BYTES }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_DOWNLOAD_BYTES_LIMIT) {
    return { bytes: DEFAULT_DOWNLOAD_MAX_BYTES, warning: configProblem('downloadMaxBytes', value, `it must be an integer from 1 to ${MAX_DOWNLOAD_BYTES_LIMIT}`, `the default ${DEFAULT_DOWNLOAD_MAX_BYTES} bytes (100 MiB) is used`, 'enter a whole number of bytes, or clear the field') }
  }
  return { bytes: value }
}

/**
 * The shared volatile-reference brand (`cosmokit`'s `Symbol.for` key). Detected
 * through the global symbol rather than by importing cosmokit: it is a
 * transitive dependency of schemastery and is not always hoisted, while the
 * symbol identity is guaranteed across ESM/CJS copies of the library.
 */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/** Whether a resolved config field is a live volatile reference. */
function isVolatileRef(value: unknown): value is { get(): unknown } {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value
}

/**
 * Read a config field as a plain value.
 *
 * A `.volatile()` field resolves to a live handle rather than a value, so it
 * must be unwrapped with `.get()` before any consumer that expects data.
 */
function plain<T>(value: T | undefined): T | undefined {
  return isVolatileRef(value) ? value.get() as T : value
}

export function resolveConfig(config: Config): ResolvedConfig {
  // Normalize every field at this one boundary, so nothing downstream — the
  // router, the tools, or the settings page's own baseline — ever sees a handle.
  const c = config as unknown as Record<string, unknown>
  const read = <T>(field: string, fallback: T): T => {
    const value = plain(c[field] as T | undefined)
    return value === undefined ? fallback : value
  }
  const optional = <T>(field: string): T | undefined => plain(c[field] as T | undefined)
  const snapshotDir = optional<string>('snapshotDir') ?? defaultSnapshotDir()
  // Nothing below throws for the settings added in 0.2.2: a plugin that fails to load takes its settings card with it,
  // so a value that cannot be used falls back to its default and is reported through `configWarnings` instead.
  const warnings: string[] = []
  for (const [key, instead] of Object.entries(MISPLACED_KEYS)) {
    const value = optional<unknown>(key)
    if (value !== undefined) warnings.push(`config "${key}" is not a setting and was ignored; use ${instead}`)
  }
  const downloadDir = resolveDownloadDir(optional('downloadDir'))
  const downloadMax = resolveDownloadMaxBytes(optional('downloadMaxBytes'))
  warnings.push(...[downloadDir.warning, downloadMax.warning].filter((warning): warning is string => !!warning))
  const grants = resolveEvaluateGrants(optional('evaluateGrants'))
  const autoReview = resolveAutoReview(optional('autoReview'))
  warnings.push(...grants.warnings, ...autoReview.warnings)
  const loginReader = (): ResolvedLoginProfiles => resolveLoginProfiles(optional<unknown>('loginProfiles'), optional<unknown>('defaultLoginProfile'))
  const login = loginReader()
  let loginKey = JSON.stringify([optional('loginProfiles'), optional('defaultLoginProfile')])
  let loginLast = login
  const loginCurrent = (): ResolvedLoginProfiles => {
    const key = JSON.stringify([optional('loginProfiles'), optional('defaultLoginProfile')])
    if (key !== loginKey) { loginKey = key; loginLast = loginReader() }
    return loginLast
  }
  const routingInput = () => ({ strategies: optional<unknown>('loginStrategies'), scope: optional<unknown>('loginScope'), rates: optional<unknown>('siteRates'), warm: optional<unknown>('warmTabs') })
  const routingReader = (): ResolvedLoginRouting => resolveLoginRouting(routingInput(), Object.keys(login.profiles))
  const routing = routingReader()
  let routingKey = JSON.stringify([routingInput(), Object.keys(login.profiles)])
  let routingLast = routing
  const helpReader = (): ResolvedLoginHelpConfig => resolveLoginHelpConfig(optional<unknown>('loginPages'), optional<unknown>('loginSuggestions'))
  const help = helpReader()
  let helpKey = JSON.stringify([optional('loginPages'), optional('loginSuggestions')])
  let helpLast = help
  const context = resolveContextDefaults({
    viewportMode: optional('viewportMode'),
    viewportWidth: optional('viewportWidth'),
    viewportHeight: optional('viewportHeight'),
    userAgent: optional('userAgent'),
    locale: optional('locale'),
    timezoneId: optional('timezoneId'),
    proxyServer: optional('proxyServer'),
    proxyBypass: optional('proxyBypass'),
  })
  return {
    enabled: read('enabled', true),
    channel: read('channel', 'chromium'),
    browserRuntime: resolveBrowserRuntime(plain(c.browserRuntime)),
    headless: read('headless', true),
    opencliEnabled: read('opencliEnabled', true),
    automationMode: resolveAutomationMode(optional<string>('automationMode')),
    toolSurface: resolveToolSurface(optional<string>('toolSurface')),
    evaluateGrants: grants.grants,
    autoReview: autoReview.policy,
    usagePolicy: resolveUsagePolicy(optional<Partial<UsagePolicyInput>>('usagePolicy')),
    automationAssets: resolveAutomationAssetPolicy(optional<Partial<AutomationAssetPolicyInput>>('automationAssets')),
    // Kept as a live reader, not a snapshot: the volatile handle is updated in place when the setting changes.
    prompts: promptsSource(() => plain(c.prompts)),
    autoInstall: read('autoInstall', false),
    maxSessions: read('maxSessions', 8),
    snapshotDir,
    downloadDir: downloadDir.dir,
    downloadMaxBytes: downloadMax.bytes,
    allowPrivateHosts: read('allowPrivateHosts', false),
    // `browserDataDir` is not a setting (the schema drops it): it is how tests and embedders that hand `resolveConfig`
    // a plain object keep the overlay out of the real DSH_HOME.
    ...(() => {
      const dataDir = optional<string>('browserDataDir') ?? defaultBrowserDataDir()
      return { dataDir, authDir: path.join(dataDir, 'auth'), policyOverlayFile: path.join(dataDir, 'policy-overlay.json'), loginStatusFile: path.join(dataDir, 'login-status.json') }
    })(),
    contextDefaults: context.options,
    configWarnings: [...warnings, ...context.warnings, ...login.warnings, ...routing.warnings, ...help.warnings],
    login: { current: loginCurrent },
    routing: {
      current() {
        // A live edit of the profiles changes which ids exist, so the profile list is part of the key.
        const ids = Object.keys(loginCurrent().profiles)
        const key = JSON.stringify([routingInput(), ids])
        if (key !== routingKey) { routingKey = key; routingLast = resolveLoginRouting(routingInput(), ids) }
        return routingLast
      },
    },
    help: {
      current() {
        const key = JSON.stringify([optional('loginPages'), optional('loginSuggestions')])
        if (key !== helpKey) { helpKey = key; helpLast = helpReader() }
        return helpLast
      },
    },
    verbose: read('verbose', false),
    authProfiles: read('authProfiles', {}),
    rulePacks: read('rulePacks', {}),
    args: Array.isArray(plain(c.args)) ? (plain(c.args) as string[]).map(String) : [],
    ...optional<number>('cdpPort') !== undefined ? { cdpPort: optional<number>('cdpPort') } : {},
    ...optional<string>('defaultAuthProfile') ? { defaultAuthProfile: optional<string>('defaultAuthProfile') } : {},
    ...optional<string>('storageStatePath') ? { storageStatePath: optional<string>('storageStatePath') } : {},
    ...optional<string>('executablePath') ? { executablePath: optional<string>('executablePath') } : {},
  }
}
