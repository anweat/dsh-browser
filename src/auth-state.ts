/**
 * Write-back of a `persistState` auth profile's storageState file.
 *
 * Several sessions can hold a context made from the same file, so a closing context never saves its whole state over
 * it. What is written is the context's DELTA (what it changed against the state it was given) merged into the file as it
 * is now. Reading, merging and writing happen in one synchronous step, so two contexts of this process cannot
 * interleave; another process that writes the same file in those milliseconds can still be overwritten.
 *
 * Errors thrown here carry no path, cookie name or cookie value.
 * @module dsh-browser/auth-state
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { hostAllowed } from './auth-profiles.ts'

export interface StorageCookie { name: string; value: string; domain: string; path?: string; expires?: number; partitionKey?: unknown; [key: string]: unknown }
export interface StorageOrigin { origin: string; localStorage?: { name: string; value: string }[]; indexedDB?: unknown[]; [key: string]: unknown }
export interface StorageState {
  cookies: StorageCookie[]
  origins: StorageOrigin[]
  /** Set on a context's state that was read with its IndexedDB. Without it, databases that are missing here say nothing about the file's. */
  databasesRead?: boolean
}

/** `kept`: the context had no usable cookie left, or the merge would have left none, so the file's cookies were kept. */
export type WriteBackOutcome = 'written' | 'unchanged' | 'kept'

/**
 * Who changed an entry last, for saves of one file that overlap: per entry, the turn of the save that last changed
 * (or deleted) its value, and of the one that last renewed it without changing the value (a cookie's expiry).
 */
export type SaveLedger = Map<string, { changed: number; renewed: number }>
/** One save's place: contexts that ended later have a higher `order`. */
export interface SaveTurn { order: number; ledger: SaveLedger }

interface Change<T> { key: string; before?: T; after?: T }
export interface StateDelta { cookies: Change<StorageCookie>[]; origins: { origin: string; entries: Change<string>[]; databases: Change<unknown>[] }[] }

/** Cookie identity: name, domain, path and partition. The leading dot of a domain matters (host-only vs domain cookie). */
export function cookieKey(cookie: StorageCookie): string {
  return JSON.stringify([cookie.name, cookie.domain.toLowerCase(), cookie.path ?? '/', cookie.partitionKey ?? ''])
}

const expired = (cookie: StorageCookie, now: number): boolean => typeof cookie.expires === 'number' && cookie.expires > 0 && cookie.expires * 1000 <= now

function live(cookies: readonly StorageCookie[], now: number): number {
  return cookies.filter(cookie => cookie.value !== '' && !expired(cookie, now)).length
}

/** The part of a state a profile may see: cookies and origins of its allowed domains. */
export function scopeState(state: { cookies?: unknown; origins?: unknown } | undefined, domains: readonly string[]): StorageState {
  const list = <T>(value: unknown): T[] => Array.isArray(value) ? value : []
  return {
    cookies: list<StorageCookie>(state?.cookies).filter(cookie => typeof cookie?.domain === 'string' && hostAllowed(cookie.domain.replace(/^\./, ''), domains)),
    origins: list<StorageOrigin>(state?.origins).filter(origin => {
      try { return hostAllowed(new URL(origin.origin).hostname, domains) } catch { return false }
    }),
  }
}

/** Read a state file; undefined when it does not exist. The error names neither the path nor the content (JSON.parse would quote it). */
export function readStateFile(file: string): Record<string, unknown> | undefined {
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return undefined
    throw new StateFileError('could not be read', code)
  }
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { /* reported below */ }
  if (parsed === undefined) throw new StateFileError('is not valid JSON')
  if (!validState(parsed)) throw new StateFileError('does not have the structure of a storageState file')
  return parsed
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const listOf = (value: unknown, valid: (entry: Record<string, unknown>) => boolean): boolean =>
  value === undefined || (Array.isArray(value) && value.every(entry => isRecord(entry) && valid(entry)))
const optional = (value: unknown, type: 'string' | 'number' | 'boolean'): boolean => value === undefined || typeof value === type

