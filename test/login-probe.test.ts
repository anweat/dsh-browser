/**
 * OpenCLI login help (M3a), server side: the quick check before a search (`loginProbe`) and its marks in the login plan,
 * the login help table, the settings that change it, and the card's "open login page" button. Everything is stubbed:
 * no OpenCLI process, no daemon, no browser and no network.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveConfig } from '../src/config.ts'
import { BrowserService, CARD_OPEN_LOGIN } from '../src/browser-service.ts'
import { interpretAuthStatus } from '../src/login-probe.ts'
import { BUILTIN_LOGIN_PAGES, buildLoginHelp, resolveLoginHelpConfig } from '../src/login-help.ts'
import { NEEDS_LOGIN_SKIP_MS, PROBE_FRESH_OK_MS, PROBE_RECHECK_MS, buildLoginPlan, needsProbe, resolveLoginRouting } from '../src/login-routing.ts'
import { resolveLoginProfiles } from '../src/login-profiles.ts'
import { LoginStatusStore } from '../src/login-status.ts'
import { ALL_BROWSER_ACTION_NAMES } from '../src/freedom.ts'
import { AutomationAssetStore, resolveAutomationAssetPolicy } from '../src/automation-assets.ts'
import { registerAutomationAssetRpc } from '../src/automation-assets-rpc.ts'
import { connectionContext } from './rpc-fixture.ts'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-probe-'))
const run = (code: number, stdout = '', stderr = '', timedOut = false) => ({ code, stdout, stderr, timedOut })
const V1_YAML = (code: string, message: string) => `ok: false\nerror:\n  code: ${code}\n  message: ${message}\n  hint: try later\n`
const V2_JSON = (code: string, message: string, exitCode: number) => JSON.stringify({ ok: false, error: { code, message, exitCode } })
const row = (site: string, over: Record<string, unknown> = {}) => ({ site, status: 'logged_in', logged_in: true, identity: 'Alice Secret', checked: 'quick', error: '', ...over })
const v1 = (...rows: unknown[]) => JSON.stringify(rows)
const v2 = (...rows: unknown[]) => JSON.stringify({ ok: true, data: rows })

// -- reading the answer of `auth status` -----------------------------------------------------------------------------

test('interpretAuthStatus: every result, in the 1.8 (array on stdout, YAML failures on stderr) and 2.x ({ok,data}, JSON-line failures) shapes', () => {
  for (const wrap of [v1, v2]) {
    assert.deepEqual(interpretAuthStatus(run(0, wrap(row('zhihu'))), 'zhihu'), { result: 'cookie_present' })
    assert.deepEqual(interpretAuthStatus(run(0, wrap(row('zhihu', { status: 'not_logged_in', logged_in: false, identity: '' }))), 'zhihu'), { result: 'not_logged_in' })
    // Another site's row is not ours: and a site with no whoami is simply absent.
    assert.deepEqual(interpretAuthStatus(run(0, wrap(row('weibo'))), 'zhihu'), { result: 'unsupported' })
    assert.deepEqual(interpretAuthStatus(run(0, wrap()), 'zhihu'), { result: 'unsupported' })
    // The site has no quick check: unknown + skipped, or the "not implemented" error text.
    assert.deepEqual(interpretAuthStatus(run(0, wrap(row('zhihu', { status: 'unknown', logged_in: '', checked: 'skipped', identity: '' }))), 'zhihu'), { result: 'unsupported' })
    assert.deepEqual(interpretAuthStatus(run(0, wrap(row('zhihu', { status: 'error', logged_in: '', checked: 'quick', error: 'quickCheck not implemented for zhihu', identity: '' }))), 'zhihu'), { result: 'unsupported' })
    // A real failure of the check: only the fact, never the row's text.
    const failed = interpretAuthStatus(run(0, wrap(row('zhihu', { status: 'error', logged_in: '', error: 'cookie jar of Alice Secret unreadable', identity: '' }))), 'zhihu')
    assert.deepEqual(failed, { result: 'error', code: 'auth_status_error' })
    assert.equal(interpretAuthStatus(run(0, wrap(row('zhihu', { status: 'weird' }))), 'zhihu').result, 'error')
  }
  // A bare object (a single row) is read too.
  assert.equal(interpretAuthStatus(run(0, JSON.stringify(row('zhihu'))), 'zhihu').result, 'cookie_present')
  // The identity never reaches the result.
  assert.doesNotMatch(JSON.stringify(interpretAuthStatus(run(0, v1(row('zhihu'))), 'zhihu')), /Alice|Secret/)
  // Not JSON, or JSON without rows.
  assert.deepEqual(interpretAuthStatus(run(0, 'not json'), 'zhihu'), { result: 'error', code: 'unexpected_output', message: 'OpenCLI answered, but not with login rows' })
  assert.equal(interpretAuthStatus(run(0, ''), 'zhihu').result, 'error')
  assert.equal(interpretAuthStatus(run(0, '"x"'), 'zhihu').result, 'error')
})

test('interpretAuthStatus: failures in both shapes: not connected, no such command, anything else, a timeout', () => {
  const nc1 = interpretAuthStatus(run(69, '', V1_YAML('BROWSER_CONNECT', 'profile "work" is not connected')), 'zhihu')
  assert.deepEqual([nc1.result, nc1.code, nc1.message], ['not_connected', 'BROWSER_CONNECT', 'profile "work" is not connected'])
  assert.equal(interpretAuthStatus(run(1, V2_JSON('BROWSER_CONNECT', 'Extension not connected', 69)), 'zhihu').result, 'not_connected')
  assert.equal(interpretAuthStatus(run(69), 'zhihu').result, 'not_connected', 'exit 69 alone')
  assert.equal(interpretAuthStatus(run(2, V2_JSON('unknown_command', 'Unknown command: auth', 2)), 'zhihu').result, 'unsupported')
  assert.equal(interpretAuthStatus(run(1, '', "error: unknown command 'auth'"), 'zhihu').result, 'unsupported')
  const other2 = interpretAuthStatus(run(1, V2_JSON('SELECTOR_FAILED', 'page changed', 1)), 'zhihu')
  assert.deepEqual([other2.result, other2.code], ['error', 'SELECTOR_FAILED'])
  const other1 = interpretAuthStatus(run(1, '', V1_YAML('CDP_ERROR', 'boom')), 'zhihu')
  assert.deepEqual([other1.result, other1.code], ['error', 'CDP_ERROR'])
  assert.deepEqual(interpretAuthStatus(run(1, '', 'something odd'), 'zhihu'), { result: 'error', code: 'exit_1' })
  assert.deepEqual(interpretAuthStatus(run(-1, '', '', true), 'zhihu'), { result: 'error', code: 'timeout', message: 'OpenCLI did not answer in time' })
})

// -- the status rows -------------------------------------------------------------------------------------------------

test('status store: probed() rows: not logged in, cookie present (never downgrades ready or blocked), error; probedAt survives a later search report', () => {
  const dir = tmp()
  let clock = Date.parse('2026-12-02T10:00:00Z')
  const store = new LoginStatusStore({ file: path.join(dir, 's.json'), now: () => new Date(clock), delayMs: 0 })
  const at = (offset = 0) => new Date(clock + offset).toISOString()
  const t0 = at()
  const get = (platform: string) => store.rowOf('work', platform)!
  // No row + cookie present: unverified.
  store.probed({ profile: 'work', platform: 'a', result: 'cookie_present' })
  assert.deepEqual(get('a'), { platform: 'a', action: 'search', state: 'unverified', evidence: 'probed', at: at(), probedAt: at() })
  // Not logged in on a row that was ready once: needs_login, lastOkAt kept.
  store.report({ profile: 'work', platform: 'b', action: 'search', outcome: 'ok' })
  clock += 60_000
  store.probed({ profile: 'work', platform: 'b', result: 'not_logged_in' })
  assert.deepEqual([get('b').state, get('b').evidence, get('b').probedAt, get('b').lastOkAt], ['needs_login', 'probed', at(), at(-60_000)])
  // Cookie present on a ready row: nothing but probedAt changes.
  store.report({ profile: 'work', platform: 'c', action: 'search', outcome: 'ok' })
  const ready = { ...get('c') }
  clock += 60_000
  store.probed({ profile: 'work', platform: 'c', result: 'cookie_present' })
  assert.deepEqual(get('c'), { ...ready, probedAt: at() })
  // ... and on a blocked row.
  store.report({ profile: 'work', platform: 'd', action: 'search', outcome: 'blocked' })
  clock += 1000
  store.probed({ profile: 'work', platform: 'd', result: 'cookie_present' })
  assert.deepEqual([get('d').state, get('d').evidence], ['blocked', 'observed'])
  // ... but a needs_login row becomes unverified.
  store.report({ profile: 'work', platform: 'e', action: 'search', outcome: 'needs_login' })
  store.probed({ profile: 'work', platform: 'e', result: 'cookie_present' })
  assert.deepEqual([get('e').state, get('e').evidence], ['unverified', 'probed'])
  // An error keeps the state, sets the code and probedAt; with no row it makes an unknown one.
  store.probed({ profile: 'work', platform: 'c', result: 'error', code: 'SELECTOR_FAILED' })
  assert.deepEqual([get('c').state, get('c').code, get('c').probedAt], ['ready', 'SELECTOR_FAILED', at()])
  store.probed({ profile: 'work', platform: 'f', result: 'error', code: 'bad code!' })
  assert.deepEqual([get('f').state, get('f').code, get('f').probedAt !== undefined], ['unknown', undefined, true], 'a code that is not a short token is dropped')
  // A search report after a probe keeps probedAt (the quick check is not repeated for nothing).
  store.report({ profile: 'work', platform: 'a', action: 'search', outcome: 'empty_unconfirmed' })
  assert.equal(get('a').probedAt, t0, 'keeps the time of the probe')
  assert.equal(get('a').state, 'unverified')
  // Bad input is ignored.
  store.probed({ profile: '', platform: 'x', result: 'cookie_present' })
  assert.equal(store.rowOf('', 'x'), undefined)
})

test('status store: evidence "probed" and probedAt are written and read back; an older file without them still loads', { timeout: 20_000 }, async () => {
  const dir = tmp()
  const file = path.join(dir, 's.json')
  const store = new LoginStatusStore({ file, delayMs: 0 })
  store.probed({ profile: 'work', platform: 'zhihu', result: 'not_logged_in' })
  await store.close()
  const again = new LoginStatusStore({ file, delayMs: 0 })
  assert.deepEqual([again.rowOf('work', 'zhihu')!.evidence, typeof again.rowOf('work', 'zhihu')!.probedAt], ['probed', 'string'])
  fs.writeFileSync(file, JSON.stringify({ version: 1, rows: [{ profile: 'work', platform: 'x', action: 'search', state: 'ready', evidence: 'checked', at: '2026-12-01T10:00:00Z' }, { profile: 'work', platform: 'y', action: 'search', state: 'ready', evidence: 'weird', at: '2026-12-01T10:00:00Z' }] }))
  const old = new LoginStatusStore({ file, delayMs: 0 })
  assert.equal(old.rowOf('work', 'x')!.probedAt, undefined)
  assert.equal(old.rowOf('work', 'y'), undefined, 'an unknown evidence is still refused')
})

// -- the plan's probe marks ------------------------------------------------------------------------------------------

const NOW = Date.parse('2026-12-02T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const HOUR = 3_600_000

test('needsProbe: no row; unknown or unverified older than 30 minutes (exactly 30 is not); needs_login older than 6 hours (exactly 6 is not); never within 24 hours of a good search (exactly 24 is within)', () => {
  assert.equal(needsProbe(undefined, NOW), true)
  // unknown / unverified: by probedAt, or at all when never probed.
  for (const state of ['unknown', 'unverified']) {
    assert.equal(needsProbe({ state, at: ago(1000) }, NOW), true, `${state} never probed`)
    assert.equal(needsProbe({ state, at: ago(1000), probedAt: ago(PROBE_RECHECK_MS - 1) }, NOW), false)
    assert.equal(needsProbe({ state, at: ago(1000), probedAt: ago(PROBE_RECHECK_MS) }, NOW), false, 'exactly 30 minutes: not older')
    assert.equal(needsProbe({ state, at: ago(1000), probedAt: ago(PROBE_RECHECK_MS + 1) }, NOW), true)
  }
  // needs_login: the M2 skip window decides.
  assert.equal(needsProbe({ state: 'needs_login', at: ago(NEEDS_LOGIN_SKIP_MS) }, NOW), false)
  assert.equal(needsProbe({ state: 'needs_login', at: ago(NEEDS_LOGIN_SKIP_MS + 1) }, NOW), true)
  assert.equal(needsProbe({ state: 'needs_login', at: 'garbage' }, NOW), true, 'an unreadable time counts as old')
  // A good search within 24 hours: no probe whatever the state.
  assert.equal(needsProbe({ state: 'unverified', at: ago(2 * HOUR), lastOkAt: ago(PROBE_FRESH_OK_MS) }, NOW), false)
  assert.equal(needsProbe({ state: 'unverified', at: ago(2 * HOUR), lastOkAt: ago(PROBE_FRESH_OK_MS + 1) }, NOW), true)
  assert.equal(needsProbe({ state: 'needs_login', at: ago(7 * HOUR), lastOkAt: ago(8 * HOUR) }, NOW), false)
  // ready and blocked are never probed.
  assert.equal(needsProbe({ state: 'ready', at: ago(100 * HOUR), lastOkAt: ago(100 * HOUR) }, NOW), false)
  assert.equal(needsProbe({ state: 'blocked', at: ago(100 * HOUR) }, NOW), false)
})

const profiles = resolveLoginProfiles({ work: { label: 'Work', opencliProfile: 'work', platforms: ['zhihu', 'weibo'] }, home: { label: 'Home', platforms: ['zhihu'] } }, 'home')
const routing = (strategies?: unknown) => resolveLoginRouting({ strategies }, ['work', 'home'])
const facts = (over: Record<string, unknown> = {}) => ({
  profiles, routing: routing({ zhihu: { mode: 'failover', profiles: ['work', 'home'] } }), platform: 'zhihu', connected: () => 'yes' as const,
  lastSearch: () => undefined, now: NOW, probeable: true, ...over,
})

test('buildLoginPlan: a candidate gets probe:true by the rules; a skipped candidate (disconnected, needs login within 6 hours) never does; probeable:false or no flag marks nothing', () => {
  const marks = (plan: ReturnType<typeof buildLoginPlan>) => plan.candidates.map(c => [c.id, c.probe === true, c.skip?.reason])
  assert.deepEqual(marks(buildLoginPlan(facts() as never)), [['work', true, undefined], ['home', true, undefined]])
  assert.deepEqual(marks(buildLoginPlan(facts({ probeable: false }) as never)), [['work', false, undefined], ['home', false, undefined]])
  const withoutFlag = { ...facts() } as Record<string, unknown>; delete withoutFlag.probeable
  assert.deepEqual(marks(buildLoginPlan(withoutFlag as never)), [['work', false, undefined], ['home', false, undefined]], 'the pure builder marks nothing unless told probes can be asked for')
  const rows: Record<string, { state: string; at: string; lastOkAt?: string; probedAt?: string }> = {
    work: { state: 'needs_login', at: ago(NEEDS_LOGIN_SKIP_MS - 1) },
    home: { state: 'unverified', at: ago(HOUR), probedAt: ago(5 * 60_000) },
  }
  assert.deepEqual(marks(buildLoginPlan(facts({ lastSearch: (id: string) => rows[id] }) as never)), [['work', false, 'needs_login'], ['home', false, undefined]])
  rows.work = { state: 'needs_login', at: ago(NEEDS_LOGIN_SKIP_MS + 1) }
  assert.deepEqual(marks(buildLoginPlan(facts({ lastSearch: (id: string) => rows[id] }) as never)), [['work', true, undefined], ['home', false, undefined]], 'after 6 hours: a quick check instead of a skip')
  assert.deepEqual(marks(buildLoginPlan(facts({ connected: (id: string) => id === 'work' ? 'no' : 'yes' }) as never)), [['work', false, 'disconnected'], ['home', true, undefined]])
})

// -- the service -----------------------------------------------------------------------------------------------------

class FakeClock {
  time = Date.parse('2026-12-02T10:00:00Z')
  private nextId = 1
  private timers: { id: number; at: number; run: () => void }[] = []
  now = () => this.time
  setTimeout = (fn: () => void, ms: number) => { const id = this.nextId++; this.timers.push({ id, at: this.time + ms, run: fn }); return id }
  clearTimeout = (handle: unknown) => { this.timers = this.timers.filter(timer => timer.id !== handle) }
  pending = () => this.timers.length
  async advance(ms: number): Promise<void> {
    const target = this.time + ms
    for (;;) {
      const due = this.timers.filter(timer => timer.at <= target).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      this.timers = this.timers.filter(timer => timer !== due)
      this.time = due.at
      due.run()
      for (let i = 0; i < 10; i++) await new Promise<void>(resolve => setImmediate(resolve))
    }
    this.time = target
  }
}

const two = {
  work: { label: 'Work', opencliProfile: 'work', platforms: ['zhihu', 'weibo', 'tieba'] },
  home: { label: 'Home', platforms: ['zhihu', 'xiaohongshu'] },
}

interface DaemonPost { url: string; method?: string; body: Record<string, any> }

interface Rig {
  svc: BrowserService
  dir: string
  clock: FakeClock
  calls: { args: string[]; timeoutMs?: number; signal?: AbortSignal }[]
  /** Every POST the plugin sent to the daemon's /command, in order. */
  posts: DaemonPost[]
  answer: (r: ReturnType<typeof run> | ((args: string[]) => ReturnType<typeof run> | Promise<ReturnType<typeof run>>)) => void
  /** What the daemon answers to a command (the JSON body); a function may throw to simulate an unreachable daemon. */
  daemonAnswer: (r: unknown | ((body: Record<string, any>) => unknown)) => void
  file: string
  logs: string[]
}

