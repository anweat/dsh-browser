/**
 * `pacedBy: 'caller'` on render / searchPage / searchResults: honored only with an authProfile that covers the host; then no 429/5xx retries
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

function setup(status: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-paced-'))
  const state = path.join(dir, 's.json')
  fs.writeFileSync(state, JSON.stringify({ cookies: [], origins: [] }))
  const gotos: number[] = []
  const svc = new BrowserService(resolveConfig({
    enabled: true, snapshotDir: dir,
    usagePolicy: { minDelayMs: 500, burst: 1, maxConcurrency: 2, retryLimit: 2, backoffBaseMs: 1, cooldownMs: 100 },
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
            async goto() { gotos.push(Date.now()); return { status: () => status, headers: () => ({}) } },
            async waitForLoadState() {}, async waitForTimeout() {},
            async evaluate() { return { title: 't', text: 'Too Many Requests', html: '', items: [], captcha: false, login: false, empty: true, listLike: 0, nodes: 1 } },
          }
        },
      }
    },
  }
  return { svc, gotos }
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
