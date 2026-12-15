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
import { Context } from '@deepseek-ai/cordis'
import plugin from '../src/index.ts'
import { BrowserService } from '../src/browser-service.ts'
import { resolveConfig } from '../src/config.ts'
import { runAction } from '../src/actions/run.ts'
import { findAction } from '../src/actions/registry.ts'

/** Every control reports what happened to it; `#late` can only be clicked 1.5 s after the page loaded. */
const FORM = `<title>form</title><body style="height:5000px"><input id="text"><input id="box" type="checkbox"><input id="file" type="file"><select id="pick"><option>a<option>b</select>
<button id="press">press</button><button id="late" disabled>late</button><script>
for (const type of ['click','input','change','keydown','mouseover','scroll']) addEventListener(type, event => fetch('/event?' + type + '=' + (event.target.id || 'page')), true)
setTimeout(() => { document.querySelector('#late').disabled = false }, 1500)</script>`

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
    if (url.pathname === '/go') { res.writeHead(302, { location: url.searchParams.get('to')! }); res.end(); return }
    if (url.pathname === '/hang') return
    if (url.pathname === '/form') { res.setHeader('content-type', 'text/html'); res.end(FORM); return }
    res.setHeader('content-type', 'text/html')
    if (url.pathname === '/slow') { setTimeout(() => res.end(`<title>slow ${url.search}</title>`), 400); return }
    res.end('<title>fixture</title><p>fixture</p><button id="rule" onclick="fetch(\'/clicked\')">rule</button>')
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