const NAVIGATED = { ok: true, data: { title: 'Sign in', url: 'https://www.zhihu.com/signin', timedOut: false }, page: 'page-1' }
const CLOSED = { ok: true, data: { closed: true } }

function rig(opts: { settings?: Record<string, unknown>; profiles?: unknown; opencli?: boolean; enabled?: boolean; daemon?: unknown; aliases?: Record<string, string> } = {}): Rig {
  const dir = tmp()
  const clock = new FakeClock()
  const config = resolveConfig({ browserDataDir: dir, enabled: opts.enabled ?? true, opencliEnabled: opts.opencli ?? true, loginProfiles: 'profiles' in opts ? opts.profiles : two, defaultLoginProfile: 'home', ...opts.settings } as never)
  const logs: string[] = []
  const posts: DaemonPost[] = []
  let daemonAnswer: Parameters<Rig['daemonAnswer']>[0] = (body: Record<string, any>) => body.action === 'navigate' ? NAVIGATED : CLOSED
  const svc = new BrowserService(config, { login: {
    writeDelayMs: 0, log: m => logs.push(m), clock, now: () => new Date(clock.time), random: () => 0,
    aliases: () => ({ aliases: opts.aliases ?? { work: 'ctx-1' }, defaultContextId: 'ctx-2' }),
    fetch: async (url, init) => {
      if (init.method === 'POST') {
        const body = JSON.parse(init.body!)
        posts.push({ url, method: init.method, body })
        const answer = typeof daemonAnswer === 'function' ? (daemonAnswer as (b: Record<string, any>) => unknown)(body) : daemonAnswer
        return { ok: true, json: async () => answer }
      }
      return { ok: true, json: async () => opts.daemon ?? { profiles: [{ contextId: 'ctx-1', extensionConnected: true }, { contextId: 'ctx-2', extensionConnected: true }] } }
    },
  } })
  const calls: Rig['calls'] = []
  let answer: Parameters<Rig['answer']>[0] = run(0, v1(row('zhihu')))
  ;(svc as any).opencli = async (args: string[], o: { timeoutMs?: number; signal?: AbortSignal }) => { calls.push({ args, timeoutMs: o.timeoutMs, signal: o.signal }); return typeof answer === 'function' ? answer(args) : answer }
  return { svc, dir, clock, calls, posts, answer: r => { answer = r }, daemonAnswer: r => { daemonAnswer = r }, file: path.join(dir, 'login-status.json'), logs }
}

