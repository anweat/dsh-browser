/** `finalUrl` of render / snapshot: where the page was when it was read. The real redirects are in test/e2e/final-url.test.ts. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { landedUrl } from '../src/browser-service.ts'

const at = (url: string) => landedUrl({ url: () => url })

test('the user name and the password are removed, the rest of the address is kept', () => {
  assert.equal(at('https://someone:secret@site.test:8443/a/b?q=1&x=%20#part'), 'https://site.test:8443/a/b?q=1&x=%20#part')
  assert.equal(at('http://someone@site.test/'), 'http://site.test/')
  assert.equal(at('https://site.test/plain'), 'https://site.test/plain')
})

test('an address that cannot be told is left out, without an error', () => {
  for (const url of ['', 'about:blank', 'chrome-error://chromewebdata/', 'data:text/html,x', 'not a url']) assert.equal(at(url), undefined, url)
  assert.equal(landedUrl({}), undefined)
  assert.equal(landedUrl({ url: () => { throw new Error('the page is closed') } }), undefined)
})
