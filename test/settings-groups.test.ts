/**
 * The redesigned groups, below the markup: the pure helpers they use and what the form controller does for them
 * (cross-field problems, the unsaved count, a control edit replacing typed advanced text). The markup itself is
 * checked in settings-card-render.test.ts (server-rendered) and test/e2e/settings-ui.test.ts (in Chromium).
 */
import './support/register-primitives-stub.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { fakeScope } from './e2e/ui/primitives-stub.ts'

const { BrowserSettingsController } = await import('../src/client/form.ts')
const { bytesToUnitText, unitFor, unitTextToBytes } = await import('../src/client/size-units.ts')

test('download size: the largest exact unit is shown, and text converts back to the same byte count', () => {
  assert.equal(unitFor(104_857_600), 'MiB')
  assert.equal(unitFor(1_073_741_824), 'GiB')
  assert.equal(unitFor(1_048_577), 'B')
  assert.equal(unitFor(2_048), 'KiB')
  assert.equal(unitFor(undefined), 'MiB')
  assert.equal(bytesToUnitText(104_857_600, 'MiB'), '100')
  assert.equal(bytesToUnitText(1_610_612_736, 'GiB'), '1.5')
  assert.equal(unitTextToBytes('100', 'MiB'), 104_857_600)
  assert.equal(unitTextToBytes('1.5', 'GiB'), 1_610_612_736)
  assert.equal(unitTextToBytes('', 'MiB'), '')
  assert.equal(unitTextToBytes('0', 'MiB'), undefined)
  assert.equal(unitTextToBytes('abc', 'MiB'), undefined)
  assert.equal(unitTextToBytes('-3', 'MiB'), undefined)
})

function controller(value: Record<string, unknown> = {}, user: Record<string, unknown> = value) {
  const scope = fakeScope({ value, user })
  const form = new BrowserSettingsController(scope as never)
  return { scope, form, props: form.inject() }
}

test('a custom viewport without both sizes blocks the save and names the missing field; the size from the deployment counts', async () => {
  const { scope, form, props } = controller({ viewportMode: 'window' }, {})
  props.edit('viewportMode', 'custom')
  assert.equal(form.snapshot().invalid, true)
  assert.match(form.snapshot().problems.viewportWidth ?? '', /viewportWidth/)
  assert.match(form.snapshot().problems.viewportHeight ?? '', /viewportHeight/)
  await props.save()
  assert.equal(scope.writes.length, 0, 'nothing was written')
  props.edit('viewportWidth', '1280')
  assert.deepEqual(Object.keys(form.snapshot().problems), ['viewportHeight'])
  props.edit('viewportHeight', '720')
  assert.equal(form.snapshot().invalid, false)
  await props.save()
  assert.deepEqual(scope.writes[0]!.ops.map(op => [op.op, op.path[0], op.value]), [['set', 'viewportMode', 'custom'], ['set', 'viewportWidth', 1280], ['set', 'viewportHeight', 720]])
  // A deployed size is enough: a stored `custom` with the sizes already in the section is not a problem.
  const deployed = controller({ viewportMode: 'custom', viewportWidth: 800, viewportHeight: 600 })
  assert.deepEqual(deployed.form.snapshot().problems, {})
})

test('the unsaved count lists the fields a save would write, and goes back to zero on discard or when an edit is undone', () => {
  const { form, props } = controller({ headless: true, maxSessions: 8 }, {})
  assert.deepEqual(form.snapshot().changes, [])
  props.edit('headless', 'false')
  props.edit('maxSessions', '4')
  assert.deepEqual(form.snapshot().changes, ['maxSessions', 'headless'], 'in the card\'s field order')
  props.edit('headless', 'true')
  assert.deepEqual(form.snapshot().changes, ['maxSessions'], 'putting the stored value back is no change')
  props.discard()
  assert.deepEqual(form.snapshot().changes, [])
  // Resetting a stored override counts as a change; resetting an inherited value does not.
  const stored = controller({ headless: false }, { headless: false })
  stored.props.resetField('headless')
  assert.deepEqual(stored.form.snapshot().changes, ['headless'])
})