const rowOf = async (t: Rig, profile: string, platform: string) => (await t.svc.loginProfiles()).profiles.find(p => p.id === profile)!.status.find(r => r.platform === platform)

test('loginProbe: runs `opencli [--profile X] auth status --site <site> -f json --timeout 8` once through the governed path, 10 s limit; no --profile without an opencliProfile', { timeout: 20_000 }, async () => {
  const t = rig()
  const result = await t.svc.loginProbe({ profile: 'work', platform: 'zhihu' })
  assert.deepEqual(result, { result: 'cookie_present' })
  assert.equal(t.calls.length, 1)
  assert.deepEqual(t.calls[0]!.args, ['--profile', 'work', 'auth', 'status', '--site', 'zhihu', '-f', 'json', '--timeout', '8'])
  assert.equal(t.calls[0]!.timeoutMs, 10_000)
  await t.svc.loginProbe({ profile: 'home', platform: 'xiaohongshu' })
  assert.deepEqual(t.calls[1]!.args, ['auth', 'status', '--site', 'xiaohongshu', '-f', 'json', '--timeout', '8'])
  })

test('loginProbe: each result and what it does to the rows; the identity is never returned, written or logged', { timeout: 20_000 }, async () => {
  const t = rig()
  // Not logged in -> needs_login, source "probed".
  t.answer(run(0, v1(row('zhihu', { status: 'not_logged_in', logged_in: false, identity: '' }))))
  assert.deepEqual(await t.svc.loginProbe({ profile: 'work', platform: 'zhihu' }), { result: 'not_logged_in' })
  const needs = (await rowOf(t, 'work', 'zhihu'))!
  assert.deepEqual([needs.state, needs.evidence, needs.probedAt === needs.at], ['needs_login', 'probed', true])
  // Cookie present on a row that needs login: unverified (not ready: cookies are not a login).
  t.answer(run(0, v1(row('zhihu', { identity: 'Alice Secret' }))))
  assert.deepEqual(await t.svc.loginProbe({ profile: 'work', platform: 'zhihu' }), { result: 'cookie_present' })
  assert.equal((await rowOf(t, 'work', 'zhihu'))!.state, 'unverified')
  // A ready row is not downgraded, and keeps its evidence and time.
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'weibo', action: 'search', outcome: 'ok' })
  const before = await rowOf(t, 'work', 'weibo')
  t.clock.time += 5 * 60_000
  t.answer(run(0, v1(row('weibo'))))
  await t.svc.loginProbe({ profile: 'work', platform: 'weibo' })
  const after = (await rowOf(t, 'work', 'weibo'))!
  assert.deepEqual([after.state, after.evidence, after.at, after.lastOkAt], [before!.state, 'observed', before!.at, before!.lastOkAt])
  assert.equal(after.probedAt, new Date(t.clock.time).toISOString())
  // Not connected: no row is written.
  t.answer(run(69, '', V1_YAML('BROWSER_CONNECT', 'profile work is not connected')))
  const nc = await t.svc.loginProbe({ profile: 'home', platform: 'xiaohongshu' })
  assert.deepEqual(nc, { result: 'not_connected', message: 'profile work is not connected' })
  assert.equal(await rowOf(t, 'home', 'xiaohongshu'), undefined)
  // Any other failure: result error, code set on a row (state unknown without one).
  t.answer(run(1, V2_JSON('SELECTOR_FAILED', 'page changed', 1)))
  assert.deepEqual(await t.svc.loginProbe({ profile: 'home', platform: 'xiaohongshu' }), { result: 'error', message: 'page changed' })
  const failed = (await rowOf(t, 'home', 'xiaohongshu'))!
  assert.deepEqual([failed.state, failed.code, typeof failed.probedAt], ['unknown', 'SELECTOR_FAILED', 'string'])
  await t.svc.close()
  assert.doesNotMatch(fs.readFileSync(t.file, 'utf8') + t.logs.join('\n'), /Alice|Secret/)
})

