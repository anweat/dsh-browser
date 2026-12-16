/**
 * One-off operations on a `persistState` file, driven through a fake browser (no Chromium): their turns on the file,
 * released on every error path, cancelled, timed out and called off by a shutdown without harm to those behind; and what
 * is saved after which answer, with what `runtime.status` says about it. The merge itself is in auth-state.test.ts, the
 * real browser in test/e2e/login-session.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BrowserService } from '../src/browser-service.ts'
import { resolveConfig } from '../src/config.ts'
import { AnswerRecord, StateQueue, answerOfSearch, sentToLogin, stateFileKey, withoutLosses } from '../src/state-use.ts'
import { Lease } from '../src/lease.ts'
import { mapError } from '../src/actions/errors.ts'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-persist-svc-'))
const cookie = (name: string, domain: string, value = 'v') => ({ name, value, domain, path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' })
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

interface FakeOptions { login?: boolean; items?: unknown[]; status?: number; holdMs?: number; failNewContext?: number; crashOnState?: boolean; mutate?: (state: any) => any }

/** A browser whose contexts keep the state they were created with, let a test change it, and log what happened. */
function fakeBrowser(opts: FakeOptions = {}) {
  const events: string[] = []
  const created: any[] = []
  let failures = opts.failNewContext ?? 0
  let seq = 0
  const browser = {
    isConnected: () => true,
    on() {},
    async newContext(options: any) {
      if (failures-- > 0) throw new Error('newContext failed')
      const id = ++seq
      events.push('new' + id)
      const state = JSON.parse(JSON.stringify(options.storageState ?? { cookies: [], origins: [] }))
      const entry = { id, options, state, closed: false, storageStateArgs: [] as unknown[] }
      created.push(entry)
      return {
        on() {},
        async addInitScript() {},
        async addCookies() {},
        async cookies() { return JSON.parse(JSON.stringify(entry.options.storageState?.cookies ?? [])) },
        async newPage() {
          return {
            on() {}, isClosed: () => entry.closed, async close() {}, mainFrame: () => ({}), url: () => 'https://a.example.com/', setDefaultTimeout() {},
            async goto() { return { status: () => opts.status ?? 200, headers: () => ({}) } },
            async waitForLoadState() {}, async waitForTimeout() {}, async screenshot() {}, async title() { return 't' },
            async evaluate() { if (opts.holdMs) await sleep(opts.holdMs); return { title: 't', text: 'x'.repeat(50), html: '', items: opts.items ?? [], captcha: false, login: opts.login ?? false, empty: false, listLike: 0, nodes: 3 } },
          }
        },
        async storageState(args: unknown) {
          entry.storageStateArgs.push(args)
          if (opts.crashOnState) throw new Error('browserContext.storageState: Target page, context or browser has been closed')
          return opts.mutate ? opts.mutate(entry.state) : entry.state
        },
        async close() { entry.closed = true; events.push('close' + id) },
      }
    },
  }
  return { browser, events, created }
}

function setup(opts: FakeOptions = {}, extra: Record<string, unknown> = {}) {
  const dir = tmp()
  const fileA = path.join(dir, 'a.json')
  const fileB = path.join(dir, 'b.json')
  const state = (domain: string) => ({ cookies: [cookie('sid', domain, 'one'), cookie('rt', domain, 'tok')], origins: [] })
  fs.writeFileSync(fileA, JSON.stringify(state('a.example.com')))
  fs.writeFileSync(fileB, JSON.stringify(state('b.example.com')))
  const svc = new BrowserService(resolveConfig({
    enabled: true, snapshotDir: dir, usagePolicy: { minDelayMs: 0, burst: 20, maxConcurrency: 2 },
    authProfiles: {
      pa: { storageStatePath: fileA, allowedDomains: ['a.example.com'], persistState: true },
      pa2: { storageStatePath: path.join(dir, '.', 'a.json'), allowedDomains: ['a.example.com'], persistState: true },
      pb: { storageStatePath: fileB, allowedDomains: ['b.example.com'], persistState: true },
      ro: { storageStatePath: fileA, allowedDomains: ['a.example.com'], persistState: false },
    },
    ...extra,
  } as never))
  const fake = fakeBrowser(opts)
  ;(svc as any).browser = fake.browser
  return { svc, dir, fileA, fileB, ...fake }
}

