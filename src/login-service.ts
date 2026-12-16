/**
 * The login-profile part of the `browser` service: the view the settings card and Web Search Pro read, the profile
 * lookup for a platform, the outcome reports and the user-triggered check. {@link BrowserService} delegates to it.
 *
 * Nothing here visits a site by itself: the only OpenCLI process it asks for is the `whoami` of an explicit check, and
 * it asks through the service's governed `opencli()` so the usual pacing applies.
 * @module dsh-browser/login-service
 */

import type { ResolvedConfig } from './config.ts'
import type { CliResult } from './deps.ts'
import { LOGIN_PLATFORM_ID } from './config-rules.ts'
import { DaemonReader, connectivityOf, readAliasFile, type AliasFile, type Connected, type FetchLike } from './login-connectivity.ts'
import { interpretWhoami } from './login-check.ts'
import { Lease } from './lease.ts'
import { pickLoginProfile } from './login-profiles.ts'
import { buildLoginPlan, rateFor, type LoginPlan } from './login-routing.ts'
import { SiteTurns, type SiteTurn, type TurnClock } from './site-turns.ts'
import { WarmTabs } from './warm-tabs.ts'
import { LoginStatusStore, type LoginAction, type LoginOutcome, type LoginStatusRow } from './login-status.ts'

export type { LoginPlan, LoginPlanCandidate } from './login-routing.ts'
export type { SiteTurn } from './site-turns.ts'

/** A cached daemon read older than this is treated as cold by `loginPlan` (a long-gone "not connected" must not skip a profile). */
const PLAN_CACHE_MAX_AGE_MS = 120_000
/** How long `loginPlan` waits for a fresh daemon read. */
const PLAN_BUDGET_MS = 800

export interface LoginProfileView {
  id: string
  label: string
  opencliProfile?: string
  platforms: string[]
  /** Platforms whose strategy names this profile and that are not in `platforms` (sorted); their status rows are in `status` too. */
  strategyPlatforms: string[]
  default: boolean
  connected: Connected
  contextId?: string
  status: LoginStatusRow[]
}

export interface LoginProfilesView {
  defaultProfile?: string
  profiles: LoginProfileView[]
}

/** What the card's "check" button gets back. `state` is set only when the check settled the state. */
export interface LoginCheckResult {
  ok: boolean
  state?: 'ready' | 'needs_login'
  result: 'ready' | 'needs_login' | 'not_connected' | 'unsupported' | 'error' | 'refused'
  message: string
}

/** Seams for tests; the plugin passes none. */
export interface LoginSeams {
  fetch?: FetchLike
  aliases?: () => AliasFile
  now?: () => Date
  log?: (message: string) => void
  /** 0 writes the status file at once. */
  writeDelayMs?: number
  /** Time and timers of the site turns and the warm-tab release. */
  clock?: TurnClock
  /** The wait for a daemon read in `loginPlan`, in ms (default 800). */
  planBudgetMs?: number
  /** Randomness of the spacing between two searches (0 to 1). */
  random?: () => number
  /** The OpenCLI site name of a platform, when it differs from the platform id. */
  siteName?: (platform: string) => string
}

export class LoginService {
  private store?: LoginStatusStore
  private readonly daemon: DaemonReader
  private turns?: SiteTurns
  private warmTabs?: WarmTabs

  constructor(
    private readonly config: ResolvedConfig,
    private readonly run: (args: string[], opts: { timeoutMs: number }) => Promise<CliResult>,
    private readonly seams: LoginSeams = {},
    /** The browser service's life: work that finishes after it ended records nothing. */
    private readonly life: () => Lease = () => new Lease(),
  ) {
    this.daemon = new DaemonReader({ fetch: seams.fetch, ...seams.now ? { now: () => seams.now!().getTime() } : {} })
  }

  private statusStore(): LoginStatusStore {
    return this.store ??= new LoginStatusStore({
      file: this.config.loginStatusFile, now: this.seams.now, delayMs: this.seams.writeDelayMs,
      log: this.seams.log ?? (message => { try { console.warn('dsh-browser: ' + message) } catch { /* ignore */ } }),
    })
  }

