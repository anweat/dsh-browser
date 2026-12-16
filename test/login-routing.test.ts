/**
 * OpenCLI login routing, server side: the four settings, the login plan, the site turns (queue, spacing, limits) and
 * the warm-tab release. Everything is injected: a fake clock and timers, a fixed random, a fake daemon fetch. No
 * OpenCLI process, no daemon, no browser, no network.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveConfig } from '../src/config.ts'
import { BrowserService, CARD_OPEN_LOGIN } from '../src/browser-service.ts'
import { buildLoginPlan, rateFor, resolveLoginRouting } from '../src/login-routing.ts'
import { resolveLoginProfiles } from '../src/login-profiles.ts'
import { SiteTurns } from '../src/site-turns.ts'
import type { LoginSeams } from '../src/login-service.ts'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-routing-'))
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise<void>(resolve => setImmediate(resolve)) }

/** A clock whose timers only fire when the test advances it. */
class FakeClock {
  time = Date.parse('2026-12-01T10:00:00Z')
  private nextId = 1
  private timers: { id: number; at: number; run: () => void }[] = []
  now = () => this.time
  setTimeout = (run: () => void, ms: number) => { const id = this.nextId++; this.timers.push({ id, at: this.time + ms, run }); return id }
  clearTimeout = (handle: unknown) => { this.timers = this.timers.filter(timer => timer.id !== handle) }
  pending = () => this.timers.length
  async advance(ms: number): Promise<void> {
    const target = this.time + ms
    for (;;) {
      const due = this.timers.filter(timer => timer.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) break
      this.timers = this.timers.filter(timer => timer !== due)
      this.time = due.at
      due.run()
      await settle()
    }
    this.time = target
    await settle()
  }
}

const two = {
  work: { label: 'Work', opencliProfile: 'work', platforms: ['zhihu', 'weibo'] },
  home: { label: 'Home', platforms: ['zhihu', 'xiaohongshu'] },
  lab: { label: 'Lab', opencliProfile: 'lab', platforms: ['bilibili'] },
}

// -- configuration ---------------------------------------------------------------------------------------------------

const ids = ['work', 'home', 'lab']

test('loginStrategies: valid entries are kept; a bad mode, platform id, shape or an empty/over-long list drops the entry with a warning', () => {
  const r = resolveLoginRouting({ strategies: {
    zhihu: { mode: 'failover', profiles: ['work', 'home'] },
    weibo: { mode: 'fixed', profiles: ['work'] },
    bad_mode: { mode: 'random', profiles: ['work'] },
    'Bad Id': { mode: 'fixed', profiles: ['work'] },
    shape: 'x',
    empty: { mode: 'fixed', profiles: [] },
    nolist: { mode: 'fixed' },
    nine: { mode: 'failover', profiles: Array.from({ length: 9 }, (_, i) => `p${i}`) },
    numbers: { mode: 'fixed', profiles: [1] },
  } }, ids)
  assert.deepEqual(Object.keys(r.strategies).sort(), ['weibo', 'zhihu'])
  assert.deepEqual(r.strategies.zhihu, { mode: 'failover', profiles: ['work', 'home'] })
  assert.equal(r.warnings.length, 7, r.warnings.join('\n'))
  assert.match(r.warnings.join('\n'), /loginStrategies\.bad_mode/)
})

test('loginStrategies: unknown profile ids are dropped with a warning, duplicates collapse, 8 profiles are allowed, none left drops the entry', () => {
  const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  const r = resolveLoginRouting({ strategies: {
    a: { mode: 'failover', profiles: ['work', 'ghost', 'work', 'home'] },
    b: { mode: 'fixed', profiles: ['ghost'] },
    c: { mode: 'failover', profiles: eight },
  } }, [...ids, ...eight])
  assert.deepEqual(r.strategies.a, { mode: 'failover', profiles: ['work', 'home'] })
  assert.equal(r.strategies.b, undefined)
  assert.equal(r.strategies.c!.profiles.length, 8)
  assert.equal(r.warnings.filter(w => /ghost/.test(w)).length, 3, 'one for the dropped id in a, and two for b (the id, then the entry with nothing left)')
  assert.equal(resolveLoginRouting({ strategies: 'nope' }, ids).warnings.length, 1)
  assert.deepEqual(resolveLoginRouting({}, ids), { strategies: {}, scope: [], rates: {}, warm: { enabled: true, idleSeconds: 300 }, warnings: [] })
})

test('loginScope: unknown ids are dropped with a warning, duplicates collapse, a non-list is ignored', () => {
  const r = resolveLoginRouting({ scope: ['work', 'ghost', 'work', ' lab '] }, ids)
  assert.deepEqual(r.scope, ['work', 'lab'])
  assert.equal(r.warnings.length, 1)
  assert.deepEqual(resolveLoginRouting({ scope: 'work' }, ids).scope, [])
  assert.equal(resolveLoginRouting({ scope: 'work' }, ids).warnings.length, 1)
  assert.deepEqual(resolveLoginRouting({ scope: [] }, ids).scope, [])
  // Nothing of it is left: that is not the same as no scope.
  const dead = resolveLoginRouting({ scope: ['ghost', 'old', 'ghost'] }, ids)
  assert.deepEqual([dead.scope, dead.missingScope], [[], ['ghost', 'old']])
  assert.match(dead.warnings.join(), /no login profile is used/)
  assert.equal(r.missingScope, undefined)
  assert.equal(resolveLoginRouting({ scope: [' '] }, ids).missingScope, undefined)
})

test('siteRates: 0 to 600000, the maximum defaults to the minimum and may not be below it; 0/0 is allowed; bad entries are dropped', () => {
  const r = resolveLoginRouting({ rates: {
    zhihu: { minIntervalMs: 3000, maxIntervalMs: 6000 },
    weibo: { minIntervalMs: 5000 },
    off: { minIntervalMs: 0, maxIntervalMs: 0 },
    top: { minIntervalMs: 600_000, maxIntervalMs: 600_000 },
    inverted: { minIntervalMs: 5000, maxIntervalMs: 1000 },
    big: { minIntervalMs: 600_001 },
    negative: { minIntervalMs: -1 },
    fraction: { minIntervalMs: 1.5 },
    text: { minIntervalMs: '3000' },
    nomin: { maxIntervalMs: 4000 },
    bigmax: { minIntervalMs: 1, maxIntervalMs: 700_000 },
    shape: 3,
  } }, ids)
  assert.deepEqual(r.rates, {
    off: { minIntervalMs: 0, maxIntervalMs: 0 }, top: { minIntervalMs: 600_000, maxIntervalMs: 600_000 },
    weibo: { minIntervalMs: 5000, maxIntervalMs: 5000 }, zhihu: { minIntervalMs: 3000, maxIntervalMs: 6000 },
  })
  assert.equal(r.warnings.length, 8, r.warnings.join('\n'))
  assert.deepEqual(rateFor(r, 'zhihu'), { minIntervalMs: 3000, maxIntervalMs: 6000 })
  assert.deepEqual(rateFor(r, 'unlisted'), { minIntervalMs: 2000, maxIntervalMs: 4000 }, 'the default for a platform without an entry')
})