test('loginProbe: a site with no quick check is remembered for this run: no second run, no probe mark for it, other sites keep theirs', { timeout: 20_000 }, async () => {
  const t = rig()
  const marks = async (platform: string) => (await t.svc.loginPlan({ platform })).candidates.map(c => c.probe === true)
  assert.deepEqual(await marks('zhihu'), [true], 'zhihu goes to the default profile, which has no row yet')
  t.answer(run(0, v1(row('zhihu', { status: 'unknown', logged_in: '', checked: 'skipped', identity: '' }))))
  assert.deepEqual(await t.svc.loginProbe({ profile: 'work', platform: 'zhihu' }), { result: 'unsupported' })
  assert.equal(await rowOf(t, 'work', 'zhihu'), undefined, 'no state change')
  assert.deepEqual(await marks('zhihu'), [false])
  const runs = t.calls.length
  assert.deepEqual(await t.svc.loginProbe({ profile: 'home', platform: 'zhihu' }), { result: 'unsupported' })
  assert.equal(t.calls.length, runs, 'not asked again')
  assert.deepEqual(await marks('weibo'), [true], 'another site still asks')
  // A site absent from the rows is the same.
  t.answer(run(0, v1(row('other'))))
  assert.equal((await t.svc.loginProbe({ profile: 'work', platform: 'weibo' })).result, 'unsupported')
  assert.deepEqual(await marks('weibo'), [false])
  // A new service (a new run) forgets.
  const fresh = rig()
  assert.deepEqual((await fresh.svc.loginPlan({ platform: 'zhihu' })).candidates.map(c => c.probe), [true])
})

test('loginProbe: an unknown profile or a bad platform is an error that runs nothing; OpenCLI off runs nothing; a runner that throws or never answers is an error, not a throw', { timeout: 20_000 }, async () => {
  const t = rig()
  for (const bad of [{ profile: 'ghost', platform: 'zhihu' }, { profile: 'work', platform: '--help' }, { profile: 'work', platform: 5 }, { profile: 5, platform: 'zhihu' }, null, undefined]) {
    const result = await t.svc.loginProbe(bad as never)
    assert.equal(result.result, 'error')
  }
  assert.equal(t.calls.length, 0)
  const off = rig({ opencli: false })
  assert.equal((await off.svc.loginProbe({ profile: 'work', platform: 'zhihu' })).result, 'error')
  assert.equal(off.calls.length, 0)
  ;(t.svc as any).opencli = async () => { throw new Error('spawn failed') }
  const thrown = await t.svc.loginProbe({ profile: 'work', platform: 'zhihu' })
  assert.deepEqual([thrown.result, thrown.message], ['error', 'spawn failed'])
  // Never answers: 10 seconds in all, then an error, and the run is aborted.
  const slow = rig()
  let signal: AbortSignal | undefined
  ;(slow.svc as any).opencli = (_args: string[], o: { signal?: AbortSignal }) => { signal = o.signal; return new Promise(() => {}) }
  const pending = slow.svc.loginProbe({ profile: 'work', platform: 'zhihu' })
  await slow.clock.advance(9_999)
  assert.equal(signal!.aborted, false)
  await slow.clock.advance(1)
  const timedOut = await pending
  assert.equal(timedOut.result, 'error')
  assert.equal(signal!.aborted, true)
  assert.equal((await rowOf(slow, 'work', 'zhihu'))!.code, 'timeout')
  assert.equal(slow.clock.pending(), 0, 'no timer is left behind')
  // The caller's own signal cancels it without a row.
  const cancel = rig()
  const control = new AbortController()
  ;(cancel.svc as any).opencli = (_args: string[], o: { signal?: AbortSignal }) => new Promise(resolve => o.signal!.addEventListener('abort', () => resolve(run(-1))))
  const cancelled = cancel.svc.loginProbe({ profile: 'work', platform: 'zhihu', signal: control.signal })
  control.abort()
  assert.equal((await cancelled).result, 'error')
  assert.equal(await rowOf(cancel, 'work', 'zhihu'), undefined)
})

test('loginPlan: probe marks follow the stored rows, with the 30 minute, 6 hour and 24 hour boundaries, and appear only while OpenCLI is on', { timeout: 20_000 }, async () => {
  const t = rig({ profiles: { work: two.work } })
  const mark = async (platform = 'zhihu') => (await t.svc.loginPlan({ platform })).candidates[0]!
  assert.equal((await mark()).probe, true, 'no row')
  // unverified, probed just now: not again for 30 minutes.
  t.answer(run(0, v1(row('zhihu'))))
  await t.svc.loginProbe({ profile: 'work', platform: 'zhihu' })
  assert.equal((await mark()).probe, undefined)
  await t.clock.advance(30 * 60_000)
  assert.equal((await mark()).probe, undefined, 'exactly 30 minutes')
  await t.clock.advance(1)
  assert.equal((await mark()).probe, true)
  // needs_login from a probe: skipped for 6 hours, then a probe instead.
  t.answer(run(0, v1(row('zhihu', { status: 'not_logged_in', logged_in: false, identity: '' }))))
  await t.svc.loginProbe({ profile: 'work', platform: 'zhihu' })
  const skipped = await mark()
  assert.deepEqual([skipped.skip?.reason, skipped.probe], ['needs_login', undefined])
  await t.clock.advance(NEEDS_LOGIN_SKIP_MS)
  assert.deepEqual([(await mark()).skip?.reason, (await mark()).probe], ['needs_login', undefined], 'exactly 6 hours: still skipped')
  await t.clock.advance(1)
  const reopened = await mark()
  assert.deepEqual([reopened.skip, reopened.probe], [undefined, true])
  // A good search within 24 hours: an unverified row is not probed; after 24 hours it is.
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'weibo', action: 'search', outcome: 'ok' })
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'weibo', action: 'search', outcome: 'empty_unconfirmed' })
  assert.equal((await mark('weibo')).probe, undefined, 'ready once, now unverified, within the day')
  await t.clock.advance(PROBE_FRESH_OK_MS)
  assert.equal((await mark('weibo')).probe, undefined, 'exactly 24 hours')
  await t.clock.advance(1)
  assert.equal((await mark('weibo')).probe, true)
  // ready and blocked rows are never probed.
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'tieba', action: 'search', outcome: 'ok' })
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'xiaohongshu', action: 'search', outcome: 'blocked' })
  await t.clock.advance(100 * HOUR)
  assert.equal((await mark('tieba')).probe, undefined)
  assert.equal((await mark('xiaohongshu')).probe, undefined)
  // OpenCLI off: the plan still lists candidates, with no marks.
  const off = rig({ opencli: false, profiles: { work: two.work } })
  const offPlan = await off.svc.loginPlan({ platform: 'zhihu' })
  assert.deepEqual([offPlan.candidates.length, offPlan.candidates[0]!.probe], [1, undefined])
})

// -- login help ------------------------------------------------------------------------------------------------------

test('loginHelp: the built-in table, exactly', () => {
  const expected: Record<string, [string, string?]> = {
    zhihu: ['https://www.zhihu.com/signin', 'https://www.zhihu.com/signup'],
    weibo: ['https://passport.weibo.com/sso/signin', 'https://weibo.com/signup/signup.php'],
    xiaohongshu: ['https://www.xiaohongshu.com/explore'],
    douyin: ['https://www.douyin.com/'],
    bilibili: ['https://passport.bilibili.com/login', 'https://passport.bilibili.com/register/phone.html'],
    reddit: ['https://www.reddit.com/login/', 'https://www.reddit.com/register/'],
    twitter: ['https://x.com/i/flow/login', 'https://x.com/i/flow/signup'],
    douban: ['https://accounts.douban.com/passport/login', 'https://accounts.douban.com/passport/register'],
    tieba: ['https://passport.baidu.com/v2/?login', 'https://passport.baidu.com/v2/?reg'],
  }
  const t = rig()
  assert.deepEqual(Object.keys(BUILTIN_LOGIN_PAGES).sort(), Object.keys(expected).sort())
  for (const [platform, [login, register]] of Object.entries(expected)) {
    const help = t.svc.loginHelp({ platform })
    assert.deepEqual([help.loginUrl, help.registerUrl], [login, register], platform)
    assert.ok(help.loginUrl!.startsWith('https://'))
  }
  const none = t.svc.loginHelp({ platform: 'nowhere' })
  assert.deepEqual([none.loginUrl, none.registerUrl, none.platform], [undefined, undefined, 'nowhere'])
  assert.ok(!(t.svc.loginHelp({ platform: 'zhihu' }) instanceof Promise), 'synchronous')
})