const render = (svc: BrowserService, url: string, profile: string, signal?: AbortSignal) => svc.render(url, [], { authProfile: profile, signal })
const writeBackOf = async (svc: BrowserService, id = 'pa') => { const entry = (await svc.status()).authProfiles.find(p => p.id === id)!.writeBack; return [entry?.outcome, entry?.reason] }
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'))

test('two transient operations on one persistState file never overlap: the second starts from what the first wrote', async () => {
  const { svc, events } = setup({ holdMs: 60 })
  await Promise.all([render(svc, 'https://a.example.com/1', 'pa'), render(svc, 'https://a.example.com/2', 'pa'), render(svc, 'https://a.example.com/3', 'pa')])
  assert.deepEqual(events, ['new1', 'close1', 'new2', 'close2', 'new3', 'close3'])
})

test('two profiles on the same file (even spelled differently) share the lock; other files and read-only profiles do not wait', async () => {
  const same = setup({ holdMs: 60 })
  await Promise.all([render(same.svc, 'https://a.example.com/1', 'pa'), render(same.svc, 'https://a.example.com/2', 'pa2')])
  assert.deepEqual(same.events, ['new1', 'close1', 'new2', 'close2'])
  const apart = setup({ holdMs: 60 })
  await Promise.all([render(apart.svc, 'https://a.example.com/1', 'pa'), render(apart.svc, 'https://b.example.com/1', 'pb')])
  assert.deepEqual(apart.events.slice(0, 2), ['new1', 'new2'], 'different files run side by side')
  const readOnly = setup({ holdMs: 60 })
  await Promise.all([render(readOnly.svc, 'https://a.example.com/1', 'ro'), render(readOnly.svc, 'https://a.example.com/2', 'ro')])
  assert.deepEqual(readOnly.events.slice(0, 2), ['new1', 'new2'], 'a profile without persistState is never serialised')
})

test('no deadlock with the governor at concurrency 2: five operations on one file and two on another all finish', async () => {
  const { svc, events } = setup({ holdMs: 20 })
  const jobs = [...Array(5)].map((_, i) => render(svc, 'https://a.example.com/' + i, 'pa')).concat([render(svc, 'https://b.example.com/1', 'pb'), render(svc, 'https://b.example.com/2', 'pb')])
  await Promise.race([Promise.all(jobs), sleep(10_000).then(() => { throw new Error('deadlock') })])
  assert.equal(events.filter(event => event.startsWith('close')).length, 7)
})

test('the lock is released when newContext fails, when the page fails, and when the browser crashed', async () => {
  const failing = setup({ failNewContext: 2 })
  await assert.rejects(() => render(failing.svc, 'https://a.example.com/1', 'pa'), /newContext failed/)
  await assert.rejects(() => render(failing.svc, 'https://a.example.com/2', 'pa'), /newContext failed/)
  await render(failing.svc, 'https://a.example.com/3', 'pa')
  const crashed = setup({ crashOnState: true })
  await render(crashed.svc, 'https://a.example.com/1', 'pa')
  await render(crashed.svc, 'https://a.example.com/2', 'pa')
  assert.equal(crashed.events.filter(event => event.startsWith('close')).length, 2, 'a crashed browser costs no lock and the context is still closed')
  assert.equal(((await crashed.svc.status()).authProfiles.find(p => p.id === 'pa')!.writeBack as any).reason, 'the browser had closed before its state was read')
  const broken = setup()
  const working = (broken.browser as any).newContext
  ;(broken.browser as any).newContext = async () => ({ on() {}, async addInitScript() {}, async cookies() { return [] }, async close() {}, async newPage() { throw new Error('page failed') }, async storageState() { return { cookies: [], origins: [] } } })
  await assert.rejects(() => render(broken.svc, 'https://a.example.com/1', 'pa'), /page failed/)
  ;(broken.browser as any).newContext = working
  await Promise.race([render(broken.svc, 'https://a.example.com/2', 'pa'), sleep(3_000).then(() => { throw new Error('the lock of a failed operation was not released') })])
})

