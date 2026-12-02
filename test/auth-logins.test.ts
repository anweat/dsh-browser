/**
 * Platforms used with a login file (AuthProfile), no OpenCLI: login statuses recorded under `auth:<id>`, `loginHelp` for a
 * login file with the command that saves it, and `authProfileView`. Nothing opens a browser or touches the network.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveConfig } from '../src/config.ts'
import { BrowserService } from '../src/browser-service.ts'
import { saveLoginCommand } from '../src/login-help.ts'

const TIMEOUT = { timeout: 20_000 }

function service(extra: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-auth-logins-'))
  const state = path.join(dir, 'wiki-state.json')
  const config = resolveConfig({
    browserDataDir: dir, enabled: true, opencliEnabled: false,
    loginProfiles: { work: { label: 'Work', platforms: ['zhihu'] } },
    authProfiles: { wiki: { storageStatePath: state, allowedDomains: ['wiki.corp', '*.docs.corp'] }, bare: { storageStatePath: '', allowedDomains: [] } },
    ...extra,
  } as never)
  const svc = new BrowserService(config, { login: { writeDelayMs: 0, log: () => {} } })
  return { svc, dir, state, file: path.join(dir, 'login-status.json') }
}

test('auth: a report for an existing login file is recorded without any declaration, for search and read', TIMEOUT, async () => {
  const t = service()
  t.svc.reportLoginOutcome({ profile: 'auth:wiki', platform: 'wiki', action: 'search', outcome: 'ok' })
  t.svc.reportLoginOutcome({ profile: 'auth:wiki', platform: 'wiki', action: 'read', outcome: 'needs_login', code: 'redirect' })
  t.svc.reportLoginOutcome({ profile: 'auth:wiki', platform: 'jira_2', action: 'search', outcome: 'blocked' })
  const view = await t.svc.loginProfiles()
  assert.deepEqual(view.profiles.map(p => p.status), [[]], 'login file rows are not OpenCLI profile rows')
  assert.equal(view.authLogins?.length, 1)
  assert.equal(view.authLogins![0]!.id, 'wiki')
  assert.deepEqual(view.authLogins![0]!.platforms, ['jira_2', 'wiki'])
  assert.deepEqual(view.authLogins![0]!.status.map(r => [r.platform, r.action, r.state]), [['jira_2', 'search', 'blocked'], ['wiki', 'read', 'needs_login'], ['wiki', 'search', 'ready']])
  await t.svc.close()
  assert.equal(JSON.parse(fs.readFileSync(t.file, 'utf8')).rows.length, 3, 'written to the same login-status.json')
})

test('auth: a report is ignored for an unknown login file, a bad platform id or another action; read is for auth: only', TIMEOUT, async () => {
  const t = service()
  const bad = [
    { profile: 'auth:ghost', platform: 'wiki', action: 'search', outcome: 'ok' },
    { profile: 'auth:', platform: 'wiki', action: 'search', outcome: 'ok' },
    { profile: 'auth:wiki', platform: 'Wiki', action: 'search', outcome: 'ok' },
    { profile: 'auth:wiki', platform: 'a b', action: 'search', outcome: 'ok' },
    { profile: 'auth:wiki', platform: 'x'.repeat(33), action: 'search', outcome: 'ok' },
    { profile: 'auth:wiki', platform: '', action: 'search', outcome: 'ok' },
    { profile: 'auth:wiki', platform: 'wiki', action: 'download', outcome: 'ok' },
    { profile: 'auth:__proto__', platform: 'wiki', action: 'search', outcome: 'ok' },
  ]
  for (const input of bad) assert.equal(t.svc.reportLoginOutcome(input as never), undefined)
  // `read` is not recorded for an OpenCLI profile name.
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'zhihu', action: 'read', outcome: 'ok' })
  const view = await t.svc.loginProfiles()
  assert.equal(view.authLogins, undefined)
  assert.deepEqual(view.profiles[0]!.status, [], 'read was not recorded for an OpenCLI profile')
  t.svc.reportLoginOutcome({ profile: 'work', platform: 'zhihu', action: 'search', outcome: 'ok' })
  assert.equal((await t.svc.loginProfiles()).profiles[0]!.status.length, 1, 'search still is')
  await t.svc.close()
})

test('auth: rows of a login file that no longer exists stay in the file but are not shown', TIMEOUT, async () => {
  const t = service()
  t.svc.reportLoginOutcome({ profile: 'auth:wiki', platform: 'wiki', action: 'search', outcome: 'ok' })
  await t.svc.close()
  const again = new BrowserService(resolveConfig({ browserDataDir: t.dir, enabled: true, opencliEnabled: false, authProfiles: {} } as never), { login: { writeDelayMs: 0, log: () => {} } })
  assert.equal((await again.loginProfiles()).authLogins, undefined)
  await again.close()
})

test('loginHelp for a login file: auth true, no button, and the save command only with loginUrl, domains and a state file path', TIMEOUT, async () => {
  const t = service({ loginPages: undefined, loginSuggestions: { muted: ['wiki'] } })
  const full = t.svc.loginHelp({ profile: 'auth:wiki', platform: 'wiki', loginUrl: 'http://wiki.corp/login', domains: ['wiki.corp', 'sso.corp'] })
  assert.deepEqual(full, { platform: 'wiki', auth: true, loginUrl: 'http://wiki.corp/login', canOpenLogin: false, muted: true, saveLoginCommand: `node scripts/save-login.mjs --url http://wiki.corp/login --domains wiki.corp,sso.corp ${t.state.includes(' ') ? `'${t.state}'` : t.state}` })
  const noUrl = t.svc.loginHelp({ profile: 'auth:wiki', platform: 'other', domains: ['wiki.corp'] })
  assert.deepEqual(noUrl, { platform: 'other', auth: true, canOpenLogin: false, muted: false })
  const noDomains = t.svc.loginHelp({ profile: 'auth:wiki', platform: 'other', loginUrl: 'http://wiki.corp/login', domains: [] })
  assert.equal(noDomains.saveLoginCommand, undefined)
  // No state file path on the login file, or no such login file: no command.
  assert.equal(t.svc.loginHelp({ profile: 'auth:bare', platform: 'x', loginUrl: 'http://a.corp/', domains: ['a.corp'] }).saveLoginCommand, undefined)
  const ghost = t.svc.loginHelp({ profile: 'auth:ghost', platform: 'x', loginUrl: 'http://a.corp/', domains: ['a.corp'] })
  assert.equal(ghost.saveLoginCommand, undefined)
  assert.equal(ghost.auth, true)
  assert.ok(!(t.svc.loginHelp({ profile: 'auth:wiki', platform: 'wiki' }) instanceof Promise), 'synchronous')
  await t.svc.close()
})

test('saveLoginCommand quotes what is not plainly safe', () => {
  assert.equal(saveLoginCommand({ loginUrl: 'http://w.corp/login?a=1&b=2', domains: ['w.corp'], storageStatePath: '/tmp/my state/it\'s.json' }),
    `node scripts/save-login.mjs --url 'http://w.corp/login?a=1&b=2' --domains w.corp '/tmp/my state/it'\\''s.json'`)
})

test('authProfileView: id, allowedDomains and whether a state file is configured; no path, no contents, undefined for unknown ids', TIMEOUT, async () => {
  const t = service()
  fs.writeFileSync(t.state, JSON.stringify({ cookies: [{ name: 'sid', value: 'SECRET-COOKIE', domain: 'wiki.corp', path: '/' }], origins: [] }))
  const view = t.svc.authProfileView('wiki')
  assert.deepEqual(view, { id: 'wiki', allowedDomains: ['wiki.corp', '*.docs.corp'], hasStorageState: true })
  assert.deepEqual(Object.keys(view!).sort(), ['allowedDomains', 'hasStorageState', 'id'])
  const text = JSON.stringify(view)
  assert.ok(!text.includes('SECRET-COOKIE') && !text.includes(t.dir) && !text.includes('state'.concat('.json')), 'no cookie, no path')
  assert.equal(t.svc.authProfileView('bare')!.hasStorageState, false)
  for (const id of ['ghost', '', '__proto__', 'constructor', 5 as never]) assert.equal(t.svc.authProfileView(id), undefined)
  // The returned list is a copy.
  view!.allowedDomains.push('evil.example')
  assert.deepEqual(t.svc.authProfileView('wiki')!.allowedDomains, ['wiki.corp', '*.docs.corp'])
  assert.ok(!(t.svc.authProfileView('wiki') instanceof Promise), 'synchronous')
  await t.svc.close()
})
