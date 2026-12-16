/** The merge rules of a `persistState` write-back, without a browser (see src/auth-state.ts). */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { INDEXEDDB_LIMIT_BYTES, readContextState, readStateFile, scopeState, writeBackState, writeBackStateWithRetry, type SaveLedger, type StorageCookie, type StorageState } from '../src/auth-state.ts'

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

/** Make `fs.renameSync` fail with EBUSY for the calls `fails` picks (by target name and call number, from 1). */
function busyRename(t: TestContext, fails: (target: string, call: number) => boolean) {
  const rename = fs.renameSync
  let call = 0
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (fails(path.basename(to), ++call)) throw Object.assign(new Error('EBUSY: resource busy, rename ' + to), { code: 'EBUSY' })
    rename(from, to)
  })
  return () => call
}

/** A file whose login cookie the site has deleted: only the backup still has it. */
function partlyLoggedOut(t: TestContext) {
  const f = stateFile(t, state([cookie('sid'), cookie('stats', '1')]))
  writeBackState(f.file, DOMAINS, state([cookie('sid'), cookie('stats', '1')]), state([cookie('stats', '1')]))
  const read = () => [f.file, f.file + '.bak'].map(file => fs.readFileSync(file, 'utf8'))
  assert.match(read()[1]!, /"sid"/)
  return { ...f, read, update: [f.file, DOMAINS, state([cookie('stats', '1')]), state([cookie('stats', '2')])] as const }
}

test('when the main file cannot be replaced the backup stays what it was', t => {
  const f = partlyLoggedOut(t)
  const before = f.read()
  busyRename(t, target => target === 'p.json')
  assert.throws(() => writeBackState(...f.update), /could not be written \(EBUSY\)$/)
  assert.deepEqual(f.read(), before)
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ['p.json', 'p.json.bak'])
})

test('the backup also survives a file that stays busy through every Windows retry', async t => {
  const f = partlyLoggedOut(t)
  const before = f.read()
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  const calls = busyRename(t, target => target === 'p.json')
  await assert.rejects(writeBackStateWithRetry(...f.update), /EBUSY/)
  assert.ok(calls() > 1, 'it was retried')
  assert.deepEqual(f.read(), before)
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ['p.json', 'p.json.bak'])
})

test('when the second rename (the backup) fails the main file is put back', t => {
  const f = partlyLoggedOut(t)
  const before = f.read()
  busyRename(t, (_target, call) => call === 2)
  assert.throws(() => writeBackState(...f.update), /could not be written \(EBUSY\)$/)
  assert.deepEqual(f.read(), before)
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ['p.json', 'p.json.bak'])
})

test('when the main file cannot even be put back, its previous version is not deleted', t => {
  const f = partlyLoggedOut(t)
  const before = f.read()
  busyRename(t, (_target, call) => call >= 2)
  assert.throws(() => writeBackState(...f.update), (error: Error) => {
    assert.match(error.message, /was replaced, but its backup could not be/)
    assert.equal(error.message.includes(f.dir), false)
    return true
  })
  assert.equal(f.read()[1], before[1], 'the old backup is still there')
  const left = fs.readdirSync(f.dir).filter(name => name.startsWith('p.json.bak.tmp-'))
  assert.equal(left.length, 1)
  assert.equal(fs.readFileSync(path.join(f.dir, left[0]!), 'utf8'), before[0])
})

