/**
 * Whether the Chrome profile behind a login profile is connected to OpenCLI: a read-only look at the OpenCLI daemon's
 * `/status` and at OpenCLI's own alias file. Nothing is written, no site is visited and no `opencli` process is run.
 * @module dsh-browser/login-connectivity
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DAEMON_STATUS_URL = 'http://127.0.0.1:19825/status'
const TIMEOUT_MS = 2_000
const CACHE_MS = 5_000

export type Connected = 'yes' | 'no' | 'unknown'

export interface DaemonProfile { contextId: string; extensionConnected: boolean }
/** `undefined` profiles = the daemon could not be read. */
export interface DaemonView { profiles?: DaemonProfile[] }

export interface AliasFile { aliases: Record<string, string>; defaultContextId?: string }

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal; method?: string; body?: string }) => Promise<{ ok: boolean; json(): Promise<unknown> }>

/** The daemon's profiles from its `/status` JSON: the `profiles` list (current) or the top-level pair (older daemons). */
export function parseDaemonStatus(body: unknown): DaemonProfile[] | undefined {
  if (!body || typeof body !== 'object') return undefined
  const status = body as Record<string, unknown>
  if (Array.isArray(status.profiles)) {
    const out: DaemonProfile[] = []
    for (const entry of status.profiles) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as Record<string, unknown>
      if (typeof row.contextId === 'string' && row.contextId) out.push({ contextId: row.contextId, extensionConnected: row.extensionConnected === true })
    }
    return out
  }
  if (typeof status.extensionConnected === 'boolean') {
    return [{ contextId: typeof status.contextId === 'string' ? status.contextId : '', extensionConnected: status.extensionConnected }]
  }
  return undefined
}

/** OpenCLI's alias file, read-only. Absent or garbage is "no aliases". */
export function readAliasFile(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): AliasFile {
  const dir = env.OPENCLI_CONFIG_DIR?.trim() || path.join(home, '.opencli')
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'browser-profiles.json'), 'utf8')) as Record<string, unknown>
    const aliases: Record<string, string> = {}
    if (parsed && typeof parsed.aliases === 'object' && parsed.aliases && !Array.isArray(parsed.aliases)) {
      for (const [alias, id] of Object.entries(parsed.aliases as Record<string, unknown>)) if (typeof id === 'string' && id) aliases[alias] = id
    }
    return { aliases, ...typeof parsed?.defaultContextId === 'string' && parsed.defaultContextId ? { defaultContextId: parsed.defaultContextId } : {} }
  } catch { return { aliases: {} } }
}

/** The contextId an `opencliProfile` (alias or contextId; absent = the default) stands for, when it can be told. */
export function resolveContextId(opencliProfile: string | undefined, aliases: AliasFile, daemon: readonly DaemonProfile[] | undefined): string | undefined {
  if (opencliProfile) return Object.hasOwn(aliases.aliases, opencliProfile) ? aliases.aliases[opencliProfile] : opencliProfile
  if (aliases.defaultContextId) return aliases.defaultContextId
  // No default recorded: OpenCLI uses the only connected profile.
  const connected = (daemon ?? []).filter(profile => profile.extensionConnected)
  return connected.length === 1 ? connected[0]!.contextId : undefined
}

/** Whether a context is connected, and which contextId it was. */
export function connectivityOf(opencliProfile: string | undefined, aliases: AliasFile, daemon: readonly DaemonProfile[] | undefined): { connected: Connected; contextId?: string } {
  if (!daemon) return { connected: 'unknown' }
  const contextId = resolveContextId(opencliProfile, aliases, daemon)
  if (daemon.length === 1 && daemon[0]!.contextId === '') {
    // Older daemon: one connection flag and no id; it can only say yes/no for the default.
    return { connected: opencliProfile ? 'unknown' : daemon[0]!.extensionConnected ? 'yes' : 'no' }
  }
  if (!contextId) return { connected: daemon.some(profile => profile.extensionConnected) ? 'unknown' : 'no' }
  const found = daemon.find(profile => profile.contextId === contextId)
  return { connected: found?.extensionConnected ? 'yes' : 'no', contextId }
}

/** Reads the daemon at most once per 5 seconds. */
export class DaemonReader {
  private cached?: { at: number; view: DaemonView }
  private pending?: Promise<DaemonView>

  constructor(private readonly options: { fetch?: FetchLike; now?: () => number; url?: string; timeoutMs?: number } = {}) {}

  /**
   * What is cached, without waiting: the view and how old it is, or undefined when nothing was read yet. A caller that
   * must not block (the login plan) uses this and calls {@link prime} to have it refreshed in the background.
   */
  peek(): { view: DaemonView; ageMs: number } | undefined {
    if (!this.cached) return undefined
    return { view: this.cached.view, ageMs: Math.max(0, (this.options.now ?? Date.now)() - this.cached.at) }
  }

  /** Start a read in the background when the cache is cold or older than its lifetime. Never throws, never waits. */
  prime(): void {
    const now = (this.options.now ?? Date.now)()
    if (this.cached && now - this.cached.at < CACHE_MS) return
    this.read().catch(() => {})
  }

  read(): Promise<DaemonView> {
    const now = (this.options.now ?? Date.now)()
    if (this.cached && now - this.cached.at < CACHE_MS) return Promise.resolve(this.cached.view)
    return this.pending ??= this.fetchOnce().then(view => {
      this.cached = { at: (this.options.now ?? Date.now)(), view }
      return view
    }).finally(() => { this.pending = undefined })
  }

  private async fetchOnce(): Promise<DaemonView> {
    const fetcher = this.options.fetch ?? (globalThis.fetch as unknown as FetchLike)
    const control = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // The timeout also bounds a fetch that ignores its signal.
    const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { control.abort(); reject(new Error('timeout')) }, this.options.timeoutMs ?? TIMEOUT_MS) })
    try {
      const read = (async () => {
        const response = await fetcher(this.options.url ?? DAEMON_STATUS_URL, { headers: { 'X-OpenCLI': '1' }, signal: control.signal })
        if (!response.ok) return {} as DaemonView
        const profiles = parseDaemonStatus(await response.json())
        return (profiles ? { profiles } : {}) as DaemonView
      })()
      read.catch(() => {})
      return await Promise.race([read, timeout])
    } catch { return {} } finally { if (timer) clearTimeout(timer) }
  }
}