test('editing through a control replaces what was typed in the advanced text, which is printed again from the fields', () => {
  const { form, props } = controller({ maxSessions: 8 }, {})
  props.editProperties('maxSessions = 3\nthis is not a setting line')
  assert.equal(form.snapshot().properties.invalid, true)
  props.edit('headless', 'false')
  assert.equal(form.snapshot().properties.invalid, false, 'the broken text is gone')
  assert.match(form.snapshot().properties.text, /^maxSessions = 3$/m, 'the text keeps what the fields hold')
  assert.match(form.snapshot().properties.text, /^headless = false$/m)
})

const { domainProblem, idProblem, isPrivateName, parseProfiles, profilePathFor, validAuthProfiles } = await import('../src/client/auth-profiles-form.ts')

test('login profile names and domains: the rules of the dialog', () => {
  assert.equal(idProblem('work-portal', []), undefined)
  assert.equal(idProblem('', []), 'authIdInvalid')
  assert.equal(idProblem('-lead', []), 'authIdInvalid')
  assert.equal(idProblem('a'.repeat(41), []), 'authIdInvalid')
  assert.equal(idProblem('has space', []), 'authIdInvalid')
  assert.equal(idProblem('constructor', []), 'authIdInvalid')
  assert.equal(idProblem('fx', ['fx']), 'authIdExists')
  for (const ok of ['example.com', '*.example.com', 'sub.example.co.uk', 'localhost', '127.0.0.1', 'xn--bcher-kva.example']) assert.equal(domainProblem(ok), undefined, ok)
  for (const bad of ['', 'https://example.com', 'example.com/path', 'example.com:8080', 'two words', '-bad.com', 'a..b', 'user@example.com']) assert.equal(domainProblem(bad), 'authDomainInvalid', bad)
  assert.equal(isPrivateName('localhost'), true)
  assert.equal(isPrivateName('*.corp'), true)
  assert.equal(isPrivateName('10.0.0.5'), true)
  assert.equal(isPrivateName('example.com'), false)
  assert.equal(profilePathFor('/home/u/auth/', 'fx'), '/home/u/auth/fx.json')
  assert.equal(profilePathFor('C:\\dsh\\auth', 'fx'), 'C:\\dsh\\auth\\fx.json')
  assert.deepEqual(parseProfiles('{"a":{"storageStatePath":"/p","allowedDomains":["x.com",3],"persistState":true},"b":5}'), { a: { storageStatePath: '/p', allowedDomains: ['x.com'], persistState: true } })
  assert.deepEqual(parseProfiles('not json'), {})
  assert.equal(validAuthProfiles({ a: { storageStatePath: '/p', allowedDomains: ['x.com'], persistState: false } }), true)
  assert.equal(validAuthProfiles({ a: { storageStatePath: '', allowedDomains: [] } }), false, 'a profile needs a state file')
  assert.equal(validAuthProfiles({ a: { storageStatePath: '/p', allowedDomains: [''] } }), false)
  assert.equal(validAuthProfiles({ a: { storageStatePath: '/p', persistState: 'yes' } }), false)
})