test('warmTabs: on and 300 s by default; idleSeconds 30 to 3600; a wrong field falls back alone with a warning', () => {
  assert.deepEqual(resolveLoginRouting({ warm: { enabled: false, idleSeconds: 30 } }, ids).warm, { enabled: false, idleSeconds: 30 })
  assert.deepEqual(resolveLoginRouting({ warm: { idleSeconds: 3600 } }, ids).warm, { enabled: true, idleSeconds: 3600 })
  for (const bad of [29, 3601, 1.5, '60', -5]) {
    const r = resolveLoginRouting({ warm: { enabled: false, idleSeconds: bad } }, ids)
    assert.deepEqual(r.warm, { enabled: false, idleSeconds: 300 }, `idleSeconds ${String(bad)}`)
    assert.equal(r.warnings.length, 1)
  }
  const r = resolveLoginRouting({ warm: { enabled: 'yes', idleSeconds: 60 } }, ids)
  assert.deepEqual(r.warm, { enabled: true, idleSeconds: 60 })
  assert.equal(r.warnings.length, 1)
  assert.equal(resolveLoginRouting({ warm: 5 }, ids).warnings.length, 1)
})

test('resolveConfig: the routing is live, is checked against the current profiles, and its warnings reach configWarnings', () => {
  const brand = Symbol.for('cosmokit.volatile.write')
  const handle = (get: () => unknown) => ({ [brand]: () => {}, get })
  let profiles: unknown = two
  let strategies: unknown = { zhihu: { mode: 'failover', profiles: ['work', 'home'] } }
  const config = resolveConfig({ browserDataDir: tmp(), loginProfiles: handle(() => profiles), loginStrategies: handle(() => strategies), loginScope: ['ghost'], warmTabs: { idleSeconds: 5 } } as never)
  assert.equal(config.routing.current().strategies.zhihu!.profiles.length, 2)
  assert.equal(config.configWarnings.length, 2, 'ghost scope and idleSeconds at start')
  profiles = { work: two.work }
  assert.deepEqual(config.routing.current().strategies.zhihu!.profiles, ['work'], 'a profile removed from the list leaves the strategy')
  assert.ok(config.routing.current().warnings.some(w => /home/.test(w)))
  strategies = undefined
  assert.deepEqual(config.routing.current().strategies, {})
  assert.equal(resolveConfig({ browserDataDir: tmp() } as never).routing.current().warnings.length, 0)
})

// -- the plan --------------------------------------------------------------------------------------------------------

interface Rig { svc: BrowserService; clock: FakeClock; fetched: { url: string; init: any }[]; posts: any[]; logs: string[]; now: { value: Date }; setDaemon(view: unknown): void }

function rig(opts: { settings?: Record<string, unknown>; profiles?: unknown; enabled?: boolean; opencli?: boolean; daemon?: unknown; aliases?: any; random?: () => number; postFails?: 'reject' | 'refuse'; budget?: number } = {}): Rig {
  const clock = new FakeClock()
  const now = { value: new Date(clock.time) }
  let daemon: unknown = 'daemon' in opts ? opts.daemon : { profiles: [{ contextId: 'ctx-1', extensionConnected: true }, { contextId: 'ctx-2', extensionConnected: true }, { contextId: 'ctx-3', extensionConnected: true }] }
  const fetched: { url: string; init: any }[] = []
  const posts: any[] = []
  const logs: string[] = []
  const config = resolveConfig({ browserDataDir: tmp(), enabled: opts.enabled ?? true, opencliEnabled: opts.opencli ?? true, loginProfiles: 'profiles' in opts ? opts.profiles : two, defaultLoginProfile: 'home', ...opts.settings } as never)
  const login: LoginSeams = {
    writeDelayMs: 0, planBudgetMs: opts.budget, log: m => logs.push(m), clock, random: opts.random ?? (() => 0), now: () => new Date(now.value),
    aliases: () => opts.aliases ?? { aliases: { work: 'ctx-1', lab: 'ctx-3' }, defaultContextId: 'ctx-2' },
    fetch: async (url, init) => {
      fetched.push({ url, init })
      if (init.method === 'POST') {
        posts.push({ url, headers: init.headers, body: JSON.parse(init.body!) })
        if (opts.postFails === 'reject') throw new Error('connection refused')
        return { ok: opts.postFails !== 'refuse', json: async () => ({}) }
      }
      if (daemon === 'down') throw new Error('refused')
      if (daemon === 'slow') return new Promise(() => {})
      return { ok: true, json: async () => daemon }
    },
  }
  const svc = new BrowserService(config, { login })
  return { svc, clock, fetched, posts, logs, now, setDaemon: view => { daemon = view } }
}

/** The plan (it awaits one daemon read when the cache is cold). */
const warmPlan = (t: Rig, input: { platform: string; scope?: string[] }) => t.svc.loginPlan(input)
const ids2 = (plan: { candidates: { id: string }[] }) => plan.candidates.map(c => c.id)

test('loginPlan: a platform with no strategy is mode single with the profile of the M1 rule', async () => {
  const t = rig()
  const plan = await warmPlan(t, { platform: 'weibo' })
  assert.equal(plan.mode, 'single')
  assert.deepEqual(plan.candidates, [{ id: 'work', label: 'Work', opencliProfile: 'work', probe: true }], 'nothing is known of it yet: a quick check is asked for')
  assert.deepEqual(plan.scope, { source: 'none', profiles: [] })
  assert.equal(plan.warm, true)
  assert.equal(plan.note, undefined)
  assert.deepEqual(ids2(await warmPlan(t, { platform: 'unlisted' })), ['home'], 'none lists it: the default')
  assert.deepEqual((await warmPlan(rig({ profiles: {} }), { platform: 'zhihu' })).candidates, [{ id: '@default', label: 'OpenCLI 默认', implicit: true }], 'no profiles: the one implicit candidate, no throw')
  assert.equal(t.svc.loginProfileFor({ platform: 'weibo' })!.id, 'work', 'loginProfileFor keeps working')
})

test('loginPlan: fixed uses the first listed profile only, failover all of them in order', async () => {
  const settings = { loginStrategies: { zhihu: { mode: 'failover', profiles: ['lab', 'work', 'home'] }, weibo: { mode: 'fixed', profiles: ['home', 'work'] } } }
  const t = rig({ settings })
  const failover = await warmPlan(t, { platform: 'zhihu' })
  assert.equal(failover.mode, 'failover')
  assert.deepEqual(ids2(failover), ['lab', 'work', 'home'])
  const fixed = await warmPlan(t, { platform: 'weibo' })
  assert.equal(fixed.mode, 'fixed')
  assert.deepEqual(ids2(fixed), ['home'])
})

test('loginPlan: the user scope wins; a model id outside it is ignored with a note; a model id inside it changes nothing', async () => {
  const t = rig({ settings: { loginScope: ['work', 'lab'], loginStrategies: { zhihu: { mode: 'failover', profiles: ['home', 'work', 'lab'] } } } })
  const plan = await warmPlan(t, { platform: 'zhihu', scope: ['home', 'work', 'ghost'] })
  assert.equal(plan.scope.source, 'user')
  assert.deepEqual(plan.scope.profiles, ['work', 'lab'])
  assert.deepEqual(plan.scope.ignored, ['home', 'ghost'])
  assert.match(plan.note!, /home/)
  assert.deepEqual(ids2(plan), ['work', 'lab'])
  const inside = await warmPlan(t, { platform: 'zhihu', scope: ['work'] })
  assert.deepEqual([inside.scope.source, inside.scope.profiles, inside.scope.ignored, inside.note], ['user', ['work', 'lab'], undefined, undefined])
  const none = await warmPlan(t, { platform: 'zhihu' })
  assert.deepEqual([none.scope.source, none.scope.ignored], ['user', undefined])
})

