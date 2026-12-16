/**
 * Warm-tab release. A search through OpenCLI with `--site-session persistent` keeps its tab ("warm") so the next
 * search on that site starts at once. A tab that nobody uses for a while is closed again: after `idleSeconds` without
 * a turn the daemon is asked to `close-window` for the session `site:<site>` of that Chrome profile.
 *
 * Failures are logged and never thrown. A session with a turn in progress, or one that
 * started while a release was being prepared, is never released by the idle timer.
 * @module dsh-browser/warm-tabs
 */

import type { FetchLike } from './login-connectivity.ts'
import { realClock, type TurnClock } from './site-turns.ts'

export const DAEMON_COMMAND_URL = 'http://127.0.0.1:19825/command'
const POST_TIMEOUT_MS = 3_000

/**
 * One POST to the OpenCLI daemon's `/command`: the one HTTP path both the warm-tab release and the login page use.
 * Resolves with the HTTP verdict and the JSON body (undefined when it is not JSON); rejects on a network error, on the
 * time limit, or when `signal` aborts. The timeout also bounds a fetch that ignores its signal.
 */
export async function postDaemonCommand(fetcher: FetchLike | undefined, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<{ ok: boolean; data: unknown }> {
  const send = fetcher ?? (globalThis.fetch as unknown as FetchLike)
  const control = new AbortController()
  const onOuter = () => control.abort()
  let timer: ReturnType<typeof setTimeout> | undefined
  if (signal?.aborted) throw new Error('aborted')
  signal?.addEventListener('abort', onOuter, { once: true })
  try {
    const stop = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { control.abort(); reject(new Error('timeout')) }, timeoutMs)
      control.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
    stop.catch(() => {})
    const read = (async () => {
      const response = await send(DAEMON_COMMAND_URL, { method: 'POST', headers: { 'X-OpenCLI': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: control.signal })
      let data: unknown
      try { data = await response.json() } catch { data = undefined }
      return { ok: response.ok, data }
    })()
    read.catch(() => {})
    return await Promise.race([read, stop])
  } finally {
    if (timer) clearTimeout(timer)
    signal?.removeEventListener('abort', onOuter)
  }
}

/** Platforms whose OpenCLI site name differs from the platform id (none today). */
export const SITE_NAMES: Readonly<Record<string, string>> = {}
export const siteOf = (platform: string): string => SITE_NAMES[platform] ?? platform

export interface WarmTabsOptions {
  clock?: TurnClock
  fetch?: FetchLike
  /** Whether the idle release applies at all: OpenCLI is on and `warmTabs.enabled`. Read at each turn start/end. */
  enabled: () => boolean
  /** Whether OpenCLI is on: checked again when the release is about to be sent. */
  opencliOn: () => boolean
  idleSeconds: () => number
  /** The contextId of a login profile, when it can be told (read when the release is sent). */
  contextOf: (profile: string) => Promise<string | undefined> | string | undefined
  /** Whether the login profile is still configured: without it, the release would go to OpenCLI's default profile. */
  known: (profile: string) => boolean
  siteName?: (platform: string) => string
  log?: (message: string) => void
}

interface Entry { profile: string; platform: string; active: boolean; timer?: unknown }

export class WarmTabs {
  private readonly entries = new Map<string, Entry>()
  private readonly clock: TurnClock
  private seq = 0

  constructor(private readonly options: WarmTabsOptions) { this.clock = options.clock ?? realClock }

  private key = (profile: string, platform: string) => `${profile}\u0000${platform}`

  /** A turn began: the session is in use, so its idle timer stops. */
  started(profile: string, platform: string): void {
    const key = this.key(profile, platform)
    // A tab that is already being looked after is in use now, even when warm tabs have been switched off since.
    if (!this.entries.has(key) && !this.options.enabled()) return
    const entry = this.entries.get(key) ?? { profile, platform, active: false }
    if (entry.timer !== undefined) { this.clock.clearTimeout(entry.timer); entry.timer = undefined }
    entry.active = true
    this.entries.set(key, entry)
  }

  /** A turn ended: the idle timer starts over. */
  ended(profile: string, platform: string): void {
    const entry = this.entries.get(this.key(profile, platform))
    if (!entry) return
    entry.active = false
    if (entry.timer !== undefined) this.clock.clearTimeout(entry.timer)
    entry.timer = this.clock.setTimeout(() => { entry.timer = undefined; void this.idle(entry) }, this.options.idleSeconds() * 1000)
  }

  private async idle(entry: Entry): Promise<void> {
    if (entry.active) return
    this.entries.delete(this.key(entry.profile, entry.platform))
    await this.release(entry, () => this.entries.has(this.key(entry.profile, entry.platform)))
  }

  /** Release every session that was used (the service is closing). */
  async releaseAll(): Promise<void> {
    const all = [...this.entries.values()]
    this.entries.clear()
    for (const entry of all) if (entry.timer !== undefined) { this.clock.clearTimeout(entry.timer); entry.timer = undefined }
    await Promise.all(all.map(entry => this.release(entry)))
  }

  /** `taken`: whether a new turn has the session again, asked right before the command is sent. */
  private async release(entry: Entry, taken: () => boolean = () => false): Promise<void> {
    const log = this.options.log ?? (() => {})
    if (!this.options.opencliOn() || !this.options.known(entry.profile)) return
    const site = (this.options.siteName ?? siteOf)(entry.platform)
    try {
      let contextId: string | undefined
      try { contextId = await this.options.contextOf(entry.profile) } catch { contextId = undefined }
      if (taken() || !this.options.opencliOn() || !this.options.known(entry.profile)) return
      const body = {
        id: `cmd_dshb_release_${Date.now()}_${++this.seq}`,
        action: 'close-window',
        ...contextId ? { contextId } : {},
        session: `site:${site}`,
        surface: 'adapter',
        siteSession: 'persistent',
        windowMode: 'background',
        timeout: 10,
      }
      const response = await postDaemonCommand(this.options.fetch, body, POST_TIMEOUT_MS)
      if (!response.ok) log(`dsh-browser: releasing the warm tab of ${entry.platform} (profile ${entry.profile}) was refused by the OpenCLI daemon`)
    } catch (error) {
      log(`dsh-browser: releasing the warm tab of ${entry.platform} (profile ${entry.profile}) failed: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`)
    }
  }

  /** Stop all idle timers without releasing anything. */
  dispose(): void {
    for (const entry of this.entries.values()) if (entry.timer !== undefined) this.clock.clearTimeout(entry.timer)
    this.entries.clear()
  }
}