test('waiting for the file honours the AbortSignal and has an upper bound with a clear error', async () => {
  const { svc } = setup({ holdMs: 400 })
  const first = render(svc, 'https://a.example.com/1', 'pa')
  await sleep(20)
  const controller = new AbortController()
  const waiting = render(svc, 'https://a.example.com/2', 'pa', controller.signal)
  controller.abort()
  await assert.rejects(waiting, /aborted/)
  await first
  await render(svc, 'https://a.example.com/3', 'pa')
  const slow = setup({ holdMs: 600 })
  ;(slow.svc as any).stateTurnWaitMs = 150
  const holder = render(slow.svc, 'https://a.example.com/1', 'pa')
  await sleep(20)
  await assert.rejects(render(slow.svc, 'https://a.example.com/2', 'pa'), (error: Error) => /login state of auth profile pa is in use by other operations/.test(error.message) && !error.message.includes(slow.dir)
    && (error as { code?: string }).code === 'RATE_LIMITED' && mapError(error, 'script.run').code === 'RATE_LIMITED')
  await holder
  assert.equal(slow.created.length, 1, 'the one that gave up opened nothing')
  await render(slow.svc, 'https://a.example.com/3', 'pa')
})

test('cancelling one that waits does not let those behind it pass the one in front', async () => {
  const { svc, events } = setup({ holdMs: 200 })
  const first = render(svc, 'https://a.example.com/1', 'pa')
  await sleep(20)
  const controller = new AbortController()
  const second = assert.rejects(render(svc, 'https://a.example.com/2', 'pa', controller.signal), /aborted/)
  const third = render(svc, 'https://a.example.com/3', 'pa')
  controller.abort()
  await second
  assert.deepEqual(events, ['new1'], 'the third still waits for the first')
  await Promise.all([first, third])
  assert.deepEqual(events, ['new1', 'close1', 'new2', 'close2'])
  assert.equal((svc as any).stateTurns.size, 0)
})

test('service.close ends the waiting, and a save that hangs does not block the file afterwards', async () => {
  const { svc, browser, created } = setup({ holdMs: 100 })
  ;(svc as any).shutdownWaitMs = 200
  const working = browser.newContext
  browser.newContext = async (options: any) => ({ ...await working(options), storageState: () => new Promise(() => {}) })
  const stuck = render(svc, 'https://a.example.com/1', 'pa').catch(() => {})
  await sleep(20)
  const waiting = assert.rejects(render(svc, 'https://a.example.com/2', 'pa'), /has been closed/)
  await assert.rejects(svc.close(), /was not saved/)
  await waiting
  assert.equal(created.length, 1)
  browser.newContext = working
  ;(svc as any).browser = { ...browser, async close() {} }
  await Promise.race([render(svc, 'https://a.example.com/3', 'pa'), sleep(3_000).then(() => { throw new Error('the turn of the closed service was never given back') })])
  void stuck
})

test('no profile, or one without persistState, takes no turn; an interactive session does not either', async () => {
  const { svc } = setup({ holdMs: 150 })
  const turns = (svc as any).stateTurns as StateQueue
  const running = [svc.render('https://a.example.com/1', []), render(svc, 'https://a.example.com/2', 'ro')]
  await sleep(50)
  assert.equal(turns.size, 0)
  await Promise.all(running)
  const holder = render(svc, 'https://a.example.com/3', 'pa')
  await sleep(20)
  assert.equal(turns.size, 1)
  let opened = false
  const open = svc.open('https://a.example.com/4', { session: 'S', authProfile: 'pa' }).then(() => { opened = true })
  await sleep(60)
  assert.equal((svc as any).sessions.get('S')?.context !== undefined, true, 'the session has its context while the one-off operation still holds the file')
  await Promise.all([holder, open])
  assert.equal(opened, true)
})

test('a policy change during the wait is honoured: the profile is looked up again', async () => {
  const { svc } = setup({ holdMs: 200 })
  const first = render(svc, 'https://a.example.com/1', 'pa')
  await sleep(20)
  const waiting = assert.rejects(render(svc, 'https://a.example.com/2', 'pa'), /unknown auth profile/)
  ;(svc as any).authProfiles.replace({})
  ;(svc as any).policyStore.refresh = () => false
  await waiting
  await first.catch(() => {})
  assert.equal((svc as any).stateTurns.size, 0)
})

