/** The merge rules of a `persistState` write-back, without a browser (see src/auth-state.ts). */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readStateFile, scopeState, writeBackState, type StorageCookie, type StorageState } from '../src/auth-state.ts'

const DOMAINS = ['example.com']
const NOW = Math.floor(Date.now() / 1000)
const cookie = (name: string, value = 'v', over: Partial<StorageCookie> = {}): StorageCookie => ({ name, value, domain: 'example.com', path: '/', expires: NOW + 86_400, ...over })
const state = (cookies: StorageCookie[], origins: StorageState['origins'] = []): StorageState => ({ cookies, origins })

function stateFile(t: TestContext, content?: unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-auth-state-'))
  t.after(() => { fs.chmodSync(dir, 0o700); fs.rmSync(dir, { recursive: true, force: true }) })
  const file = path.join(dir, 'p.json')
  if (content !== undefined) fs.writeFileSync(file, JSON.stringify(content))
  return { dir, file, cookies: () => (readStateFile(file)!.cookies as StorageCookie[]).map(entry => `${entry.name}=${entry.value}`).sort() }
}

test('a deletion applies only while the file still holds the value the context started from', t => {
  const f = stateFile(t, state([cookie('a', 'old'), cookie('b', 'rotated'), cookie('keep')]))
  const baseline = state([cookie('a', 'old'), cookie('b', 'old'), cookie('keep')])
  assert.equal(writeBackState(f.file, DOMAINS, baseline, state([cookie('keep')])), 'written')
  assert.deepEqual(f.cookies(), ['b=rotated', 'keep=v'])
})

test('a renewed expiry neither revives a deleted cookie nor undoes a rotated value; a newly received value is written', t => {
  const renewed = { expires: NOW + 999_999 }
  const f = stateFile(t, state([cookie('rotated', 'new'), cookie('same')]))
  const baseline = state([cookie('rotated', 'old'), cookie('same'), cookie('deleted'), cookie('reissued', 'old')])
  const current = state([cookie('rotated', 'old', renewed), cookie('same', 'v', renewed), cookie('deleted', 'v', renewed), cookie('reissued', 'new')])
  assert.equal(writeBackState(f.file, DOMAINS, baseline, current), 'written')
  assert.deepEqual(f.cookies(), ['reissued=new', 'rotated=new', 'same=v'])
  assert.equal((readStateFile(f.file)!.cookies as StorageCookie[]).find(entry => entry.name === 'same')!.expires, renewed.expires)
})

test('other domains, unknown fields, IndexedDB and expired cookies of the file are carried over', t => {
  const f = stateFile(t, {
    cookies: [cookie('a'), cookie('past', 'v', { expires: 946_684_800 }), cookie('other', 'v', { domain: '.other.test' })],
    origins: [{ origin: 'https://example.com', localStorage: [{ name: 'x', value: '1' }], indexedDB: [{ name: 'db' }] }, { origin: 'https://other.test', localStorage: [{ name: 'y', value: '1' }] }],
    note: 'mine',
  })
  const baseline = state([cookie('a')], [{ origin: 'https://example.com', localStorage: [{ name: 'x', value: '1' }] }])
  assert.equal(writeBackState(f.file, DOMAINS, baseline, state([cookie('a'), cookie('b')])), 'written')
  assert.deepEqual(f.cookies(), ['a=v', 'b=v', 'other=v', 'past=v'])
  const saved = readStateFile(f.file)!
  assert.equal(saved.note, 'mine')
  assert.deepEqual(saved.origins, [{ origin: 'https://example.com', localStorage: [], indexedDB: [{ name: 'db' }] }, { origin: 'https://other.test', localStorage: [{ name: 'y', value: '1' }] }])
})

test('a cookie that ran out while the context was open is not a deletion', t => {
  const ended = cookie('short', 'v', { expires: NOW - 5 })
  const f = stateFile(t, state([ended, cookie('a')]))
  assert.equal(writeBackState(f.file, DOMAINS, state([ended, cookie('a')]), state([cookie('a')])), 'unchanged')
  assert.deepEqual(f.cookies(), ['a=v', 'short=v'])
})

