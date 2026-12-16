/**
 * `pacedBy: 'caller'` on render / snapshot / searchPage / searchResults: honored only with an authProfile that covers the host; then no 429/5xx retries
 * and no per-host delay of the usage governor. A fake browser counts navigations; nothing opens a real page.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveConfig } from '../src/config.ts'
import { BrowserService } from '../src/browser-service.ts'

const TIMEOUT = { timeout: 20_000 }

function setup(status: number, landed?: string, usagePolicy: Record<string, number> = { minDelayMs: 500, burst: 1, maxConcurrency: 2, retryLimit: 2, backoffBaseMs: 1, cooldownMs: 100 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-paced-'))
  const state = path.join(dir, 's.json')
  fs.writeFileSync(state, JSON.stringify({ cookies: [], origins: [] }))
  const gotos: number[] = []
  const gate: { wait?: Promise<void> } = {}
  const svc = new BrowserService(resolveConfig({
    enabled: true, snapshotDir: dir,
    usagePolicy,
    authProfiles: { own: { storageStatePath: state, allowedDomains: ['own.test'] } },
  } as never))
  ;(svc as any).browser = {
    isConnected: () => true, on() {},
    async newContext() {
      return {
        on() {}, async addInitScript() {}, async addCookies() {}, async storageState() { return { cookies: [], origins: [] } }, async close() {},
        async newPage() {
          return {
            on() {}, isClosed: () => false, async close() {}, mainFrame: () => ({}), url: () => 'https://own.test/', setDefaultTimeout() {},
            async goto() { gotos.push(Date.now()); await gate.wait; return { status: () => status, headers: () => ({}), ...landed ? { url: () => landed } : {} } },
            async waitForLoadState() {}, async waitForTimeout() {}, async content() { return '<p>x</p>' },
            async evaluate() { return { title: 't', text: 'Too Many Requests', html: '', items: [], captcha: false, login: false, empty: true, listLike: 0, nodes: 1 } },
          }
        },
      }
    },
  }
  return { svc, gotos, gate, dir }
}

const URL_OWN = 'https://own.test/api'

test('render: a 429 is retried by the governor without the option, and once (no retry) with pacedBy caller on a covered host', TIMEOUT, async () => {
  const plain = setup(429)
  await plain.svc.render(URL_OWN, [], { authProfile: 'own' })
  assert.equal(plain.gotos.length, 3, 'initial try plus retryLimit 2')
  const paced = setup(429)
  const page = await paced.svc.render(URL_OWN, [], { authProfile: 'own', pacedBy: 'caller' })
  assert.equal(paced.gotos.length, 1)
  assert.equal(page.status, 429, 'the status of the page reaches the caller')
  assert.match(page.text, /Too Many/)
  const ok = setup(200)
  assert.equal((await ok.svc.render(URL_OWN, [], { authProfile: 'own', pacedBy: 'caller' })).status, 200)
  const unpaced = await ok.svc.render(URL_OWN, [], { authProfile: 'own' })
  assert.equal('status' in unpaced, false, 'the usual result shape is unchanged')
  await plain.svc.close(); await paced.svc.close(); await ok.svc.close()
})

test('pacedBy caller is ignored without an authProfile, and for a host the login file does not cover', TIMEOUT, async () => {
  const anon = setup(429)
  await anon.svc.render(URL_OWN, [], { pacedBy: 'caller' })
  assert.equal(anon.gotos.length, 3, 'no authProfile: the normal governor')
  const svc = setup(429).svc as any
  assert.equal(svc.callerPaced(URL_OWN, { authProfile: 'own', pacedBy: 'caller' }), true)
  assert.equal(svc.callerPaced('https://sub.own.test/x', { authProfile: 'own', pacedBy: 'caller' }), true)
  assert.equal(svc.callerPaced('https://other.test/x', { authProfile: 'own', pacedBy: 'caller' }), false, 'outside allowedDomains')
  assert.equal(svc.callerPaced(URL_OWN, { authProfile: 'ghost', pacedBy: 'caller' }), false)
  assert.equal(svc.callerPaced(URL_OWN, { authProfile: 'own' }), false)
  assert.equal(svc.callerPaced(URL_OWN, { authProfile: 'own', pacedBy: 'x' as never }), false)
  assert.equal(svc.callerPaced('not a url', { authProfile: 'own', pacedBy: 'caller' }), false)
  const outside = setup(429)
  await assert.rejects(() => outside.svc.render('https://other.test/x', [], { authProfile: 'own', pacedBy: 'caller' }), /not allowed/)
  assert.equal(outside.gotos.length, 0)
  await anon.svc.close()
})

test('snapshot takes the option on the same terms: no retry of 429 / 5xx and no per-host delay when honored, the usual limits when not', TIMEOUT, async () => {
  const snap = (t: ReturnType<typeof setup>, opts: Record<string, unknown>, url = URL_OWN) => t.svc.snapshot(url, [], { outDir: t.dir, screenshot: false, ...opts } as never)
  for (const status of [429, 502, 503, 504]) {
    const t = setup(status)
    const shot = await snap(t, { authProfile: 'own', pacedBy: 'caller' })
    assert.equal(t.gotos.length, 1, String(status))
    assert.deepEqual(Object.keys(shot).sort(), ['finalUrl', 'htmlPath', 'text', 'title'], 'the result shape is unchanged')
    await t.svc.close()
  }
  for (const opts of [{ pacedBy: 'caller' }, { authProfile: 'own' }]) {
    const t = setup(429)
    await snap(t, opts)
    assert.equal(t.gotos.length, 3, JSON.stringify(opts))
    await t.svc.close()
  }
  const outside = setup(429)
  await assert.rejects(snap(outside, { authProfile: 'own', pacedBy: 'caller' }, 'https://other.test/x'), /not allowed/)
  assert.equal(outside.gotos.length, 0)
  await outside.svc.close()
  const gap = async (opts: Record<string, unknown>) => {
    const t = setup(200)
    await snap(t, opts); await snap(t, opts)
    await t.svc.close()
    return t.gotos[1]! - t.gotos[0]!
  }
  assert.ok(await gap({ authProfile: 'own', pacedBy: 'caller' }) < 300)
  assert.ok(await gap({ authProfile: 'own' }) >= 400)
  assert.ok(await gap({ pacedBy: 'caller' }) >= 400, 'without a login file it is ignored')
})

test('a redirect that ends outside the login file\'s domains is not caller-paced: retries and the host cooldown apply as usual', TIMEOUT, async () => {
  const spec = { id: 'own-x', label: 'x', url: () => URL_OWN, item: 'li', title: 'a', link: 'a' } as never
  const opts = { authProfile: 'own', pacedBy: 'caller' } as const
  const calls: Record<string, (t: ReturnType<typeof setup>) => Promise<unknown>> = {
    render: t => t.svc.render(URL_OWN, [], opts),
    snapshot: t => t.svc.snapshot(URL_OWN, [], { ...opts, outDir: t.dir, screenshot: false }),
    searchPage: t => t.svc.searchPage(URL_OWN, spec, opts),
    searchResults: t => t.svc.searchResults(URL_OWN, spec, opts),
  }
  for (const [name, call] of Object.entries(calls)) {
    const away = setup(429, 'https://sso.other.test/login')
    await call(away)
    assert.equal(away.gotos.length, 3, name)
    assert.ok((away.svc as any).usageGovernor.snapshot().backoffEvents > 0, name)
    await away.svc.close()
    const within = setup(429, 'https://sub.own.test/moved')
    await call(within)
    assert.equal(within.gotos.length, 1, name + ': a redirect within the domains stays with the caller')
    assert.equal((within.svc as any).usageGovernor.snapshot().backoffEvents, 0, name)
    await within.svc.close()
  }
})

test('after a redirect to another host the pressure is that host\'s: its cooldown holds the retry, the host that redirected stays free', TIMEOUT, async () => {
  const pressure = (t: ReturnType<typeof setup>, url: string) => { const { consecutiveFailures, blockedUntil } = (t.svc as any).usageGovernor.host(url).state; return [consecutiveFailures, blockedUntil > 0] }
  const calls: Record<string, (t: ReturnType<typeof setup>) => Promise<unknown>> = {
    render: t => t.svc.render(URL_OWN, [], { authProfile: 'own', pacedBy: 'caller' }),
    'render without pacedBy': t => t.svc.render(URL_OWN, [], {}),
    snapshot: t => t.svc.snapshot(URL_OWN, [], { outDir: t.dir, screenshot: false }),
    searchPage: t => t.svc.searchPage(URL_OWN, { item: 'li', title: 'a', link: 'a' }, {}),
  }
  for (const [name, call] of Object.entries(calls)) {
    const t = setup(503, 'https://sso.other.test/busy', { minDelayMs: 0, burst: 20, retryLimit: 1, backoffBaseMs: 300, cooldownMs: 5_000 })
    await call(t)
    assert.equal(t.gotos.length, 2, name)
    assert.ok(t.gotos[1]! - t.gotos[0]! >= 290, `${name}: the retry waits for the host that is under pressure, ${t.gotos[1]! - t.gotos[0]!} ms`)
    assert.deepEqual(pressure(t, 'https://sso.other.test/'), [2, true], name + ': both 503 are counted for the host that answered them')
    assert.deepEqual(pressure(t, URL_OWN), [0, false], name + ': the host that only redirected has none')
    await t.svc.close()
  }
})

test('an answer after a redirect clears the failures of every host that took part', TIMEOUT, async () => {
  const t = setup(200, 'https://sso.other.test/in', { minDelayMs: 0, burst: 20, backoffBaseMs: 1, cooldownMs: 100 })
  const governor = (t.svc as any).usageGovernor
  for (const url of [URL_OWN, 'https://sso.other.test/']) governor.noteResponse(url, 503)
  await t.svc.render(URL_OWN, [], {})
  for (const url of [URL_OWN, 'https://sso.other.test/']) assert.equal(governor.host(url).state.consecutiveFailures, 0, url)
  await t.svc.close()
})

test('the per-host delay is skipped only when honored', TIMEOUT, async () => {
  const gap = async (opts: Record<string, unknown>) => {
    const t = setup(200)
    await t.svc.render(URL_OWN, [], { authProfile: 'own', ...opts })
    await t.svc.render(URL_OWN, [], { authProfile: 'own', ...opts })
    await t.svc.close()
    return t.gotos[1]! - t.gotos[0]!
  }
  assert.ok(await gap({}) >= 400, 'minDelayMs 500 and burst 1 hold the second visit')
  assert.ok(await gap({ pacedBy: 'caller' }) < 300, 'caller-paced: no per-host delay')
})

test('searchPage and searchResults take the option too: no retry, and the 429 comes back as the page state and status', TIMEOUT, async () => {
  const spec = { id: 'own-x', label: 'x', url: () => URL_OWN, item: 'li', title: 'a', link: 'a' } as never
  const plain = setup(429)
  await plain.svc.searchPage(URL_OWN, spec, { authProfile: 'own' })
  assert.equal(plain.gotos.length, 3)
  const paced = setup(429)
  const res = await paced.svc.searchPage(URL_OWN, spec, { authProfile: 'own', pacedBy: 'caller' })
  assert.equal(paced.gotos.length, 1)
  assert.equal(res.status, 429)
  assert.equal(res.state, 'rate_limited')
  const viaResults = setup(429)
  await viaResults.svc.searchResults(URL_OWN, spec, { authProfile: 'own', pacedBy: 'caller' })
  assert.equal(viaResults.gotos.length, 1)
  await plain.svc.close(); await paced.svc.close(); await viaResults.svc.close()
})

test('a caller-paced call that waits for the global slot opens nothing once it is cancelled or the service is closed', TIMEOUT, async () => {
  for (const how of ['cancel', 'close'] as const) {
    const t = setup(200)
    ;(t.svc as any).usageGovernor.policy.maxConcurrency = 1
    let open!: () => void
    t.gate.wait = new Promise(resolve => { open = resolve })
    const front = t.svc.render(URL_OWN, [], { authProfile: 'own', pacedBy: 'caller' }).catch(error => error)
    while (t.gotos.length < 1) await new Promise(resolve => setTimeout(resolve, 5))
    const control = new AbortController()
    const behind = t.svc.render(URL_OWN, [], { authProfile: 'own', pacedBy: 'caller', signal: control.signal }).catch(error => error)
    await new Promise(resolve => setTimeout(resolve, 50))
    const closed = how === 'cancel' ? control.abort() : t.svc.close()
    assert.ok(await behind instanceof Error, how)
    open()
    await front; await closed
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(t.gotos.length, 1, how)
    await t.svc.close()
  }
})

test('a login file that another process takes out of the policy is gone for the next call', TIMEOUT, async () => {
  const t = setup(200)
  const store = (t.svc as any).policyStore
  assert.equal(t.svc.authProfileView('own')!.hasStorageState, true)
  const before = store.effective.bind(store)
  store.refresh = () => true
  store.effective = () => ({ ...before(), authProfiles: {} })
  assert.equal(t.svc.authProfileView('own'), undefined)
  t.svc.reportLoginOutcome({ profile: 'auth:own', platform: 'wiki', action: 'search', outcome: 'ok' })
  assert.equal((await t.svc.loginProfiles()).authLogins, undefined)
  await t.svc.close()
})