/** Hold a method back until `release()`; `reached` resolves when it is called. */
function gate(target: any, method: string) {
  const original = target[method].bind(target)
  let release!: () => void
  let arrived!: () => void
  const open = new Promise<void>(resolve => { release = resolve })
  const reached = new Promise<void>(resolve => { arrived = resolve })
  target[method] = async (...args: unknown[]) => { arrived(); await open; return original(...args) }
  return { release, reached }
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
/** Wait for something that follows by itself; a caller of a cancelled call does not wait for its clean-up. Gives up after 5 s. */
async function until(reached: () => boolean) { for (let i = 0; i < 250 && !reached(); i++) await pause(20) }

test('a session evicted while it waits to open fails clearly and leaves nothing behind', async t => {
  const f = await setup(t, { maxSessions: 1 })
  await f.open('A', '/set?a=1')
  const saving = gate(f.context('A'), 'storageState')
  const refused = assert.rejects(f.open('B', '/set?b=1'), /session has been closed while this call was running.*maxSessions/)
  await saving.reached
  await f.open('C', '/whoami', {}) // evicts B, which has no context yet
  saving.release()
  await refused
  await until(() => f.saved().includes('a=1') && (f.service as any).browser.contexts().length === 1)
  assert.deepEqual([...(f.service as any).sessions.keys()], ['C'])
  assert.equal((f.service as any).browser.contexts().length, 1, 'only the session that is open has a context')
  assert.equal(f.seen.filter(request => request.path === '/set').length, 1, 'B requested nothing')
  assert.deepEqual(f.saved(), ['a=1', 'init=v'])
  await f.open('B', '/set?b=1')
  await f.close('B')
  assert.deepEqual(f.saved(), ['a=1', 'b=1', 'init=v'])
})

test('a session evicted while its page is being created is closed once and reported', async t => {
  const f = await setup(t, { maxSessions: 1 })
  await f.open('A', '/whoami', {})
  const browser = (f.service as any).browser
  const newContext = browser.newContext.bind(browser)
  let creating!: ReturnType<typeof gate>
  let closes = 0
  const made = new Promise<void>(resolve => {
    browser.newContext = async (...args: unknown[]) => {
      const context = await newContext(...args)
      browser.newContext = newContext
      creating = gate(context, 'newPage')
      const close = context.close.bind(context)
      context.close = (...rest: unknown[]) => { closes++; return close(...rest) }
      resolve()
      return context
    }
  })
  const refused = assert.rejects(f.open('B', '/whoami'), /session has been closed while this call was running/)
  await made
  await creating.reached
  await f.open('C', '/whoami', {})
  creating.release()
  await refused
  await pause(200)
  assert.equal(browser.contexts().length, 1)
  assert.equal(closes, 1)
})

test('service.close cancels an open that is waiting, and no browser runs afterwards', async t => {
  const f = await setup(t, { maxSessions: 1 })
  await f.open('A', '/set?a=1')
  const saving = gate(f.context('A'), 'storageState')
  const refused = assert.rejects(f.open('B', '/whoami'), /has been closed/)
  await saving.reached
  const closed = f.service.close()
  saving.release()
  await closed
  await refused
  await pause(300)
  assert.ok((f.service as any).browser === undefined)
  assert.equal((f.service as any).sessions.size, 0)
  assert.deepEqual(f.saved(), ['a=1', 'init=v'])
})

test('service.close during the browser launch leaves no browser; the service works again afterwards', async t => {
  const f = await setup(t)
  const launched: any[] = []
  const track = (f.service as any).trackBrowser.bind(f.service)
  ;(f.service as any).trackBrowser = (browser: any) => { launched.push(browser); return track(browser) }
  const refused = assert.rejects(f.open('A', '/whoami'), /has been closed/)
  await pause(5)
  await f.service.close()
  await refused
  await pause(300)
  assert.ok((f.service as any).browser === undefined)
  assert.ok(launched.every(browser => !browser.isConnected()))
  await f.open('A', '/whoami')
  assert.deepEqual(f.sent(), ['init=v'])
})

test('a transient operation that waits for a save does not start a browser after service.close', async t => {
  const f = await setup(t)
  await f.open('A', '/set?a=1')
  const saving = gate(f.context('A'), 'storageState')
  const closing = f.close('A')
  await saving.reached
  const refused = assert.rejects(f.service.render(f.base + '/whoami', [], { authProfile: 'p' }), /has been closed/)
  const closed = f.service.close()
  saving.release()
  await Promise.all([closing, closed, refused])
  await pause(300)
  assert.ok((f.service as any).browser === undefined)
})

test('two calls on one session at the same time share one context', async t => {
  const f = await setup(t)
  await Promise.all([f.service.read({ session: 'A' }), f.service.read({ session: 'A' })])
  assert.equal((f.service as any).browser.contexts().length, 1)
})

test('a login state the browser does not return is reported as failed, without the browser\'s message', async t => {
  const f = await setup(t, { maxSessions: 1 })
  await f.open('A', '/set?a=1')
  await f.close('A')
  assert.equal((await f.service.status()).authProfiles[0]!.writeBack?.outcome, 'written')
  await f.open('A', '/set?b=1')
  f.context('A').storageState = async () => { throw new Error('made-up-secret at ' + f.dir) }
  await f.open('B', '/whoami', {})
  await pause(300)
  const writeBack = (await f.service.status()).authProfiles[0]!.writeBack!
  assert.equal(writeBack.outcome, 'failed')
  assert.equal(writeBack.reason, 'the browser did not return its state')
  await f.open('C', '/whoami')
  f.context('C').storageState = async () => { throw new Error('made-up-secret at ' + f.dir) }
  await assert.rejects(f.close('C'), (error: Error) => {
    assert.match(error.message, /auth profile p was not saved: the browser did not return its state$/)
    assert.doesNotMatch(String(error.stack), /made-up-secret/)
    return true
  })
})

test('service.close reports a login state that was not saved in time, also one of an evicted session', async t => {
  const f = await setup(t, { maxSessions: 1 })
  ;(f.service as any).shutdownWaitMs = 500
  const before = fs.readFileSync(f.stateFile, 'utf8')
  await f.open('A', '/set?a=1')
  const saving = gate(f.context('A'), 'storageState')
  await f.open('B', '/whoami', {})
  await saving.reached
  const browser = (f.service as any).browser
  await assert.rejects(f.service.close(), /auth profile p was not saved: the browser was closed before that was done/)
  assert.equal(browser.isConnected(), false)
  assert.equal((await f.service.status()).authProfiles[0]!.writeBack?.outcome, 'failed')
  saving.release()
  await pause(200)
  assert.equal((await f.service.status()).authProfiles[0]!.writeBack?.outcome, 'failed')
  assert.equal(fs.readFileSync(f.stateFile, 'utf8'), before)
})

test('service.close reports a login state whose context was already gone', async t => {
  const f = await setup(t)
  await f.open('A', '/set?a=1')
  f.context('A').storageState = async () => { throw new Error('browserContext.storageState: Target page, context or browser has been closed') }
  await assert.rejects(f.service.close(), /auth profile p was not saved: the browser had closed/)
  assert.equal((await f.service.status()).authProfiles[0]!.writeBack?.outcome, 'failed')
})

test('a state file with the wrong structure is refused when it is loaded and left alone', async t => {
  const f = await setup(t)
  fs.writeFileSync(f.stateFile, JSON.stringify({ cookies: { sid: 'made-up-secret' }, origins: [] }))
  const before = fs.readFileSync(f.stateFile, 'utf8')
  await assert.rejects(f.open('A', '/whoami'), (error: Error) => {
    assert.match(error.message, /auth profile p storageState file does not have the structure/)
    assert.doesNotMatch(String(error.stack), /made-up-secret|p\.json/)
    return true
  })
  assert.equal(fs.readFileSync(f.stateFile, 'utf8'), before)
})

const PACK = { rulePacks: { pack: { matches: ['127.0.0.1'], steps: [{ type: 'click', selector: '#rule' }, { type: 'wait', waitMs: 100 }] } } }
const clicks = (f: { seen: { host: string; path: string }[] }) => f.seen.filter(request => request.path === '/clicked').map(request => request.host)
const recipeTo = (f: Awaited<ReturnType<typeof setup>>, target: string, opts: Record<string, unknown> = {}) => f.service.recipe(
  [{ type: 'goto', url: target }, { type: 'assert', urlIncludes: 'http' }],
  { url: f.base + '/whoami', session: 'A', schemaVersion: 2, allowedDomains: ['127.0.0.1', 'localhost'], ...opts },
)

test('a recipe that goes to another site does not inherit a rule pack that does not cover it', async t => {
  const f = await setup(t, PACK)
  await f.open('A', '/whoami', { rulePack: 'pack' })
  assert.deepEqual(clicks(f), ['127.0.0.1'])
  const run = await recipeTo(f, f.other + '/whoami')
  assert.equal(run.executionStatus, 'completed')
  assert.deepEqual(clicks(f), ['127.0.0.1'], 'no rule step ran on either site of the recipe')
})

test('a recipe does not carry a named rule pack or login state to a site they do not cover', async t => {
  const f = await setup(t, PACK)
  for (const opts of [{ rulePack: 'pack' }, { authProfile: 'p' }, { rulePack: 'pack', isolated: true }]) {
    const run = await recipeTo(f, f.other + '/whoami', opts)
    assert.equal(run.executionStatus, 'failed')
    assert.match(run.failedStep!.message, /is not allowed for localhost/)
    assert.equal(run.failedStep!.errorCode, 'POLICY_DENIED')
  }
  assert.ok(f.seen.every(request => request.host === '127.0.0.1'), 'nothing was requested from the other site')
})

test('a recipe whose goto is redirected to a site the pack or login does not cover stops there, without running rules', async t => {
  const f = await setup(t, PACK)
  for (const opts of [{ rulePack: 'pack' }, { authProfile: 'p' }]) {
    const run = await recipeTo(f, `${f.base}/go?to=${encodeURIComponent(f.other + '/whoami')}`, opts)
    assert.equal(run.executionStatus, 'failed')
    assert.match(run.failedStep!.message, /is not allowed for localhost/)
  }
  assert.ok(clicks(f).every(host => host === '127.0.0.1'))
  assert.ok(f.seen.filter(request => request.host === 'localhost').every(request => request.cookies.length === 0))
})

test('rules do not run on the site a target.open was redirected to', async t => {
  const f = await setup(t, PACK)
  const opened = await f.open('A', `/go?to=${encodeURIComponent(f.other + '/whoami')}`, { rulePack: 'pack' })
  assert.match(opened.url, /localhost/)
  assert.deepEqual(clicks(f), [])
})

test('unloading the plugin says which profile was not saved, without a path or a cookie', async t => {
  const f = await setup(t)
  const root = new Context()
  root.provide('tools' as never, { register() { return () => {} } } as never)
  let service: BrowserService | undefined
  root.inject(['browser'] as never, ((scope: any) => { service = scope.browser }) as never)
  const fiber = root.plugin(plugin as never, {
    enabled: true, headless: true, verbose: false, autoInstall: false, snapshotDir: path.join(f.dir, 'snap2'), browserDataDir: path.join(f.dir, 'data2'),
    automationAssets: { directory: path.join(f.dir, 'automations'), persistenceMode: 'manual' },
    authProfiles: { p: { storageStatePath: f.stateFile, allowedDomains: ['127.0.0.1'], persistState: true } },
  } as never) as unknown as { dispose(): unknown }
  await new Promise(resolve => setTimeout(resolve, 100))
  await service!.open(`${f.base}/set?secretName=secretValue`, { authProfile: 'p' })
  fs.writeFileSync(f.stateFile, '{"cookies":"broken"}')
  const warned: string[] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => { warned.push(args.join(' ')) }
  try {
    await fiber.dispose()
    for (let i = 0; i < 100 && !warned.length; i++) await new Promise(resolve => setTimeout(resolve, 50))
  } finally { console.warn = warn }
  assert.equal(warned.length, 1)
  assert.match(warned[0]!, /login state of auth profile p was not saved/)
  for (const secret of ['secretName', 'secretValue', f.dir]) assert.ok(!warned[0]!.includes(secret))
})

// --- what changes hands while something waits -------------------------------------

/** Let a context's state be read now, but hand it over only on `release()`: a save that is late. */
function lateCapture(context: any) {
  const storageState = context.storageState.bind(context)
  let release!: () => void
  let arrived!: () => void
  const open = new Promise<void>(resolve => { release = resolve })
  const reached = new Promise<void>(resolve => { arrived = resolve })
  context.storageState = async () => { const state = await storageState(); arrived(); await open; return state }
  return { release, reached }
}
const within = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([promise, pause(ms).then(() => { throw new Error('too slow: ' + what) })])

test('a save that service.close gave up on changes neither the file nor the status later', async t => {
  const f = await setup(t)
  ;(f.service as any).shutdownWaitMs = 300
  await f.open('A', '/set?token=old')
  const late = lateCapture(f.context('A'))
  await assert.rejects(f.service.close(), /was not saved/)
  await f.open('B', '/set?token=new')
  await f.close('B')
  const status = (await f.service.status()).authProfiles[0]!.writeBack
  assert.equal(status?.outcome, 'written')
  const file = fs.readFileSync(f.stateFile, 'utf8')
  const backup = fs.readFileSync(f.stateFile + '.bak', 'utf8')
  late.release()
  await pause(150)
  assert.deepEqual(f.saved(), ['init=v', 'token=new'])
  assert.equal(fs.readFileSync(f.stateFile, 'utf8'), file)
  assert.equal(fs.readFileSync(f.stateFile + '.bak', 'utf8'), backup)
  assert.deepEqual((await f.service.status()).authProfiles[0]!.writeBack, status)
})

test('a save that is overtaken by a later one does not bring its older values back', async t => {
  const f = await setup(t, { maxSessions: 1 })
  ;(f.service as any).writeBackWaitMs = 100
  await f.open('A', '/set?token=old&fromA=1')
  const late = lateCapture(f.context('A'))
  await f.open('B', '/set?token=new') // evicts A and gives up waiting for its save
  await f.close('B')
  assert.deepEqual(f.saved(), ['init=v', 'token=new'])
  late.release()
  await pause(200)
  assert.deepEqual(f.saved(), ['fromA=1', 'init=v', 'token=new'])
})

test('a context whose creation fails after service.close does not start a browser again', async t => {
  const f = await setup(t)
  ;(f.service as any).shutdownWaitMs = 200
  await f.open('A', '/whoami', {})
  const launched: any[] = []
  const track = (f.service as any).trackBrowser.bind(f.service)
  ;(f.service as any).trackBrowser = (browser: any) => { launched.push(browser); return track(browser) }
  const creating = gate((f.service as any).browser, 'newContext')
  const refused = assert.rejects(f.open('B', '/whoami'), /has been closed/)
  await creating.reached
  await f.service.close()
  creating.release()
  await refused
  await pause(300)
  assert.equal(launched.length, 0)
  assert.ok((f.service as any).browser === undefined)
})

test('a closed session does not start a browser for the context it no longer wants', async t => {
  const f = await setup(t)
  await f.open('A', '/whoami', {})
  const creating = gate((f.service as any).browser, 'newContext')
  const refused = assert.rejects(f.open('B', '/whoami'), /has been closed/)
  await creating.reached
  await f.close('B')
  await (f.service as any).browser.close()
  creating.release()
  await refused
  await pause(300)
  assert.ok((f.service as any).browser === undefined)
})

test('a login state that was saved is not reported as lost because the context is slow to close', async t => {
  const f = await setup(t)
  ;(f.service as any).shutdownWaitMs = 500
  await f.open('A', '/set?a=1')
  const closing = gate(f.context('A'), 'close')
  await f.service.close()
  assert.deepEqual(f.saved(), ['a=1', 'init=v'])
  assert.equal((await f.service.status()).authProfiles[0]!.writeBack?.outcome, 'written')
  closing.release()
})

test('a one-off context that is in use at service.close has its login state saved too', async t => {
  const f = await setup(t)
  const rendering = assert.rejects(f.service.render(f.base + '/set?r=1', [], { authProfile: 'p', waitMs: 5_000 }))
  while (!f.seen.length) await pause(20)
  await pause(1_000)
  await f.service.close()
  await rendering
  assert.deepEqual(f.saved(), ['init=v', 'r=1'])
})

test('a field that is null is refused on load and on save, and costs no backup', async t => {
  const f = await setup(t)
  await f.open('A', '/set?a=1')
  await f.close('A')
  const backup = fs.readFileSync(f.stateFile + '.bak', 'utf8')
  await f.open('A', '/set?b=1')
  const broken = '{"cookies":null,"origins":[]}'
  fs.writeFileSync(f.stateFile, broken)
  await assert.rejects(f.close('A'), /does not have the structure/)
  await assert.rejects(f.open('B', '/whoami'), /does not have the structure/)
  assert.equal(fs.readFileSync(f.stateFile, 'utf8'), broken)
  assert.equal(fs.readFileSync(f.stateFile + '.bak', 'utf8'), backup)
})

test('opens on one session at the same time run one after the other, each with its own result', async t => {
  const f = await setup(t)
  const opened = await Promise.all(['1', '2', '3'].map(n => f.open('A', '/slow?' + n)))
  assert.deepEqual(opened.map(result => result.title), ['slow ?1', 'slow ?2', 'slow ?3'])
  assert.equal((f.service as any).browser.contexts().length, 1)
})

test('mixed calls on one session at the same time all finish', async t => {
  const f = await setup(t)
  const results = await within(Promise.all([
    f.open('A', '/slow?1'),
    f.service.read({ session: 'A' }),
    recipeTo(f, f.base + '/slow?2', { allowedDomains: ['127.0.0.1'] }),
    f.open('A', '/slow?3'),
    f.service.read({ session: 'A' }),
  ]), 30_000, 'mixed calls')
  // A read waits for the opens before it, not the other way round: the next one may already have moved on.
  assert.match((results[1] as any).title, /^(slow \?1|fixture)$/)
  assert.equal((results[3] as any).title, 'slow ?3')
})

test('closing a session cancels an open that waits for a save: no page appears afterwards', async t => {
  const f = await setup(t)
  await f.open('A', '/set?a=1')
  const saving = gate(f.context('A'), 'storageState')
  const closing = f.close('A')
  await saving.reached
  const refused = assert.rejects(f.open('B', '/set?b=1'), /session has been closed/)
  await pause(50)
  await within(f.close('B'), 1_000, 'closing B')
  saving.release()
  await Promise.all([closing, refused])
  await pause(200)
  assert.equal(f.context('B'), undefined)
  assert.equal((f.service as any).browser.contexts().length, 0)
  assert.equal(f.seen.filter(request => request.path === '/set').length, 1)
})

test('closing a session does not wait for its navigation, cancels what is queued, and the session can open again at once', async t => {
  const f = await setup(t)
  const refused = ['/hang', '/whoami'].map(url => assert.rejects(f.open('A', url), /session has been closed/))
  while (!f.seen.some(request => request.path === '/hang')) await pause(20)
  await within(f.close('A'), 2_000, 'closing during a navigation')
  await within(Promise.all(refused), 2_000, 'the cancelled opens')
  assert.equal(f.seen.filter(request => request.path === '/whoami').length, 0)
  assert.equal((await within(f.open('A', '/whoami'), 5_000, 'the next open')).title, 'fixture')
})

test('a cancelled open that is stuck does not hold up the next one, and does not take its place later', async t => {
  const f = await setup(t)
  await f.open('X', '/whoami', {})
  const browser = (f.service as any).browser
  const original = browser.newContext
  const creating = gate(browser, 'newContext')
  const refused = assert.rejects(f.open('A', '/set?stuck=1'), /session has been closed/)
  await creating.reached
  browser.newContext = original
  await f.close('A')
  await within(f.open('A', '/whoami'), 5_000, 'the next open')
  const context = f.context('A')
  creating.release()
  await refused
  assert.ok(f.context('A') === context)
  await pause(200)
  assert.equal(browser.contexts().length, 2)
  assert.equal(f.seen.filter(request => request.path === '/set').length, 0)
})

test('closing a session cancels a navigation that waits for its turn at the site', async t => {
  const f = await setup(t)
  await f.open('A', '/whoami')
  ;(f.service as any).usageGovernor.noteResponse(f.base, 429, 60_000)
  const refused = assert.rejects(f.open('A', '/set?late=1'), /session has been closed/)
  await pause(50)
  await f.close('A')
  await within(refused, 1_000, 'the cancelled open')
  assert.equal(f.seen.filter(request => request.path === '/set').length, 0)
})

test('a login profile that is taken away while its context is being created is not used', async t => {
  const f = await setup(t)
  await f.open('X', '/whoami', {})
  const creating = gate((f.service as any).browser, 'newContext')
  const refused = assert.rejects(f.open('A', '/whoami'), /auth profile p .*changed/)
  await creating.reached
  const requests = f.seen.length
  ;(f.service as any).authProfiles.replace({})
  creating.release()
  await refused
  assert.equal(f.seen.length, requests)
  await pause(200)
  assert.equal((f.service as any).browser.contexts().length, 1)
})

// --- the order in which saves land -------------------------------------------------

/** End contexts that exist only as data, through the service's real save: what each changed, and when its state arrives, is the test's. */
function fakeSaves(f: Awaited<ReturnType<typeof setup>>) {
  const service = f.service as any
  const profile = service.authProfiles.get('p')
  const origins = (entries: Record<string, string>) => [{ origin: f.base, localStorage: Object.entries(entries).map(([name, value]) => ({ name, value })) }]
  type State = { cookies: Cookie[]; local: Record<string, string> }
  const raw = (state: State) => ({ cookies: state.cookies, origins: Object.keys(state.local).length ? origins(state.local) : [] })
  return {
    write: (state: State) => { fs.rmSync(f.stateFile + '.bak', { force: true }); fs.writeFileSync(f.stateFile, JSON.stringify(raw(state))) },
    read: () => {
      const state = JSON.parse(fs.readFileSync(f.stateFile, 'utf8'))
      return { cookies: new Map<string, Cookie>(state.cookies.map((entry: Cookie) => [entry.name, entry])), local: new Map<string, string>((state.origins[0]?.localStorage ?? []).map((entry: { name: string; value: string }) => [entry.name, entry.value])) }
    },
    /** Start ending one; its state arrives on `land()`. */
    end: (baseline: State, current: State) => {
      let land!: () => void
      const open = new Promise<void>(resolve => { land = resolve })
      const context = { storageState: async () => { await open; return raw(current) }, close: async () => {} }
      service.held.set(context, { profile, baseline: raw(baseline) })
      return { land, done: service.endContext(context) as Promise<void> }
    },
  }
}

const permutations = <T>(items: T[]): T[][] => items.length < 2 ? [items] : items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]))
const OPS = ['none', 'set', 'delete', 'renew'] as const
type Op = typeof OPS[number]