test('login profiles: adding, editing and removing stage one authProfiles write, and undoing the edit leaves the form clean', async () => {
  const stored = { fx: { storageStatePath: '/auth/fx.json', allowedDomains: ['alt.localhost'], persistState: false } }
  const { scope, form, props } = controller({ authProfiles: stored }, { authProfiles: stored })
  assert.deepEqual(form.snapshot().changes, [])
  props.saveAuthProfile('work', { storageStatePath: '/auth/work.json', allowedDomains: ['example.com', '*.corp.example.com'], persistState: true })
  assert.deepEqual(form.snapshot().changes, ['authProfiles'])
  assert.deepEqual(Object.keys(parseProfiles(form.snapshot().jsonFields.authProfiles!.text)).sort(), ['fx', 'work'])
  props.removeAuthProfile('work')
  assert.deepEqual(form.snapshot().changes, [], 'removing what was just added is no change')
  props.saveAuthProfile('fx', { storageStatePath: '/auth/fx.json', allowedDomains: ['alt.localhost', 'b.localhost'], persistState: true })
  props.saveAuthProfile('work', { storageStatePath: '/auth/work.json', allowedDomains: ['example.com'], persistState: false })
  await props.save()
  const write = scope.writes[0]!.ops
  assert.equal(write.length, 1)
  assert.equal(write[0]!.op, 'set')
  assert.equal(write[0]!.path[0], 'authProfiles')
  assert.deepEqual(write[0]!.value, {
    fx: { storageStatePath: '/auth/fx.json', allowedDomains: ['alt.localhost', 'b.localhost'], persistState: true },
    work: { storageStatePath: '/auth/work.json', allowedDomains: ['example.com'], persistState: false },
  })
  // Removing every profile writes an empty map (clearing would let the deployed ones come back).
  props.removeAuthProfile('fx'); props.removeAuthProfile('work')
  await props.save()
  assert.deepEqual(scope.writes[1]!.ops[0]!.value, {})
})

test('login profiles: a hand-typed authProfiles text that is not a map of well-formed profiles blocks the save', () => {
  const { form, props } = controller({}, {})
  props.edit('authProfiles', '{"x":{"storageStatePath":"","allowedDomains":[]}}')
  assert.equal(form.snapshot().invalid, true)
  props.edit('authProfiles', '{"x":{"storageStatePath":"/p","allowedDomains":["a.com"]}}')
  assert.equal(form.snapshot().invalid, false)
})

test('policy keys: each control edits one key of the staged object, the object keeps only what differs from the default, and a refused text blocks the save', async () => {
  const stored = { minDelayMs: 750, maxConcurrency: 2, burst: 3, maxPagesPerRun: 20, maxDepth: 2, retryLimit: 2, backoffBaseMs: 1000, cooldownMs: 30000 }
  const { scope, form, props } = controller({ usagePolicy: stored }, {})
  assert.equal(form.snapshot().policies.usagePolicy.minDelayMs!.overridden, false)
  props.editPolicyKey('usagePolicy', 'minDelayMs', '2000')
  assert.deepEqual(form.snapshot().changes, ['usagePolicy'])
  assert.equal(form.snapshot().policies.usagePolicy.minDelayMs!.overridden, true)
  assert.equal(form.snapshot().jsonFields.usagePolicy!.text, JSON.stringify({ minDelayMs: 2000 }, null, 2), 'only the key that differs')
  // Out of range, not a number, a decimal in an integer key: kept as typed, flagged, and the save is refused.
  for (const [text, problem] of [['60001', 'invalidRange'], ['abc', 'invalidNumber'], ['1.5', 'invalidNumber'], ['-1', 'invalidRange']] as const) {
    props.editPolicyKey('usagePolicy', 'minDelayMs', text)
    assert.equal(form.snapshot().policies.usagePolicy.minDelayMs!.problem, problem, text)
    assert.equal(form.snapshot().policies.usagePolicy.minDelayMs!.text, text)
    assert.equal(form.snapshot().invalid, true)
  }
  await props.save()
  assert.equal(scope.writes.length, 0, 'nothing is written while a key is refused')
  props.editPolicyKey('usagePolicy', 'minDelayMs', '1500')
  props.editPolicyKey('usagePolicy', 'cooldownMs', '45000')
  assert.equal(form.snapshot().invalid, false)
  await props.save()
  assert.deepEqual(scope.writes[0]!.ops, [{ op: 'set', path: ['usagePolicy'], value: { minDelayMs: 1500, cooldownMs: 45000 } }])
  // Back to the default (typed, or by the reset): the key leaves the object; an empty object is still a write of {} when something was stored.
  props.editPolicyKey('usagePolicy', 'minDelayMs', '750')
  props.editPolicyKey('usagePolicy', 'cooldownMs', '')
  await props.save()
  assert.deepEqual(scope.writes[1]!.ops, [{ op: 'set', path: ['usagePolicy'], value: {} }])
})

