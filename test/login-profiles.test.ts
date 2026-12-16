/**
 * OpenCLI login profiles, server side: the configuration rules, the profile lookup per platform, the status store, the
 * daemon connectivity read and the user-triggered check. Everything is stubbed: no OpenCLI process, no daemon, no
 * browser and no network.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveConfig } from '../src/config.ts'
import { BrowserService } from '../src/browser-service.ts'
import { pickLoginProfile, resolveLoginProfiles } from '../src/login-profiles.ts'
import { LoginStatusStore } from '../src/login-status.ts'
import { DaemonReader, connectivityOf, parseDaemonStatus, readAliasFile, resolveContextId } from '../src/login-connectivity.ts'
import { interpretWhoami } from '../src/login-check.ts'
import { ALL_BROWSER_ACTION_NAMES } from '../src/freedom.ts'
import { AutomationAssetStore, resolveAutomationAssetPolicy } from '../src/automation-assets.ts'
import { registerAutomationAssetRpc } from '../src/automation-assets-rpc.ts'
import { connectionContext } from './rpc-fixture.ts'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-login-'))

const two = {
  work: { label: 'Work', opencliProfile: 'work', platforms: ['zhihu', 'weibo'] },
  home: { label: 'Home', platforms: ['zhihu', 'xiaohongshu'] },
}

// -- configuration ---------------------------------------------------------------------------------------------------

test('login profiles: valid entries are kept, ids and platforms are checked, duplicates collapse, and nothing throws', () => {
  const r = resolveLoginProfiles({ ...two, 'Bad Id': { label: 'x' }, up: { label: 'U', platforms: ['Zhihu'] }, nolabel: { platforms: [] }, longlabel: { label: 'x'.repeat(41) }, dash: { label: 'D', opencliProfile: '-evil' }, space: { label: 'S', opencliProfile: 'a b' }, str: 'nope', dup: { label: 'Dup', platforms: ['a', 'a', 'b'] } }, undefined)
  assert.deepEqual(Object.keys(r.profiles).sort(), ['dup', 'home', 'work'])
  assert.deepEqual(r.profiles.dup!.platforms, ['a', 'b'])
  assert.equal(r.profiles.home!.opencliProfile, undefined)
  assert.equal(r.warnings.length, 7, r.warnings.join('\n'))
  assert.match(r.warnings.join('\n'), /loginProfiles\.up/)
  assert.deepEqual(resolveLoginProfiles(undefined, undefined), { profiles: {}, warnings: [] })
  assert.equal(resolveLoginProfiles('garbage', undefined).warnings.length, 1)
  // opencliProfile is trimmed; an empty one means OpenCLI's own default.
  const trimmed = resolveLoginProfiles({ a: { label: 'A', opencliProfile: '  main ' }, b: { label: 'B', opencliProfile: '  ' } }, undefined)
  assert.equal(trimmed.profiles.a!.opencliProfile, 'main')
  assert.equal(trimmed.profiles.b!.opencliProfile, undefined)
})

test('login profiles: a profile id is lowercase letters, digits, - and _ (1 to 32); anything else is dropped', () => {
  const r = resolveLoginProfiles({ Work: { label: 'W' }, 'a b': { label: 'x' }, ['x'.repeat(33)]: { label: 'x' }, 'ok_1-2': { label: 'ok' } }, undefined)
  assert.deepEqual(Object.keys(r.profiles), ['ok_1-2'])
  assert.equal(r.warnings.length, 3)
})

test('login profiles: at most 16 profiles and 50 platforms per profile', () => {
  const many = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`p${String(i).padStart(2, '0')}`, { label: 'P' }]))
  const r = resolveLoginProfiles(many, undefined)
  assert.equal(Object.keys(r.profiles).length, 16)
  assert.equal(r.warnings.length, 2)
  const platforms = Array.from({ length: 51 }, (_, i) => `s${i}`)
  assert.equal(Object.keys(resolveLoginProfiles({ a: { label: 'A', platforms: platforms.slice(0, 50) }, b: { label: 'B', platforms } }, undefined).profiles).join(), 'a')
})

test('login profiles: the default must name an existing profile; the only profile is the default', () => {
  assert.equal(resolveLoginProfiles(two, 'home').defaultProfile, 'home')
  const missing = resolveLoginProfiles(two, 'ghost')
  assert.equal(missing.defaultProfile, undefined)
  assert.match(missing.warnings.join(), /defaultLoginProfile/)
  const only = resolveLoginProfiles({ work: two.work }, undefined)
  assert.equal(only.defaultProfile, 'work')
  assert.equal(resolveLoginProfiles({ work: two.work }, 'ghost').defaultProfile, 'work')
  assert.equal(resolveLoginProfiles({}, 'work').defaultProfile, undefined)
})

test('resolveConfig: the feature is off by default, warnings reach configWarnings, and a live edit is read at call time', () => {
  const off = resolveConfig({ browserDataDir: tmp() } as never)
  assert.deepEqual(off.login.current().profiles, {})
  assert.equal(off.loginStatusFile.endsWith('login-status.json'), true)
  assert.deepEqual(off.configWarnings, [])
  const brand = Symbol.for('cosmokit.volatile.write')
  let live: unknown = { work: two.work }
  const handle = { [brand]: () => {}, get: () => live }
  const config = resolveConfig({ browserDataDir: tmp(), loginProfiles: handle, defaultLoginProfile: { [brand]: () => {}, get: () => undefined }, } as never)
  assert.equal(config.login.current().defaultProfile, 'work')
  live = { work: two.work, home: two.home, bad: { label: '' } }
  assert.deepEqual(Object.keys(config.login.current().profiles), ['home', 'work'])
  assert.equal(config.login.current().warnings.length, 1, 'a live edit with a bad entry is reported')
  const bad = resolveConfig({ browserDataDir: tmp(), loginProfiles: { x: { label: '' } } } as never)
  assert.equal(bad.configWarnings.length, 1)
})

// -- lookup per platform ---------------------------------------------------------------------------------------------

test('loginProfileFor: one listing profile wins; several give the default if among them, else the first by id; none gives the default', () => {
  const r = resolveLoginProfiles({ ...two, other: { label: 'O', platforms: ['bilibili'] } }, 'other')
  assert.equal(pickLoginProfile(r, 'weibo')!.id, 'work', 'exactly one profile lists it')
  assert.equal(pickLoginProfile(r, 'xiaohongshu')!.id, 'home')
  assert.equal(pickLoginProfile(r, 'zhihu')!.id, 'home', 'several list it and the default is not among them: first by id')
  assert.equal(pickLoginProfile(resolveLoginProfiles(two, 'work'), 'zhihu')!.id, 'work', 'several list it and the default is among them')
  assert.equal(pickLoginProfile(r, 'unlisted')!.id, 'other', 'none lists it: the default')
  assert.equal(pickLoginProfile(resolveLoginProfiles(two, undefined), 'unlisted'), undefined, 'no default and nothing listed')
  assert.equal(pickLoginProfile(resolveLoginProfiles({}, undefined), 'zhihu'), undefined, 'no profiles configured')
  assert.deepEqual(pickLoginProfile(r, 'weibo'), { id: 'work', label: 'Work', opencliProfile: 'work' })
  assert.deepEqual(pickLoginProfile(r, 'xiaohongshu'), { id: 'home', label: 'Home' }, 'no opencliProfile key when none is set')
})

// -- status store ----------------------------------------------------------------------------------------------------

function store(extra: Partial<ConstructorParameters<typeof LoginStatusStore>[0]> = {}) {
  const dir = tmp()
  let clock = Date.parse('2026-12-01T10:00:00Z')
  const logs: string[] = []
  const make = () => new LoginStatusStore({ file: path.join(dir, 'login-status.json'), now: () => new Date(clock += 1000), log: m => logs.push(m), delayMs: 0, ...extra })
  return { dir, file: path.join(dir, 'login-status.json'), make, logs }
}
const rep = (s: LoginStatusStore, outcome: any, code?: string) => s.report({ profile: 'work', platform: 'zhihu', action: 'search', outcome, ...code ? { code } : {} })
const row = (s: LoginStatusStore) => s.rowsFor('work').find(r => r.platform === 'zhihu')!

test('status store: every outcome moves the state the way the rules say', () => {
  const s = store().make()
  rep(s, 'ok'); assert.equal(row(s).state, 'ready'); assert.equal(row(s).evidence, 'observed'); assert.equal(row(s).lastOkAt, row(s).at)
  const okAt = row(s).at
  rep(s, 'needs_login'); assert.equal(row(s).state, 'needs_login'); assert.equal(row(s).lastOkAt, okAt, 'lastOkAt stays')
  rep(s, 'empty_unconfirmed'); assert.equal(row(s).state, 'unverified')
  rep(s, 'blocked'); assert.equal(row(s).state, 'blocked')
  rep(s, 'rate_limited', 'HTTP_429'); assert.equal(row(s).state, 'blocked', 'rate_limited keeps the previous state'); assert.equal(row(s).code, 'HTTP_429')
  rep(s, 'error', 'boom'); assert.equal(row(s).state, 'blocked'); assert.equal(row(s).code, 'boom')
  const before = row(s).at
  rep(s, 'profile_disconnected'); assert.equal(row(s).at, before, 'profile_disconnected changes no row')
  rep(s, 'ok'); assert.equal(row(s).code, undefined, 'a settled state drops the old code')
  const fresh = store().make()
  rep(fresh, 'rate_limited', 'x'); assert.equal(row(fresh).state, 'unknown', 'no previous state: unknown')
  const none = store().make()
  rep(none, 'profile_disconnected'); assert.equal(none.size(), 0, 'profile_disconnected creates no row')
})

test('status store: bad input is ignored, never thrown, and no identity text can be stored', () => {
  const s = store().make()
  for (const bad of [undefined, null, 5, {}, { profile: 'w' }, { profile: 'w', platform: 'zhihu', action: 'login', outcome: 'ok' }, { profile: 'w', platform: 'zhihu', action: 'search', outcome: 'weird' }, { profile: 1, platform: 'zhihu', action: 'search', outcome: 'ok' }]) {
    assert.doesNotThrow(() => s.report(bad as never))
  }
  assert.equal(s.size(), 0)
  s.report({ profile: 'w', platform: 'zhihu', action: 'search', outcome: 'error', code: 'user alice@example.com logged in' })
  assert.equal(s.rowsFor('w')[0]!.code, undefined, 'a code is a short token, never free text')
  assert.deepEqual(Object.keys(s.rowsFor('w')[0]!).sort(), ['action', 'at', 'evidence', 'platform', 'state'])
})

test('status store: persisted atomically as JSON, reloaded, capped by dropping the oldest rows', async () => {
  const t = store({ maxRows: 3 })
  const s = t.make()
  for (const platform of ['a', 'b', 'c', 'd', 'e']) s.report({ profile: 'work', platform, action: 'search', outcome: 'ok' })
  assert.equal(s.size(), 3)
  await s.flush()
  assert.deepEqual(fs.readdirSync(t.dir), ['login-status.json'], 'no temporary file is left')
  const stored = JSON.parse(fs.readFileSync(t.file, 'utf8'))
  assert.deepEqual(stored.rows.map((r: any) => r.platform), ['c', 'd', 'e'], 'the oldest were dropped')
  assert.deepEqual(Object.keys(stored.rows[0]).sort(), ['action', 'at', 'evidence', 'lastOkAt', 'platform', 'profile', 'state'])
  assert.deepEqual(t.make().rowsFor('work').map(r => r.platform), ['c', 'd', 'e'])
})

test('status store: a corrupt file starts empty, is kept once as .bad, and a write failure is logged, not thrown', async () => {
  const t = store()
  fs.writeFileSync(t.file, '{ not json')
  const s = t.make()
  assert.equal(s.size(), 0)
  assert.equal(fs.readFileSync(t.file + '.bad', 'utf8'), '{ not json')
  assert.equal(t.logs.length, 1)
  fs.writeFileSync(t.file, '{"rows": 5}')
  t.make()
  assert.equal(fs.readFileSync(t.file + '.bad', 'utf8'), '{ not json', 'the first .bad is kept')
  // A directory where the file should be: the write fails.
  const blocked = store()
  fs.mkdirSync(blocked.file)
  const b = blocked.make()
  rep(b, 'ok')
  await assert.doesNotReject(b.flush())
  assert.ok(blocked.logs.some(m => /could not be written/.test(m)))
  assert.equal(row(b).state, 'ready', 'still served from memory')
})

test('status store: a write keeps newer rows another process has written meanwhile, and replaces older ones', async () => {
  const t = store()
  const mine = t.make(), other = t.make()
  mine.report({ profile: 'work', platform: 'zhihu', action: 'search', outcome: 'ok' })
  mine.report({ profile: 'work', platform: 'weibo', action: 'search', outcome: 'ok' })
  other.report({ profile: 'work', platform: 'zhihu', action: 'search', outcome: 'needs_login' })
  other.report({ profile: 'work', platform: 'bilibili', action: 'search', outcome: 'ok' })
  await other.flush()
  await mine.flush()
  assert.deepEqual(t.make().rowsFor('work').map(r => [r.platform, r.state]), [['bilibili', 'ready'], ['weibo', 'ready'], ['zhihu', 'needs_login']])
  assert.equal(mine.rowsFor('work').find(r => r.platform === 'zhihu')!.state, 'needs_login')
})

test('status store: on Windows a rename onto a file that is open is tried again; elsewhere it fails at once', async () => {
  for (const [platform, tries] of [['win32', 3], ['linux', 1]] as const) {
    let calls = 0
    const t = store({ io: { platform, sleep: async () => {}, rename: (from: string, to: string) => { if (++calls < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); fs.renameSync(from, to) } } })
    const s = t.make()
    rep(s, 'ok')
    await s.flush()
    assert.equal(calls, tries)
    assert.equal(fs.existsSync(t.file), platform === 'win32')
  }
})

test('status store: writes are debounced into one', async () => {
  const t = store({ delayMs: 20 })
  const s = t.make()
  for (let i = 0; i < 5; i++) rep(s, 'ok')
  assert.equal(fs.existsSync(t.file), false)
  await new Promise(resolve => setTimeout(resolve, 80))
  await s.flush()
  assert.equal(fs.existsSync(t.file), true)
})

// -- alias resolution and connectivity ---------------------------------------------------------------------------------

test('aliases: read-only from OPENCLI_CONFIG_DIR or ~/.opencli; absence and garbage mean none', () => {
  const dir = tmp()
  assert.deepEqual(readAliasFile({ OPENCLI_CONFIG_DIR: dir } as never, '/nowhere'), { aliases: {} })
  fs.writeFileSync(path.join(dir, 'browser-profiles.json'), 'garbage')
  assert.deepEqual(readAliasFile({ OPENCLI_CONFIG_DIR: dir } as never, '/nowhere'), { aliases: {} })
  fs.writeFileSync(path.join(dir, 'browser-profiles.json'), JSON.stringify({ version: 1, aliases: { work: 'ctx-1', bad: 5 }, defaultContextId: 'ctx-2' }))
  const before = fs.readFileSync(path.join(dir, 'browser-profiles.json'), 'utf8')
  assert.deepEqual(readAliasFile({ OPENCLI_CONFIG_DIR: dir } as never, '/nowhere'), { aliases: { work: 'ctx-1' }, defaultContextId: 'ctx-2' })
  assert.equal(fs.readFileSync(path.join(dir, 'browser-profiles.json'), 'utf8'), before)
  const home = tmp(); fs.mkdirSync(path.join(home, '.opencli')); fs.writeFileSync(path.join(home, '.opencli', 'browser-profiles.json'), JSON.stringify({ aliases: { w: 'c' } }))
  assert.deepEqual(readAliasFile({} as never, home), { aliases: { w: 'c' } })
  const a = { aliases: { work: 'ctx-1' }, defaultContextId: 'ctx-2' }
  assert.equal(resolveContextId('work', a, []), 'ctx-1')
  assert.equal(resolveContextId('ctx-9', a, []), 'ctx-9', 'not an alias: taken as a contextId')
  assert.equal(resolveContextId(undefined, a, []), 'ctx-2')
  assert.equal(resolveContextId(undefined, { aliases: {} }, [{ contextId: 'only', extensionConnected: true }]), 'only', 'no recorded default: the only connected one')
  assert.equal(resolveContextId(undefined, { aliases: {} }, [{ contextId: 'a', extensionConnected: true }, { contextId: 'b', extensionConnected: true }]), undefined)
})

test('connectivity: the new /status shape, the old one, and an unreachable daemon', () => {
  const aliases = { aliases: { work: 'ctx-1' }, defaultContextId: 'ctx-2' }
  const daemon = parseDaemonStatus({ profiles: [{ contextId: 'ctx-1', extensionConnected: true, extensionVersion: '1.0.27' }, { contextId: 'ctx-2', extensionConnected: false, lastSeenAt: 'x' }, 'junk'] })!
  assert.deepEqual(connectivityOf('work', aliases, daemon), { connected: 'yes', contextId: 'ctx-1' })
  assert.deepEqual(connectivityOf(undefined, aliases, daemon), { connected: 'no', contextId: 'ctx-2' })
  assert.deepEqual(connectivityOf('ghost', aliases, daemon), { connected: 'no', contextId: 'ghost' })
  assert.deepEqual(connectivityOf('work', aliases, undefined), { connected: 'unknown' }, 'daemon unreachable')
  // Older daemon: only the top-level pair.
  const old = parseDaemonStatus({ extensionConnected: true })!
  assert.deepEqual(connectivityOf(undefined, { aliases: {} }, old), { connected: 'yes' })
  assert.deepEqual(connectivityOf('work', aliases, old), { connected: 'unknown' }, 'an old daemon cannot tell one profile from another')
  assert.deepEqual(parseDaemonStatus({ extensionConnected: false, contextId: 'c' }), [{ contextId: 'c', extensionConnected: false }])
  assert.equal(parseDaemonStatus('x'), undefined)
  assert.equal(parseDaemonStatus({}), undefined)
})

test('daemon reader: sends X-OpenCLI, caches for five seconds, and any failure is "unreadable"', async () => {
  let now = 1_000_000
  const calls: { url: string; headers: Record<string, string> }[] = []
  let mode: 'ok' | 'throw' | 'http' | 'hang' = 'ok'
  const reader = new DaemonReader({ now: () => now, timeoutMs: 30, fetch: async (url, init) => {
    calls.push({ url, headers: init.headers })
    if (mode === 'throw') throw new Error('ECONNREFUSED')
    if (mode === 'hang') return new Promise(() => {})
    return { ok: mode === 'ok', json: async () => ({ profiles: [{ contextId: 'c', extensionConnected: true }] }) }
  } })
  assert.deepEqual((await reader.read()).profiles, [{ contextId: 'c', extensionConnected: true }])
  assert.deepEqual(calls[0], { url: 'http://127.0.0.1:19825/status', headers: { 'X-OpenCLI': '1' } })
  await reader.read(); assert.equal(calls.length, 1, 'cached')
  now += 6000; mode = 'throw'
  assert.equal((await reader.read()).profiles, undefined); assert.equal(calls.length, 2)
  now += 6000; mode = 'http'; assert.equal((await reader.read()).profiles, undefined)
  now += 6000; mode = 'hang'; assert.equal((await reader.read()).profiles, undefined, 'a fetch that never answers is cut off')
})

// -- the check -------------------------------------------------------------------------------------------------------

const V1_YAML = (code: string, message: string) => `ok: false\nerror:\n  code: ${code}\n  message: ${message}\n  hint: try later\n`
const V2_JSON = (code: string, message: string, exitCode: number) => JSON.stringify({ ok: false, error: { code, message, exitCode } })
const run = (code: number, stdout = '', stderr = '', timedOut = false) => ({ code, stdout, stderr, timedOut })

test('check: the five result kinds, in the OpenCLI 1.8 (YAML on stderr) and 2.x (JSON on stdout) shapes', () => {
  // logged in
  assert.equal(interpretWhoami(run(0, JSON.stringify({ logged_in: true, name: 'secret-name' }))).kind, 'logged_in')
  assert.equal(interpretWhoami(run(0, JSON.stringify([{ logged_in: true, id: 'x' }]))).kind, 'logged_in')
  assert.equal(interpretWhoami(run(0, JSON.stringify({ ok: true, data: { logged_in: true } }))).kind, 'logged_in')
  assert.equal(interpretWhoami(run(0, JSON.stringify({ ok: true, data: [{ logged_in: true }] }))).kind, 'logged_in')
  assert.equal(interpretWhoami(run(0, JSON.stringify({ ok: true, data: { logged_in: false } }))).kind, 'logged_out')
  assert.equal(interpretWhoami(run(0, 'not json')).kind, 'error')
  // needs login
  assert.equal(interpretWhoami(run(77, '', V1_YAML('AUTH_REQUIRED', 'Not logged in'))).kind, 'needs_login')
  assert.equal(interpretWhoami(run(1, V2_JSON('AUTH_REQUIRED', 'Not logged in', 77))).kind, 'needs_login')
  assert.equal(interpretWhoami(run(77)).kind, 'needs_login', 'exit 77 alone')
  // not connected
  const nc = interpretWhoami(run(69, '', V1_YAML('BROWSER_CONNECT', 'profile "work" is not connected')))
  assert.deepEqual([nc.kind, nc.message], ['not_connected', 'profile "work" is not connected'])
  assert.equal(interpretWhoami(run(1, V2_JSON('BROWSER_CONNECT', 'Extension not connected', 69))).kind, 'not_connected')
  assert.equal(interpretWhoami(run(69)).kind, 'not_connected')
  // unsupported
  assert.equal(interpretWhoami(run(1, '', "error: unknown command 'whoami'")).kind, 'unsupported')
  assert.equal(interpretWhoami(run(2, V2_JSON('unknown_command', 'Unknown command: nosuch', 2))).kind, 'unsupported')
  assert.equal(interpretWhoami(run(2, V2_JSON('commander.unknownCommand', 'x', 2))).kind, 'unsupported')
  assert.equal(interpretWhoami(run(2, '', '')).kind, 'unsupported')
  // anything else keeps the state and carries a code
  const other = interpretWhoami(run(1, V2_JSON('SELECTOR_FAILED', 'page changed', 1)))
  assert.deepEqual([other.kind, other.code], ['error', 'SELECTOR_FAILED'])
  assert.deepEqual(interpretWhoami(run(1, '', 'something odd')), { kind: 'error', code: 'exit_1' })
  assert.deepEqual(interpretWhoami(run(-1, '', '', true)).code, 'timeout')
})

// -- the service -----------------------------------------------------------------------------------------------------

function service(opts: { profiles?: unknown; default?: string; enabled?: boolean; opencli?: boolean; daemon?: unknown; aliases?: any; strategies?: unknown } = {}) {
  const dir = tmp()
  const config = resolveConfig({ browserDataDir: dir, enabled: opts.enabled ?? true, opencliEnabled: opts.opencli ?? true, loginProfiles: 'profiles' in opts ? opts.profiles : two, ...opts.default ? { defaultLoginProfile: opts.default } : {}, ...opts.strategies ? { loginStrategies: opts.strategies } : {} } as never)
  const fetched: string[] = []
  const svc = new BrowserService(config, { login: {
    writeDelayMs: 0, log: () => {}, aliases: () => opts.aliases ?? { aliases: { work: 'ctx-1' }, defaultContextId: 'ctx-2' },
    fetch: async url => { fetched.push(url); if (opts.daemon === 'down') throw new Error('refused'); return { ok: true, json: async () => opts.daemon ?? { profiles: [{ contextId: 'ctx-1', extensionConnected: true }, { contextId: 'ctx-2', extensionConnected: false }] } } },
  } })
  const calls: { args: string[]; timeoutMs?: number }[] = []
  let answer = run(0, JSON.stringify({ logged_in: true }))
  ;(svc as any).opencli = async (args: string[], o: { timeoutMs?: number }) => { calls.push({ args, timeoutMs: o.timeoutMs }); return answer }
  return { svc, dir, fetched, calls, answer: (r: ReturnType<typeof run>) => { answer = r }, file: path.join(dir, 'login-status.json') }
}

test('service: loginProfiles shows the configured profiles with connection, default flag and the rows of listed platforms only', async () => {
  const t = service({ default: 'home' })
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'zhihu', action: 'search', outcome: 'ok' })
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'unlisted', action: 'search', outcome: 'ok' })
  const view = await t.svc.loginProfiles()
  assert.equal(view.defaultProfile, 'home')
  assert.deepEqual(view.profiles.map(p => [p.id, p.default, p.connected, p.contextId]), [['home', true, 'no', 'ctx-2'], ['work', false, 'yes', 'ctx-1']])
  assert.deepEqual(view.profiles[1]!.status.map(r => r.platform), ['zhihu'], 'a row of an unlisted platform is kept but not shown')
  assert.equal(view.profiles[1]!.status[0]!.state, 'ready')
  assert.deepEqual(t.fetched, ['http://127.0.0.1:19825/status'])
  // The daemon down: unknown.
  const down = service({ daemon: 'down' })
  assert.deepEqual((await down.svc.loginProfiles()).profiles.map(p => p.connected), ['unknown', 'unknown'])
})

test('service: with OpenCLI or the browser service off the profiles still come back, connection unknown, and the daemon is not read', async () => {
  for (const off of [{ opencli: false }, { enabled: false }]) {
    const t = service(off)
    const view = await t.svc.loginProfiles()
    assert.equal(view.profiles.length, 2)
    assert.ok(view.profiles.every(p => p.connected === 'unknown'))
    assert.deepEqual(t.fetched, [])
    assert.equal(t.svc.loginProfileFor({ platform: 'weibo' })!.id, 'work', 'the lookup is pure configuration')
  }
  assert.deepEqual(await service({ profiles: {} }).svc.loginProfiles(), { profiles: [] })
  const empty = service({ profiles: undefined })
  assert.equal(empty.svc.loginProfileFor({ platform: 'zhihu' }), undefined)
})

test('service: reportLoginOutcome is synchronous, never throws and ignores unknown profiles and bad input', async () => {
  const t = service()
  for (const bad of [undefined, null, 'x', {}, { profile: 'ghost', platform: 'zhihu', action: 'search', outcome: 'ok' }, { profile: 'work', platform: 5, action: 'search', outcome: 'ok' }, { profile: 'work', platform: 'zhihu', action: 'search', outcome: 'nope' }]) {
    assert.equal(t.svc.reportLoginOutcome(bad as never), undefined)
  }
  assert.equal((await t.svc.loginProfiles()).profiles.every(p => p.status.length === 0), true)
  await t.svc.close()
  assert.equal(fs.existsSync(t.file), false, 'nothing was recorded, nothing is written')
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'zhihu', action: 'search', outcome: 'needs_login' })
  await t.svc.close()
  assert.equal(JSON.parse(fs.readFileSync(t.file, 'utf8')).rows[0].state, 'needs_login', 'close() writes what is pending')
})

test('check: runs `opencli --profile X <platform> whoami -f json` once, governed, with a 60 s limit; ready is stored as checked and no identity leaks', async () => {
  const t = service()
  t.answer(run(0, JSON.stringify({ logged_in: true, name: 'Alice Secret', id: '12345', avatar: 'http://x' })))
  const result = await t.svc.loginCheck({ profile: 'work', platform: 'zhihu' })
  assert.deepEqual(t.calls, [{ args: ['--profile', 'work', 'zhihu', 'whoami', '-f', 'json'], timeoutMs: 60_000 }])
  assert.equal(result.ok, true)
  assert.equal(result.state, 'ready')
  assert.doesNotMatch(JSON.stringify(result), /Alice|12345|avatar/)
  const stored = (await t.svc.loginProfiles()).profiles.find(p => p.id === 'work')!.status[0]!
  assert.deepEqual([stored.state, stored.evidence, stored.lastOkAt === stored.at], ['ready', 'checked', true])
  await t.svc.close()
  assert.doesNotMatch(fs.readFileSync(t.file, 'utf8'), /Alice|12345|avatar/)
  // No opencliProfile: no --profile at all.
  await t.svc.loginCheck({ profile: 'home', platform: 'xiaohongshu' })
  assert.deepEqual(t.calls[1]!.args, ['xiaohongshu', 'whoami', '-f', 'json'])
})

test('check: needs login is stored; not connected, unsupported and refused change no row; another failure keeps the state and records a code', async () => {
  const t = service()
  const rows = async () => (await t.svc.loginProfiles()).profiles.find(p => p.id === 'work')!.status
  t.answer(run(77, '', V1_YAML('AUTH_REQUIRED', 'Not logged in')))
  const login = await t.svc.loginCheck({ profile: 'work', platform: 'zhihu' })
  assert.deepEqual([login.ok, login.state], [true, 'needs_login'])
  assert.deepEqual((await rows()).map(r => [r.state, r.evidence]), [['needs_login', 'checked']])
  const snapshot = JSON.stringify(await rows())

  t.answer(run(69, '', V1_YAML('BROWSER_CONNECT', 'profile work is not connected')))
  const nc = await t.svc.loginCheck({ profile: 'work', platform: 'weibo' })
  assert.deepEqual([nc.ok, nc.state, nc.result], [false, undefined, 'not_connected'])
  assert.match(nc.message, /"Work".*not connected/)
  assert.match(nc.message, /profile work is not connected/)
  t.answer(run(2, V2_JSON('unknown_command', 'Unknown command', 2)))
  const unsupported = await t.svc.loginCheck({ profile: 'work', platform: 'weibo' })
  assert.deepEqual([unsupported.ok, unsupported.state, unsupported.result], [false, undefined, 'unsupported'])
  assert.equal(JSON.stringify(await rows()), snapshot, 'neither wrote a row')

  t.answer(run(1, V2_JSON('SELECTOR_FAILED', 'page changed', 1)))
  const failed = await t.svc.loginCheck({ profile: 'work', platform: 'zhihu' })
  assert.deepEqual([failed.ok, failed.state], [false, undefined])
  const after = (await rows())[0]!
  assert.deepEqual([after.state, after.code], ['needs_login', 'SELECTOR_FAILED'], 'the state is kept, the code is set')

  const calls = t.calls.length
  for (const bad of [{ profile: 'ghost', platform: 'zhihu' }, { profile: 'work', platform: 'xiaohongshu' }, { profile: 'work', platform: '--help' }, { profile: 5, platform: 'zhihu' }]) {
    const refused = await t.svc.loginCheck(bad as never)
    assert.deepEqual([refused.ok, refused.result], [false, 'refused'])
  }
  assert.equal(t.calls.length, calls, 'a refused check runs nothing')
})

test('check: a platform a strategy names the profile for is checked like a listed one; a strategy for another profile does not count', { timeout: 20_000 }, async () => {
  const t = service({ strategies: { xiaohongshu: { mode: 'failover', profiles: ['work', 'home'] }, douban: { mode: 'fixed', profiles: ['home'] } } })
  const checked = await t.svc.loginCheck({ profile: 'work', platform: 'xiaohongshu' })
  assert.notEqual(checked.result, 'refused')
  assert.deepEqual(t.calls.at(-1)!.args, ['--profile', 'work', 'xiaohongshu', 'whoami', '-f', 'json'])
  const calls = t.calls.length
  assert.equal((await t.svc.loginCheck({ profile: 'work', platform: 'douban' })).result, 'refused')
  assert.equal(t.calls.length, calls)
})

test('check: a runner that throws is reported, not thrown; and there is no agent action for it', async () => {
  const t = service()
  ;(t.svc as any).opencli = async () => { throw new Error('spawn failed') }
  const result = await t.svc.loginCheck({ profile: 'work', platform: 'zhihu' })
  assert.equal(result.ok, false)
  assert.equal(ALL_BROWSER_ACTION_NAMES.some(name => /login|whoami/i.test(name)), false, 'no login action in the agent surface')
})

test('check: one that finishes after the service was closed records nothing, and the service works again', async () => {
  const t = service()
  let finish!: (r: ReturnType<typeof run>) => void
  ;(t.svc as any).opencli = () => new Promise(resolve => { finish = resolve })
  const late = t.svc.loginCheck({ profile: 'work', platform: 'zhihu' })
  await t.svc.close()
  finish(run(0, JSON.stringify({ logged_in: true })))
  const result = await late
  assert.deepEqual([result.ok, result.state, result.result], [false, undefined, 'error'])
  assert.match(result.message, /closed/)
  assert.equal((await t.svc.loginProfiles()).profiles.every(p => p.status.length === 0), true)
  await t.svc.close()
  assert.equal(fs.existsSync(t.file), false)
  ;(t.svc as any).opencli = async () => run(0, JSON.stringify({ logged_in: true }))
  assert.equal((await t.svc.loginCheck({ profile: 'work', platform: 'zhihu' })).state, 'ready')
})

// -- the card endpoints ----------------------------------------------------------------------------------------------

test('rpc: loginProfiles and loginCheck answer with the shapes the card reads', async () => {
  const t = service()
  const dir = tmp()
  const store = new AutomationAssetStore(resolveAutomationAssetPolicy({ directory: dir, persistenceMode: 'manual' }))
  let handler: any
  registerAutomationAssetRpc(connectionContext((_o, _c, h) => { handler = h; return async () => {} }), store, t.svc)
  const call = (endpoint: string, payload: unknown = {}) => handler(endpoint, payload, new AbortController().signal, { id: 'p', ctx: {}, dispose: async () => {} }) as Promise<{ ok: boolean; value?: any; error?: any }>
  const view = await call('loginProfiles')
  assert.equal(view.ok, true)
  assert.deepEqual(Object.keys(view.value.profiles[0]).sort(), ['connected', 'contextId', 'default', 'help', 'id', 'label', 'platforms', 'status', 'strategyPlatforms'])
  t.answer(run(0, JSON.stringify({ logged_in: true })))
  const ok = await call('loginCheck', { profile: 'work', platform: 'zhihu' })
  assert.deepEqual([ok.ok, ok.value.ok, ok.value.state, typeof ok.value.message], [true, true, 'ready', 'string'])
  assert.equal((await call('loginCheck', { profile: 'work' })).ok, false, 'a missing field is a bad request')
  assert.equal((await call('loginCheck', { profile: 'ghost', platform: 'zhihu' })).value.result, 'refused')
})