for (const [what, content] of Object.entries({
  'cookies that are not a list': { cookies: { sid: 'made-up-secret' }, origins: [] },
  'a cookie that is not an object': { cookies: ['made-up-secret'], origins: [] },
  'a cookie without a domain': { cookies: [{ name: 'sid', value: 'made-up-secret' }], origins: [] },
  'a cookie value that is not text': { cookies: [{ name: 'made-up-secret', value: 1, domain: 'example.com' }], origins: [] },
  'origins that are not a list': { cookies: [], origins: 'made-up-secret' },
  'localStorage that is not a list': { cookies: [], origins: [{ origin: 'https://example.com', localStorage: { token: 'made-up-secret' } }] },
  'cookies that are null': { cookies: null, origins: [] },
  'a cookie expiry that is null': { cookies: [{ ...cookie('made-up-secret'), expires: null }], origins: [] },
  'a cookie flag that is not a boolean': { cookies: [{ ...cookie('made-up-secret'), httpOnly: 'yes' }], origins: [] },
  'origins that are null': { cookies: [], origins: null },
  'localStorage that is null': { cookies: [], origins: [{ origin: 'https://example.com', localStorage: null }] },
  'IndexedDB that is null': { cookies: [], origins: [{ origin: 'https://example.com', localStorage: [], indexedDB: null }] },
  'a list instead of a state': ['made-up-secret'],
  'null': null,
})) {
  test(`valid JSON with the wrong structure is refused and leaves the file and its backup alone: ${what}`, t => {
    const f = stateFile(t, content)
    fs.writeFileSync(f.file + '.bak', 'good backup')
    const before = fs.readFileSync(f.file, 'utf8')
    assert.throws(() => writeBackState(f.file, DOMAINS, state([]), state([cookie('a')])), (error: Error) => {
      assert.equal(error.message, 'does not have the structure of a storageState file')
      return true
    })
    assert.equal(fs.readFileSync(f.file, 'utf8'), before)
    assert.equal(fs.readFileSync(f.file + '.bak', 'utf8'), 'good backup')
  })
}

test('two sessions that each drop one cookie do not empty the file between them', t => {
  const f = stateFile(t, state([cookie('a'), cookie('b')]))
  const baseline = state([cookie('a'), cookie('b')])
  assert.equal(writeBackState(f.file, DOMAINS, baseline, state([cookie('b')])), 'written')
  assert.equal(writeBackState(f.file, DOMAINS, baseline, state([cookie('a')])), 'kept')
  assert.deepEqual(f.cookies(), ['b=v'])
})

const local = (entries: Record<string, string>) => [{ origin: 'https://example.com', localStorage: Object.entries(entries).map(([name, value]) => ({ name, value })) }]

test('a wiped context still adds its new localStorage keys, but takes or blanks none the login needs', t => {
  const f = stateFile(t, state([cookie('sid', 'rotated')], local({ token: 't', pref: '1' })))
  const result = writeBackState(f.file, DOMAINS, state([cookie('sid', 'old')], local({ token: 't', pref: '1' })), state([], local({ token: '', added: '1' })))
  assert.equal(result, 'kept')
  assert.deepEqual(f.cookies(), ['sid=rotated'])
  assert.deepEqual(readStateFile(f.file)!.origins, local({ token: 't', pref: '1', added: '1' }))
})

test('a wiped context keeps the login even when another session has added a cookie since', t => {
  const f = stateFile(t, state([cookie('sid'), cookie('stats')]))
  assert.equal(writeBackState(f.file, DOMAINS, state([cookie('sid')]), state([])), 'kept')
  assert.deepEqual(f.cookies(), ['sid=v', 'stats=v'])
})

test('a parent-domain cookie needs the parent domain in the list, which then covers every subdomain', () => {
  const cookies = [cookie('parent', 'v', { domain: '.example.com' }), cookie('www', 'v', { domain: 'www.example.com' }), cookie('mail', 'v', { domain: 'mail.example.com' })]
  const names = (domains: string[]) => scopeState({ cookies }, domains).cookies.map(entry => entry.name)
  assert.deepEqual(names(['www.example.com']), ['www'])
  assert.deepEqual(names(['example.com']), ['parent', 'www', 'mail'])
})

test('fields that are left out are fine', t => {
  const f = stateFile(t, { origins: [{ origin: 'https://example.com' }] })
  assert.equal(writeBackState(f.file, DOMAINS, state([]), state([cookie('a')])), 'written')
  assert.deepEqual(f.cookies(), ['a=v'])
})

test('what a save changed counts only once it is in the file', t => {
  const f = stateFile(t, state([cookie('login')]))
  const ledger: SaveLedger = new Map()
  const save = (order: number, value: string) => writeBackState(f.file, DOMAINS, state([cookie('login')]), state([cookie('login'), cookie('token', value)]), { order, ledger })
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }, { times: 1 })
  assert.throws(() => save(2, 'newer'), /could not be written/)
  assert.equal(ledger.size, 0, 'a save that failed changed nothing')
  assert.equal(save(1, 'older'), 'written')
  assert.equal(save(2, 'newer'), 'written')
  assert.equal(save(1, 'older'), 'unchanged')
  assert.deepEqual(f.cookies(), ['login=v', 'token=newer'])
})