test('policy keys: the asset policy takes enums, switches, a decimal ratio and the directory, and holds every number to the range the resolver would clamp it to', () => {
  const { form, props } = controller({}, {})
  const state = () => form.snapshot().policies.automationAssets
  props.editPolicyKey('automationAssets', 'persistenceMode', 'manual')
  props.editPolicyKey('automationAssets', 'enabled', 'false')
  props.editPolicyKey('automationAssets', 'minSuccessRate', '0.9')
  props.editPolicyKey('automationAssets', 'directory', '/data/assets')
  assert.deepEqual(JSON.parse(form.snapshot().jsonFields.automationAssets!.text), { enabled: false, directory: '/data/assets', persistenceMode: 'manual', minSuccessRate: 0.9 })
  props.editPolicyKey('automationAssets', 'persistenceMode', 'sometimes')
  assert.equal(state().persistenceMode!.problem, 'invalidChoice')
  props.editPolicyKey('automationAssets', 'persistenceMode', 'suggest')
  assert.equal(state().persistenceMode!.problem, undefined)
  for (const [key, bad] of [['minSuccessRate', '1.2'], ['minSuccessRate', '0.4'], ['minInputSetsForActivation', '6'], ['minInputSetsForActivation', '0'], ['minSuccessfulRuns', '1'], ['maxActiveAssets', '201'], ['catalogTokenBudget', '99']] as const) {
    props.editPolicyKey('automationAssets', key, bad)
    assert.equal(state()[key]!.problem, 'invalidRange', `${key}=${bad}`)
  }
  // A hand-edited raw box replaces what the controls typed.
  props.edit('automationAssets', '{"maxDrafts":12}')
  assert.equal(state().maxDrafts!.text, '12')
  assert.equal(state().minSuccessRate!.problem, undefined)
  assert.equal(form.snapshot().invalid, false)
})

test('prompt entries: one entry is set or removed in the staged draft, an entry equal to the default is no override, and they list in order', () => {
  const defaults = { texts: {}, extras: { groups: { act: { summary: 'click, fill' } }, actions: { 'act.click': { summary: 'click', notes: '' } }, errorHints: { DEADLINE: 'Wait.' } } }
  const scope = fakeScope({ value: {}, user: {} })
  const form = new BrowserSettingsController(scope as never, () => defaults as never)
  const props = form.inject()
  props.setPromptExtra('actions', 'act.click', { summary: 'Click it', notes: 'Use a locator.' })
  props.setPromptExtra('errorHints', 'DEADLINE', 'Try later.')
  props.setPromptExtra('groups', 'act', { summary: 'act things' })
  assert.deepEqual(form.snapshot().prompts.entries.map(entry => `${entry.kind}:${entry.key}`), ['groups:act', 'actions:act.click', 'errorHints:DEADLINE'])
  assert.deepEqual(JSON.parse(form.snapshot().jsonFields.prompts!.text), { groups: { act: { summary: 'act things' } }, actions: { 'act.click': { summary: 'Click it', notes: 'Use a locator.' } }, errorHints: { DEADLINE: 'Try later.' } })
  // Equal to the default: not an override, so the entry leaves the list.
  props.setPromptExtra('errorHints', 'DEADLINE', 'Wait.')
  props.setPromptExtra('groups', 'act', { summary: 'click, fill' })
  assert.deepEqual(form.snapshot().prompts.entries.map(entry => entry.key), ['act.click'])
  // Removing the last one leaves no prompts at all; when nothing was stored, the form is clean again.
  props.setPromptExtra('actions', 'act.click', undefined)
  assert.deepEqual(form.snapshot().prompts.entries, [])
  assert.deepEqual(form.snapshot().changes, [])
  // An entry with no text is not an entry.
  props.setPromptExtra('actions', 'act.hover', { summary: '', notes: '' })
  assert.deepEqual(form.snapshot().prompts.entries, [])
})