/**
 * Whether the fields of a storageState that are there have the right types. One that is left out is fine; one that is
 * there and wrong, `null` included, is not: guessing around it would write that guess over the file.
 */
function validState(value: unknown): value is Record<string, unknown> {
  return isRecord(value)
    && listOf(value.cookies, cookie => typeof cookie.name === 'string' && typeof cookie.value === 'string' && typeof cookie.domain === 'string' && optional(cookie.path, 'string') && optional(cookie.expires, 'number')
      && optional(cookie.httpOnly, 'boolean') && optional(cookie.secure, 'boolean') && optional(cookie.sameSite, 'string') && optional(cookie.partitionKey, 'string'))
    && listOf(value.origins, origin => typeof origin.origin === 'string'
      && listOf(origin.localStorage, entry => typeof entry.name === 'string' && typeof entry.value === 'string')
      && listOf(origin.indexedDB, () => true))
}

export class StateFileError extends Error {
  readonly code?: string
  constructor(problem: string, code?: string) {
    super(problem + (code ? ` (${code})` : ''))
    this.name = 'StateFileError'
    if (code) this.code = code
  }
}

function changes<T>(before: Map<string, T>, after: Map<string, T>): Change<T>[] {
  const same = (a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)
  return [
    ...[...after].filter(([key, value]) => !before.has(key) || !same(before.get(key)!, value)).map(([key, value]) => ({ key, ...before.has(key) ? { before: before.get(key)! } : {}, after: value })),
    ...[...before].filter(([key]) => !after.has(key)).map(([key, value]) => ({ key, before: value })),
  ]
}

const cookieMap = (cookies: readonly StorageCookie[]) => new Map(cookies.map(cookie => [cookieKey(cookie), cookie]))
const databaseMap = (origin: StorageOrigin | undefined) => new Map((origin?.indexedDB ?? []).map(database => [String((database as { name?: unknown } | null)?.name ?? ''), database]))
const entryMap = (origin: StorageOrigin | undefined) => new Map((origin?.localStorage ?? []).map(entry => [entry.name, entry.value]))

/**
 * What a context changed. `baseline` is what it really loaded (an expired cookie of the file is not in it), both sides
 * cut to the profile's domains. A cookie that merely ran out meanwhile is not a deletion. Playwright reports every
 * origin that has localStorage, so an origin missing from `current` was cleared. IndexedDB goes by whole databases, and
 * only when the context's was read (`databasesRead`).
 */
export function computeDelta(baseline: StorageState, current: StorageState, now = Date.now()): StateDelta {
  const cookies = changes(cookieMap(baseline.cookies), cookieMap(current.cookies)).filter(change => change.after || !expired(change.before!, now))
  const before = new Map(baseline.origins.map(origin => [origin.origin, origin]))
  const after = new Map(current.origins.map(origin => [origin.origin, origin]))
  const origins = [...new Set([...before.keys(), ...after.keys()])]
    .map(origin => ({
      origin,
      entries: changes(entryMap(before.get(origin)), entryMap(after.get(origin))),
      databases: current.databasesRead ? changes(databaseMap(before.get(origin)), databaseMap(after.get(origin))) : [],
    }))
    .filter(change => change.entries.length + change.databases.length > 0)
  return { cookies, origins }
}

/**
 * Apply changes to the current entries. A value the context itself received (added or replaced) is written. A deletion,
 * or an update that left the value alone (a renewed expiry), only applies while the file still holds the value the context
 * started from: otherwise another session has replaced or deleted that entry since, and that newer fact stands.
 *
 * A save can land after that of a context that ended later. Whatever that one changed in an entry is the newer fact, so
 * `turn` keeps this save off that entry, and only that one. `done` gets the entries this save did change, under `scope`.
 */
function merge<T>(current: Map<string, T>, delta: readonly Change<T>[], valueOf: (entry: T) => string, turn: SaveTurn | undefined, scope: string, done: Applied[]): void {
  for (const { key, before, after } of delta) {
    const now = current.get(key)
    const entry = JSON.stringify([scope, key])
    const renewal = before !== undefined && after !== undefined && valueOf(after) === valueOf(before)
    const last = turn?.ledger.get(entry)
    if (last && (last.changed > turn!.order || (renewal && last.renewed > turn!.order))) continue
    const untouched = before !== undefined && now !== undefined && valueOf(now) === valueOf(before)
    if (after === undefined) {
      // An entry that is gone already is as this save wants it: an older value must not bring it back either.
      if (now !== undefined && !untouched) continue
      current.delete(key)
    } else {
      if (renewal && !untouched) continue
      current.set(key, after)
    }
    done.push({ entry, renewal })
  }
}