test('a save that is given up while the file is busy does not try again', async t => {
  const f = stateFile(t, state([cookie('a')]))
  const before = fs.readFileSync(f.file, 'utf8')
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  let wanted = true
  let tries = 0
  t.mock.method(fs, 'renameSync', () => { tries++; throw Object.assign(new Error('busy'), { code: 'EBUSY' }) })
  const saving = writeBackStateWithRetry(f.file, DOMAINS, state([cookie('a')]), state([cookie('b')]), { check: () => { if (!wanted) throw new Error('given up') } })
  wanted = false
  await assert.rejects(saving, /given up/)
  assert.equal(tries, 1)
  assert.equal(fs.readFileSync(f.file, 'utf8'), before)
})

const db = (name: string, value: string) => ({ name, version: 1, stores: [{ name: 't', autoIncrement: false, records: [{ key: 'tok', value }], indexes: [] }] })
const withDatabases = (databases: unknown[], entries: { name: string; value: string }[] = []): StorageState => ({ cookies: [cookie('a')], origins: databases.length || entries.length ? [{ origin: 'https://example.com', localStorage: entries, indexedDB: databases }] : [], databasesRead: true })

test('IndexedDB goes by database: what the context changed is saved, the rest of the file stays', t => {
  const f = stateFile(t, withDatabases([db('auth', 'old'), db('cache', 'one'), db('stale', 'one')]))
  const baseline = withDatabases([db('auth', 'old'), db('cache', 'one'), db('stale', 'one')])
  // Meanwhile another session has changed `cache`.
  fs.writeFileSync(f.file, JSON.stringify(withDatabases([db('auth', 'old'), db('cache', 'two'), db('stale', 'one')])))
  assert.equal(writeBackState(f.file, DOMAINS, baseline, withDatabases([db('auth', 'new'), db('cache', 'one'), db('extra', 'x')])), 'written')
  assert.deepEqual((readStateFile(f.file)!.origins as StorageState['origins'])[0]!.indexedDB, [db('auth', 'new'), db('cache', 'two'), db('extra', 'x')])
})

test('databases that were not read are not deleted; ones that were read and are gone are, and the empty origin with them', t => {
  const baseline = withDatabases([db('auth', 'old')])
  const f = stateFile(t, baseline)
  const unread = { ...withDatabases([]), databasesRead: false }
  assert.equal(writeBackState(f.file, DOMAINS, baseline, unread), 'unchanged')
  assert.equal(writeBackState(f.file, DOMAINS, baseline, withDatabases([])), 'written')
  assert.deepEqual(readStateFile(f.file)!.origins, [])
})

test('a wiped context adds only databases the file does not have', t => {
  const baseline = withDatabases([db('auth', 'old')])
  const f = stateFile(t, baseline)
  assert.equal(writeBackState(f.file, DOMAINS, baseline, { ...withDatabases([db('auth', 'anonymous'), db('new', 'x')]), cookies: [] }), 'kept')
  assert.deepEqual((readStateFile(f.file)!.origins as StorageState['origins'])[0]!.indexedDB, [db('auth', 'old'), db('new', 'x')])
})

test('IndexedDB that cannot be read or is too large is left out, and the rest is read all the same', async () => {
  const plain = { cookies: [cookie('a')], origins: [] }
  const context = (answer: () => unknown) => ({ asked: [] as unknown[], async storageState(options?: { indexedDB?: boolean }) { this.asked.push(options?.indexedDB === true); return options?.indexedDB ? answer() : plain } })
  const failing = context(() => { throw new Error('cannot serialize') })
  assert.deepEqual(await readContextState(failing), { state: plain, databasesRead: false })
  const large = context(() => ({ ...plain, origins: [{ origin: 'https://example.com', localStorage: [], indexedDB: [db('big', 'x'.repeat(INDEXEDDB_LIMIT_BYTES))] }] }))
  assert.deepEqual(await readContextState(large), { state: plain, databasesRead: false })
  assert.deepEqual(large.asked, [true, false])
  const small = context(() => ({ ...plain, origins: [{ origin: 'https://example.com', localStorage: [], indexedDB: [db('auth', 'x')] }] }))
  assert.equal((await readContextState(small)).databasesRead, true)
})