test('the key of a file is the same for a symlinked directory and a file that does not exist yet', { skip: process.platform === 'win32' }, () => {
  const dir = tmp()
  fs.mkdirSync(path.join(dir, 'real'))
  fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'))
  assert.equal(stateFileKey(path.join(dir, 'link', 'a.json')), stateFileKey(path.join(dir, 'real', 'a.json')))
  fs.writeFileSync(path.join(dir, 'real', 'a.json'), '{}')
  assert.equal(stateFileKey(path.join(dir, 'link', 'a.json')), stateFileKey(path.join(dir, 'real', '.', 'a.json')))
  assert.equal(stateFileKey(path.join(dir, 'A.json'), 'win32'), stateFileKey(path.join(dir, 'a.JSON'), 'win32'))
})

test('turns on different files do not wait for each other, and one that ended before it began takes none', async () => {
  const queue = new StateQueue()
  const lease = new Lease()
  const busy = () => new Error('busy')
  const a = await queue.take('a', lease, 1_000, busy)
  const b = await queue.take('b', lease, 1_000, busy)
  await assert.rejects(queue.take('a', lease, 30, busy), /busy/)
  a(); b()
  const ended = new Lease()
  ended.end(new Error('over'))
  await assert.rejects(queue.take('a', ended, 1_000, busy), /over/)
  ;(await queue.take('a', lease, 1_000, busy))()
  await sleep(0)
  assert.equal(queue.size, 0)
})

// ── a temporary failure after the site had handed out a new token ───────────────────────

const rotateAndDrop = (state: any) => ({ ...state, cookies: [cookie('rt', 'a.example.com', 'rotated')], origins: [{ origin: 'https://a.example.com', localStorage: [{ name: 'fresh', value: '1' }, { name: 'blanked', value: '' }] }] })

for (const status of [429, 500, 503]) {
  test(`HTTP ${status}: the new token is saved, what disappeared is not deleted`, async () => {
    const { svc, fileA } = setup({ status, mutate: rotateAndDrop }, { usagePolicy: { minDelayMs: 0, burst: 20, retryLimit: 0 } })
    const before = read(fileA)
    fs.writeFileSync(fileA, JSON.stringify({ ...before, origins: [{ origin: 'https://a.example.com', localStorage: [{ name: 'old', value: 'kept' }, { name: 'blanked', value: 'kept' }] }] }))
    await render(svc, 'https://a.example.com/1', 'pa')
    const after = read(fileA)
    assert.deepEqual(after.cookies.map((c: any) => c.name + '=' + c.value), ['sid=one', 'rt=rotated'])
    assert.deepEqual(after.origins[0].localStorage, [{ name: 'old', value: 'kept' }, { name: 'blanked', value: 'kept' }, { name: 'fresh', value: '1' }])
    assert.deepEqual(await writeBackOf(svc), ['written', `only new values are saved: main document status ${status}`])
  })
}

test('401 and 403 save nothing, not even a new value: the site refused the login', async () => {
  for (const status of [401, 403]) {
    const { svc, fileA } = setup({ status, mutate: rotateAndDrop })
    const before = fs.readFileSync(fileA, 'utf8')
    await render(svc, 'https://a.example.com/1', 'pa')
    assert.equal(fs.readFileSync(fileA, 'utf8'), before)
    assert.deepEqual(await writeBackOf(svc), ['skipped', 'main document status ' + status])
  }
})