interface Applied { entry: string; renewal: boolean }

/** The file's content with a delta merged in; everything the delta does not name (other domains, expired cookies, databases that were not read) is carried over. */
export function applyDelta(file: Record<string, unknown> | undefined, delta: StateDelta, turn?: SaveTurn, done: Applied[] = []): Record<string, unknown> {
  const cookies = cookieMap((file?.cookies ?? []) as StorageCookie[])
  merge(cookies, delta.cookies, cookie => cookie.value, turn, 'cookie', done)
  let origins = (file?.origins ?? []) as StorageOrigin[]
  for (const change of delta.origins) {
    const target = origins.find(origin => origin.origin === change.origin)
    const entries = entryMap(target)
    merge(entries, change.entries, value => value, turn, change.origin, done)
    const databases = databaseMap(target)
    merge(databases, change.databases, database => JSON.stringify(database), turn, 'indexedDB ' + change.origin, done)
    const { indexedDB: _replaced, ...rest } = target ?? { origin: change.origin }
    const next: StorageOrigin = { ...rest, localStorage: [...entries].map(([name, value]) => ({ name, value })), ...databases.size ? { indexedDB: [...databases.values()] } : {} }
    const empty = entries.size === 0 && databases.size === 0
    origins = target ? origins.flatMap(origin => origin !== target ? [origin] : empty ? [] : [next]) : empty ? origins : [...origins, next]
  }
  return { ...file, cookies: [...cookies.values()], origins }
}

/**
 * What is left of a delta when the file's login is to survive: no cookie change, and of localStorage and IndexedDB only
 * keys and databases the file does not have yet. A logout clears or blanks localStorage along with the cookies, and half of a login is none.
 */
function additionsOnly(file: Record<string, unknown>, delta: StateDelta): StateDelta {
  const origins = new Map(((file.origins ?? []) as StorageOrigin[]).map(origin => [origin.origin, origin]))
  const added = <T>(changes: readonly Change<T>[], known: Map<string, unknown>) => changes.filter(change => change.after !== undefined && !known.has(change.key))
  return {
    cookies: [],
    origins: delta.origins
      .map(({ origin, entries, databases }) => ({ origin, entries: added(entries, entryMap(origins.get(origin))), databases: added(databases, databaseMap(origins.get(origin))) }))
      .filter(change => change.entries.length + change.databases.length > 0),
  }
}

/**
 * Replace the file and keep its previous content as `<file>.bak`; all or nothing. Both new files are written beside their
 * targets first. The main file is replaced before the backup, so a file that cannot be replaced costs no backup; when
 * then the backup cannot be, the previous content (which is what the new backup holds) is moved back.
 */
function replaceWithBackup(file: string, content: string, previous: string | undefined): void {
  const stage = (target: string, text: string) => {
    const temporary = target + '.tmp-' + crypto.randomUUID().slice(0, 8)
    staged.push(temporary)
    fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 })
    return temporary
  }
  const staged: string[] = []
  try {
    const backup = previous === undefined ? undefined : stage(file + '.bak', previous)
    fs.renameSync(stage(file, content), file)
    if (backup === undefined) return
    try { fs.renameSync(backup, file + '.bak') } catch (error) {
      try { fs.renameSync(backup, file) } catch {
        // The only copy of the previous content: not ours to delete.
        staged.splice(staged.indexOf(backup), 1)
        // No code: a retry would find the file already merged and report success.
        throw new StateFileError(`was replaced, but its backup could not be (${(error as NodeJS.ErrnoException).code ?? 'unknown error'}): the previous version is in the .bak.tmp- file beside it`)
      }
      throw error
    }
  } finally {
    for (const temporary of staged) try { fs.rmSync(temporary, { force: true }) } catch { /* best effort */ }
  }
}