  /** The configured profiles with their connection and last-seen states. Always answers, even with the service or OpenCLI off. */
  async view(): Promise<LoginProfilesView> {
    const resolved = this.config.login.current()
    const strategies = this.config.routing.current().strategies
    const ids = Object.keys(resolved.profiles).sort()
    if (ids.length === 0) return { profiles: [] }
    const opencliOn = this.config.enabled && this.config.opencliEnabled
    const daemon = opencliOn ? (await this.daemon.read()).profiles : undefined
    const aliases = opencliOn ? (this.seams.aliases?.() ?? readAliasFile()) : { aliases: {} }
    const profiles = ids.map((id): LoginProfileView => {
      const profile = resolved.profiles[id]!
      const link = opencliOn ? connectivityOf(profile.opencliProfile, aliases, daemon) : { connected: 'unknown' as Connected }
      const strategyPlatforms = Object.keys(strategies).filter(platform => strategies[platform]!.profiles.includes(id) && !profile.platforms.includes(platform)).sort()
      return {
        id, label: profile.label, ...profile.opencliProfile ? { opencliProfile: profile.opencliProfile } : {}, platforms: [...profile.platforms], strategyPlatforms,
        default: resolved.defaultProfile === id,
        connected: link.connected, ...'contextId' in link && link.contextId ? { contextId: link.contextId } : {},
        // Only rows of platforms the profile lists, or a strategy names it for, are shown; rows of removed ones stay in the file.
        status: this.statusStore().rowsFor(id).filter(row => profile.platforms.includes(row.platform) || strategyPlatforms.includes(row.platform)),
      }
    })
    return { ...resolved.defaultProfile ? { defaultProfile: resolved.defaultProfile } : {}, profiles }
  }

  profileFor(input: { platform: string }): { id: string; label: string; opencliProfile?: string } | undefined {
    try {
      if (!input || typeof input.platform !== 'string') return undefined
      return pickLoginProfile(this.config.login.current(), input.platform)
    } catch { return undefined }
  }

  private log(message: string): void {
    if (this.seams.log) this.seams.log(message)
    else { try { console.warn(message) } catch { /* ignore */ } }
  }

  private opencliOn(): boolean { return this.config.enabled && this.config.opencliEnabled }

  /**
   * How to run a platform search: the candidates in the order to try, each marked when it should be skipped, and the
   * scope that applies. Async only for one thing: when the daemon's connection state is not cached (or the cache is
   * older than 5 s) it awaits one daemon read, sharing the in-flight read with concurrent plans, but never longer than
   * 800 ms. On timeout or failure it falls back to what is cached (at most two minutes old), else `unknown`, which
   * skips nothing. The plan itself is built by the pure `buildLoginPlan`.
   */
  async plan(input: { platform: string; scope?: string[] }): Promise<LoginPlan> {
    const resolved = this.config.login.current()
    const routing = this.config.routing.current()
    const platform = typeof input?.platform === 'string' ? input.platform : ''
    const on = this.opencliOn() && Object.keys(resolved.profiles).length > 0
    if (on) await this.freshDaemon()
    const cached = on ? this.daemon.peek() : undefined
    const daemon = cached && cached.ageMs <= PLAN_CACHE_MAX_AGE_MS ? cached.view.profiles : undefined
    let aliases: AliasFile = { aliases: {} }
    if (daemon) { try { aliases = this.seams.aliases?.() ?? readAliasFile() } catch { /* no aliases */ } }
    return buildLoginPlan({
      profiles: resolved, routing, platform, modelScope: input?.scope,
      connected: id => daemon ? connectivityOf(resolved.profiles[id]?.opencliProfile, aliases, daemon).connected : 'unknown',
      lastSearch: id => this.statusStore().rowsFor(id).find(row => row.platform === platform && row.action === 'search'),
      now: (this.seams.now?.() ?? new Date()).getTime(),
    })
  }

  /** One daemon read (the 5 s cache and the in-flight read are shared), given up on after the plan budget. */
  private async freshDaemon(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const budget = new Promise<void>(resolve => { timer = setTimeout(resolve, this.seams.planBudgetMs ?? PLAN_BUDGET_MS); timer.unref?.() })
    try { await Promise.race([this.daemon.read().then(() => {}, () => {}), budget]) } finally { if (timer) clearTimeout(timer) }
  }

  private warm(): WarmTabs {
    return this.warmTabs ??= new WarmTabs({
      clock: this.seams.clock, fetch: this.seams.fetch, log: message => this.log(message), siteName: this.seams.siteName,
      enabled: () => this.opencliOn() && this.config.routing.current().warm.enabled,
      opencliOn: () => this.opencliOn(),
      idleSeconds: () => this.config.routing.current().warm.idleSeconds,
      known: profile => Object.hasOwn(this.config.login.current().profiles, profile),
      contextOf: async profile => {
        const opencliProfile = this.config.login.current().profiles[profile]?.opencliProfile
        const aliases = this.seams.aliases?.() ?? readAliasFile()
        return connectivityOf(opencliProfile, aliases, (await this.daemon.read()).profiles).contextId
      },
    })
  }