test('OpenCLI login profiles: add, edit and remove stage one loginProfiles write; removing a profile clears a default that named it; undoing leaves the form clean', async () => {
  const stored = { work: { label: 'Work', opencliProfile: 'work', platforms: ['zhihu'] } }
  const { scope, form, props } = controller({ loginProfiles: stored, defaultLoginProfile: 'work' }, { loginProfiles: stored, defaultLoginProfile: 'work' })
  assert.deepEqual(form.snapshot().changes, [])
  props.saveLoginProfile('home', { label: ' Home ', opencliProfile: '  ', platforms: ['weibo'] })
  assert.deepEqual(form.snapshot().changes, ['loginProfiles'])
  const staged = JSON.parse(form.snapshot().jsonFields.loginProfiles!.text)
  assert.deepEqual(staged.home, { label: 'Home', platforms: ['weibo'] }, 'trimmed, and a blank OpenCLI profile is left out')
  props.removeLoginProfile('home')
  assert.deepEqual(form.snapshot().changes, [], 'removing what was just added is no change')
  props.saveLoginProfile('work', { label: 'Work', opencliProfile: 'work', platforms: ['zhihu', 'weibo'] })
  props.removeLoginProfile('work')
  assert.equal(form.snapshot().fields.defaultLoginProfile.text, '', 'the default that named it is cleared')
  props.saveLoginProfile('home', { label: 'Home', platforms: [] })
  await props.save()
  assert.deepEqual(scope.writes[0]!.ops.map(op => [op.op, op.path[0]]).sort(), [['set', 'loginProfiles'], ['unset', 'defaultLoginProfile']].sort())
  assert.deepEqual(scope.writes[0]!.ops.find(op => op.path[0] === 'loginProfiles')!.value, { home: { label: 'Home', platforms: [] } })
})

test('OpenCLI login profiles: the card applies the server rules before a save (ids, labels, OpenCLI profile, platforms, the 16 profile cap)', async () => {
  const { validLoginProfiles, loginIdProblem, loginPlatformProblem, loginOpencliProblem, loginLabelProblem, relativeAge } = await import('../src/client/login-profiles-form.ts')
  const ok = { a: { label: 'A', opencliProfile: 'main', platforms: ['zhihu'] } }
  assert.equal(validLoginProfiles(ok), true)
  assert.equal(validLoginProfiles({ A: ok.a }), false, 'uppercase id')
  assert.equal(validLoginProfiles({ a: { label: '' } }), false)
  assert.equal(validLoginProfiles({ a: { label: 'x'.repeat(41) } }), false)
  assert.equal(validLoginProfiles({ a: { label: 'A', opencliProfile: '-x' } }), false)
  assert.equal(validLoginProfiles({ a: { label: 'A', opencliProfile: 'a b' } }), false)
  assert.equal(validLoginProfiles({ a: { label: 'A', platforms: ['Zhihu'] } }), false)
  assert.equal(validLoginProfiles({ a: { label: 'A', platforms: ['x', 'x'] } }), false)
  assert.equal(validLoginProfiles(Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`p${i}`, { label: 'P' }]))), false)
  assert.equal(loginIdProblem('work', ['work']), 'loginIdExists')
  assert.equal(loginIdProblem('Work', []), 'loginIdInvalid')
  assert.equal(loginIdProblem('__proto__', []), 'loginIdInvalid')
  assert.equal(loginIdProblem('new', Array.from({ length: 16 }, (_, i) => `p${i}`)), 'loginIdLimit')
  assert.equal(loginPlatformProblem('ZH', []), 'loginPlatformInvalid')
  assert.equal(loginOpencliProblem(''), false)
  assert.equal(loginOpencliProblem('-x'), true)
  assert.equal(loginLabelProblem(''), true)
  const now = Date.parse('2026-12-01T12:00:00Z')
  assert.deepEqual([relativeAge('2026-12-01T11:59:30Z', now), relativeAge('2026-12-01T11:55:00Z', now), relativeAge('2026-12-01T09:00:00Z', now), relativeAge('2026-11-29T12:00:00Z', now), relativeAge('junk', now)],
    [{ unit: 'now', n: 0 }, { unit: 'minutes', n: 5 }, { unit: 'hours', n: 3 }, { unit: 'days', n: 2 }, undefined])
  // A hand-typed text that is not a valid map blocks the save.
  const { form, props } = controller({}, {})
  props.edit('loginProfiles', '{"A":{"label":"x"}}')
  assert.equal(form.snapshot().invalid, true)
  props.edit('loginProfiles', '{"a":{"label":"x","platforms":["zhihu"]}}')
  assert.equal(form.snapshot().invalid, false)
})

