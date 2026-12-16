/** `finalUrl` of render and snapshot in a real browser: HTTP redirects, jumps made by the page, and the standalone entry. */
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createStandaloneBrowser, type StandaloneBrowser } from '../../src/standalone.ts'
import { detectBrowser } from './support.ts'

const detection = detectBrowser()

describe('finalUrl', { skip: detection.ok ? false : detection.reason }, () => {
  let browser: StandaloneBrowser, server: http.Server, base: string, dir: string

  before(async () => {
    server = http.createServer((req, res) => {
      const page = (body: string) => { res.setHeader('content-type', 'text/html'); res.end(`<title>t</title><body>${body}</body>`) }
      if (req.url === '/moved') { res.writeHead(302, { location: '/end?from=http#part' }); return res.end() }
      if (req.url === '/script') return page('<script>location.replace("/end?from=script")</script>')
      if (req.url === '/later') return page('<script>setTimeout(() => { location.href = "/end?from=timer" }, 100)</script>')
      if (req.url === '/history') return page('<p>the page</p><script>history.replaceState(null, "", "/shown")</script>')
      return page(`<p>arrived at ${req.url}</p>`)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-final-url-'))
    browser = createStandaloneBrowser({ dataDir: dir })
  })
  after(async () => {
    await browser?.close()
    server?.closeAllConnections(); server?.close()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  const cases: [string, string, string][] = [
    ['no jump', '/plain?q=1', '/plain'], ['an HTTP redirect', '/moved', '/end'], ['a jump by the page', '/script', '/end'],
    ['a jump shortly after loading', '/later', '/end'], ['an address changed without loading', '/history', '/shown'],
  ]
  for (const [title, from, to] of cases) {
    it(`${title}: render, snapshot and searchPage say where the page ended`, async () => {
      const rendered = await browser.service.render(base + from, [])
      assert.equal(rendered.finalUrl, base + to)
      const shot = await browser.service.snapshot(base + from, [], { outDir: dir, screenshot: false })
      assert.equal(shot.finalUrl, base + to)
      const found = await browser.service.searchPage(base + from, { item: '.none', title: 'a', link: 'a' }, { timeoutMs: 1_000 })
      assert.equal(found.finalUrl, base + to, 'searchPage names it the same way')
      if (to.startsWith('/end')) { assert.match(rendered.text, /arrived at \/end/); assert.match(shot.text, /arrived at \/end/) }
    })
  }

  it('a user name, a password and a query in the address do not come back', async () => {
    const address = base.replace('//', '//someone:secret@') + '/plain?token=x'
    assert.equal((await browser.service.render(address, [])).finalUrl, base + '/plain')
    assert.equal((await browser.service.searchPage(address, { item: '.none', title: 'a', link: 'a' }, { timeoutMs: 1_000 })).finalUrl, base + '/plain')
  })
})