test('a navigation that breaks off, and an operation cancelled half way, save the new token without deletions', async () => {
  const broken = setup({ mutate: rotateAndDrop })
  const working = broken.browser.newContext
  broken.browser.newContext = async (options: any) => {
    const context = await working(options)
    return { ...context, newPage: async () => ({ ...await context.newPage(), async goto() { throw new Error('page.goto: net::ERR_CONNECTION_RESET') } }) } as any
  }
  assert.equal((await broken.svc.searchPage('https://a.example.com/x', SPEC, { authProfile: 'pa' })).state, 'network')
  assert.deepEqual(read(broken.fileA).cookies.map((c: any) => c.name + '=' + c.value), ['sid=one', 'rt=rotated'])
  assert.deepEqual(await writeBackOf(broken.svc), ['written', 'only new values are saved: search page state network'])
  const cancelled = setup({ mutate: rotateAndDrop, holdMs: 200 })
  const controller = new AbortController()
  const run = assert.rejects(cancelled.svc.searchPage('https://a.example.com/x', SPEC, { authProfile: 'pa', signal: controller.signal }), /aborted/)
  await sleep(100)
  controller.abort()
  await run
  assert.deepEqual(await writeBackOf(cancelled.svc), ['written', 'only new values are saved: the operation did not finish'])
  assert.deepEqual(read(cancelled.fileA).cookies.map((c: any) => c.name + '=' + c.value), ['sid=one', 'rt=rotated'])
})

test('the answer record keeps the strictest finding, whatever comes after it', () => {
  const record = (...steps: ((r: AnswerRecord) => void)[]) => { const r = new AnswerRecord(); for (const step of steps) step(r); return r.note }
  const doc = (status: number) => (r: AnswerRecord) => r.document(status)
  const done = (r: AnswerRecord) => r.finish()
  const ok = (r: AnswerRecord) => r.add(answerOfSearch('ok'))
  assert.deepEqual(record(doc(200), done), { kind: 'normal' })
  assert.deepEqual(record(doc(200)), { kind: 'failed', reason: 'the operation did not finish' })
  assert.deepEqual(record(doc(403), ok, done), { kind: 'refused', reason: 'main document status 403' }, 'results on a 403 page')
  assert.deepEqual(record(doc(503), ok, done), { kind: 'failed', reason: 'main document status 503' })
  assert.deepEqual(record(doc(503), doc(401), doc(200), done), { kind: 'refused', reason: 'main document status 401' })
  assert.deepEqual(record(doc(403)), { kind: 'refused', reason: 'main document status 403' }, 'broken off after a 403')
  assert.deepEqual(record(doc(200), r => r.add(answerOfSearch('captcha')), done), { kind: 'refused', reason: 'search page state captcha' })
  assert.deepEqual(record(doc(200), r => r.add({ kind: 'normal', wall: true }), done), { kind: 'normal', wall: true })
  const moved = (asked: string, ...to: string[]) => record(r => r.opening(asked), doc(200), ...to.map(url => (r: AnswerRecord) => r.movedTo(url)), done).kind
  assert.equal(moved('https://a.test/inbox', 'https://a.test/login?next=/inbox'), 'refused')
  assert.equal(moved('https://a.test/inbox', 'https://a.test/login', 'https://a.test/inbox'), 'normal', 'it came back logged in')
  assert.equal(moved('https://a.test/login', 'https://a.test/login'), 'normal', 'asked for')
  assert.equal(sentToLogin('https://a.test/inbox', 'https://passport.b.test/x'), true)
  assert.equal(sentToLogin('https://accounts.a.test/me', 'https://accounts.a.test/me/photos'), false)
  assert.equal(sentToLogin('https://accounts.a.test/me', 'https://accounts.a.test/signin'), true)
  assert.equal(sentToLogin('https://a.test/x', 'about:blank'), false)
})

test('an interactive session saves what happened, whatever the page said', async () => {
  const { svc, fileA } = setup({ status: 403, login: true, mutate: (state: any) => ({ ...state, cookies: state.cookies.filter((c: any) => c.name !== 'rt') }) })
  await svc.open('https://a.example.com/1', { session: 'S', authProfile: 'pa' })
  await svc.closePage((svc as any).sessions.get('S'))
  assert.deepEqual(read(fileA).cookies.map((c: any) => c.name), ['sid'])
  assert.deepEqual(await writeBackOf(svc), ['written', undefined])
})