test('OpenCLI login routing: strategies, scope, site rates and warm tabs stage one write each; undoing leaves the form clean; removing a profile takes it out of strategies and scope', async () => {
  const profiles = { work: { label: 'Work', platforms: ['zhihu'] }, home: { label: 'Home', platforms: [] } }
  const stored = { loginProfiles: profiles, loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] }, weibo: { mode: 'fixed', profiles: ['home'] } }, loginScope: ['work', 'home'], siteRates: { zhihu: { minIntervalMs: 3000 } }, warmTabs: { enabled: true, idleSeconds: 120 } }
  const { scope, form, props } = controller(stored, stored)
  assert.deepEqual(form.snapshot().changes, [])
  props.saveLoginStrategy('bilibili', { mode: 'fixed', profiles: ['home'] })
  assert.deepEqual(form.snapshot().changes, ['loginStrategies'])
  props.removeLoginStrategy('bilibili')
  assert.deepEqual(form.snapshot().changes, [], 'removing what was just added is no change')
  props.setLoginScope(['home']); assert.deepEqual(form.snapshot().changes, ['loginScope'])
  props.setLoginScope(['work', 'home']); assert.deepEqual(form.snapshot().changes, [])
  props.saveSiteRate('weibo', { minIntervalMs: 0, maxIntervalMs: 0 }); assert.deepEqual(form.snapshot().changes, ['siteRates'])
  props.removeSiteRate('weibo'); assert.deepEqual(form.snapshot().changes, [])
  props.setWarmTabs({ enabled: false, idleSeconds: 120 }); assert.deepEqual(form.snapshot().changes, ['warmTabs'])
  props.setWarmTabs({ enabled: true, idleSeconds: 120 }); assert.deepEqual(form.snapshot().changes, [])
  // An empty scope clears the setting.
  props.setLoginScope([])
  assert.equal(form.snapshot().fields.loginScope?.text ?? form.snapshot().jsonFields.loginScope!.text, '')
  props.setLoginScope(['work', 'home'])
  // Removing a login profile takes its id out of the strategies (a strategy left empty goes) and of the scope.
  props.removeLoginProfile('home')
  assert.deepEqual(JSON.parse(form.snapshot().jsonFields.loginStrategies!.text), { zhihu: { mode: 'failover', profiles: ['work'] } })
  assert.deepEqual(JSON.parse(form.snapshot().jsonFields.loginScope!.text), ['work'])
  props.saveSiteRate('weibo', { minIntervalMs: 1000, maxIntervalMs: 2000 })
  props.setWarmTabs({ enabled: false, idleSeconds: 300 })
  await props.save()
  const writes = Object.fromEntries(scope.writes[0]!.ops.map(op => [op.path[0], op]))
  assert.deepEqual(writes.siteRates!.value, { zhihu: { minIntervalMs: 3000 }, weibo: { minIntervalMs: 1000, maxIntervalMs: 2000 } })
  assert.deepEqual(writes.warmTabs!.value, { enabled: false, idleSeconds: 300 })
  assert.deepEqual(writes.loginScope!.value, ['work'])
})