test('loginHelp: loginPages overrides each address on its own; a bad address (http, too long, not a string, a user:password) is dropped with a warning and the built-in one stays', () => {
  const long = 'https://example.com/' + 'a'.repeat(300)
  const t = rig({ settings: { loginPages: {
    zhihu: { loginUrl: 'https://mine.example/login' },
    weibo: { loginUrl: 'http://insecure.example/', registerUrl: 'https://mine.example/join' },
    bilibili: { loginUrl: long, registerUrl: 5 },
    reddit: { loginUrl: 'https://user:pw@example.com/' },
    BadId: { loginUrl: 'https://x.example/' },
    mine: { loginUrl: 'https://mine.example/', registerUrl: '  https://mine.example/new  ' },
  } } })
  const urls = (platform: string) => { const h = t.svc.loginHelp({ platform }); return [h.loginUrl, h.registerUrl] }
  assert.deepEqual(urls('zhihu'), ['https://mine.example/login', 'https://www.zhihu.com/signup'], 'only the login address is overridden')
  assert.deepEqual(urls('weibo'), ['https://passport.weibo.com/sso/signin', 'https://mine.example/join'])
  assert.deepEqual(urls('bilibili'), ['https://passport.bilibili.com/login', 'https://passport.bilibili.com/register/phone.html'])
  assert.deepEqual(urls('reddit'), ['https://www.reddit.com/login/', 'https://www.reddit.com/register/'])
  assert.deepEqual(urls('mine'), ['https://mine.example/', 'https://mine.example/new'], 'a platform with no built-in address can be given one, trimmed')
  const warnings = resolveLoginHelpConfig({ weibo: { loginUrl: 'http://x/' }, bilibili: { loginUrl: long }, BadId: {}, zhihu: 'nope' }, undefined).warnings
  assert.equal(warnings.length, 4, warnings.join('\n'))
  // The same warnings reach the startup list.
  const config = resolveConfig({ browserDataDir: tmp(), loginPages: { weibo: { loginUrl: 'http://x/' } } } as never)
  assert.match(config.configWarnings.join('\n'), /loginPages\.weibo\.loginUrl/)
  // Wrong shapes: not a map.
  assert.equal(resolveLoginHelpConfig('x', 5).warnings.length, 2)
  assert.deepEqual(resolveLoginHelpConfig(undefined, undefined), { pages: {}, muted: [], warnings: [] })
})

test('loginHelp: canOpenLogin needs OpenCLI on and a login address (a built-in one, or one set in loginPages); the old login-command list is gone', () => {
  const on = rig()
  assert.equal(on.svc.loginHelp({ platform: 'zhihu' }).canOpenLogin, true)
  assert.equal(on.svc.loginHelp({ platform: 'xiaohongshu' }).canOpenLogin, true)
  assert.equal(on.svc.loginHelp({ platform: 'tieba' }).canOpenLogin, true, 'tieba has no OpenCLI login command, but it has an address')
  assert.equal(on.svc.loginHelp({ platform: 'nowhere' }).canOpenLogin, false, 'no address')
  assert.equal(rig({ settings: { loginPages: { nowhere: { loginUrl: 'https://nowhere.example/login' } } } }).svc.loginHelp({ platform: 'nowhere' }).canOpenLogin, true, 'an address the user set')
  assert.equal(rig({ opencli: false }).svc.loginHelp({ platform: 'zhihu' }).canOpenLogin, false)
  assert.equal(rig({ enabled: false }).svc.loginHelp({ platform: 'zhihu' }).canOpenLogin, false)
  assert.equal(buildLoginHelp({ platform: 'zhihu', config: { pages: {}, muted: [], warnings: [] }, opencliOn: true }).canOpenLogin, true)
  assert.equal(buildLoginHelp({ platform: 'zhihu', config: { pages: {}, muted: [], warnings: [] }, opencliOn: false }).canOpenLogin, false)
})

test('loginHelp: the profile is the one asked for, else the first the platform plan would try; none when no profile is configured; muted follows loginSuggestions', () => {
  const t = rig({ settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] } }, loginSuggestions: { muted: ['weibo', 'Bad Id', 5] } } })
  assert.deepEqual(t.svc.loginHelp({ platform: 'zhihu' }).profile, { id: 'work', label: 'Work' }, 'the strategy puts work first')
  assert.deepEqual(t.svc.loginHelp({ platform: 'zhihu', profile: 'home' }).profile, { id: 'home', label: 'Home' })
  assert.deepEqual(t.svc.loginHelp({ platform: 'zhihu', profile: 'ghost' }).profile, { id: 'work', label: 'Work' }, 'an unknown profile falls back to the plan')
  assert.deepEqual(t.svc.loginHelp({ platform: 'xiaohongshu' }).profile, { id: 'home', label: 'Home' }, 'the M1 rule')
  assert.equal(t.svc.loginHelp({ platform: 'weibo' }).muted, true)
  assert.equal(t.svc.loginHelp({ platform: 'zhihu' }).muted, false)
  assert.equal(rig({ profiles: {} }).svc.loginHelp({ platform: 'zhihu' }).profile, undefined)
  // A user scope narrows the plan's first candidate.
  const scoped = rig({ settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] } }, loginScope: ['home'] } })
  assert.equal(scoped.svc.loginHelp({ platform: 'zhihu' }).profile!.id, 'home')
  // Bad input does not throw.
  assert.deepEqual(t.svc.loginHelp(null as never), { platform: '', canOpenLogin: false, muted: false })
  assert.equal(buildLoginHelp({ platform: 'zhihu', config: { pages: {}, muted: [], warnings: [] }, opencliOn: true }).profile, undefined)
})

test('loginSuggestions: only valid platform ids are kept; a wrong shape mutes nothing and warns; a live edit applies at once', () => {
  const r = resolveLoginHelpConfig(undefined, { muted: ['zhihu', 'zhihu', ' weibo ', 'Bad Id', 5, ''] })
  assert.deepEqual(r.muted, ['zhihu', 'weibo'])
  assert.equal(r.warnings.length, 1)
  assert.equal(resolveLoginHelpConfig(undefined, { muted: 'zhihu' }).warnings.length, 1)
  assert.equal(resolveLoginHelpConfig(undefined, 'x').warnings.length, 1)
  assert.deepEqual(resolveLoginHelpConfig(undefined, {}).muted, [])
  const brand = Symbol.for('cosmokit.volatile.write')
  let live: unknown = { muted: ['zhihu'] }
  const config = resolveConfig({ browserDataDir: tmp(), loginSuggestions: { [brand]: () => {}, get: () => live } } as never)
  assert.deepEqual(config.help.current().muted, ['zhihu'])
  live = { muted: ['weibo'] }
  assert.deepEqual(config.help.current().muted, ['weibo'])
})

// -- the open-login button -------------------------------------------------------------------------------------------

const open = (t: Rig, input: { profile: string; platform: string }) => (t.svc as any)[CARD_OPEN_LOGIN](input) as Promise<{ ok: boolean; result: string; message: string; loginUrl?: string }>
const WHOAMI_OK = run(0, JSON.stringify({ logged_in: true, name: 'Alice Secret', id: 'ID-SECRET-7' }))
const settle = async (times = 12) => { for (let i = 0; i < times; i++) await new Promise<void>(resolve => setImmediate(resolve)) }
const SEC = 1000
/** The commands sent to the login window's session, which is the one the plugin must only ever navigate and close. */
const loginPosts = (t: Rig) => t.posts.filter(post => /-login$/.test(String(post.body.session)))
const actions = (t: Rig) => t.posts.map(post => post.body.action)
const statusAnswer = (t: Rig, plan: { cookiesAfter?: number; whoami?: ReturnType<typeof run>; status?: ReturnType<typeof run>; site?: string }) => t.answer(args => {
  if (args.includes('whoami')) return plan.whoami ?? WHOAMI_OK
  if (plan.status) return plan.status
  const polls = t.calls.filter(call => call.args.includes('auth')).length
  return run(0, v1(plan.cookiesAfter !== undefined && polls >= plan.cookiesAfter ? row(plan.site ?? 'zhihu') : row(plan.site ?? 'zhihu', { status: 'not_logged_in', logged_in: false, identity: '' })))
})

