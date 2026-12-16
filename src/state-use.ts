/**
 * One-off operations (render, snapshot, searchPage, scripts, isolated recipes) on a `persistState` login file.
 *
 * Two things the merge in auth-state.ts cannot do on its own. A site that hands out one-time tokens revokes the login
 * when two operations start from the same one, so these operations take turns per file ({@link StateQueue}). And what a
 * site answers when it refuses a request is not what the login looks like, so the answer decides how much of the
 * context's state may reach the file ({@link AnswerRecord}). Interactive sessions do neither: they are long-lived, and a
 * person may log out on purpose.
 * @module dsh-browser/state-use
 */

import fs from 'node:fs'
import path from 'node:path'
import { cookieKey, type StorageOrigin, type StorageState } from './auth-state.ts'
import { Lease } from './lease.ts'
import { LOGIN_HOST, LOGIN_PATH, type SearchPageState } from './search-signals.ts'

/**
 * One key per state file, however its path is spelled: the real path, or the directory's when the file does not exist
 * yet. `realpathSync.native` because the JS version keeps the spelling it was given on Windows (case, 8.3 names) and on
 * case-insensitive macOS volumes. On Windows the key is case-folded too; elsewhere a volume may be case-sensitive.
 */
export function stateFileKey(file: string, platform: NodeJS.Platform = process.platform): string {
  const fold = (key: string) => platform === 'win32' ? key.toLowerCase() : key
  try { return fold(fs.realpathSync.native(file)) } catch { /* not there yet */ }
  const resolved = path.resolve(file)
  try { return fold(path.join(fs.realpathSync.native(path.dirname(resolved)), path.basename(resolved))) } catch { return fold(resolved) }
}

/** Turns on state files, first come first served per key. */
export class StateQueue {
  private readonly tails = new Map<string, Promise<void>>()

  /**
   * Wait for the turn on `key`, at most `waitMs`; the caller calls what it gets back when it is done with the file. One
   * that leaves early (cancelled, timed out, its `lease` ended) gives up only its own place: those behind it go on
   * waiting for those in front of it.
   */
  async take(key: string, lease: Lease, waitMs: number, busy: () => Error): Promise<() => void> {
    const before = this.tails.get(key)
    let release!: () => void
    const done = new Promise<void>(resolve => { release = resolve })
    const tail = Promise.all([before, done]).then(() => {})
    this.tails.set(key, tail)
    void tail.then(() => { if (this.tails.get(key) === tail) this.tails.delete(key) })
    const wait = new Lease(lease)
    const timer = setTimeout(() => wait.end(busy()), waitMs)
    try {
      if (before) await wait.race(before)
      lease.check()
      return release
    } catch (error) {
      release()
      throw error
    } finally { clearTimeout(timer) }
  }

  /** Number of files in use or waited for (tests). */
  get size(): number { return this.tails.size }
}

/**
 * What the site's answer means for the login state.
 * - `normal`: save what changed. With `wall` the page asked for a login or a captcha: if the context also lost cookies, it is `refused`.
 * - `refused`: the site did not accept the login (401, 403, a jump to a login address, a login or captcha verdict of a search). Nothing is saved.
 * - `failed`: a temporary failure, or the operation did not finish. The site may have handed out a new token before that,
 *   and then the old one is void, so new values are saved; what disappeared is not deleted from the file.
 */
export type AnswerNote = { kind: 'normal'; wall?: boolean } | { kind: 'refused' | 'failed'; reason: string }

/**
 * What the site answered during one one-off operation, collected while it runs. Everything that can tell something about
 * the login reports here at the moment it is known: every main document the page receives, where the page ended up, the
 * verdict of a search. Nothing takes a stricter finding back, so neither a later page, nor results on an error page, nor
 * an error in our own code afterwards makes a refused answer look normal. Until {@link finish} the operation counts as broken off.
 */
export class AnswerRecord {
  private refused?: string
  private failed?: string
  private wall = false
  private finished = false
  private asked?: string
  private at?: string

  /** The operation is about to open `url` itself. */
  opening(url: string): void { this.asked = url }

  /** A main document arrived. */
  document(status: number): void { this.add(answerOfStatus(status)) }

  /** The page is at `url` now, by whatever way. Only where it is last counts: a login form that led back to the site is a login that worked. */
  movedTo(url: string): void { this.at = url }

  add(note: AnswerNote): void {
    if (note.kind === 'refused') this.refused ??= note.reason
    else if (note.kind === 'failed') this.failed ??= note.reason
    else if (note.kind === 'normal' && note.wall) this.wall = true
  }