/**
 * What an entry must be, worked out from the rules and not from the code. `ops[i]` is what the i-th session to close did
 * to an entry all of them loaded; `landing` is the order the saves land in. The value of the last to close that set one
 * stands, unless a session that closed after it deleted the entry and that landed before any value did: a deletion only
 * ever removes the value its session had loaded.
 */
function expected(ops: Op[], landing: number[]): { deleted: true } | { by: number | undefined } {
  const setters = landing.filter(index => ops[index] === 'set')
  const deleters = landing.filter(index => ops[index] === 'delete')
  if (!setters.length) return deleters.length ? { deleted: true } : { by: undefined }
  const last = Math.max(...setters)
  const first = landing.indexOf(setters[0]!)
  return deleters.some(index => index > last && landing.indexOf(index) < first) ? { deleted: true } : { by: last }
}

for (const together of [true, false]) {
  test(`every order of closing and landing keeps each entry's newest change (states arrive ${together ? 'in one turn' : 'one after the other'})`, async t => {
    const f = await setup(t)
    const saves = fakeSaves(f)
    const baseline = { cookies: [cookie('login'), cookie('k', 'loaded')], local: { k: 'loaded', other: 'loaded' } }
    let cases = 0
    for (const a of OPS) for (const b of OPS) for (const c of OPS) for (const landing of permutations([0, 1, 2])) {
      const ops = [a, b, c]
      const name = `${ops.join(', ')}; landing ${landing.join('')}`
      saves.write(baseline)
      const ended = ops.map((op, index) => {
        const changed = op === 'set' ? [cookie('k', 'by' + index)] : op === 'renew' ? [cookie('k', 'loaded', { expires: FUTURE + 100 + index })] : op === 'delete' ? [] : [cookie('k', 'loaded')]
        const local = { other: 'loaded', ...op === 'set' ? { k: 'by' + index } : op === 'delete' ? {} : { k: 'loaded' } }
        return saves.end(baseline, {
          // Each also adds an entry of its own, and an entry nobody had loaded where it sets one.
          cookies: [cookie('login'), ...changed, cookie('own' + index), ...op === 'set' ? [cookie('new', 'by' + index)] : []],
          local: { ...local, ['own' + index]: '1', ...op === 'set' ? { new: 'by' + index } : {} },
        })
      })
      for (const index of landing) {
        ended[index]!.land()
        if (!together) await ended[index]!.done
      }
      await Promise.all(ended.map(end => end.done))
      const result = saves.read()
      const want = expected(ops, landing)
      const value = 'deleted' in want ? undefined : want.by === undefined ? 'loaded' : 'by' + want.by
      assert.equal(result.cookies.get('k')?.value, value, 'cookie: ' + name)
      assert.equal(result.local.get('k'), value, 'localStorage: ' + name)
      const setter = ops.lastIndexOf('set')
      assert.equal(result.cookies.get('new')?.value, setter < 0 ? undefined : 'by' + setter, 'new cookie: ' + name)
      assert.equal(result.local.get('new'), setter < 0 ? undefined : 'by' + setter, 'new localStorage: ' + name)
      if (value === 'loaded') assert.equal(result.cookies.get('k')!.expires, ops.includes('renew') ? FUTURE + 100 + ops.lastIndexOf('renew') : FUTURE, 'expiry: ' + name)
      for (const own of ['own0', 'own1', 'own2']) assert.ok(result.cookies.has(own) && result.local.has(own), `${own}: ${name}`)
      assert.ok(result.cookies.has('login') && result.local.has('other'), 'untouched entries: ' + name)
      cases++
    }
    assert.equal(cases, 4 ** 3 * 6)
  })
}