test('openLogin: sends exactly one `navigate` (foreground, persistent, session site:<site>-login, the login address, the alias resolved to its contextId) and nothing else but the close-window; never exec or cdp', { timeout: 20_000 }, async () => {
  const t = rig()
  statusAnswer(t, { cookiesAfter: 1 })
  const waiting = open(t, { profile: 'work', platform: 'zhihu' })
  await settle()
  assert.equal(t.posts.length, 1, 'only the navigate so far')
  const post = t.posts[0]!
  assert.equal(post.url, 'http://127.0.0.1:19825/command')
  assert.equal(post.method, 'POST')
  assert.match(String(post.body.id), /^cmd_dshb_login_\d+_\d+$/)
  assert.deepEqual({ ...post.body, id: undefined }, {
    id: undefined, action: 'navigate', contextId: 'ctx-1', session: 'site:zhihu-login', surface: 'adapter', siteSession: 'persistent', windowMode: 'foreground', url: 'https://www.zhihu.com/signin',
  })
  await t.clock.advance(3 * SEC)
  const done = await waiting
  assert.deepEqual([done.ok, done.result], [true, 'login_complete'])
  assert.deepEqual(actions(t), ['navigate', 'close-window'])
  assert.deepEqual({ ...t.posts[1]!.body, id: undefined }, { id: undefined, action: 'close-window', contextId: 'ctx-1', session: 'site:zhihu-login', surface: 'adapter', siteSession: 'persistent' })
  for (const each of t.posts) assert.equal(['exec', 'cdp'].includes(each.body.action), false, 'never exec or cdp')
  assert.equal(t.posts.every(each => each.body.session === 'site:zhihu-login'), true)
  assert.equal(t.calls.some(call => call.args.includes('login')), false, '`opencli <site> login` is never run')
  await t.svc.close()
})

test('openLogin: the address is the one from loginPages when the user set one, the site name is in the session; a profile with no opencliProfile sends no contextId', { timeout: 20_000 }, async () => {
  const t = rig({ settings: { loginPages: { zhihu: { loginUrl: 'https://mine.example/login' } } } })
  statusAnswer(t, { cookiesAfter: 1, site: 'xiaohongshu' })
  const waiting = open(t, { profile: 'home', platform: 'xiaohongshu' })
  await settle()
  assert.equal(t.posts[0]!.body.url, 'https://www.xiaohongshu.com/explore')
  assert.equal('contextId' in t.posts[0]!.body, false, 'the daemon default')
  assert.equal(t.posts[0]!.body.session, 'site:xiaohongshu-login')
  await t.clock.advance(3 * SEC)
  assert.equal((await waiting).result, 'login_complete')
  assert.equal('contextId' in t.posts[1]!.body, false)
  assert.deepEqual(t.calls.map(call => call.args[0]), ['auth', 'xiaohongshu'], 'the poll has no --profile either; then the whoami')
  const mine = rig({ settings: { loginPages: { zhihu: { loginUrl: 'https://mine.example/login' } } } })
  statusAnswer(mine, { cookiesAfter: 1 })
  const second = open(mine, { profile: 'work', platform: 'zhihu' })
  await settle()
  assert.equal(mine.posts[0]!.body.url, 'https://mine.example/login')
  await mine.clock.advance(3 * SEC)
  await second
  await t.svc.close(); await mine.svc.close()
})

test('openLogin: an alias is resolved to its contextId; a contextId given as it is stays; an alias the daemon does not know is refused as not connected and sends nothing', { timeout: 20_000 }, async () => {
  const aliased = rig({ aliases: { work: 'ctx-1' } })
  statusAnswer(aliased, { cookiesAfter: 1 })
  const first = open(aliased, { profile: 'work', platform: 'zhihu' })
  await settle()
  assert.equal(aliased.posts[0]!.body.contextId, 'ctx-1')
  await aliased.clock.advance(3 * SEC)
  await first
  const raw = rig({ aliases: {}, profiles: { work: { label: 'Work', opencliProfile: 'ctx-2', platforms: ['zhihu'] } } })
  statusAnswer(raw, { cookiesAfter: 1 })
  const second = open(raw, { profile: 'work', platform: 'zhihu' })
  await settle()
  assert.equal(raw.posts[0]!.body.contextId, 'ctx-2')
  await raw.clock.advance(3 * SEC)
  await second
  const lost = rig({ aliases: {}, profiles: { work: { label: 'Work', opencliProfile: 'nobody', platforms: ['zhihu'] } } })
  const refused = await open(lost, { profile: 'work', platform: 'zhihu' })
  assert.deepEqual([refused.ok, refused.result], [false, 'not_connected'])
  assert.match(refused.message, /「Work」.*没有连接.*nobody/)
  assert.equal(lost.posts.length, 0)
  await Promise.all([aliased.svc.close(), raw.svc.close(), lost.svc.close()])
})

test('openLogin: a disconnected profile is not_connected (Chinese message, no row, no window to release); a daemon that cannot be reached, or answers anything else, is an error', { timeout: 20_000 }, async () => {
  const t = rig()
  t.daemonAnswer({ ok: false, errorCode: 'profile_disconnected', error: 'Browser profile "work" is not connected.' })
  const nc = await open(t, { profile: 'work', platform: 'zhihu' })
  assert.deepEqual([nc.ok, nc.result], [false, 'not_connected'])
  assert.match(nc.message, /「Work」.*没有连接到 OpenCLI.*OpenCLI Browser Bridge/)
  assert.equal(await rowOf(t, 'work', 'zhihu'), undefined)
  assert.deepEqual(actions(t), ['navigate'], 'nothing to release')
  assert.equal(t.calls.length, 0)
  // The daemon is down.
  t.daemonAnswer(() => { throw new Error('connect ECONNREFUSED 127.0.0.1:19825') })
  const down = await open(t, { profile: 'work', platform: 'zhihu' })
  assert.deepEqual([down.ok, down.result], [false, 'error'])
  assert.match(down.message, /打开登录页失败.*ECONNREFUSED/)
  // Any other refusal.
  t.daemonAnswer({ ok: false, errorCode: 'navigate_failed', error: 'tab is gone' })
  const other = await open(t, { profile: 'work', platform: 'zhihu' })
  assert.deepEqual([other.ok, other.result], [false, 'error'])
  assert.match(other.message, /tab is gone/)
  assert.equal(await rowOf(t, 'work', 'zhihu'), undefined)
  assert.equal(t.posts.every(post => post.body.action !== 'exec' && post.body.action !== 'cdp'), true)
  await t.svc.close()
})

test('openLogin: polls the quick check every 3 s (no row written while it says not logged in); cookies present -> whoami confirms -> ready, checked, lastOkAt, then the window is released; the identity is dropped', { timeout: 20_000 }, async () => {
  const t = rig()
  statusAnswer(t, { cookiesAfter: 3 })
  const waiting = open(t, { profile: 'work', platform: 'zhihu' })
  await settle()
  const polls = () => t.calls.filter(call => call.args.includes('auth')).length
  assert.equal(polls(), 0, 'the first poll comes after the first interval')
  await t.clock.advance(2999)
  assert.equal(polls(), 0)
  await t.clock.advance(1)
  assert.equal(polls(), 1)
  assert.equal(await rowOf(t, 'work', 'zhihu'), undefined, 'not logged in: nothing is written by the polling')
  await t.clock.advance(3 * SEC)
  assert.equal(polls(), 2)
  assert.deepEqual(actions(t), ['navigate'], 'the window stays while the person logs in')
  await t.clock.advance(3 * SEC)
  const done = await waiting
  assert.deepEqual([done.ok, done.result], [true, 'login_complete'])
  assert.match(done.message, /登录完成/)
  assert.deepEqual(t.calls.map(call => call.args), [
    ...[1, 2, 3].map(() => ['--profile', 'work', 'auth', 'status', '--site', 'zhihu', '-f', 'json', '--timeout', '8']),
    ['--profile', 'work', 'zhihu', 'whoami', '-f', 'json'],
  ])
  const stored = (await rowOf(t, 'work', 'zhihu'))!
  assert.deepEqual([stored.state, stored.evidence, stored.lastOkAt === stored.at], ['ready', 'checked', true])
  assert.deepEqual(actions(t), ['navigate', 'close-window'])
  await t.svc.close()
  assert.doesNotMatch(fs.readFileSync(t.file, 'utf8') + JSON.stringify(done), /Alice|Secret/)
})