test('loginPlan: with no user scope the model scope is used; unknown ids are ignored with a note; a scope of the wrong shape is none', async () => {
  const t = rig({ settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['home', 'work', 'lab'] } } } })
  const plan = await warmPlan(t, { platform: 'zhihu', scope: ['lab', 'ghost', 'work'] })
  assert.deepEqual([plan.scope.source, plan.scope.profiles, plan.scope.ignored], ['model', ['lab', 'work'], ['ghost']])
  assert.match(plan.note!, /ghost/)
  assert.deepEqual(ids2(plan), ['work', 'lab'], 'the strategy order, narrowed to the scope')
  for (const bad of ['work', 5, null, {}, [1, 2]]) assert.deepEqual((await warmPlan(t, { platform: 'zhihu', scope: bad as never })).scope.source, 'none', `a scope of the wrong shape is no scope: ${JSON.stringify(bad)}`)
  await assert.doesNotReject(t.svc.loginPlan({ platform: 5 } as never))
  await assert.doesNotReject(t.svc.loginPlan(undefined as never))
})

test('loginPlan: a scope that does not meet the base order falls back to the scope itself (first only for fixed and single), and nothing outside the scope is ever listed', async () => {
  const strategies = { zhihu: { mode: 'failover', profiles: ['work'] }, weibo: { mode: 'fixed', profiles: ['work', 'home'] } }
  const t = rig({ settings: { loginStrategies: strategies } })
  assert.deepEqual(ids2(await warmPlan(t, { platform: 'zhihu', scope: ['lab', 'home'] })), ['lab', 'home'], 'failover: the scope in scope order')
  assert.deepEqual(ids2(await warmPlan(t, { platform: 'weibo', scope: ['lab', 'home'] })), ['lab'], 'fixed: the first of the scope (the fixed profile is work, outside)')
  assert.deepEqual(ids2(await warmPlan(t, { platform: 'bilibili', scope: ['home', 'work'] })), ['home'], 'single: the first of the scope (the M1 profile is lab, outside)')
  assert.deepEqual(ids2(await warmPlan(t, { platform: 'weibo', scope: ['home'] })), ['home'], 'fixed: only the first profile (work) is the base, it is outside the scope, so the scope\'s first is used')
  // Property: whatever the strategy and the scope, a candidate is always inside the scope.
  const scopes = [['work'], ['home', 'lab'], ['lab', 'work', 'home'], ['ghost', 'lab']]
  for (const mode of ['fixed', 'failover']) for (const list of [['work'], ['home', 'lab'], ['lab', 'work', 'home']]) for (const scope of scopes) {
    const r = rig({ settings: { loginStrategies: { zhihu: { mode, profiles: list } } } })
    const plan = await warmPlan(r, { platform: 'zhihu', scope })
    for (const candidate of plan.candidates) assert.ok(plan.scope.profiles.length === 0 || plan.scope.profiles.includes(candidate.id), `${mode} ${list} scope ${scope}: ${candidate.id}`)
  }
  // No scope: the base order as it is.
  assert.deepEqual(ids2(await warmPlan(t, { platform: 'weibo' })), ['work'])
})

test('loginPlan: a profile the daemon says is not connected is marked disconnected; an unknown connection is not a skip', async () => {
  const t = rig({ settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home', 'lab'] } } }, daemon: { profiles: [{ contextId: 'ctx-1', extensionConnected: false }, { contextId: 'ctx-2', extensionConnected: true }] } })
  const plan = await warmPlan(t, { platform: 'zhihu' })
  assert.deepEqual(plan.candidates.map(c => [c.id, c.skip]), [['work', { reason: 'disconnected' }], ['home', undefined], ['lab', { reason: 'disconnected' }]], 'ctx-3 is absent from the daemon: not connected')
  const down = rig({ settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] } } }, daemon: 'down' })
  assert.ok((await warmPlan(down, { platform: 'zhihu' })).candidates.every(c => c.skip === undefined), 'a daemon that cannot be read skips nothing')
})

test('loginPlan: a cold or stale cache awaits one daemon read, so a disconnected profile is skipped at once; a cache older than two minutes is not trusted when the read fails', async () => {
  const t = rig({ daemon: { profiles: [{ contextId: 'ctx-1', extensionConnected: false }] }, settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] } } } })
  const first = await t.svc.loginPlan({ platform: 'zhihu' })
  assert.equal(first.candidates[0]!.skip?.reason, 'disconnected', 'cold cache: the first plan already knows')
  assert.equal(t.fetched.length, 1)
  await t.svc.loginPlan({ platform: 'zhihu' })
  assert.equal(t.fetched.length, 1, 'the 5 s cache is reused')
  t.now.value = new Date(t.now.value.getTime() + 121_000)
  t.setDaemon('down')
  assert.ok((await t.svc.loginPlan({ platform: 'zhihu' })).candidates.every(c => !c.skip), 'a failed read and a cache older than two minutes: unknown')
  assert.equal(t.fetched.length, 2, 'a refresh was asked for')
  // OpenCLI off: the daemon is never read.
  const off = rig({ opencli: false })
  await off.svc.loginPlan({ platform: 'zhihu' })
  assert.deepEqual(off.fetched, [])
})

test('loginPlan: a daemon slower than the budget gives unknown (nothing skipped) within the budget; a stale cache from a minute ago is still used', async () => {
  const t = rig({ budget: 40, daemon: 'slow', settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] } } } })
  const started = Date.now()
  const plan = await t.svc.loginPlan({ platform: 'zhihu' })
  assert.ok(Date.now() - started < 500, 'returned within the budget, not after the daemon')
  assert.deepEqual(ids2(plan), ['work', 'home'])
  assert.ok(plan.candidates.every(c => !c.skip))
  // A read that timed out before still leaves earlier cached data usable: warm it, age it by a minute, make the daemon slow.
  const w = rig({ budget: 40, daemon: { profiles: [{ contextId: 'ctx-1', extensionConnected: false }] }, settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] } } } })
  await w.svc.loginPlan({ platform: 'zhihu' })
  w.now.value = new Date(w.now.value.getTime() + 60_000)
  w.setDaemon('slow')
  assert.equal((await w.svc.loginPlan({ platform: 'zhihu' })).candidates[0]!.skip?.reason, 'disconnected')
})

test('loginPlan: concurrent plans share one daemon read', async () => {
  const t = rig({ daemon: { profiles: [{ contextId: 'ctx-1', extensionConnected: false }] }, settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] } } } })
  const plans = await Promise.all([1, 2, 3, 4].map(() => t.svc.loginPlan({ platform: 'zhihu' })))
  assert.equal(t.fetched.length, 1)
  assert.ok(plans.every(plan => plan.candidates[0]!.skip?.reason === 'disconnected'))
})