test('OpenCLI login routing: the card applies the server rules before a save', async () => {
  const f = await import('../src/client/login-routing-form.ts')
  const ok = { zhihu: { mode: 'failover', profiles: ['work', 'home'] } }
  assert.equal(f.validLoginStrategies(ok), true)
  assert.equal(f.validLoginStrategies({ Zhihu: ok.zhihu }), false, 'uppercase platform')
  assert.equal(f.validLoginStrategies({ zhihu: { mode: 'random', profiles: ['work'] } }), false)
  assert.equal(f.validLoginStrategies({ zhihu: { mode: 'fixed', profiles: [] } }), false, 'at least one profile')
  assert.equal(f.validLoginStrategies({ zhihu: { mode: 'fixed', profiles: Array.from({ length: 9 }, (_, i) => `p${i}`) } }), false, 'at most 8')
  assert.equal(f.validLoginStrategies({ zhihu: { mode: 'fixed', profiles: Array.from({ length: 8 }, (_, i) => `p${i}`) } }), true)
  assert.equal(f.validLoginStrategies({ zhihu: { mode: 'fixed', profiles: ['a', 'a'] } }), false)
  assert.equal(f.validSiteRates({ zhihu: { minIntervalMs: 0, maxIntervalMs: 0 } }), true)
  assert.equal(f.validSiteRates({ zhihu: { minIntervalMs: 600_000 } }), true)
  assert.equal(f.validSiteRates({ zhihu: { minIntervalMs: 600_001 } }), false)
  assert.equal(f.validSiteRates({ zhihu: { minIntervalMs: 5, maxIntervalMs: 4 } }), false)
  assert.equal(f.validSiteRates({ zhihu: { minIntervalMs: 1.5 } }), false)
  assert.equal(f.validWarmTabs({ enabled: false, idleSeconds: 30 }), true)
  assert.equal(f.validWarmTabs({ idleSeconds: 29 }), false)
  assert.equal(f.validWarmTabs({ idleSeconds: 3601 }), false)
  assert.equal(f.validWarmTabs({ enabled: 'yes' }), false)
  assert.equal(f.validWarmTabs({ other: 1 }), false)
  assert.equal(f.validLoginScope(['work']), true)
  assert.equal(f.validLoginScope(['Work']), false)
  assert.equal(f.rateProblem('3000', ''), undefined)
  assert.equal(f.rateProblem('', ''), 'rateMinInvalid')
  assert.equal(f.rateProblem('3000', '2000'), 'rateMaxBelowMin')
  assert.equal(f.rateProblem('3000', 'x'), 'rateMaxInvalid')
  assert.equal(f.rateProblem('700000', ''), 'rateMinInvalid')
  assert.deepEqual(f.rateFromText('1000', ''), { minIntervalMs: 1000 })
  assert.equal(f.routingProfileProblem('ghost', ['work'], [], 8), 'routingProfileUnknown')
  assert.equal(f.routingProfileProblem('work', ['work'], Array(8).fill('x'), 8), 'routingProfileLimit')
  assert.equal(f.routingPlatformProblem('zhihu', ['zhihu']), 'strategyPlatformExists')
  assert.equal(f.routingPlatformProblem('__proto__', []), 'strategyPlatformInvalid')
  const { form, props } = controller({}, {})
  props.edit('loginStrategies', '{"zhihu":{"mode":"random","profiles":["a"]}}'); assert.equal(form.snapshot().invalid, true)
  props.edit('loginStrategies', '{"zhihu":{"mode":"fixed","profiles":["a"]}}'); assert.equal(form.snapshot().invalid, false)
  props.edit('warmTabs', '{"idleSeconds":5}'); assert.equal(form.snapshot().invalid, true)
  props.edit('warmTabs', '{"idleSeconds":60}'); assert.equal(form.snapshot().invalid, false)
  props.edit('loginScope', '["Work"]'); assert.equal(form.snapshot().invalid, true)
})