test('openLogin: cookies present but whoami cannot confirm: the row is unverified, the result is still login_complete (confirmed by the next search), the window is released', { timeout: 20_000 }, async () => {
  for (const whoami of [run(1, V2_JSON('SELECTOR_FAILED', 'page changed', 1)), run(2, V2_JSON('unknown_command', 'no whoami', 2))]) {
    const t = rig()
    statusAnswer(t, { cookiesAfter: 1, whoami })
    const waiting = open(t, { profile: 'work', platform: 'zhihu' })
    await settle()
    await t.clock.advance(3 * SEC)
    const done = await waiting
    assert.deepEqual([done.ok, done.result], [true, 'login_complete'])
    assert.match(done.message, /下一次搜索/)
    const stored = (await rowOf(t, 'work', 'zhihu'))!
    assert.equal(stored.state, 'unverified')
    assert.equal(stored.lastOkAt, undefined, 'not a confirmed login')
    assert.deepEqual(actions(t), ['navigate', 'close-window'])
    await t.svc.close()
  }
})

test('openLogin: cookies present but whoami says not logged in: that stays the answer and the row, and the window stays for the person', { timeout: 20_000 }, async () => {
  const t = rig()
  statusAnswer(t, { cookiesAfter: 1, whoami: run(0, JSON.stringify({ logged_in: false })) })
  const waiting = open(t, { profile: 'work', platform: 'zhihu' })
  await settle()
  await t.clock.advance(3 * SEC)
  const done = await waiting
  assert.deepEqual([done.ok, done.result], [false, 'needs_login'])
  assert.match(done.message, /还没有登录.*「检查」/)
  const stored = (await rowOf(t, 'work', 'zhihu'))!
  assert.deepEqual([stored.state, stored.evidence, stored.lastOkAt], ['needs_login', 'checked', undefined])
  assert.deepEqual(actions(t), ['navigate'], 'an old cookie is found at once: the person may still be typing')
  await t.svc.close()
  assert.deepEqual(actions(t), ['navigate', 'close-window'])
})

test('openLogin: a transient error of the quick check is asked again; not_connected while waiting stops, releases and says so; no row is written', { timeout: 20_000 }, async () => {
  const t = rig()
  let n = 0
  t.answer(args => {
    if (args.includes('whoami')) return WHOAMI_OK
    n++
    if (n === 1) return run(1, V2_JSON('SELECTOR_FAILED', 'page changed', 1))
    if (n === 2) return run(-1, '', '', true)
    return run(69, '', V1_YAML('BROWSER_CONNECT', 'profile work is not connected'))
  })
  const waiting = open(t, { profile: 'work', platform: 'zhihu' })
  await settle()
  await t.clock.advance(3 * SEC)
  await t.clock.advance(3 * SEC)
  assert.equal(n, 2, 'two transient errors, still waiting')
  assert.deepEqual(actions(t), ['navigate'])
  await t.clock.advance(3 * SEC)
  const stopped = await waiting
  assert.deepEqual([stopped.ok, stopped.result], [false, 'not_connected'])
  assert.match(stopped.message, /「Work」.*没有连接/)
  assert.deepEqual(actions(t), ['navigate', 'close-window'])
  assert.equal(await rowOf(t, 'work', 'zhihu'), undefined)
  await t.svc.close()
})

test('openLogin: a site with no quick check is not polled: the window is left open for the person, the result is `opened`, and close() releases it', { timeout: 20_000 }, async () => {
  const t = rig()
  t.answer(run(0, v1(row('zhihu', { status: 'unknown', logged_in: '', checked: 'skipped', identity: '' }))))
  const waiting = open(t, { profile: 'work', platform: 'zhihu' })
  await settle()
  await t.clock.advance(3 * SEC)
  const opened = await waiting
  assert.deepEqual([opened.ok, opened.result], [true, 'opened'])
  assert.equal(opened.message, '已在 Chrome profile「Work」里打开登录页，登完后在卡片上点「检查」。')
  assert.equal(t.calls.length, 1, 'asked once, not polled')
  assert.deepEqual(actions(t), ['navigate'], 'the window is kept')
  assert.equal(await rowOf(t, 'work', 'zhihu'), undefined)
  await t.clock.advance(60 * SEC)
  assert.equal(t.calls.length, 1)
  assert.deepEqual(actions(t), ['navigate'], 'still kept a minute later')
  // The profile is free for another login while the window stays.
  t.answer(run(0, v1(row('weibo', { status: 'unknown', logged_in: '', checked: 'skipped', identity: '' }))))
  await t.svc.close()
  assert.deepEqual(actions(t), ['navigate', 'close-window'])
  assert.equal(t.posts[1]!.body.session, 'site:zhihu-login')
  assert.equal(t.posts[1]!.body.contextId, 'ctx-1')
  // A site already known to have no quick check opens without asking again.
  const again = rig()
  again.answer(run(0, v1()))
  const first = open(again, { profile: 'work', platform: 'zhihu' })
  await settle(); await again.clock.advance(3 * SEC)
  assert.equal((await first).result, 'opened')
  const second = open(again, { profile: 'work', platform: 'zhihu' })
  await settle(); await again.clock.advance(3 * SEC)
  assert.equal((await second).result, 'opened')
  assert.equal(again.calls.length, 1, 'remembered for this run')
  await again.svc.close()
  assert.deepEqual(actions(again), ['navigate', 'navigate', 'close-window'], 'one release for the one kept window')
})

test('openLogin: five minutes without a login release the window and end as `timeout` with no row change; one second less is still waiting', { timeout: 20_000 }, async () => {
  const t = rig()
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'zhihu', action: 'search', outcome: 'needs_login' })
  const snapshot = JSON.stringify(await rowOf(t, 'work', 'zhihu'))
  statusAnswer(t, {})
  let settled = false
  const waiting = open(t, { profile: 'work', platform: 'zhihu' }).then(result => { settled = true; return result })
  await settle()
  await t.clock.advance(299_999)
  assert.equal(settled, false, 'still waiting just before 5 minutes')
  assert.deepEqual(actions(t), ['navigate'])
  assert.equal(t.calls.length, 99, 'a poll every 3 seconds')
  await t.clock.advance(1)
  const timedOut = await waiting
  assert.deepEqual([timedOut.ok, timedOut.result], [false, 'timeout'])
  assert.match(timedOut.message, /5 分钟/)
  assert.deepEqual(actions(t), ['navigate', 'close-window'])
  assert.equal(JSON.stringify(await rowOf(t, 'work', 'zhihu')), snapshot, 'no row change')
  const clean = rig()
  statusAnswer(clean, {})
  const second = open(clean, { profile: 'work', platform: 'zhihu' })
  await settle()
  await clean.clock.advance(300_000)
  assert.equal((await second).result, 'timeout')
  assert.equal(await rowOf(clean, 'work', 'zhihu'), undefined, 'a row is not even created')
  await Promise.all([t.svc.close(), clean.svc.close()])
})

test('openLogin: unknown profile, a bad platform and OpenCLI off are refused; a platform with no address is unsupported (and a user-set address makes it work); nothing is sent in any of them', { timeout: 20_000 }, async () => {
  const t = rig()
  for (const bad of [{ profile: 'ghost', platform: 'zhihu' }, { profile: 'work', platform: '--help' }, { profile: 'work', platform: 5 }, { profile: 5, platform: 'zhihu' }, null]) {
    const refused = await open(t, bad as never)
    assert.deepEqual([refused.ok, refused.result], [false, 'refused'])
  }
  const nowhere = await open(t, { profile: 'work', platform: 'nowhere' })
  assert.deepEqual([nowhere.ok, nowhere.result, nowhere.loginUrl], [false, 'unsupported', undefined])
  assert.match(nowhere.message, /登录页地址/)
  assert.equal(t.posts.length, 0)
  assert.equal(t.calls.length, 0)
  const off = rig({ opencli: false })
  const refusedOff = await open(off, { profile: 'work', platform: 'zhihu' })
  assert.deepEqual([refusedOff.ok, refusedOff.result, refusedOff.loginUrl], [false, 'refused', 'https://www.zhihu.com/signin'])
  assert.equal(off.posts.length, 0)
  // Tieba has no OpenCLI login command, but it has an address, so it opens like any other.
  statusAnswer(t, { cookiesAfter: 1, site: 'tieba' })
  const tieba = open(t, { profile: 'work', platform: 'tieba' })
  await settle()
  assert.equal(t.posts[0]!.body.url, 'https://passport.baidu.com/v2/?login')
  await t.clock.advance(3 * SEC)
  assert.equal((await tieba).result, 'login_complete')
  await Promise.all([t.svc.close(), off.svc.close()])
})