test('loginPlan: needs_login seen by a search or a check within the last 6 hours skips a candidate; older does not; other platforms and states do not count', async () => {
  const t = rig({ settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home', 'lab'] } } } })
  const hour = 3_600_000
  const at = (offsetMs: number) => { t.now.value = new Date(t.clock.time + offsetMs) }
  const report = (profile: string, platform: string, outcome: string) => t.svc.reportLoginOutcome({ profile, platform, action: 'search', outcome } as never)
  at(0); report('work', 'zhihu', 'needs_login')
  const seenAt = t.now.value.toISOString()
  at(0); report('home', 'weibo', 'needs_login')      // another platform
  at(0); report('lab', 'zhihu', 'blocked')           // another state
  at(6 * hour - 1000)
  let plan = await warmPlan(t, { platform: 'zhihu' })
  assert.deepEqual(plan.candidates.map(c => c.skip), [{ reason: 'needs_login', since: seenAt }, undefined, undefined])
  at(6 * hour)
  assert.equal((await warmPlan(t, { platform: 'zhihu' })).candidates[0]!.skip?.reason, 'needs_login', 'exactly 6 hours is still within')
  at(6 * hour + 1000)
  plan = await warmPlan(t, { platform: 'zhihu' })
  assert.equal(plan.candidates[0]!.skip, undefined, 'after 6 hours it is tried again')
  // A fresh ok clears it.
  report('work', 'zhihu', 'needs_login'); report('work', 'zhihu', 'ok')
  assert.equal((await warmPlan(t, { platform: 'zhihu' })).candidates[0]!.skip, undefined)
  // Disconnected is reported before needs_login when both apply.
  report('work', 'zhihu', 'needs_login')
  t.setDaemon({ profiles: [{ contextId: 'ctx-1', extensionConnected: false }] })
  t.now.value = new Date(t.now.value.getTime() + 10_000)
  assert.deepEqual((await t.svc.loginPlan({ platform: 'zhihu' })).candidates[0]!.skip, { reason: 'disconnected' })
})

test('loginPlan: warm follows warmTabs.enabled, and a settings edit applies to the next plan', async () => {
  assert.equal((await warmPlan(rig({ settings: { warmTabs: { enabled: false } } }), { platform: 'zhihu' })).warm, false)
  assert.equal((await warmPlan(rig({ settings: { warmTabs: { idleSeconds: 60 } } }), { platform: 'zhihu' })).warm, true)
})

test('buildLoginPlan: a plan is built from the facts alone (pure)', () => {
  const profiles = resolveLoginProfiles(two, 'home')
  const routing = resolveLoginRouting({ strategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] } } }, ids)
  const plan = buildLoginPlan({ profiles, routing, platform: 'zhihu', connected: id => id === 'work' ? 'no' : 'yes', lastSearch: id => id === 'home' ? { state: 'needs_login', at: '2026-12-01T09:00:00Z' } : undefined, now: Date.parse('2026-12-01T10:00:00Z') })
  assert.deepEqual(plan.candidates.map(c => c.skip?.reason), ['disconnected', 'needs_login'])
})

// -- site turns ------------------------------------------------------------------------------------------------------

function turns(rate = { minIntervalMs: 0, maxIntervalMs: 0 }, random = () => 0) {
  const clock = new FakeClock()
  const logs: string[] = []
  const events: string[] = []
  const t = new SiteTurns({ clock, random, rate: () => rate, labelOf: id => id.toUpperCase(), log: m => logs.push(m), onStart: (p, s) => events.push(`start ${p}/${s}`), onEnd: (p, s) => events.push(`end ${p}/${s}`) })
  return { t, clock, logs, events }
}
const take = (t: SiteTurns, profile = 'work', platform = 'zhihu', signal?: AbortSignal) => {
  const state: { turn?: { release(): void; waitedMs: number }; error?: any } = {}
  const promise = t.turn({ profile, platform, signal }).then(turn => { state.turn = turn }, error => { state.error = error })
  return { state, promise }
}

test('siteTurn: one turn at a time per profile and platform, first come first served; other profiles and platforms run at once', async () => {
  const { t, events } = turns()
  const a = take(t), b = take(t), c = take(t), other = take(t, 'home'), elsewhere = take(t, 'work', 'weibo')
  await settle()
  assert.ok(a.state.turn && other.state.turn && elsewhere.state.turn)
  assert.equal(b.state.turn, undefined)
  assert.equal(c.state.turn, undefined)
  a.state.turn!.release(); await settle()
  assert.ok(b.state.turn, 'the second in line is next')
  assert.equal(c.state.turn, undefined)
  b.state.turn!.release(); await settle()
  assert.ok(c.state.turn)
  assert.deepEqual(events.filter(e => e.endsWith('work/zhihu')), ['start work/zhihu', 'end work/zhihu', 'start work/zhihu', 'end work/zhihu', 'start work/zhihu'])
})

test('siteTurn: a new turn starts no earlier than the last start plus a random spacing between the platform\'s minimum and maximum', async () => {
  const lo = turns({ minIntervalMs: 1000, maxIntervalMs: 3000 }, () => 0)
  const first = take(lo.t); await settle()
  assert.equal(first.state.turn!.waitedMs, 0, 'the first turn starts at once')
  first.state.turn!.release()
  const second = take(lo.t); await settle()
  await lo.clock.advance(999)
  assert.equal(second.state.turn, undefined)
  await lo.clock.advance(1)
  assert.equal(second.state.turn!.waitedMs, 1000, 'random 0 gives the minimum')
  const hi = turns({ minIntervalMs: 1000, maxIntervalMs: 3000 }, () => 0.5)
  const a = take(hi.t); await settle(); a.state.turn!.release()
  const b = take(hi.t); await hi.clock.advance(1999); assert.equal(b.state.turn, undefined)
  await hi.clock.advance(1); assert.equal(b.state.turn!.waitedMs, 2000, 'random 0.5 gives the middle')
  // The spacing counts from the previous START, not from its release.
  const slow = turns({ minIntervalMs: 2000, maxIntervalMs: 2000 })
  const s1 = take(slow.t); await settle()
  const s2 = take(slow.t); await slow.clock.advance(5000)
  s1.state.turn!.release(); await settle()
  assert.ok(s2.state.turn, 'already past the spacing when the first is released: starts at once')
  assert.equal(s2.state.turn!.waitedMs, 5000)
  // Each platform has its own spacing; 0/0 means none.
  const none = turns({ minIntervalMs: 0, maxIntervalMs: 0 })
  const n1 = take(none.t); await settle(); n1.state.turn!.release()
  const n2 = take(none.t); await settle()
  assert.ok(n2.state.turn)
  assert.equal(n2.state.turn!.waitedMs, 0)
})

test('siteTurn: the default spacing is 2000 to 4000 ms through the service, and a platform\'s own siteRates replaces it', async () => {
  const t = rig({ random: () => 0.999, settings: { siteRates: { weibo: { minIntervalMs: 100, maxIntervalMs: 100 } } } })
  const first = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); first.release()
  let second: any; void t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }).then(turn => { second = turn })
  await t.clock.advance(3997); assert.equal(second, undefined)
  await t.clock.advance(1); assert.equal(second.waitedMs, 3998, 'random 0.999 of 2000..4000')
  const w1 = await t.svc.siteTurn({ platform: 'weibo', profile: 'work' }); w1.release()
  let w2: any; void t.svc.siteTurn({ platform: 'weibo', profile: 'work' }).then(turn => { w2 = turn })
  await t.clock.advance(100); assert.equal(w2.waitedMs, 100)
})