test('two saves that resume in the same turn: the session that closed last wins', async t => {
  const f = await setup(t)
  await f.open('A', '/set?token=a')
  await f.open('B', '/set?token=b')
  const late = ['A', 'B'].map(session => lateCapture(f.context(session)))
  const closes = [f.close('A'), f.close('B')]
  await Promise.all(late.map(entry => entry.reached))
  late[1]!.release()
  late[0]!.release()
  await Promise.all(closes)
  assert.deepEqual(f.saved(), ['init=v', 'token=b'])
})

test('a save that lands late is only overtaken in the entries a later one changed', async t => {
  const f = await setup(t)
  await f.open('A', '/set?token=a')
  await f.open('B', '/set?token=b')
  await f.open('C', '/set?unrelated=c')
  const late = lateCapture(f.context('B'))
  const closes = [f.close('A'), f.close('B'), f.close('C')]
  await Promise.all([closes[0], closes[2], late.reached])
  assert.deepEqual(f.saved(), ['init=v', 'token=a', 'unrelated=c'])
  late.release()
  await closes[1]
  assert.deepEqual(f.saved(), ['init=v', 'token=b', 'unrelated=c'])
})

test('a save that only succeeds when it is tried again counts from that moment', async t => {
  const f = await setup(t)
  const saves = fakeSaves(f)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  const baseline = { cookies: [cookie('login')], local: {} }
  saves.write(baseline)
  const older = saves.end(baseline, { cookies: [cookie('login'), cookie('token', 'older')], local: {} })
  const newer = saves.end(baseline, { cookies: [cookie('login'), cookie('token', 'newer')], local: {} })
  const rename = fs.renameSync
  let tries = 0
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (to === f.stateFile && ++tries === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    rename(from, to)
    if (to === f.stateFile && tries === 2) older.land()
  })
  newer.land()
  await Promise.all([older.done, newer.done])
  assert.ok(tries >= 2)
  assert.deepEqual(f.saved(), ['login=v', 'token=newer'])
})