test('withoutLosses: a database is only taken over when every record the file has is still there, told by its key', () => {
  type Store = { keyPath?: string; keyPathArray?: string[]; records: unknown }
  const db = (...stores: Store[]) => ({ name: 'd', version: 1, stores: stores.map((store, n) => ({ name: 's' + n, ...store })) })
  const state = (...databases: unknown[]) => ({ cookies: [], origins: [{ origin: 'https://a.example.com', localStorage: [], indexedDB: databases }] })
  const takenOver = (before: unknown, after: unknown) => JSON.stringify(withoutLosses(state(before), state(after)).origins[0]!.indexedDB) === JSON.stringify([after])
  const keyed = (...keys: unknown[]) => ({ records: keys.map(key => ({ key, value: 'v' })) })
  assert.equal(takenOver(db(keyed('token')), db({ records: [{ key: 'token', value: 'rotated' }] })), true, 'a changed record')
  assert.equal(takenOver(db(keyed('token')), db(keyed('token', 'more'))), true, 'a new record')
  assert.equal(takenOver(db(keyed('token')), db(keyed('visitor'))), false, 'one deleted and one added: the count is the same')
  assert.equal(takenOver(db(keyed(1)), db(keyed('1'))), false, 'the number 1 and the text 1 are two keys')
  assert.equal(takenOver(db(keyed('a'), keyed('b')), db(keyed('a'))), false, 'a store is gone')
  assert.equal(takenOver(db(keyed()), db(keyed('x'))), true, 'there was nothing to lose')
  // Keys that are not plain JSON, and keys inside the record, as Playwright writes them.
  const date = (d: string) => ({ records: [{ keyEncoded: { d }, value: 1 }] })
  assert.equal(takenOver(db(date('2026-01-01')), db({ records: [{ keyEncoded: { d: '2026-01-01' }, value: 2 }] })), true)
  assert.equal(takenOver(db(date('2026-01-01')), db(date('2026-01-02'))), false)
  const inside = (id: string, extra: unknown) => ({ keyPath: 'user.id', records: [{ value: { user: { id }, extra } }] })
  const encoded = (id: string) => ({ keyPath: 'user.id', records: [{ valueEncoded: { o: [{ k: 'user', v: { o: [{ k: 'id', v: id }], id: 2 } }, { k: 'at', v: { d: '2026-01-01' } }], id: 1 } }] })
  assert.equal(takenOver(db(inside('me', 1)), db(inside('me', 2))), true)
  assert.equal(takenOver(db(inside('me', 1)), db(inside('visitor', 1))), false)
  assert.equal(takenOver(db(inside('me', 1)), db(encoded('me'))), true)
  assert.equal(takenOver(db(encoded('me')), db(encoded('visitor'))), false)
  const pair = (x: unknown, y: unknown, v: number) => ({ keyPathArray: ['x', 'y'], records: [{ value: { x, y, v } }] })
  assert.equal(takenOver(db(pair(1, 2, 0)), db(pair(1, 2, 9))), true)
  assert.equal(takenOver(db(pair(1, 2, 0)), db(pair(2, 1, 0))), false)
  // What cannot be told keeps the old database, unless the very same record is still there.
  const odd = (v: number) => ({ keyPath: 'id', records: [{ valueEncoded: { ref: v } }] })
  assert.equal(takenOver(db(odd(1)), db(odd(2))), false)
  assert.equal(takenOver(db(odd(1)), { ...db(odd(1)), version: 2 }), true)
  for (const records of [null, 'x', [null], [{}]]) assert.equal(takenOver(db({ records }), db({ records: [{ key: 'new', value: 1 }] })), false, JSON.stringify(records))
  const gone = state(db(keyed('a')))
  assert.deepEqual(withoutLosses(gone, state()).origins[0]!.indexedDB, gone.origins[0]!.indexedDB, 'the whole database is gone')
})

test('a temporary failure does not replace a database that another session added to meanwhile', async () => {
  const db = (...keys: string[]) => [{ name: 'd', version: 1, stores: [{ name: 's', records: keys.map(key => ({ key, value: key })) }] }]
  const origins = (indexedDB: unknown[]) => [{ origin: 'https://a.example.com', localStorage: [], indexedDB }]
  const run = async (status: number) => {
    const { svc, fileA } = setup({ status, mutate: (state: any) => {
      fs.writeFileSync(fileA, JSON.stringify({ ...read(fileA), origins: origins(db('old', 'theirs')) }))
      return { ...state, origins: origins(db('old', 'ours')) }
    } }, { usagePolicy: { minDelayMs: 0, burst: 20, retryLimit: 0 } })
    fs.writeFileSync(fileA, JSON.stringify({ ...read(fileA), origins: origins(db('old')) }))
    await render(svc, 'https://a.example.com/1', 'pa')
    return read(fileA).origins[0].indexedDB
  }
  assert.deepEqual(await run(503), db('old', 'theirs'))
  assert.deepEqual(await run(200), db('old', 'ours'), 'an ordinary answer: the last one to save a database wins, as before')
})