test('siteTurn: release is idempotent: a second call does not end the turn that came next', async () => {
  const { t } = turns()
  const a = take(t); await settle()
  const b = take(t), c = take(t)
  a.state.turn!.release(); await settle()
  assert.ok(b.state.turn)
  a.state.turn!.release(); a.state.turn!.release(); await settle()
  assert.equal(c.state.turn, undefined, 'a stale release must not let the third in')
  b.state.turn!.release(); await settle()
  assert.ok(c.state.turn)
})

test('siteTurn: a turn not released within 5 minutes is released by force and a warning is logged; a release before that cancels it', async () => {
  const { t, clock, logs } = turns()
  const a = take(t); await settle()
  const b = take(t)
  await clock.advance(59_999)
  await clock.advance(1)
  assert.equal(b.state.error?.code, 'SITE_BUSY', 'the waiter behind a stuck turn gives up after 60 s')
  await clock.advance(300_000 - 60_000 - 30_000)
  const c = take(t)
  await clock.advance(29_999)
  assert.equal(c.state.turn, undefined)
  assert.equal(logs.length, 0)
  await clock.advance(1)
  assert.ok(c.state.turn, 'forced release at 5 minutes lets the next in')
  assert.equal(logs.length, 1)
  assert.match(logs[0]!, /zhihu.*work.*5 minutes/)
  a.state.turn!.release(); c.state.turn!.release(); await settle()
  assert.equal(logs.length, 1, 'releasing the forced turn later changes nothing')
  // A turn released in time is never forced.
  const d = take(t, 'home'); await settle(); d.state.turn!.release()
  await clock.advance(300_000 + 1000)
  assert.equal(logs.length, 1)
})

test('siteTurn: waiting more than 60 s rejects with SITE_BUSY and a Chinese message; the queue stays consistent', async () => {
  const { t, clock, events } = turns()
  const a = take(t); await settle()
  const b = take(t, 'work', 'zhihu'); await settle()
  const c = take(t, 'work', 'zhihu')
  await clock.advance(59_999); assert.equal(b.state.error, undefined)
  await clock.advance(1)
  assert.equal(b.state.error.code, 'SITE_BUSY')
  assert.equal(b.state.error.message, '同一站点（zhihu，profile WORK）的搜索在排队，等了 60 秒仍没轮到')
  assert.equal(c.state.error?.code, 'SITE_BUSY', 'every waiter has its own 60 s')
  const d = take(t); await settle()
  a.state.turn!.release(); await settle()
  assert.ok(d.state.turn, 'the abandoned waiters are gone from the queue')
  assert.equal(b.state.turn, undefined)
  assert.deepEqual(events.filter(e => e.startsWith('start')).length, 2)
  // A spacing longer than 60 s is a SITE_BUSY too.
  const long = turns({ minIntervalMs: 120_000, maxIntervalMs: 120_000 })
  const l1 = take(long.t); await settle(); l1.state.turn!.release()
  const l2 = take(long.t); await long.clock.advance(60_000)
  assert.equal(l2.state.error?.code, 'SITE_BUSY')
  assert.equal(long.clock.pending(), 0, 'no timer is left behind')
})

test('siteTurn: an aborted signal rejects with an AbortError and leaves the queue consistent; an already aborted one never queues', async () => {
  const { t, clock } = turns({ minIntervalMs: 5000, maxIntervalMs: 5000 })
  const a = take(t); await settle()
  const control = new AbortController()
  const b = take(t, 'work', 'zhihu', control.signal)
  const c = take(t); await settle()
  control.abort(); await settle()
  assert.equal(b.state.error.name, 'AbortError')
  a.state.turn!.release(); await settle()
  await clock.advance(5000)
  assert.ok(c.state.turn, 'the one behind the aborted waiter still gets its turn, after the spacing')
  assert.equal(c.state.turn!.waitedMs, 5000)
  const gone = new AbortController(); gone.abort()
  const d = take(t, 'work', 'zhihu', gone.signal); await settle()
  assert.equal(d.state.error.name, 'AbortError')
  // Aborting the head while it waits for the spacing: the next one is considered at once.
  const more = turns({ minIntervalMs: 5000, maxIntervalMs: 5000 })
  const m1 = take(more.t); await settle(); m1.state.turn!.release()
  const ctl = new AbortController()
  const m2 = take(more.t, 'work', 'zhihu', ctl.signal), m3 = take(more.t); await settle()
  ctl.abort(); await settle()
  assert.equal(m2.state.error.name, 'AbortError')
  await more.clock.advance(5000)
  assert.ok(m3.state.turn)
  m3.state.turn!.release()
  assert.equal(more.clock.pending(), 0, 'no timer is left behind')
})

test('siteTurn: the service refuses a call without a platform and a profile, and a service that is closing rejects waiting and new turns', async () => {
  const t = rig()
  await assert.rejects(t.svc.siteTurn({ platform: '', profile: 'work' }), TypeError)
  await assert.rejects(t.svc.siteTurn(undefined as never), TypeError)
  const held = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' })
  const waiting = t.svc.siteTurn({ platform: 'zhihu', profile: 'work' })
  await t.svc.close()
  await assert.rejects(waiting, /has been closed/)
  // The service works again afterwards, the spacing still counts, and the turn of before the close ends nothing.
  const closing = t.svc.close()
  await assert.rejects(t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }), /has been closed/)
  await closing
  let next: any, behind: any
  void t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }).then(turn => { next = turn })
  await t.clock.advance(1999); assert.equal(next, undefined)
  await t.clock.advance(1); assert.ok(next)
  void t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }).then(turn => { behind = turn })
  held.release()
  await t.clock.advance(10_000); assert.equal(behind, undefined, 'a stale release does not end the turn in progress')
  next.release()
  await settle(); assert.ok(behind)
  behind.release()
  await t.svc.close()
})

// -- warm tabs -------------------------------------------------------------------------------------------------------

test('warm tabs: after idleSeconds without a turn the session is released through the daemon with the profile\'s contextId', async () => {
  const t = rig({ settings: { warmTabs: { enabled: true, idleSeconds: 60 } } })
  const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); turn.release()
  await t.clock.advance(59_999); assert.deepEqual(t.posts, [])
  await t.clock.advance(1)
  assert.equal(t.posts.length, 1)
  const post = t.posts[0]!
  assert.equal(post.url, 'http://127.0.0.1:19825/command')
  assert.equal(post.headers['X-OpenCLI'], '1')
  assert.match(post.body.id, /^cmd_dshb_release_\d+/)
  assert.deepEqual({ ...post.body, id: undefined }, { id: undefined, action: 'close-window', contextId: 'ctx-1', session: 'site:zhihu', surface: 'adapter', siteSession: 'persistent', windowMode: 'background', timeout: 10 })
  await t.clock.advance(600_000); assert.equal(t.posts.length, 1, 'released once')
  // The default is 300 seconds.
  const d = rig()
  const dt = await d.svc.siteTurn({ platform: 'weibo', profile: 'home' }); dt.release()
  await d.clock.advance(299_999); assert.equal(d.posts.length, 0)
  await d.clock.advance(1); assert.equal(d.posts.length, 1)
})