test('OpenCLI login help: addresses and muted platforms stage one write each, undoing leaves the form clean, and the card applies the server rules before a save', async () => {
  const f = await import('../src/client/login-help-form.ts')
  const stored = { loginPages: { zhihu: { loginUrl: 'https://mine.example/login' } }, loginSuggestions: { muted: ['weibo'] } }
  const { scope, form, props } = controller(stored, stored)
  assert.deepEqual(form.snapshot().changes, [])
  props.saveLoginPage('bilibili', { loginUrl: 'https://b.example/login', registerUrl: '' })
  assert.deepEqual(form.snapshot().changes, ['loginPages'])
  props.removeLoginPage('bilibili')
  assert.deepEqual(form.snapshot().changes, [], 'removing what was just added is no change')
  props.saveLoginPage('zhihu', { loginUrl: '', registerUrl: '' })
  assert.deepEqual(JSON.parse(form.snapshot().jsonFields.loginPages!.text === '' ? '{}' : form.snapshot().jsonFields.loginPages!.text), {}, 'an entry with no address is removed')
  props.saveLoginPage('zhihu', { loginUrl: 'https://mine.example/login' })
  assert.deepEqual(form.snapshot().changes, [])
  props.setLoginMuted(['weibo', 'zhihu']); assert.deepEqual(form.snapshot().changes, ['loginSuggestions'])
  props.setLoginMuted(['weibo']); assert.deepEqual(form.snapshot().changes, [])
  props.setLoginMuted([])
  assert.equal(form.snapshot().jsonFields.loginSuggestions!.text, '', 'an empty list clears the setting')
  props.setLoginMuted(['weibo', 'zhihu'])
  props.saveLoginPage('reddit', { loginUrl: ' https://r.example/in ', registerUrl: 'https://r.example/up' })
  await props.save()
  const writes = Object.fromEntries(scope.writes[0]!.ops.map(op => [op.path[0], op]))
  assert.deepEqual(writes.loginSuggestions!.value, { muted: ['weibo', 'zhihu'] })
  assert.deepEqual(writes.loginPages!.value, { zhihu: { loginUrl: 'https://mine.example/login' }, reddit: { loginUrl: 'https://r.example/in', registerUrl: 'https://r.example/up' } })
  // The rules.
  assert.equal(f.validLoginPages({ zhihu: { loginUrl: 'https://a.example/' } }), true)
  assert.equal(f.validLoginPages({ zhihu: { loginUrl: 'http://a.example/' } }), false)
  assert.equal(f.validLoginPages({ zhihu: { loginUrl: 'https://a.example/' + 'a'.repeat(300) } }), false)
  assert.equal(f.validLoginPages({ Zhihu: { loginUrl: 'https://a.example/' } }), false)
  assert.equal(f.validLoginPages({ zhihu: { other: 'https://a.example/' } }), false)
  assert.equal(f.validLoginSuggestions({ muted: ['zhihu'] }), true)
  assert.equal(f.validLoginSuggestions({ muted: ['Zhihu'] }), false)
  assert.equal(f.validLoginSuggestions({ muted: ['a', 'a'] }), false)
  assert.equal(f.validLoginSuggestions({ other: [] }), false)
  assert.equal(f.pageUrlProblem(''), false)
  assert.equal(f.pageUrlProblem('ftp://x'), true)
  const fresh = controller({}, {})
  fresh.props.edit('loginPages', '{"zhihu":{"loginUrl":"http://x/"}}'); assert.equal(fresh.form.snapshot().invalid, true)
  fresh.props.edit('loginPages', '{"zhihu":{"loginUrl":"https://x.example/"}}'); assert.equal(fresh.form.snapshot().invalid, false)
})