test('write-back: a changed cookie is merged into the current file with a .bak; an unchanged state writes nothing; other domains in the file survive', async () => {
  const { svc, fileA } = setup({ mutate: state => { state.cookies = state.cookies.map((c: any) => c.name === 'rt' ? { ...c, value: 'rotated' } : c).concat([cookie('track', 'ads.other.test')]); return state } })
  fs.writeFileSync(fileA, JSON.stringify({ cookies: [cookie('sid', 'a.example.com', 'one'), cookie('rt', 'a.example.com', 'tok'), cookie('theirs', 'b.example.com', 'keep')], origins: [] }))
  await render(svc, 'https://a.example.com/1', 'pa')
  const written = read(fileA)
  assert.deepEqual(written.cookies.map((c: any) => c.name + '=' + c.value), ['sid=one', 'rt=rotated', 'theirs=keep'])
  assert.equal(read(fileA + '.bak').cookies.find((c: any) => c.name === 'rt').value, 'tok')
  const status = await svc.status()
  const entry = status.authProfiles.find(p => p.id === 'pa')!
  assert.equal(entry.writeBack?.outcome, 'written')
  assert.equal(JSON.stringify(status.authProfiles).includes('rotated'), false)
  assert.equal(JSON.stringify(entry).includes(fileA), false)
  const quiet = setup()
  const before = fs.statSync(quiet.fileA).mtimeMs
  await sleep(10)
  await render(quiet.svc, 'https://a.example.com/1', 'pa')
  assert.equal(fs.statSync(quiet.fileA).mtimeMs, before)
  assert.equal(fs.existsSync(quiet.fileA + '.bak'), false)
  assert.equal(((await quiet.svc.status()).authProfiles.find(p => p.id === 'pa')!.writeBack as any).outcome, 'unchanged')
  assert.equal((await quiet.svc.status()).authProfiles.find(p => p.id === 'pb')!.writeBack, undefined, 'a profile that was not used has no outcome yet')
})

test('a logged-out answer is not written over a good login: 403, a login page that took a cookie away, and an emptied cookie jar', async () => {
  const wipe = (state: any) => ({ ...state, cookies: [] })
  const status = setup({ status: 403 })
  const before = fs.readFileSync(status.fileA, 'utf8')
  await render(status.svc, 'https://a.example.com/1', 'pa')
  assert.equal(fs.readFileSync(status.fileA, 'utf8'), before)
  assert.match(((await status.svc.status()).authProfiles.find(p => p.id === 'pa')!.writeBack as any).reason, /403/)
  const emptied = setup({ mutate: wipe })
  const beforeEmpty = fs.readFileSync(emptied.fileA, 'utf8')
  await render(emptied.svc, 'https://a.example.com/1', 'pa')
  assert.equal(fs.readFileSync(emptied.fileA, 'utf8'), beforeEmpty)
  assert.equal(((await emptied.svc.status()).authProfiles.find(p => p.id === 'pa')!.writeBack as any).outcome, 'kept', 'the merge keeps a login when nothing of it is left')
  const dropToken = (state: any) => ({ ...state, cookies: state.cookies.filter((c: any) => c.name !== 'rt') })
  const wall = setup({ login: true, mutate: dropToken })
  const beforeWall = fs.readFileSync(wall.fileA, 'utf8')
  await render(wall.svc, 'https://a.example.com/1', 'pa')
  assert.equal(fs.readFileSync(wall.fileA, 'utf8'), beforeWall)
  assert.deepEqual(await writeBackOf(wall.svc), ['skipped', 'a login or captcha page, and the state lost cookies'])
  const harmless = setup({ login: true, mutate: (state: any) => ({ ...state, cookies: [...state.cookies, cookie('new', 'a.example.com')] }) })
  await render(harmless.svc, 'https://a.example.com/1', 'pa')
  assert.deepEqual(await writeBackOf(harmless.svc), ['written', undefined], 'a page that shows a login box but took nothing away is an ordinary answer')
  const oneLost = setup({ mutate: (state: any) => ({ ...state, cookies: state.cookies.filter((c: any) => c.name !== 'rt') }) })
  await render(oneLost.svc, 'https://a.example.com/1', 'pa')
  assert.deepEqual(read(oneLost.fileA).cookies.map((c: any) => c.name), ['sid'], 'losing one cookie on an ordinary page is a normal change')
})

