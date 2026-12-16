/**
 * Warm-tab release. A search through OpenCLI with `--site-session persistent` keeps its tab ("warm") so the next
 * search on that site starts at once. A tab that nobody uses for a while is closed again: after `idleSeconds` without
 * a turn the daemon is asked to `close-window` for the session `site:<site>` of that Chrome profile.
 *
 * Which Chrome profile that is gets fixed when the tab is used: a login profile that is pointed at another one, or
 * removed, meanwhile must neither close a tab there nor leave this one open. So a tab is known by its contextId, and
 * two login profiles that share a Chrome profile share its tab.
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
  /** The contextId a login profile stands for now, without waiting. Undefined only for OpenCLI's default Chrome profile, when nothing tells which one that is yet. */
  contextOf: (profile: string) => string | undefined
  /** The same for the default Chrome profile, asked after a turn (the daemon runs by then). Undefined when it still cannot be told. */
  defaultContext: () => Promise<string | undefined>
  /** Whether a login profile is configured when its turn starts: the tab of an unknown one could only be taken for the default's. */
  known: (profile: string) => boolean
  siteName?: (platform: string) => string
  log?: (message: string) => void
}

/** One kept tab. `contextId` is missing while it is the default Chrome profile's and nobody could tell which that is; `asking` is the question. */
interface Tab { profile: string; platform: string; contextId?: string; asking?: Promise<void>; turns: number; timer?: unknown }

export class WarmTabs {
  private readonly tabs = new Set<Tab>()
  /** The tab each running turn uses. */
  private readonly running = new Map<string, Tab>()
  private readonly clock: TurnClock
  private seq = 0

  constructor(private readonly options: WarmTabsOptions) { this.clock = options.clock ?? realClock }

  private key = (profile: string, platform: string) => `${profile}\u0000${platform}`

  private stopTimer(tab: Tab): void {
    if (tab.timer !== undefined) { this.clock.clearTimeout(tab.timer); tab.timer = undefined }
  }

  /** A turn began: the tab is in use, so its idle timer stops. */
  started(profile: string, platform: string): void {
    if (!this.options.known(profile)) return
    let contextId: string | undefined
    try { contextId = this.options.contextOf(profile) || undefined } catch { /* the default, as far as can be told */ }
    let tab = [...this.tabs].find(entry => entry.platform === platform && entry.contextId === contextId)
    if (!tab) {
      // A tab that is already being looked after is in use now, even when warm tabs have been switched off since.
      if (!this.options.enabled()) return
      tab = { profile, platform, ...contextId ? { contextId } : {}, turns: 0 }
      this.tabs.add(tab)
    }
    this.stopTimer(tab)
    tab.turns++
    this.running.set(this.key(profile, platform), tab)
  }

  /** A turn ended: the idle timer starts over. */
  ended(profile: string, platform: string): void {
    const key = this.key(profile, platform)
    const tab = this.running.get(key)
    if (!tab) return
    this.running.delete(key)
    tab.turns--
    if (!tab.contextId) tab.asking ??= this.options.defaultContext().then(contextId => { if (contextId) tab.contextId = contextId }, () => {}).finally(() => { tab.asking = undefined })
    if (tab.turns > 0) return
    this.stopTimer(tab)
    tab.timer = this.clock.setTimeout(() => { tab.timer = undefined; void this.idle(tab) }, this.options.idleSeconds() * 1000)
  }

  private async idle(tab: Tab): Promise<void> {
    await tab.asking
    // A turn may have taken the tab up again during the wait.
    if (tab.turns > 0 || tab.timer !== undefined || !this.tabs.delete(tab)) return
    // It turned out to be a tab that is looked after under its contextId.
    if (tab.contextId && [...this.tabs].some(entry => entry.platform === tab.platform && entry.contextId === tab.contextId)) return
    await this.release(tab)
  }

  /** Release every tab that was used (the service is closing). */
  async releaseAll(): Promise<void> {
    const all = [...this.tabs]
    this.tabs.clear()
    this.running.clear()
    for (const tab of all) this.stopTimer(tab)
    await Promise.all(all.map(tab => tab.asking))
    const sent = new Set<string>()
    await Promise.all(all.map(tab => {
      const key = this.key(tab.contextId ?? '', tab.platform)
      if (sent.has(key)) return undefined
      sent.add(key)
      return this.release(tab)
    }))
  }

  private async release({ profile, platform, contextId }: Tab): Promise<void> {
    const log = this.options.log ?? (() => {})
    if (!this.options.opencliOn()) return
    const site = (this.options.siteName ?? siteOf)(platform)
    try {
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
      if (!response.ok) log(`dsh-browser: releasing the warm tab of ${platform} (profile ${profile}) was refused by the OpenCLI daemon`)
    } catch (error) {
      log(`dsh-browser: releasing the warm tab of ${platform} (profile ${profile}) failed: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`)
    }
  }

  /** Stop all idle timers without releasing anything. */
  dispose(): void {
    for (const tab of this.tabs) this.stopTimer(tab)
    this.tabs.clear()
    this.running.clear()
  }
}
