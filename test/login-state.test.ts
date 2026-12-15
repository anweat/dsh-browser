/**
 * The login state of a `persistState` auth profile across sessions (issue #61), in a real headless browser against a
 * loopback fixture with made-up cookies: two sessions sharing a profile, LRU eviction, a context that lost its cookies,
 * expired entries, a failed write, and which profile a context gets when a call does not name one.
 * The pure merge rules are in auth-state.test.ts.
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BrowserService } from '../src/browser-service.ts'
import { resolveConfig } from '../src/config.ts'

type Cookie = { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: 'Lax' }
const FUTURE = Math.floor(Date.now() / 1000) + 7 * 24 * 3600
const PAST = 946_684_800
const cookie = (name: string, value = 'v', over: Partial<Cookie> = {}): Cookie => ({ name, value, domain: '127.0.0.1', path: '/', expires: FUTURE, httpOnly: true, secure: false, sameSite: 'Lax', ...over })

async function setup(t: TestContext, overrides: Record<string, unknown> = {}, initial: Cookie[] | undefined = [cookie('init')]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-login-'))
  const stateFile = path.join(dir, 'auth', 'p.json')
  fs.mkdirSync(path.dirname(stateFile))
  if (initial) fs.writeFileSync(stateFile, JSON.stringify({ cookies: initial, origins: [] }))
  // Every request: which cookies arrived. `/set?a=1` sets cookies, `/drop?a` deletes them.
  const seen: { host: string; path: string; cookies: string[] }[] = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://fixture.invalid')
    if (url.pathname === '/favicon.ico') { res.statusCode = 404; res.end(); return }
    seen.push({ host: String(req.headers.host).split(':')[0]!, path: url.pathname, cookies: String(req.headers.cookie ?? '').split('; ').filter(Boolean).sort() })
    if (url.pathname === '/set') res.setHeader('set-cookie', [...url.searchParams].map(([name, value]) => `${name}=${value}; Path=/; HttpOnly; Max-Age=600000`))
    if (url.pathname === '/drop') res.setHeader('set-cookie', [...url.searchParams.keys()].map(name => `${name}=; Path=/; Max-Age=0`))
    res.setHeader('content-type', 'text/html')
    res.end('<title>fixture</title><p>fixture</p>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const service = new BrowserService(resolveConfig({
    enabled: true, headless: true, verbose: false, autoInstall: false, snapshotDir: path.join(dir, 'snap'), browserDataDir: path.join(dir, 'data'), downloadDir: path.join(dir, 'dl'),
    authProfiles: { p: { storageStatePath: stateFile, allowedDomains: ['127.0.0.1'], persistState: true } },
    usagePolicy: { minDelayMs: 0, burst: 20 },
    ...overrides,
  } as never))
  t.after(async () => {
    await service.close().catch(() => {})
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${port}`
  return {
    dir, stateFile, service, base, other: `http://localhost:${port}`, seen,
    saved: (file = stateFile) => (JSON.parse(fs.readFileSync(file, 'utf8')).cookies as Cookie[]).map(entry => `${entry.name}=${entry.value}`).sort(),
    sent: () => seen.at(-1)!.cookies,
    open: (session: string, url: string, opts: Record<string, unknown> = { authProfile: 'p' }) => service.open(base + url, { session, ...opts }),
    close: (session: string) => service.closePage((service as any).sessions.get(session)),
    context: (session: string) => (service as any).sessions.get(session)?.context,
    profileOf: (session: string) => (service as any).sessions.get(session)?.profile?.id,
  }
}

for (const order of [['A', 'B'], ['B', 'A']]) {
  test(`two sessions on one persistState profile both keep their new cookies (closing ${order.join(' then ')})`, async t => {
    const f = await setup(t)
    await f.open('A', '/set?fromA=1')
    await f.open('B', '/set?fromB=1')
    for (const session of order) await f.close(session)
    assert.deepEqual(f.saved(), ['fromA=1', 'fromB=1', 'init=v'])
    await f.open('C', '/whoami')
    assert.deepEqual(f.sent(), ['fromA=1', 'fromB=1', 'init=v'])
  })
}

test('a cookie one session deleted or rotated is not brought back by the other session that still holds the old one', async t => {
  const f = await setup(t, {}, [cookie('gone'), cookie('token', 'old'), cookie('init')])
  await f.open('A', '/whoami')
  await f.open('B', '/set?fromB=1')
  await f.open('A', '/drop?gone')
  await f.open('A', '/set?token=new')
  await f.close('A')
  assert.deepEqual(f.saved(), ['init=v', 'token=new'])
  await f.close('B')
  assert.deepEqual(f.saved(), ['fromB=1', 'init=v', 'token=new'])
})

test('a session evicted by maxSessions has its login state saved, and reopening right away sees it', async t => {
  const f = await setup(t, { maxSessions: 2 })
  await f.open('A', '/set?lru=1')
  const evicted = f.context('A')
  let closes = 0
  const close = evicted.close.bind(evicted)
  evicted.close = (...args: unknown[]) => { closes++; return close(...args) }
  await f.open('B', '/whoami', {})
  await f.open('C', '/whoami', {})
  assert.equal((f.service as any).sessions.has('A'), false)
  await f.open('A', '/whoami')
  assert.deepEqual(f.sent(), ['init=v', 'lru=1'])
  assert.deepEqual(f.saved(), ['init=v', 'lru=1'])
  assert.equal(closes, 1, 'the evicted context is closed once')
})

test('reopening an evicted session waits for a write-back that is still running', async t => {
  const f = await setup(t, { maxSessions: 1 })
  await f.open('A', '/set?lru=1')
  const context = f.context('A')
  const storageState = context.storageState.bind(context)
  context.storageState = async () => { await new Promise(resolve => setTimeout(resolve, 1_500)); return storageState() }
  const started = Date.now()
  await f.service.open(f.base + '/whoami', { session: 'B' })
  assert.ok(Date.now() - started < 1_400, 'a session without that profile does not wait for it')
  await f.open('A', '/whoami')
  assert.deepEqual(f.sent(), ['init=v', 'lru=1'])
})

test('a write that fails during eviction does not affect the new session and leaves the old file intact', async t => {
  const f = await setup(t, { maxSessions: 1 })
  const before = fs.readFileSync(f.stateFile, 'utf8')
  fs.mkdirSync(f.stateFile + '.bak') // the backup cannot be written, so the file must not be touched either
  await f.open('A', '/set?lru=1')
  assert.equal((await f.service.open(f.base + '/whoami', { session: 'B' })).title, 'fixture')
  await f.open('C', '/whoami')
  assert.deepEqual(f.sent(), ['init=v'])
  assert.equal(fs.readFileSync(f.stateFile, 'utf8'), before)
  assert.deepEqual(fs.readdirSync(path.dirname(f.stateFile)).sort(), ['p.json', 'p.json.bak'], 'no temporary file is left')
  const status = await f.service.status()
  const writeBack = status.authProfiles[0]!.writeBack
  assert.equal(writeBack?.outcome, 'failed')
  assert.doesNotMatch(JSON.stringify(writeBack), /lru|init|p\.json|auth[/\\]/, 'no cookie name or path')
})

test('target.close reports a failed write without a path or a cookie name, and closes the context', async t => {
  const f = await setup(t)
  fs.mkdirSync(f.stateFile + '.bak')
  await f.open('A', '/set?extra=1')
  await assert.rejects(f.close('A'), (error: Error) => {
    assert.match(error.message, /auth profile p was not saved/)
    assert.equal(String(error.stack).includes(f.dir), false)
    assert.doesNotMatch(error.message, /extra|init/)
    return true
  })
  assert.ok(f.context('A') === undefined)
  assert.deepEqual(f.saved(), ['init=v'])
})

test('service.close saves the other sessions and closes the browser even when one write fails', async t => {
  const f = await setup(t, {})
  const second = path.join(f.dir, 'auth', 'q.json')
  ;(f.service as any).authProfiles.profiles.q = { storageStatePath: second, allowedDomains: ['127.0.0.1'], persistState: true }
  ;(f.service as any).refreshPolicy = () => {}
  await f.open('A', '/set?a=1')
  await f.open('B', '/set?b=1', { authProfile: 'q' })
  fs.mkdirSync(f.stateFile + '.bak')
  const browser = (f.service as any).browser
  await assert.rejects(f.service.close(), /was not saved/)
  assert.equal(browser.isConnected(), false)
  assert.deepEqual(f.saved(second), ['b=1'])
})

test('a context that lost all its cookies does not overwrite a good login file', async t => {
  const f = await setup(t, {}, [cookie('c1'), cookie('c2'), cookie('c3')])
  const before = fs.readFileSync(f.stateFile, 'utf8')
  await f.open('A', '/whoami')
  await f.context('A').clearCookies()
  await f.close('A')
  assert.equal(fs.readFileSync(f.stateFile, 'utf8'), before)
  assert.equal((await f.service.status()).authProfiles[0]!.writeBack?.outcome, 'kept')
  await f.open('B', '/whoami')
  assert.deepEqual(f.sent(), ['c1=v', 'c2=v', 'c3=v'])
})

test('the previous version is kept as a backup with the mode of the main file', async t => {
  const f = await setup(t)
  const before = fs.readFileSync(f.stateFile, 'utf8')
  await f.open('A', '/set?extra=1')
  await f.close('A')
  assert.equal(fs.readFileSync(f.stateFile + '.bak', 'utf8'), before)
  if (process.platform !== 'win32') for (const file of [f.stateFile, f.stateFile + '.bak']) assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})

test('an expired cookie is not loaded or sent, and stays in the file after a write-back', async t => {
  const f = await setup(t, {}, [cookie('session', 'v', { expires: -1 }), cookie('future'), cookie('past', 'v', { expires: PAST })])
  await f.open('A', '/set?extra=1')
  assert.deepEqual(f.seen[0]!.cookies, ['future=v', 'session=v'])
  await f.close('A')
  assert.deepEqual(f.saved(), ['extra=1', 'future=v', 'past=v', 'session=v'])
  await f.open('B', '/whoami')
  assert.deepEqual(f.sent(), ['extra=1', 'future=v', 'session=v'])
})

test('localStorage two sessions added is merged, and what was cleared stays cleared', async t => {
  const f = await setup(t)
  const origins = () => JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).origins as { origin: string; localStorage: { name: string }[] }[]
  fs.writeFileSync(f.stateFile, JSON.stringify({ cookies: [cookie('init')], origins: [{ origin: f.base, localStorage: [{ name: 'old', value: '1' }] }] }))
  await f.open('A', '/whoami')
  await f.open('B', '/whoami')
  await f.service.evaluate('(localStorage.setItem("a", "1"), 1)', { session: 'A' })
  await f.service.evaluate('(localStorage.setItem("b", "1"), 1)', { session: 'B' })
  await f.close('A')
  await f.close('B')
  assert.deepEqual(origins()[0]!.localStorage.map(entry => entry.name).sort(), ['a', 'b', 'old'])
  await f.open('C', '/whoami')
  await f.service.evaluate('(localStorage.clear(), 1)', { session: 'C' })
  await f.close('C')
  assert.deepEqual(origins(), [])
})

test('a profile with persistState off is never written', async t => {
  const f = await setup(t)
  const readOnly = path.join(f.dir, 'auth', 'r.json')
  fs.writeFileSync(readOnly, JSON.stringify({ cookies: [cookie('init')], origins: [] }))
  const service = (f.service as any)
  service.authProfiles.profiles.r = { storageStatePath: readOnly, allowedDomains: ['127.0.0.1'] }
  service.refreshPolicy = () => {}
  const before = fs.readFileSync(readOnly, 'utf8')
  await f.open('A', '/set?extra=1', { authProfile: 'r' })
  await f.close('A')
  assert.equal(fs.readFileSync(readOnly, 'utf8'), before)
  assert.equal(fs.existsSync(readOnly + '.bak'), false)
})

test('a context created without a URL uses defaultAuthProfile, and the next target.open keeps it', async t => {
  const f = await setup(t, { defaultAuthProfile: 'p' })
  await f.service.read({ session: 'A' })
  assert.equal(f.profileOf('A'), 'p')
  const opened = await f.open('A', '/whoami', {})
  assert.equal(opened.contextRebuilt, undefined)
  assert.deepEqual(f.sent(), ['init=v'])
  // The blank page had no host to check; the first URL outside the profile's domains is refused like in any session.
  await f.service.read({ session: 'B' })
  const requests = f.seen.length
  await assert.rejects(f.service.open(f.other + '/whoami', { session: 'B' }), /not allowed for localhost/)
  assert.equal(f.seen.length, requests, 'nothing was requested')
})

test('without a default profile a context created without a URL has none', async t => {
  const f = await setup(t)
  await f.service.read({ session: 'A' })
  assert.equal(f.profileOf('A'), undefined)
  await f.open('A', '/whoami', {})
  assert.deepEqual(f.sent(), [])
})

test('target.open without authProfile keeps the context and its unsaved cookies; an explicit other profile rebuilds', async t => {
  const f = await setup(t)
  await f.open('A', '/set?unsaved=1')
  const again = await f.open('A', '/whoami', {})
  assert.equal(again.contextRebuilt, undefined)
  assert.equal(f.profileOf('A'), 'p')
  assert.deepEqual(f.sent(), ['init=v', 'unsaved=1'])
  const service = (f.service as any)
  service.authProfiles.profiles.q = { storageStatePath: path.join(f.dir, 'auth', 'q.json'), allowedDomains: ['127.0.0.1'], persistState: true }
  service.refreshPolicy = () => {}
  const switched = await f.open('A', '/whoami', { authProfile: 'q' })
  assert.deepEqual(switched.contextRebuilt?.changed, ['authProfile'])
  assert.deepEqual(f.sent(), [])
})

test('a profile that does not cover the next URL is left behind: new context, no login state sent', async t => {
  const f = await setup(t)
  await f.open('A', '/set?unsaved=1')
  const moved = await f.service.open(f.other + '/whoami', { session: 'A' })
  assert.deepEqual(moved.contextRebuilt?.changed, ['authProfile'])
  assert.match(moved.contextRebuilt!.note, /p is not allowed for localhost/)
  assert.deepEqual(f.seen.at(-1), { host: 'localhost', path: '/whoami', cookies: [] })
  assert.equal(f.profileOf('A'), undefined)
  assert.deepEqual(await f.context('A').cookies(), [], 'the new context holds none of the profile\'s cookies')
  assert.deepEqual(f.saved(), ['init=v', 'unsaved=1'], 'the old context was saved before it was closed')
})

test('naming a profile that does not cover the URL is refused and costs the session nothing', async t => {
  const f = await setup(t)
  await f.open('A', '/whoami', {})
  const page = (f.service as any).sessions.get('A').page
  await assert.rejects(f.service.open(f.other + '/whoami', { session: 'A', authProfile: 'p' }), /not allowed for localhost/)
  assert.ok((f.service as any).sessions.get('A')?.page === page, 'the page is still the session\'s')
  assert.equal(page.isClosed(), false)
})

test('target.open without rulePack keeps the pack where it matches and leaves it behind where it does not', async t => {
  const f = await setup(t, { rulePacks: { pack: { matches: ['127.0.0.1'], steps: [] } } })
  await f.open('A', '/whoami', { rulePack: 'pack' })
  assert.equal((await f.open('A', '/whoami', {})).contextRebuilt, undefined)
  assert.equal((f.service as any).sessions.get('A').rulePack.id, 'pack')
  const moved = await f.service.open(f.other + '/whoami', { session: 'A' })
  assert.deepEqual(moved.contextRebuilt?.changed, ['rulePack'])
})

test('a state file that is not valid JSON is reported without its content or path', async t => {
  const f = await setup(t)
  fs.writeFileSync(f.stateFile, 'sid=made-up-secret')
  await assert.rejects(f.open('A', '/whoami'), (error: Error) => {
    assert.match(error.message, /auth profile p storageState file is not valid JSON/)
    assert.doesNotMatch(String(error.stack), /made-up-secret|p\.json/)
    return true
  })
})