  /** The operation ran to its end. */
  finish(): void { this.finished = true }

  get note(): AnswerNote {
    if (this.refused) return { kind: 'refused', reason: this.refused }
    if (this.asked && this.at && sentToLogin(this.asked, this.at)) return { kind: 'refused', reason: 'the page was sent to a login address' }
    if (this.failed) return { kind: 'failed', reason: this.failed }
    if (!this.finished) return { kind: 'failed', reason: 'the operation did not finish' }
    return { kind: 'normal', ...this.wall ? { wall: true } : {} }
  }
}

/** Whether a page that was opened at `asked` is at a login address now. One that was opened at a login address was not sent there. */
export function sentToLogin(asked: string, at: string): boolean {
  try {
    const from = new URL(asked), to = new URL(at)
    return LOGIN_PATH.test(to.pathname) && !LOGIN_PATH.test(from.pathname) || LOGIN_HOST.test(to.hostname) && !LOGIN_HOST.test(from.hostname)
  } catch { return false }
}

/** What the HTTP status of a main document says about the login. */
export function answerOfStatus(status: number): AnswerNote {
  if (status === 401 || status === 403) return { kind: 'refused', reason: 'main document status ' + status }
  if (status === 429 || status >= 500) return { kind: 'failed', reason: 'main document status ' + status }
  return { kind: 'normal' }
}

const REFUSED_STATES: ReadonlySet<SearchPageState> = new Set(['needs_login', 'captcha', 'blocked'])
const FAILED_STATES: ReadonlySet<SearchPageState> = new Set(['rate_limited', 'site_error', 'network', 'timeout'])

export function answerOfSearch(state: SearchPageState): AnswerNote {
  const reason = 'search page state ' + state
  if (REFUSED_STATES.has(state)) return { kind: 'refused', reason }
  return FAILED_STATES.has(state) ? { kind: 'failed', reason } : { kind: 'normal' }
}

const runsOut = (cookie: { expires?: number }, now: number): boolean => typeof cookie.expires === 'number' && cookie.expires > 0 && cookie.expires * 1000 <= now

/** Whether a cookie the context started with is gone or blank. One that merely ran out meanwhile is not lost. */
export function lostCookies(baseline: StorageState, current: StorageState, now = Date.now()): boolean {
  const values = new Map(current.cookies.map(cookie => [cookieKey(cookie), cookie.value]))
  return baseline.cookies.some(cookie => cookie.value !== '' && !runsOut(cookie, now) && !values.get(cookieKey(cookie)))
}

/** `current` with everything it lost or blanked put back from `baseline`, so that only new values are left as changes. */
export function withoutLosses(baseline: StorageState, current: StorageState): StorageState {
  const cookies = new Map(baseline.cookies.map(cookie => [cookieKey(cookie), cookie]))
  for (const cookie of current.cookies) if (cookie.value !== '') cookies.set(cookieKey(cookie), cookie)
  const origins = new Map(baseline.origins.map(origin => [origin.origin, origin]))
  for (const origin of current.origins) origins.set(origin.origin, keepEntries(origins.get(origin.origin), origin))
  return { ...current, cookies: [...cookies.values()], origins: [...origins.values()] }
}

function keepEntries(before: StorageOrigin | undefined, after: StorageOrigin): StorageOrigin {
  const entries = new Map((before?.localStorage ?? []).map(entry => [entry.name, entry.value]))
  for (const { name, value } of after.localStorage ?? []) if (value !== '') entries.set(name, value)
  const databases = new Map((before?.indexedDB ?? []).map(database => [databaseName(database), database]))
  for (const database of after.indexedDB ?? []) {
    const old = databases.get(databaseName(database))
    if (!old || !lostRecords(old, database)) databases.set(databaseName(database), database)
  }
  return { ...after, localStorage: [...entries].map(([name, value]) => ({ name, value })), ...databases.size ? { indexedDB: [...databases.values()] } : {} }
}

type Database = { name?: unknown; stores?: { name?: unknown; records?: unknown[] }[] }
const databaseName = (database: unknown): string => String((database as Database)?.name ?? '')

/** Whether a store of `before` is gone or has fewer records in `after`. */
function lostRecords(before: unknown, after: unknown): boolean {
  const sizes = new Map(((after as Database).stores ?? []).map(store => [store.name, store.records?.length ?? 0]))
  return ((before as Database).stores ?? []).some(store => (sizes.get(store.name) ?? -1) < (store.records?.length ?? 0))
}
