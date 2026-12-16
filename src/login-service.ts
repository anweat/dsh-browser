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
import { LoginStatusStore, type LoginAction, type LoginOutcome, type LoginStatusRow } from './login-status.ts'

export interface LoginProfileView {
  id: string
  label: string
  opencliProfile?: string
  platforms: string[]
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
}

export class LoginService {
  private store?: LoginStatusStore
  private readonly daemon: DaemonReader

  constructor(
    private readonly config: ResolvedConfig,
    private readonly run: (args: string[], opts: { timeoutMs: number }) => Promise<CliResult>,
    private readonly seams: LoginSeams = {},
    /** The browser service's life: work that finishes after it ended records nothing. */
    private readonly life: () => Lease = () => new Lease(),
  ) {
    this.daemon = new DaemonReader({ fetch: seams.fetch })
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
    const ids = Object.keys(resolved.profiles).sort()
    if (ids.length === 0) return { profiles: [] }
    const opencliOn = this.config.enabled && this.config.opencliEnabled
    const daemon = opencliOn ? (await this.daemon.read()).profiles : undefined
    const aliases = opencliOn ? (this.seams.aliases?.() ?? readAliasFile()) : { aliases: {} }
    const profiles = ids.map((id): LoginProfileView => {
      const profile = resolved.profiles[id]!
      const link = opencliOn ? connectivityOf(profile.opencliProfile, aliases, daemon) : { connected: 'unknown' as Connected }
      return {
        id, label: profile.label, ...profile.opencliProfile ? { opencliProfile: profile.opencliProfile } : {}, platforms: [...profile.platforms],
        default: resolved.defaultProfile === id,
        connected: link.connected, ...'contextId' in link && link.contextId ? { contextId: link.contextId } : {},
        // Only rows of platforms the profile still lists are shown; rows of removed ones stay in the file.
        status: this.statusStore().rowsFor(id).filter(row => profile.platforms.includes(row.platform)),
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

  /** Write what is pending. The service can be used again afterwards. */
  async close(): Promise<void> {
    try { await this.store?.close() } catch { /* never throws */ }
  }
}