// --- a call that is cancelled or out of time while it waits for its turn ------------

/** Run one action the way both tool surfaces do. `timeoutMs` replaces the action's own deadline. */
async function act(t: TestContext, f: Awaited<ReturnType<typeof setup>>, name: string, args: Record<string, unknown>, opts: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  const action = findAction(name)!
  if (opts.timeoutMs !== undefined) t.mock.property(action, 'timeoutMs', opts.timeoutMs)
  const ctx = { service: f.service, config: (f.service as any).config, session: 'A', sessionId: 'A', agent: undefined, signal: opts.signal ?? new AbortController().signal }
  return runAction(name, args, ctx as never, { mode: 'unrestricted', options: (f.service as any).config, enabled: true })
}
const events = (f: { seen: { path: string }[] }) => f.seen.filter(request => !['/form', '/whoami', '/slow'].includes(request.path)).map(request => request.path)

test('a click whose deadline passed while it was queued does not click later', async t => {
  const f = await setup(t)
  const opening = f.open('A', '/whoami', { waitMs: 1_500 })
  while (!f.seen.length) await pause(10)
  const clicked = await act(t, f, 'act.click', { selector: '#rule' }, { timeoutMs: 300 })
  assert.equal(clicked.error?.code, 'DEADLINE')
  await opening
  await pause(700)
  assert.deepEqual(clicks(f), [])
})