  private siteTurns(): SiteTurns {
    return this.turns ??= new SiteTurns({
      clock: this.seams.clock, random: this.seams.random, log: message => this.log(message),
      rate: platform => rateFor(this.config.routing.current(), platform),
      labelOf: id => this.config.login.current().profiles[id]?.label ?? id,
      onStart: (profile, platform) => this.warm().started(profile, platform),
      onEnd: (profile, platform) => this.warm().ended(profile, platform),
    })
  }

  /** Wait for this profile's turn on this platform (one at a time, spaced); `release()` it when the search is done. */
  turn(input: { platform: string; profile: string; signal?: AbortSignal }): Promise<SiteTurn> {
    if (!input || typeof input.platform !== 'string' || typeof input.profile !== 'string' || !input.platform || !input.profile) return Promise.reject(new TypeError('siteTurn needs a platform and a profile'))
    const life = this.life()
    if (life.ended) return Promise.reject(life.signal.reason as Error)
    return this.siteTurns().turn(input)
  }

  /** Record what a search found. Synchronous and never throws; an unknown profile or bad input is ignored. */
  report(input: { profile: string; platform: string; action: LoginAction; outcome: LoginOutcome; code?: string }): void {
    try {
      if (!input || typeof input !== 'object' || typeof input.profile !== 'string' || typeof input.platform !== 'string') return
      const resolved = this.config.login.current()
      if (!Object.hasOwn(resolved.profiles, input.profile)) return
      this.statusStore().report(input, 'observed')
    } catch { /* a report never breaks a search */ }
  }

  /** The user's "check": `opencli [--profile X] <platform> whoami -f json`, read for the login flag only. */
  async check(input: { profile: string; platform: string }): Promise<LoginCheckResult> {
    const refused = (message: string): LoginCheckResult => ({ ok: false, result: 'refused', message })
    const resolved = this.config.login.current()
    const profile = typeof input?.profile === 'string' && Object.hasOwn(resolved.profiles, input.profile) ? resolved.profiles[input.profile] : undefined
    if (!profile) return refused('unknown login profile')
    if (typeof input.platform !== 'string' || !LOGIN_PLATFORM_ID.test(input.platform) || !profile.platforms.includes(input.platform)) return refused('this platform is not listed for the profile')
    const args = [...profile.opencliProfile ? ['--profile', profile.opencliProfile] : [], input.platform, 'whoami', '-f', 'json']
    const life = this.life()
    let verdict
    try {
      verdict = interpretWhoami(await this.run(args, { timeoutMs: 60_000 }))
    } catch (error) {
      verdict = { kind: 'error' as const, code: 'run_failed', message: String(error instanceof Error ? error.message : error).slice(0, 200) }
    }
    if (life.ended) return { ok: false, result: 'error', message: 'The browser service was closed before the check finished; nothing was recorded.' }
    const where = `"${profile.label}"`
    const record = (outcome: LoginOutcome, code?: string) => { try { this.statusStore().report({ profile: input.profile, platform: input.platform, action: 'search', outcome, ...code ? { code } : {} }, 'checked') } catch { /* ignore */ } }
    switch (verdict.kind) {
      case 'logged_in': record('ok'); return { ok: true, state: 'ready', result: 'ready', message: `Logged in on ${input.platform} in ${where}.` }
      case 'logged_out':
      case 'needs_login': record('needs_login', verdict.code); return { ok: true, state: 'needs_login', result: 'needs_login', message: `Not logged in on ${input.platform} in ${where}.` }
      case 'not_connected': return { ok: false, result: 'not_connected', message: `Chrome profile ${where} is not connected to OpenCLI${verdict.message ? ` (${verdict.message})` : ''}. Open it in Chrome with the OpenCLI Browser Bridge extension, then check again.` }
      case 'unsupported': return { ok: false, result: 'unsupported', message: `OpenCLI has no whoami for ${input.platform}, so it cannot be checked here; a search will show its state.` }
      default: record('error', verdict.code); return { ok: false, result: 'error', message: `The check failed${verdict.code ? ` (${verdict.code})` : ''}${verdict.message ? `: ${verdict.message}` : ''}.` }
    }
  }

  /** Reject waiting searches, close the warm tabs and write what is pending. The service can be used again afterwards. */
  async close(): Promise<void> {
    try { this.turns?.close(this.life().ended ? this.life().signal.reason as Error : new Error('dsh-browser: the browser service has been closed')) } catch { /* never throws */ }
    try { await this.warmTabs?.releaseAll() } catch { /* never throws */ }
    try { await this.store?.close() } catch { /* never throws */ }
  }
}