test('warm tabs: contextId is left out when it cannot be told; a site-name hook decides the session name', async () => {
  const t = rig({ settings: { warmTabs: { idleSeconds: 30 } }, aliases: { aliases: {} }, daemon: { profiles: [{ contextId: 'a', extensionConnected: true }, { contextId: 'b', extensionConnected: true }] } })
  const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: 'home' }); turn.release()
  await t.clock.advance(30_000)
  assert.equal(t.posts.length, 1)
  assert.equal('contextId' in t.posts[0]!.body, false, 'the default profile with two connected and no default recorded')
  const down = rig({ settings: { warmTabs: { idleSeconds: 30 } }, daemon: 'down' })
  const dt = await down.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); dt.release()
  await down.clock.advance(30_000)
  assert.deepEqual(down.posts.map(p => p.body.contextId), ['ctx-1'], 'a named profile needs no daemon to be told')
})

/** Lets a test change the login profiles (and the aliases) under a running service. */
function rebind(t: Rig, change: (profiles: Record<string, any>) => Record<string, any>) {
  const config = (t.svc as any).config
  const login = config.login.current()
  config.login = { current: () => ({ ...login, profiles: change(login.profiles) }) }
}

test('warm tabs: a tab is released in the Chrome profile it was opened in, also when the login profile points elsewhere by then', async () => {
  const t = rig({ settings: { warmTabs: { idleSeconds: 60 } } })
  const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' })
  rebind(t, profiles => ({ ...profiles, work: { ...profiles.work, opencliProfile: 'lab' } }))
  turn.release()
  // A search in the new Chrome profile meanwhile: a tab of its own, with its own idle time.
  await t.clock.advance(30_000)
  const next = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); next.release()
  await t.clock.advance(30_000)
  assert.deepEqual(t.posts.map(p => p.body.contextId), ['ctx-1'])
  await t.clock.advance(30_000)
  assert.deepEqual(t.posts.map(p => p.body.contextId), ['ctx-1', 'ctx-3'])
  // The same on close, and for the default Chrome profile when the recorded default changes.
  const aliases: any = { aliases: {}, defaultContextId: 'ctx-2' }
  const d = rig({ profiles: {}, aliases })
  const used = await d.svc.siteTurn({ platform: 'zhihu', profile: '@default' }); used.release()
  aliases.defaultContextId = 'ctx-3'
  await d.svc.close()
  assert.deepEqual(d.posts.map(p => p.body.contextId), ['ctx-2'])
})

test('warm tabs: a turn for a login profile that does not exist holds no tab', async () => {
  const t = rig()
  const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: 'ghost' }); turn.release()
  await t.svc.close()
  assert.deepEqual(t.posts, [])
})

test('warm tabs: two names for one Chrome profile hold one tab: it is released when the last of them is idle', async () => {
  const t = rig({ settings: { warmTabs: { idleSeconds: 60 } } })
  const first = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); first.release()
  rebind(t, profiles => ({ ...profiles, work: { ...profiles.work, opencliProfile: 'ctx-1' } }))
  await t.clock.advance(50_000)
  const second = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' })
  await t.clock.advance(50_000)
  assert.deepEqual(t.posts, [], 'in use under the other name')
  second.release()
  await t.clock.advance(60_000)
  assert.deepEqual(t.posts.map(p => p.body.contextId), ['ctx-1'])
})

test('warm tabs: a turn in progress is never released, a new turn restarts the idle time, and each session has its own timer', async () => {
  const t = rig({ settings: { warmTabs: { idleSeconds: 60 } } })
  const first = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); first.release()
  const other = await t.svc.siteTurn({ platform: 'zhihu', profile: 'home' }); other.release()
  await t.clock.advance(40_000)
  const second = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' })   // starts at 40 s (spacing 2 s already passed)
  await t.clock.advance(100_000)
  assert.deepEqual(t.posts.map(p => p.body.contextId), ['ctx-2'], 'only the idle session went; the one in use stays')
  second.release()
  await t.clock.advance(59_999); assert.equal(t.posts.length, 1)
  await t.clock.advance(1); assert.deepEqual(t.posts.map(p => p.body.contextId), ['ctx-2', 'ctx-1'])
})

test('warm tabs: close() releases every session that was used, even before it was idle, and only those; a second close sends nothing', async () => {
  const t = rig()
  const a = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); a.release()
  const b = await t.svc.siteTurn({ platform: 'weibo', profile: 'home' })    // still in progress
  await t.svc.close()
  assert.deepEqual(t.posts.map(p => p.body.session).sort(), ['site:weibo', 'site:zhihu'])
  await t.svc.close()
  assert.equal(t.posts.length, 2)
  b.release()
  const unused = rig(); await unused.svc.close(); assert.deepEqual(unused.posts, [], 'nothing was used: nothing to release')
})

test('warm tabs: the default Chrome profile is asked for once the turn is over when nothing told it before; a turn that starts meanwhile keeps its tab', async () => {
  const t = rig({ profiles: {}, aliases: { aliases: {} }, settings: { warmTabs: { idleSeconds: 30 } } })
  let answer!: () => void
  const daemon = (t.svc as any).login.daemon
  daemon.read = () => new Promise(done => { answer = () => done({ profiles: [{ contextId: 'only', extensionConnected: true }] }) })
  const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: '@default' }); turn.release()
  const idle = t.clock.advance(30_000)
  await settle()
  const next = await t.svc.siteTurn({ platform: 'zhihu', profile: '@default' })
  answer(); await idle
  assert.deepEqual(t.posts, [], 'the tab is in use again')
  next.release()
  await t.clock.advance(30_000)
  assert.deepEqual(t.posts.map(p => p.body.contextId), ['only'])
})

test('warm tabs: switching warm tabs off does not close a tab in use; the tab of a login profile that was removed is released where it was opened', async () => {
  const settings: Record<string, unknown> = { warmTabs: { enabled: true, idleSeconds: 30 } }
  const t = rig({ settings })
  const config = (t.svc as any).config
  const routing = config.routing.current()
  let warm = { ...routing.warm }
  config.routing = { current: () => ({ ...routing, warm }) }
  const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); turn.release()
  await t.clock.advance(5_000)
  warm = { ...warm, enabled: false }
  const next = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' })
  await t.clock.advance(60_000); assert.deepEqual(t.posts, [], 'in use')
  next.release()
  rebind(t, profiles => ({ home: profiles.home }))
  await t.clock.advance(60_000); assert.deepEqual(t.posts.map(p => p.body.contextId), ['ctx-1'])
})

test('warm tabs: a failing release (refused, rejected) is logged and never thrown', async () => {
  for (const postFails of ['reject', 'refuse'] as const) {
    const t = rig({ postFails, settings: { warmTabs: { idleSeconds: 30 } } })
    const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); turn.release()
    await t.clock.advance(30_000)
    assert.equal(t.posts.length, 1)
    assert.equal(t.logs.length, 1, postFails)
    assert.match(t.logs[0]!, /zhihu/)
    await assert.doesNotReject(t.svc.close())
  }
})