test('a click does not go on waiting for its element past the deadline it has left after queueing', async t => {
  const f = await setup(t)
  const opening = f.open('A', '/form', { waitMs: 100 })
  const clicked = await act(t, f, 'act.click', { selector: '#late' }, { timeoutMs: 1_700 })
  assert.equal(clicked.ok, false, JSON.stringify(clicked))
  await opening
  await pause(2_500)
  assert.ok(!f.seen.some(request => request.path === '/event'), 'the button that became ready later was not clicked')
})

test('every action that waits for its turn does nothing when it is cancelled there, and the next one still gets its turn', async t => {
  const f = await setup(t)
  const file = path.join(f.dir, 'upload.txt')
  fs.writeFileSync(file, 'made up')
  const snapshots = () => fs.readdirSync(path.join(f.dir, 'snap')).length
  const calls: [string, Record<string, unknown>][] = [
    ['target.open', { url: f.base + '/set?x=1' }],
    ['target.open', { url: f.base + '/set?x=1', locale: 'de-DE' }],
    ['target.download', { url: f.base + '/set?x=1' }],
    ['automation.run_recipe', { url: f.base + '/set?x=1', steps: [{ type: 'click', selector: '#press' }] }],
    ['automation.run_recipe', { steps: [{ type: 'click', selector: '#press' }] }],
    ['act.click', { selector: '#press' }],
    ['act.fill', { selector: '#text', text: 'x' }],
    ['act.type', { selector: '#text', text: 'x' }],
    ['act.clear', { selector: '#text' }],
    ['act.press', { key: 'a' }],
    ['act.press', { selector: '#text', key: 'a' }],
    ['act.select', { selector: '#pick', values: ['b'] }],
    ['act.check', { selector: '#box' }],
    ['act.hover', { selector: '#press' }],
    ['act.scroll', { deltaY: 500 }],
    ['act.upload', { selector: '#file', files: [file] }],
    ['act.wait', { timeMs: 10 }],
    ['script.evaluate', { expression: 'fetch("/event?script").then(() => 1)' }],
    ['observe.read', {}],
    ['observe.read', { sections: ['controls'] }],
    ['observe.screenshot', {}],
  ]
  await f.open('A', '/form')
  for (const [name, args] of calls) {
    const label = `${name} ${JSON.stringify(args)}`
    f.seen.length = 0
    const opening = f.open('A', '/form', { waitMs: 400 })
    while (!f.seen.length) await pause(5)
    const cancel = new AbortController()
    const call = act(t, f, name, args, { signal: cancel.signal })
    await pause(50)
    const after = f.service.evaluate('document.title', { session: 'A' })
    // A download does not queue behind an open while the session has a page; everything else does.
    if (name === 'target.download') { cancel.abort(); await call; await opening; await after; continue }
    cancel.abort()
    const envelope = await within(call, 250, label)
    assert.equal(envelope.ok, false, label)
    assert.equal(envelope.error?.code, 'CANCELLED', `${label}: ${JSON.stringify(envelope.error)}`)
    assert.equal((await opening).title, 'form', label)
    const shots = snapshots()
    assert.equal((await after).resultJson, '"form"', label)
    await pause(150)
    assert.deepEqual(events(f), [], label)
    assert.equal(snapshots(), shots, label)
  }
})