test('a corrupt file is not overwritten and the failure is reported, not swallowed', async () => {
  const { svc, fileA } = setup({ mutate: state => ({ ...state, cookies: [cookie('sid', 'a.example.com', 'two'), cookie('rt', 'a.example.com', 'tok')] }) })
  // the file is valid when the context is created and broken when it closes
  const original = (svc as any).browser.newContext
  ;(svc as any).browser.newContext = async (options: any) => { const context = await original(options); fs.writeFileSync(fileA, '{"cookies": [broken'); return context }
  await assert.rejects(() => render(svc, 'https://a.example.com/1', 'pa'), /was not saved: the state file is not valid JSON/)
  assert.equal(fs.readFileSync(fileA, 'utf8'), '{"cookies": [broken')
  assert.equal(((await svc.status()).authProfiles.find(p => p.id === 'pa')!.writeBack as any).outcome, 'failed')
})

test('IndexedDB is captured with the state (the call asks for it)', async () => {
  const { svc, created } = setup()
  await render(svc, 'https://a.example.com/1', 'pa')
  assert.deepEqual(created[0].storageStateArgs[0], { indexedDB: true })
})

test('a corrupt state file at the start is a plain message without the path, and releases the lock', async () => {
  const { svc, fileA } = setup()
  fs.writeFileSync(fileA, '{"cookies": [broken')
  await assert.rejects(() => render(svc, 'https://a.example.com/1', 'pa'), (error: Error) => error.message === 'auth profile pa storageState file is not valid JSON')
  fs.writeFileSync(fileA, JSON.stringify({ cookies: [], origins: [] }))
  await Promise.race([render(svc, 'https://a.example.com/2', 'pa'), sleep(3_000).then(() => { throw new Error('lock leaked') })])
})

const SPEC = { item: '.i', title: '.t', link: 'a' }

test('searchPage: the judge budget starts after navigation, so a wait the usage governor imposed is not charged to it', async () => {
  const { svc } = setup()
  ;(svc as any).usageGovernor.noteResponse('https://a.example.com/x', 503, 1000)
  const started = Date.now()
  const answer = await svc.searchPage('https://a.example.com/x', SPEC, { timeoutMs: 1500 })
  assert.equal(answer.state, 'empty_unconfirmed')
  const took = Date.now() - started
  assert.ok(took >= 2400 && took < 3200, 'held ~1 s by the governor, then its own 1.5 s: ' + took)
  const ok = setup({ items: [{ url: 'https://a.example.com/1', title: 'one' }] })
  ;(ok.svc as any).usageGovernor.noteResponse('https://a.example.com/x', 503, 800)
  assert.equal((await ok.svc.searchPage('https://a.example.com/x', SPEC, { timeoutMs: 1500 })).state, 'ok')
})

test('searchPage answers rate_limited at once when the governor holds the host longer than its limit; searchResults keeps waiting', async () => {
  const { svc } = setup()
  ;(svc as any).usageGovernor.noteResponse('https://a.example.com/x', 429, 25_000)
  const started = Date.now()
  const answer = await svc.searchPage('https://a.example.com/x', SPEC, { timeoutMs: 3000 })
  assert.equal(answer.state, 'rate_limited')
  assert.match(answer.detail!, /cooldown/)
  assert.match(answer.detail!, /2\d s/)
  assert.ok(Date.now() - started < 500)
  assert.equal((svc as any).usageGovernor.cooldownRemainingMs('https://other.example.com/') , 0)
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 300)
  await assert.rejects(() => svc.searchResults('https://a.example.com/x', SPEC, { signal: controller.signal }), /aborted|failed/)
})