test('warm tabs: nothing is released when warmTabs is off or OpenCLI (or the service) is off', async () => {
  for (const off of [{ settings: { warmTabs: { enabled: false } } }, { opencli: false }, { enabled: false }]) {
    const t = rig({ ...off, ...'settings' in off ? { settings: { warmTabs: { enabled: false, idleSeconds: 30 } } } : {} })
    const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); turn.release()
    await t.clock.advance(3_600_000)
    await t.svc.close()
    assert.deepEqual(t.posts, [], JSON.stringify(off))
  }
  // OpenCLI switched off after the turn: the release is dropped when it is due.
  const live = rig({ settings: { warmTabs: { idleSeconds: 30 } } })
  const turn = await live.svc.siteTurn({ platform: 'zhihu', profile: 'work' }); turn.release()
  ;(live.svc as any).config.opencliEnabled = false
  await live.clock.advance(30_000)
  assert.deepEqual(live.posts, [])
})

test('loginProfiles: strategyPlatforms lists the platforms whose strategy names the profile (minus its own, sorted) and their status rows are shown', async () => {
  const t = rig({ settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['lab', 'work'] }, weibo: { mode: 'fixed', profiles: ['work'] }, bilibili: { mode: 'failover', profiles: ['home', 'lab'] } } } })
  const report = (profile: string, platform: string) => t.svc.reportLoginOutcome({ profile, platform, action: 'search', outcome: 'needs_login' })
  report('lab', 'zhihu'); report('lab', 'unrelated'); report('work', 'zhihu'); report('lab', 'bilibili')
  const view = await t.svc.loginProfiles()
  const of = (id: string) => view.profiles.find(p => p.id === id)!
  assert.deepEqual(of('lab').platforms, ['bilibili'], 'platforms stays the user\'s assignment')
  assert.deepEqual(of('lab').strategyPlatforms, ['zhihu'], 'bilibili is already listed; weibo does not name lab')
  assert.deepEqual(of('lab').status.map(r => r.platform), ['bilibili', 'zhihu'], 'the row of a strategy platform is shown, an unrelated one is not')
  assert.deepEqual(of('work').strategyPlatforms, [], 'zhihu and weibo are both in work\'s own platforms')
  assert.deepEqual(of('home').strategyPlatforms, ['bilibili'])
  assert.deepEqual((await rig().svc.loginProfiles()).profiles.map(p => p.strategyPlatforms), [[], [], []], 'no strategy: empty')
})

// -- the implicit candidate (no login profile serves the platform) ---------------------------------------------------

const IMPLICIT = [{ id: '@default', label: 'OpenCLI 默认', implicit: true }]
const noDefault = { defaultLoginProfile: undefined }

test('loginPlan: no profiles, or none for the platform and no default, gives one implicit candidate with warm on', { timeout: 20_000 }, async () => {
  for (const t of [rig({ profiles: {} }), rig({ profiles: undefined, settings: noDefault }), rig({ settings: noDefault })]) {
    const plan = await warmPlan(t, { platform: 'nothing-here' })
    assert.deepEqual(plan.candidates, IMPLICIT)
    assert.equal(plan.mode, 'single')
    assert.equal(plan.warm, true)
    assert.deepEqual(plan.scope, { source: 'none', profiles: [] })
    assert.equal('opencliProfile' in plan.candidates[0]!, false)
    assert.equal('skip' in plan.candidates[0]!, false)
    assert.equal('probe' in plan.candidates[0]!, false)
  }
  assert.equal((await warmPlan(rig({ profiles: {}, settings: { warmTabs: { enabled: false } } }), { platform: 'zhihu' })).warm, false, 'warm stays what warmTabs says')
})

test('loginPlan: a profile for the platform, a default profile or a strategy means no implicit candidate', { timeout: 20_000 }, async () => {
  const t = rig({ settings: noDefault })
  assert.deepEqual(ids2(await warmPlan(t, { platform: 'weibo' })), ['work'])
  assert.deepEqual(ids2(await warmPlan(rig(), { platform: 'unlisted' })), ['home'], 'the default profile serves it')
  const s = rig({ settings: { ...noDefault, loginStrategies: { unlisted: { mode: 'failover', profiles: ['lab', 'home'] } } } })
  assert.deepEqual(ids2(await warmPlan(s, { platform: 'unlisted' })), ['lab', 'home'])
})

test('loginPlan: a scope in effect gives no implicit candidate, from the user or from the model', { timeout: 20_000 }, async () => {
  const user = rig({ settings: { ...noDefault, loginScope: ['lab'] } })
  const plan = await warmPlan(user, { platform: 'zhihu' })
  assert.deepEqual(ids2(plan), ['lab'])
  assert.equal(plan.candidates.some(c => c.implicit), false)
  const model = rig({ settings: noDefault })
  const modelPlan = await warmPlan(model, { platform: 'nothing-here', scope: ['home'] })
  assert.deepEqual(ids2(modelPlan), ['home'])
  // Pure rule: scope profiles present and nothing matching the base order is never implicit.
  const profiles = resolveLoginProfiles(two, undefined)
  const routing = resolveLoginRouting({ scope: ['lab'] }, ids)
  const pure = buildLoginPlan({ profiles, routing, platform: 'nothing-here', connected: () => 'unknown', lastSearch: () => undefined, now: 0 })
  assert.equal(pure.candidates.some(c => c.implicit), false)
})

test('loginPlan: a scope in which no profile exists any more stops the search: one candidate that is skipped, never the default', { timeout: 20_000 }, async () => {
  const strategies = { zhihu: { mode: 'failover', profiles: ['home', 'work'] }, weibo: { mode: 'fixed', profiles: ['work'] } }
  const cases: [string, Rig, string[] | undefined, 'user' | 'model'][] = [
    ['the user\'s scope', rig({ settings: { loginScope: ['ghost', 'old'], loginStrategies: strategies } }), undefined, 'user'],
    ['the user\'s scope beside one of the model that exists', rig({ settings: { loginScope: ['ghost', 'old'], loginStrategies: strategies } }), ['home'], 'user'],
    ['the model\'s scope', rig({ settings: { loginStrategies: strategies } }), ['ghost', 'old'], 'model'],
    ['no login profile at all', rig({ profiles: {}, settings: { loginScope: ['ghost', 'old'] } }), undefined, 'user'],
  ]
  for (const [what, t, scope, source] of cases) for (const platform of ['zhihu', 'weibo', 'bilibili']) {
    const plan = await warmPlan(t, { platform, ...scope ? { scope } : {} })
    assert.deepEqual(plan.candidates, [{ id: 'ghost', label: 'ghost、old（登录范围里的这些 profile 不存在，请改 loginScope）', missing: true, skip: { reason: 'disconnected' } }], `${what}, ${platform}`)
    assert.deepEqual([plan.scope.source, plan.scope.profiles], [source, ['ghost', 'old']], what)
    assert.match(plan.note!, /ghost、old/)
    const help = t.svc.loginHelp({ profile: 'ghost', platform })
    assert.notEqual(help.profile?.id, 'ghost')
  }
  // The id has to be one that callers accept, whatever was written in the settings.
  const odd = await warmPlan(rig({ settings: { loginScope: ['Not An Id'] } }), { platform: 'zhihu' })
  assert.match(odd.candidates[0]!.id, /^[a-z0-9_-]{1,32}$/)
  assert.deepEqual([odd.candidates.length, odd.candidates[0]!.skip], [1, { reason: 'disconnected' }])
  // One that exists is enough to go on.
  assert.deepEqual(ids2(await warmPlan(rig({ settings: { loginScope: ['ghost', 'lab'] } }), { platform: 'zhihu' })), ['lab'])
})