test('cancelling a queued call does not let the one behind it start before the one in front is done', async t => {
  const f = await setup(t)
  const first = f.open('A', '/slow?1', { waitMs: 600 })
  const cancel = new AbortController()
  const second = f.service.open(f.base + '/set?second=1', { session: 'A', signal: cancel.signal } as never).then(() => 'opened', () => 'refused')
  const third = f.open('A', '/slow?3')
  while (!f.seen.length) await pause(10)
  cancel.abort()
  assert.equal(await second, 'refused')
  await pause(100)
  assert.equal(f.seen.length, 1, 'the third still waits')
  assert.equal((await first).title, 'slow ?1')
  assert.equal((await third).title, 'slow ?3')
  assert.deepEqual(f.seen.map(request => request.path), ['/slow', '/slow'])
})

test('a session that has no page: a download or recipe cancelled while queued opens none and fetches nothing', async t => {
  const f = await setup(t)
  for (const [name, args] of [['target.download', { url: f.base + '/set?x=1' }], ['automation.run_recipe', { url: f.base + '/set?x=1', steps: [{ type: 'click', selector: '#rule' }] }]] as const) {
    await f.open('X', '/whoami', {})
    const browser = (f.service as any).browser
    const creating = gate(browser, 'newContext')
    const opening = f.open('A', '/whoami', {})
    await creating.reached
    const cancel = new AbortController()
    const call = act(t, f, name, args, { signal: cancel.signal })
    await pause(30)
    cancel.abort()
    const envelope = await within(call, 500, name)
    assert.equal(envelope.error?.code, 'CANCELLED', JSON.stringify(envelope))
    creating.release()
    await opening
    await pause(200)
    assert.deepEqual(events(f), [], name)
    await f.service.close()
  }
})

