/**
 * What each one-off operation writes to a `persistState` login file, by what the site answered, in a real browser against
 * a loopback site. Every entry that loads a login file for one call is in ENTRIES, and every entry goes through the same
 * answers: the rule is kept in one place (`AnswerRecord`), so an entry that bypasses it fails here.
 */
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createHarness, detectBrowser, type Harness } from './support.ts'

const detection = detectBrowser()
const SPEC = { item: '.item', title: '.t', link: '.t' }
const RESULTS = [1, 2, 3].map(n => `<div class=item><a class=t href="/item/${n}">Title ${n}</a></div>`).join('')
const POLLING = '<p>wait</p><script>setInterval(() => fetch("/ping"), 100)</script>'
const SCRIPT = '// ==UserScript==\n// @name t\n// @match *://*/*\n// @grant none\n// ==/UserScript==\nreturn document.title'
/** The site hands out a visitor's session and takes the token away: what must not replace a login. */
const ANONYMOUS = ['sid=visitor; Path=/', 'rt=; Path=/; Max-Age=0']

type Run = (harness: Harness, url: string, profile: string, signal?: AbortSignal) => Promise<unknown>

describe('what one-off operations save, by the site\'s answer', { skip: detection.ok ? false : detection.reason }, () => {
  let harness: Harness, server: http.Server, dir: string, port: number
  let onAnswer: (() => void) | undefined
  const names = new Set<string>()
  const file = (name: string) => path.join(dir, name + '.json')
  const at = (name: string, target: string) => `http://${name}.localhost:${port}${target}`
  const cookie = (name: string, value: string, host: string) => ({ name, value, domain: host + '.localhost', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' })
  const cookies = (name: string) => Object.fromEntries(JSON.parse(fs.readFileSync(file(name), 'utf8')).cookies.map((c: any) => [c.name, c.value]))
  /** A login file and a host of its own: no cooldown or state is shared between cases. */
  const profiles: Record<string, unknown> = {}
  const prepare = (name: string) => { names.add(name); fs.writeFileSync(file(name), JSON.stringify({ cookies: [cookie('sid', 'user', name), cookie('rt', 'token', name)], origins: [] })) }
  const outcome = async (name: string) => (await harness.service.status()).authProfiles.find(profile => profile.id === name)!.writeBack

  const ENTRIES: Record<string, Run> = {
    render: (h, url, authProfile, signal) => h.service.render(url, [], { authProfile, signal }),
    snapshot: (h, url, authProfile, signal) => h.service.snapshot(url, [], { authProfile, signal, outDir: dir, screenshot: false }),
    searchpage: (h, url, authProfile, signal) => h.service.searchPage(url, SPEC, { authProfile, signal, timeoutMs: 3_000 }),
    searchresults: (h, url, authProfile, signal) => h.service.searchResults(url, SPEC, { authProfile, signal }),
    userscript: (h, url, authProfile, signal) => h.service.runUserscript(url, SCRIPT, { authProfile, signal }),
    builtin: (h, url, authProfile, signal) => h.service.runBuiltinScript(url, h.service.scriptCatalog()[0]!.id, { authProfile, signal }),
    recipe: (h, url, authProfile, signal) => h.service.recipe([{ type: 'wait', condition: 'time', waitMs: 600 }] as never, { url, authProfile, signal, isolated: true }),
  }
  const CASES = ['ok', '401', '403', '503', 'jump403', 'login', 'jslogin', 'spalogin', 'cancel403', 'loginbox']

  before(async () => {
    assert.ok(detection.ok)
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-login-answers-'))
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x')
      const page = (status: number, body: string, setCookie?: string[]) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...setCookie ? { 'set-cookie': setCookie } : {} }); res.end('<!doctype html><title>t</title>' + body) }
      switch (url.pathname) {
        case '/ping': return res.end('pong')
        case '/ok': return page(200, RESULTS, ['sid=renewed; Path=/', 'rt=; Path=/; Max-Age=0'])
        case '/401': case '/403': case '/503': return page(Number(url.pathname.slice(1)), RESULTS, ANONYMOUS)
        case '/jump403': return page(200, '<p>one moment</p><script>location.href = "/403"</script>')
        case '/login': res.writeHead(302, { location: '/signin', 'set-cookie': ANONYMOUS }); return res.end()
        case '/jslogin': return page(200, '<script>location.href = "/signin"</script>', ['sid=visitor; Path=/'])
        case '/spalogin': return page(200, RESULTS + '<script>history.pushState(null, "", "/signin")</script>', ['sid=visitor; Path=/'])
        case '/loginbox': return page(200, RESULTS + '<input type=password>', ['sid=renewed; Path=/'])
        case '/signin': return page(200, '<form action="/enter"><input type=password name=p><button id=go>go</button></form>')
        case '/enter': return page(200, RESULTS, ['sid=fresh; Path=/', 'rt=fresh; Path=/'])
        case '/cancel403': page(403, POLLING, ANONYMOUS); setTimeout(() => onAnswer?.(), 500); return
        case '/throws403': return page(403, '<script>Object.defineProperty(document, "title", { get() { throw new Error("no") } })</script>', ANONYMOUS)
        case '/popup': return page(200, `<script>window.open(${JSON.stringify(url.searchParams.get('to'))})</script>`, ['sid=renewed; Path=/'])
        case '/plain': return page(200, '<p>plain</p>')
        default: return page(404, 'none')
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    for (const entry of Object.keys(ENTRIES)) for (const kind of CASES) profiles[`${entry}-${kind}`] = undefined
    for (const extra of ['goto403', 'goto403fail', 'gotologin', 'signin', 'asked', 'throws', 'crawl', 'popupown', 'popupaway']) profiles[extra] = undefined
    for (const name of Object.keys(profiles)) { prepare(name); profiles[name] = { storageStatePath: file(name), allowedDomains: [name + '.localhost'], persistState: true } }
    harness = createHarness(detection, { allowPrivateHosts: true, usagePolicy: { minDelayMs: 0, burst: 20, maxConcurrency: 8, retryLimit: 0 }, authProfiles: profiles, defaultAuthProfile: 'crawl' })
  })
  after(async () => {
    await harness?.dispose()
    server?.closeAllConnections(); server?.close()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  for (const [entry, run] of Object.entries(ENTRIES)) {
    it(`${entry}: an ordinary answer is saved as it is, deletions included; a login box alone changes nothing about that`, async () => {
      await run(harness, at(`${entry}-ok`, '/ok'), `${entry}-ok`)
      assert.deepEqual(cookies(`${entry}-ok`), { sid: 'renewed' })
      await run(harness, at(`${entry}-loginbox`, '/loginbox'), `${entry}-loginbox`)
      assert.deepEqual(cookies(`${entry}-loginbox`), { sid: 'renewed', rt: 'token' })
    })
    it(`${entry}: 401 and 403 write nothing, also with results on the page, also when the page went there by itself, also when it is cancelled afterwards`, async () => {
      for (const kind of ['401', '403', 'jump403'] as const) {
        const name = `${entry}-${kind}`
        await run(harness, at(name, '/' + kind), name)
        assert.deepEqual(cookies(name), { sid: 'user', rt: 'token' }, kind)
        assert.equal((await outcome(name))?.outcome, 'skipped', kind)
      }
      const name = `${entry}-cancel403`
      const control = new AbortController()
      onAnswer = () => control.abort()
      const ended = await run(harness, at(name, '/cancel403'), name, control.signal).catch((error: unknown) => error)
      assert.ok(ended instanceof Error || (ended as { executionStatus?: string }).executionStatus === 'cancelled', 'it was cancelled')
      assert.deepEqual(cookies(name), { sid: 'user', rt: 'token' }, 'cancelled')
    })
    it(`${entry}: 503 saves the new value and deletes nothing, also with results on the page`, async () => {
      const name = `${entry}-503`
      await run(harness, at(name, '/503'), name)
      assert.deepEqual(cookies(name), { sid: 'visitor', rt: 'token' })
    })
    it(`${entry}: a page that was sent to a login address writes nothing: by the server, by its script, without loading`, async () => {
      for (const kind of ['login', 'jslogin', 'spalogin'] as const) {
        const name = `${entry}-${kind}`
        await run(harness, at(name, '/' + kind), name)
        assert.deepEqual(cookies(name), { sid: 'user', rt: 'token' }, kind)
      }
    })
  }

  it('an isolated recipe whose second page is a 403, or a login address, writes nothing; also when a step fails there', async () => {
    const goto = (name: string, target: string, ...more: unknown[]) => harness.service.recipe([{ type: 'goto', url: at(name, target) }, ...more] as never, { url: at(name, '/plain'), authProfile: name, isolated: true, schemaVersion: 2, allowedDomains: [name + '.localhost'] })
    assert.equal((await goto('goto403', '/403')).executionStatus, 'completed')
    assert.deepEqual(cookies('goto403'), { sid: 'user', rt: 'token' })
    assert.equal((await goto('goto403fail', '/403', { type: 'click', locator: { css: '#missing' }, timeoutMs: 500 })).executionStatus, 'failed')
    assert.deepEqual(cookies('goto403fail'), { sid: 'user', rt: 'token' })
    await goto('gotologin', '/login')
    assert.deepEqual(cookies('gotologin'), { sid: 'user', rt: 'token' })
  })

  it('a recipe that was sent to the login page and logged in there saves the new login', async () => {
    const result = await harness.service.recipe([{ type: 'click', selector: '#go' }, { type: 'wait', condition: 'time', waitMs: 600 }] as never, { url: at('signin', '/login'), authProfile: 'signin', isolated: true })
    assert.equal(result.executionStatus, 'completed', JSON.stringify(result.failedStep))
    assert.deepEqual(cookies('signin'), { sid: 'fresh', rt: 'fresh' })
  })

  it('a popup counts only when the login covers its host', async () => {
    await harness.service.render(at('popupown', '/popup?to=' + encodeURIComponent(at('popupown', '/403'))), [], { authProfile: 'popupown', waitMs: 600 })
    assert.deepEqual(cookies('popupown'), { sid: 'user', rt: 'token' })
    await harness.service.render(at('popupaway', '/popup?to=' + encodeURIComponent(at('elsewhere', '/403'))), [], { authProfile: 'popupaway', waitMs: 600 })
    assert.deepEqual(cookies('popupaway'), { sid: 'renewed', rt: 'token' })
  })

  it('a login page that was asked for is an ordinary page', async () => {
    await harness.service.render(at('asked', '/signin'), [], { authProfile: 'asked' })
    assert.equal((await outcome('asked'))?.outcome, 'unchanged')
  })

  it('a render whose extractor throws after a 403 writes nothing', async () => {
    await assert.rejects(harness.service.render(at('throws', '/throws403'), [], { authProfile: 'throws' }), /render failed/)
    assert.deepEqual(cookies('throws'), { sid: 'user', rt: 'token' })
  })

  it('a crawl loads no login file, not even the default one', async () => {
    await harness.service.crawl([at('crawl', '/ok')], { maxPages: 1 })
    assert.deepEqual(cookies('crawl'), { sid: 'user', rt: 'token' })
    assert.equal(await outcome('crawl'), undefined)
  })
})