/**
 * Merge what a closing context changed into its state file.
 *
 * A good login is not given up (`kept`): when the file has usable cookies for the profile's domains and either the
 * context has none left (it was logged out, wiped, or bounced to a login page) or the merge would leave none (two
 * sessions each dropped a part), the file's cookies stay and only new localStorage keys are added. Otherwise all changes
 * are merged. Nothing is written when nothing changed. A file that does not exist yet is created; one that cannot be
 * read as a storageState is left as it is, and so is its backup. `turn` is read
 * and updated here, in one step with the write: nothing can run between the two.
 */
export function writeBackState(file: string, domains: readonly string[], baseline: StorageState, current: StorageState, turn?: SaveTurn): WriteBackOutcome {
  const existing = readStateFile(file)
  const now = Date.now()
  const usable = (state: Record<string, unknown> | undefined) => live(scopeState(state, domains).cookies, now) > 0
  let delta = computeDelta(baseline, current, now)
  let applied: Applied[] = []
  let merged = applyDelta(existing, delta, turn, applied)
  const keep = existing !== undefined && delta.cookies.length > 0 && usable(existing) && (live(current.cookies, now) === 0 || !usable(merged))
  if (keep) {
    delta = additionsOnly(existing, delta)
    applied = []
    merged = applyDelta(existing, delta, turn, applied)
  }
  const landed = () => {
    if (!turn) return
    for (const { entry, renewal } of applied) {
      const last = turn.ledger.get(entry) ?? { changed: 0, renewed: 0 }
      turn.ledger.set(entry, renewal ? { ...last, renewed: turn.order } : { ...last, changed: turn.order })
    }
  }
  if (existing && JSON.stringify(merged) === JSON.stringify(applyDelta(existing, { cookies: [], origins: [] }))) {
    landed()
    return keep ? 'kept' : 'unchanged'
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    replaceWithBackup(file, JSON.stringify(merged, null, 2), existing && fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (error instanceof StateFileError) throw error
    throw new StateFileError('could not be written', (error as NodeJS.ErrnoException).code ?? 'unknown error')
  }
  landed()
  return keep ? 'kept' : 'written'
}

/** Windows refuses to replace a file another program has open (a virus scanner, a sync tool); that usually passes quickly. */
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

/**
 * {@link writeBackState}, retried for up to two seconds on Windows while the file is busy. Each try merges into the file
 * as it is then, after `check`, which throws when the save is no longer wanted.
 */
export async function writeBackStateWithRetry(file: string, domains: readonly string[], baseline: StorageState, current: StorageState, opts: { turn?: SaveTurn; check?: () => void } = {}): Promise<WriteBackOutcome> {
  for (let delay = 50; ; delay *= 2) {
    opts.check?.()
    try { return writeBackState(file, domains, baseline, current, opts.turn) } catch (error) {
      if (process.platform !== 'win32' || delay > 1_000 || !BUSY_CODES.has((error as StateFileError).code ?? '')) throw error
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
}

/** Above this, the IndexedDB of a context is not saved; what the file holds stays. */
export const INDEXEDDB_LIMIT_BYTES = 5 * 1024 * 1024

/** The state of a context with its IndexedDB, or without it when the browser cannot give it or it is too large. */
export async function readContextState(context: { storageState(options?: { indexedDB?: boolean }): Promise<unknown> }): Promise<{ state: { cookies?: unknown; origins?: unknown }; databasesRead: boolean }> {
  try {
    const state = await context.storageState({ indexedDB: true }) as { cookies?: unknown; origins?: { indexedDB?: unknown }[] }
    const size = (state.origins ?? []).reduce((sum, origin) => sum + (origin.indexedDB ? Buffer.byteLength(JSON.stringify(origin.indexedDB)) : 0), 0)
    if (size <= INDEXEDDB_LIMIT_BYTES) return { state, databasesRead: true }
  } catch { /* read again without it; a closed browser fails again, and the caller handles that */ }
  return { state: await context.storageState() as { cookies?: unknown; origins?: unknown }, databasesRead: false }
}