test('a recipe cancelled while its goto waits behind another open stops there', async t => {
  const f = await setup(t)
  await f.open('A', '/form')
  const cancel = new AbortController()
  let opening: Promise<unknown> | undefined
  // The open starts while the recipe's first step runs, so the goto finds it in the queue.
  const running = f.service.recipe([{ type: 'wait', condition: 'time', waitMs: 300 }, { type: 'goto', url: f.base + '/set?late=1' }, { type: 'click', locator: { css: '#press' } }] as never, { session: 'A', schemaVersion: 2, allowedDomains: ['127.0.0.1'], signal: cancel.signal })
  await pause(100)
  opening = f.open('A', '/form', { waitMs: 1_200 })
  await pause(500)
  cancel.abort()
  const run = await within(running, 600, 'the recipe')
  assert.equal(run.executionStatus, 'cancelled')
  assert.equal(run.failedStep?.index, 2)
  await opening
  await pause(200)
  assert.deepEqual(events(f), [])
})

test('an open that is cancelled while it loads stops before its rules, and the next call works', async t => {
  const f = await setup(t, PACK)
  await f.open('A', '/whoami', { rulePack: 'pack' })
  const before = clicks(f).length
  const cancel = new AbortController()
  const opening = act(t, f, 'target.open', { url: f.base + '/slow?1' }, { signal: cancel.signal })
  while (!f.seen.some(request => request.path === '/slow')) await pause(10)
  const after = f.open('A', '/slow?2', { rulePack: '' })
  cancel.abort()
  assert.equal((await opening).error?.code, 'CANCELLED')
  assert.equal((await after).title, 'slow ?2')
  assert.equal(clicks(f).length, before)
})