test('loginPlan: settings that change while the daemon is asked apply to the plan that comes out', { timeout: 20_000 }, async () => {
  const t = rig({ settings: { loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] } } } })
  const { config, daemon } = (t.svc as any).login
  let answer!: () => void
  const read = daemon.read.bind(daemon)
  daemon.read = async () => { await new Promise<void>(resolve => { answer = resolve }); return read() }
  const during = async (change: () => void) => { const plan = warmPlan(t, { platform: 'zhihu' }); await settle(); change(); answer(); return plan }
  const routing = config.routing.current()
  const scoped = await during(() => { config.routing = { current: () => ({ ...routing, scope: ['home'] }) } })
  assert.deepEqual([ids2(scoped), scoped.scope.source], [['home'], 'user'])
  const login = config.login.current()
  const removed = await during(() => { config.routing = { current: () => routing }; config.login = { current: () => ({ ...login, profiles: { work: login.profiles.work, home: { ...login.profiles.home, label: 'New name' } } }) } })
  assert.equal(removed.candidates.find(c => c.id === 'home')!.label, 'New name')
  const off = await during(() => { config.opencliEnabled = false })
  assert.deepEqual([off.warm, off.candidates.some(c => c.probe)], [false, false])
})

test('loginPlan: the implicit candidate is not probed, even when a quick check could be asked for', { timeout: 20_000 }, async () => {
  const t = rig({ profiles: {} })
  assert.deepEqual((await warmPlan(t, { platform: 'zhihu' })).candidates, IMPLICIT)
  assert.equal(t.posts.length, 0)
})

test('loginPlan: with OpenCLI off the implicit candidate is still listed, the plan asks for no kept tab, and nothing is released', { timeout: 20_000 }, async () => {
  const t = rig({ profiles: {}, opencli: false, settings: { warmTabs: { idleSeconds: 30 } } })
  const plan = await t.svc.loginPlan({ platform: 'zhihu' })
  assert.deepEqual(plan.candidates, IMPLICIT)
  assert.equal(plan.warm, false, 'a persistent session would never be released: it is not asked for')
  const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: '@default' }); turn.release()
  await t.clock.advance(3_600_000); await t.svc.close()
  assert.deepEqual(t.posts, [])
})

test('siteTurn: "@default" queues one at a time and is spaced by the platform\'s siteRates, apart from the other profiles', { timeout: 20_000 }, async () => {
  const t = rig({ profiles: {}, random: () => 0, settings: { siteRates: { zhihu: { minIntervalMs: 5000, maxIntervalMs: 5000 } } } })
  const a = await t.svc.siteTurn({ platform: 'zhihu', profile: '@default' })
  let b: any; void t.svc.siteTurn({ platform: 'zhihu', profile: '@default' }).then(turn => { b = turn })
  let other: any; void t.svc.siteTurn({ platform: 'zhihu', profile: 'work' }).then(turn => { other = turn })
  await settle()
  assert.equal(b, undefined, 'queued behind the first turn')
  assert.ok(other, 'another profile has its own queue')
  a.release(); await settle()
  assert.equal(b, undefined, 'spaced')
  await t.clock.advance(4999); assert.equal(b, undefined)
  await t.clock.advance(1); assert.equal(b.waitedMs, 5000)
  b.release()
  other.release()
  await t.svc.close()
})

test('warm tabs: "@default" is released with the default contextId, or without one when none is known', { timeout: 20_000 }, async () => {
  const t = rig({ profiles: {}, settings: { warmTabs: { enabled: true, idleSeconds: 60 } } })
  const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: '@default' }); turn.release()
  await t.clock.advance(60_000)
  assert.equal(t.posts.length, 1)
  assert.deepEqual({ ...t.posts[0]!.body, id: undefined }, { id: undefined, action: 'close-window', contextId: 'ctx-2', session: 'site:zhihu', surface: 'adapter', siteSession: 'persistent', windowMode: 'background', timeout: 10 })
  const unknown = rig({ profiles: {}, settings: { warmTabs: { idleSeconds: 30 } }, aliases: { aliases: {} }, daemon: { profiles: [{ contextId: 'a', extensionConnected: true }, { contextId: 'b', extensionConnected: true }] } })
  const u = await unknown.svc.siteTurn({ platform: 'zhihu', profile: '@default' }); u.release()
  await unknown.clock.advance(30_000)
  assert.equal(unknown.posts.length, 1)
  assert.equal('contextId' in unknown.posts[0]!.body, false)
  const down = rig({ profiles: {}, settings: { warmTabs: { idleSeconds: 30 } }, daemon: 'down' })
  const d = await down.svc.siteTurn({ platform: 'zhihu', profile: '@default' }); d.release()
  await down.clock.advance(30_000)
  assert.deepEqual(down.posts.map(p => p.body.contextId), ['ctx-2'], 'the recorded default, also when the daemon does not answer')
  // close() releases a kept "@default" session as well.
  const closing = rig({ profiles: {} })
  const c = await closing.svc.siteTurn({ platform: 'weibo', profile: '@default' }); c.release()
  await closing.svc.close()
  assert.equal(closing.posts.length, 1)
  assert.equal(closing.posts[0]!.body.session, 'site:weibo')
})

test('"@default" is refused by probe, report, check, help and openLogin, writes no status row and is not listed by loginProfiles', { timeout: 20_000 }, async () => {
  for (const profiles of [{}, two] as const) {
    const t = rig({ profiles, settings: noDefault })
    const probe = await t.svc.loginProbe({ profile: '@default', platform: 'zhihu' })
    assert.equal(probe.result, 'error')
    t.svc.reportLoginOutcome({ profile: '@default', platform: 'zhihu', action: 'search', outcome: 'needs_login' })
    t.svc.reportLoginOutcome({ profile: '@default', platform: 'zhihu', action: 'search', outcome: 'ok' })
    const check = await t.svc.loginCheck({ profile: '@default', platform: 'zhihu' })
    assert.equal(check.result, 'refused')
    const open = await (t.svc as any)[CARD_OPEN_LOGIN]({ profile: '@default', platform: 'zhihu' })
    assert.equal(open.result, 'refused')
    const help = t.svc.loginHelp({ profile: '@default', platform: 'nothing-here' })
    assert.equal(help.profile, undefined, 'no profile is named in the help')
    assert.equal(help.canOpenLogin, false)
    const view = await t.svc.loginProfiles()
    assert.equal(view.profiles.some(p => p.id === '@default'), false)
    assert.equal(JSON.stringify(view).includes('@default'), false)
    assert.deepEqual(t.posts, [], 'nothing was sent to the daemon')
    // A planned-and-used implicit candidate leaves no row either.
    const turn = await t.svc.siteTurn({ platform: 'zhihu', profile: '@default' }); turn.release()
    await t.svc.close()
    const file = (t.svc as any).config.loginStatusFile as string
    assert.equal(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').includes('@default') : false, false)
  }
})

test('loginHelp: with no profile serving the platform it names no profile (the implicit candidate is not one)', { timeout: 20_000 }, () => {
  const t = rig({ profiles: {} })
  assert.equal(t.svc.loginHelp({ platform: 'zhihu' }).profile, undefined)
})