test('openLogin: one login at a time per profile (a second is "busy" and sends nothing; another profile is free; it is free again afterwards); close() aborts a waiting one and releases its window', { timeout: 20_000 }, async () => {
  const t = rig()
  statusAnswer(t, {})
  const first = open(t, { profile: 'work', platform: 'zhihu' })
  await settle()
  const before = t.posts.length
  const second = await open(t, { profile: 'work', platform: 'weibo' })
  assert.deepEqual([second.ok, second.result], [false, 'busy'])
  assert.equal(t.posts.length, before, 'busy sends nothing')
  const other = open(t, { profile: 'home', platform: 'xiaohongshu' })
  await settle()
  assert.equal(t.posts.length, before + 1, 'another profile is not blocked')
  t.answer(args => args.includes('whoami') ? WHOAMI_OK : run(0, v1(row('zhihu'), row('xiaohongshu'), row('weibo'))))
  await t.clock.advance(3 * SEC)
  assert.equal((await first).result, 'login_complete')
  assert.equal((await other).result, 'login_complete')
  const again = open(t, { profile: 'work', platform: 'weibo' })
  await settle(); await t.clock.advance(3 * SEC)
  assert.equal((await again).result, 'login_complete', 'free again')
  await t.svc.close()

  // close() aborts the wait, releases the window before it returns, and reports nothing as a login.
  const closing = rig()
  statusAnswer(closing, {})
  const waiting = open(closing, { profile: 'work', platform: 'zhihu' })
  await settle()
  await closing.clock.advance(6 * SEC)
  assert.deepEqual(actions(closing), ['navigate'])
  await closing.svc.close()
  assert.deepEqual(actions(closing), ['navigate', 'close-window'], 'released by the time close() returns')
  const ended = await waiting
  assert.deepEqual([ended.ok, ended.result], [false, 'error'])
  assert.equal(await rowOf(closing, 'work', 'zhihu'), undefined)
  assert.equal(closing.clock.pending(), 0, 'no timer left behind')
  const second2 = closing.svc.close()
  assert.equal((await open(closing, { profile: 'work', platform: 'zhihu' })).result, 'refused', 'a service that is closing opens nothing')
  await second2
  // close() while the navigate is still in flight: the window that opens afterwards is released too.
  const slow = rig()
  let release!: (answer: unknown) => void
  slow.daemonAnswer(body => body.action === 'navigate' ? new Promise(resolve => { release = resolve }) : CLOSED)
  const inflight = open(slow, { profile: 'work', platform: 'zhihu' })
  await settle()
  const closed = slow.svc.close()
  await settle()
  release(NAVIGATED)
  await closed
  assert.equal((await inflight).result, 'error')
  assert.deepEqual(actions(slow), ['navigate', 'close-window'])
})

test('close() while a login is being opened or confirmed: nothing is opened any more, no row is written, and a whoami that hangs does not hold it up', { timeout: 20_000 }, async () => {
  // Still looking up the Chrome profile: the login page is never opened.
  const early = rig()
  let daemon!: () => void
  ;(early.svc as any).login.daemon.read = () => new Promise(resolve => { daemon = () => resolve({ profiles: undefined }) })
  const opening = open(early, { profile: 'work', platform: 'zhihu' })
  await settle()
  const closed = early.svc.close()
  daemon()
  await closed
  assert.equal((await opening).result, 'error')
  assert.deepEqual(actions(early), [])
  // Confirming the login: the whoami never answers.
  const late = rig()
  late.answer(args => args.includes('whoami') ? new Promise(() => {}) as never : run(0, v1(row('zhihu'))))
  const confirming = open(late, { profile: 'work', platform: 'zhihu' })
  await settle(); await late.clock.advance(3 * SEC)
  assert.ok(late.calls.some(call => call.args.includes('whoami')))
  await late.svc.close()
  assert.equal((await confirming).result, 'error')
  assert.deepEqual(actions(late), ['navigate', 'close-window'])
  assert.equal(await rowOf(late, 'work', 'zhihu'), undefined)
})

test('loginProbe: an answer that comes after the caller cancelled or the service closed changes no row', { timeout: 20_000 }, async () => {
  for (const how of ['cancel', 'close'] as const) {
    const t = rig()
    let finish!: (r: unknown) => void
    t.answer(() => new Promise(resolve => { finish = resolve }) as never)
    const control = new AbortController()
    const probe = t.svc.loginProbe({ profile: 'work', platform: 'zhihu', signal: control.signal })
    await settle()
    if (how === 'cancel') control.abort(); else await t.svc.close()
    assert.deepEqual(await probe, { result: 'error', message: 'cancelled' })
    assert.equal(t.calls[0]!.signal!.aborted, true, 'the process is told to stop')
    finish(run(0, v1(row('zhihu', { status: 'not_logged_in', logged_in: false }))))
    await settle()
    assert.equal(await rowOf(t, 'work', 'zhihu'), undefined, how)
    assert.equal(t.clock.pending(), 0)
  }
})

test('close(): a failing release never throws', { timeout: 20_000 }, async () => {
  const t = rig()
  t.answer(run(0, v1()))
  const waiting = open(t, { profile: 'work', platform: 'zhihu' })
  await settle(); await t.clock.advance(3 * SEC)
  assert.equal((await waiting).result, 'opened')
  t.daemonAnswer(() => { throw new Error('daemon gone') })
  await t.svc.close()
  assert.match(t.logs.join('\n'), /releasing the login window of zhihu failed/)
})

test('openLogin: it is not a service method or an agent action; only the card endpoint reaches it', { timeout: 20_000 }, async () => {
  const t = rig()
  const names = Object.getOwnPropertyNames(Object.getPrototypeOf(t.svc)).concat(Object.getOwnPropertyNames(t.svc))
  assert.equal(names.some(name => /openLogin|loginOpen/i.test(name)), false, 'no method by that name on the service other plugins get')
  assert.equal(typeof (t.svc as any)[CARD_OPEN_LOGIN], 'function')
  assert.equal(ALL_BROWSER_ACTION_NAMES.some(name => /login|probe/i.test(name)), false)
  const dir = tmp()
  const store = new AutomationAssetStore(resolveAutomationAssetPolicy({ directory: dir, persistenceMode: 'manual' }))
  let handler: any
  registerAutomationAssetRpc(connectionContext((_o, _c, h) => { handler = h; return async () => {} }), store, t.svc)
  const call = (endpoint: string, payload: unknown = {}) => handler(endpoint, payload, new AbortController().signal, { id: 'p', ctx: {}, dispose: async () => {} }) as Promise<{ ok: boolean; value?: any; error?: any }>
  statusAnswer(t, { cookiesAfter: 1 })
  const pending = call('loginOpen', { profile: 'work', platform: 'zhihu' })
  await settle()
  await t.clock.advance(3 * SEC)
  const ok = await pending
  assert.deepEqual([ok.ok, ok.value.ok, ok.value.result, typeof ok.value.message], [true, true, 'login_complete', 'string'])
  assert.equal((await call('loginOpen', { profile: 'work' })).ok, false, 'a missing field is a bad request')
  const unsupported = await call('loginOpen', { profile: 'work', platform: 'nowhere' })
  assert.deepEqual([unsupported.ok, unsupported.value.result], [true, 'unsupported'])
  assert.equal((await call('loginOpen', { profile: 'ghost', platform: 'zhihu' })).value.result, 'refused')
  // The view the card reads carries the help of each platform.
  const view = await call('loginProfiles')
  const work = view.value.profiles.find((p: any) => p.id === 'work')
  assert.deepEqual(work.help.zhihu, { loginUrl: 'https://www.zhihu.com/signin', registerUrl: 'https://www.zhihu.com/signup', canOpenLogin: true, muted: false })
  assert.deepEqual(work.help.tieba, { loginUrl: 'https://passport.baidu.com/v2/?login', registerUrl: 'https://passport.baidu.com/v2/?reg', canOpenLogin: true, muted: false })
  await t.svc.close()
})