test('the file is kept when the context has no usable cookie left, also when the site only blanked the values', t => {
  const f = stateFile(t, state([cookie('a'), cookie('b')]))
  const before = fs.readFileSync(f.file, 'utf8')
  const baseline = state([cookie('a'), cookie('b')])
  assert.equal(writeBackState(f.file, DOMAINS, baseline, state([])), 'kept')
  assert.equal(writeBackState(f.file, DOMAINS, baseline, state([cookie('a', ''), cookie('b', '')])), 'kept')
  assert.equal(fs.readFileSync(f.file, 'utf8'), before)
  assert.equal(fs.existsSync(f.file + '.bak'), false)
  // Cookies of a domain outside the profile, or expired ones, are not a login worth protecting.
  const g = stateFile(t, state([cookie('past', 'v', { expires: 946_684_800 }), cookie('o', 'v', { domain: 'other.test' })]))
  assert.equal(writeBackState(g.file, DOMAINS, state([]), state([cookie('blank', '')])), 'written')
})

test('a context that never had cookies still saves its localStorage beside the file\'s cookies', t => {
  const f = stateFile(t, state([cookie('a')]))
  assert.equal(writeBackState(f.file, DOMAINS, state([]), state([], [{ origin: 'https://example.com', localStorage: [{ name: 'x', value: '1' }] }])), 'written')
  assert.deepEqual(f.cookies(), ['a=v'])
})

test('a missing file is created, an unchanged state writes nothing, and the backup holds the previous version', t => {
  const f = stateFile(t)
  assert.equal(writeBackState(f.file, DOMAINS, state([]), state([])), 'written')
  assert.equal(fs.existsSync(f.file + '.bak'), false)
  assert.equal(writeBackState(f.file, DOMAINS, state([]), state([])), 'unchanged')
  writeBackState(f.file, DOMAINS, state([]), state([cookie('a')]))
  const first = fs.readFileSync(f.file, 'utf8')
  writeBackState(f.file, DOMAINS, state([cookie('a')]), state([cookie('a'), cookie('b')]))
  assert.equal(fs.readFileSync(f.file + '.bak', 'utf8'), first)
})

test('a failed write leaves the file and the backup as they were and no temporary file', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'needs POSIX permissions and a non-root user' : false }, t => {
  const f = stateFile(t, state([cookie('a')]))
  writeBackState(f.file, DOMAINS, state([]), state([cookie('b')]))
  const read = () => [f.file, f.file + '.bak'].map(file => fs.readFileSync(file, 'utf8'))
  const before = read()
  fs.chmodSync(f.dir, 0o500)
  assert.throws(() => writeBackState(f.file, DOMAINS, state([]), state([cookie('c')])), (error: Error) => {
    assert.match(error.message, /could not be written \(E/)
    assert.equal(error.message.includes(f.dir), false)
    return true
  })
  assert.deepEqual(read(), before)
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ['p.json', 'p.json.bak'])
})

test('a damaged file is neither overwritten nor quoted', t => {
  const f = stateFile(t)
  fs.writeFileSync(f.file, 'sid=made-up-secret')
  assert.throws(() => writeBackState(f.file, DOMAINS, state([]), state([cookie('a')])), (error: Error) => {
    assert.equal(error.message, 'is not valid JSON')
    return true
  })
  assert.equal(fs.readFileSync(f.file, 'utf8'), 'sid=made-up-secret')
})

test('a parent-domain cookie needs the parent domain in the list, which then covers every subdomain', () => {
  const cookies = [cookie('parent', 'v', { domain: '.example.com' }), cookie('www', 'v', { domain: 'www.example.com' }), cookie('mail', 'v', { domain: 'mail.example.com' })]
  const names = (domains: string[]) => scopeState({ cookies }, domains).cookies.map(entry => entry.name)
  assert.deepEqual(names(['www.example.com']), ['www'])
  assert.deepEqual(names(['example.com']), ['parent', 'www', 'mail'])
})
