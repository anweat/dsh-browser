/**
 * What the real SettingsCard puts on the page, read from its rendered markup (not from a list of field names):
 *   - every public configuration field is a control or carries a note saying where to edit it;
 *   - every text control has an accessible name; the key lists printed under the policy boxes are the code's own lists.
 * The card is bundled with the rolldown that tsdown ships and rendered with react-dom/server.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { before } from 'node:test'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-tools') return { url: 'data:text/javascript,export const defineTool = value => value', shortCircuit: true }
    return nextResolve(specifier, context)
  },
})

const require = createRequire(import.meta.url)
const { Config } = await import('../src/config.ts')

type Render = (options?: Record<string, unknown>) => { html: string; missingKeys: string[] }
let renderCard: Render | undefined
let skip: string | undefined

before(async () => {
  try {
    const fromTsdown = createRequire(require.resolve('tsdown/package.json'))
    const rolldown = await import(fromTsdown.resolve('rolldown'))
    const entry = new URL('./ui/ssr-entry.tsx', import.meta.url).pathname
    const stub = new URL('./e2e/ui/primitives-stub.ts', import.meta.url).pathname
    const bundle = await rolldown.rolldown({
      input: entry, platform: 'node', logLevel: 'silent',
      resolve: { alias: { '@deepseek-ai/dsh-client-ui-primitives': stub } },
      transform: { define: { 'process.env.NODE_ENV': '"development"' }, jsx: { runtime: 'automatic' } },
    } as never)
    const { output } = await bundle.generate({ format: 'esm' })
    await bundle.close()
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-ssr-')), 'card.mjs')
    fs.writeFileSync(file, output[0]!.code)
    renderCard = (await import(pathToFileURL(file).href)).renderCard
  } catch (error) { skip = `could not bundle the card (rolldown from tsdown): ${String(error)}`; console.log(`[settings-card-render] SKIPPED: ${skip}`) }
})

const draft = {
  id: 'a1', kind: 'recipe', status: 'draft', name: 'Search', revision: 2, testStatus: 'passed', domains: ['example.com'], inputNames: ['q'], tags: [], description: '',
  schemaVersion: 1, recipe: [], contentHash: 'abcdef012345', successCount: 0, failureCount: 0, createdAt: 'x', updatedAt: 'x',
  testCredentials: [{ revision: 2, contentHash: 'abcdef012345', passed: true, testedAt: '2026-01-01T00:00:00Z', executionStatus: 'completed', validationStatus: 'passed', evidenceLevel: 'verified', inputsDigest: 'd', inputSetsOnly: true,
    inputSets: [{ index: 0, inputsDigest: 'aa', passed: true, executionStatus: 'completed', validationStatus: 'passed', outputsDigest: 'x' }, { index: 1, inputsDigest: 'bb', passed: true, executionStatus: 'completed', validationStatus: 'passed', outputsDigest: 'x' }], warnings: ['PARAMETERIZATION_SUSPECT'] }],
  pendingDisambiguation: [{ index: 0 }],
}
const variants: Record<string, Record<string, unknown>> = {
  'nothing selected': {},
  'a v1 draft with a suspect test': { selected: draft, editor: { testUrl: 'https://example.com/', converted: { sourceName: 'Old', notes: ['n'] }, notice: { kind: 'backend', message: 'm' } } },
  'an active asset': { selected: { ...draft, status: 'active', schemaVersion: 2 } },
}

/** The ids of the controls and the notes the card rendered. */
function fieldsRendered(html: string): { controls: string[]; notes: string[] } {
  return {
    // Ids with a dash belong to a part of a field (a policy key's input `usagePolicy-minDelayMs`, the raw box `usagePolicy-json`, a prompt box `prompts-…`).
    controls: [...new Set([...html.matchAll(/<(?:input|textarea|select)[^>]*\bid="plugin-config-dsh-browser-([A-Za-z0-9-]+)"/g)].map(match => match[1]!).filter(id => !id.includes('-')).concat([...html.matchAll(/data-dsb-field="([A-Za-z0-9]+)"/g)].map(match => match[1]!)))],
    notes: [...html.matchAll(/data-dsh-browser-config-note="([A-Za-z0-9]+)"/g)].map(match => match[1]!),
  }
}

test('every public config field has exactly one entry in the card: a control, or a note; the properties text is only a mirror', async (t) => {
  if (skip) return t.skip(skip)
  const { MISPLACED_CONFIG_KEYS } = await import('../src/config.ts')
  const publicFields = Object.keys((Config as unknown as { dict: Record<string, unknown> }).dict).filter(field => !MISPLACED_CONFIG_KEYS.includes(field))
  assert.ok(publicFields.length >= 21, 'the schema has the fields this test was written against')
  // Rows that exist only while they apply: a custom viewport size, the proxy address and bypass list. Render them present.
  const conditional = { viewportMode: 'custom', proxyServer: 'http://127.0.0.1:7890' }
  // Fields whose group is not rebuilt yet: still reachable through the properties text. Emptied as each group lands.
  const pending: string[] = []
  for (const locale of ['en', 'zh'] as const) {
    const { html, missingKeys } = renderCard!({ locale, fieldTexts: conditional })
    assert.deepEqual(missingKeys, [], `every label and hint the card asks for exists in ${locale}`)
    const { controls, notes } = fieldsRendered(html)
    const editor = /<textarea[^>]*id="plugin-config-dsh-browser-properties"[^>]*>([\s\S]*?)<\/textarea>/.exec(html)
    assert.ok(editor, 'the default-parameters text is rendered')
    const text = editor![1]!.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&amp;', '&')
    const inEditor = (field: string) => new RegExp(`^#? ?${field} =`, 'm').test(text)
    for (const field of publicFields) {
      const control = controls.filter(id => id === field).length === 1
      const note = notes.includes(field)
      assert.equal(controls.filter(id => id === field).length > 1, false, `config field "${field}" has more than one control in the ${locale} card`)
      if (pending.includes(field)) { assert.ok(inEditor(field), `${field} is still a line of the properties text`); continue }
      assert.ok(control || note, `config field "${field}" is neither a control nor a note in the ${locale} card`)
      assert.equal([control, note].filter(Boolean).length, 1, `config field "${field}" is shown as ${[control && 'a control', note && 'a note'].filter(Boolean).join(' and ')}`)
    }
    // Nothing on the card points at a field the schema does not have (the properties text is a mirror, not a field).
    for (const id of controls.filter(id => id !== 'properties')) assert.ok(publicFields.includes(id), `control ${id} is not a config field`)
    for (const id of notes) assert.ok(publicFields.includes(id), `note ${id} is not a config field`)
    for (const field of ['enabled', 'automationMode', 'toolSurface', 'opencliEnabled', 'browserRuntime', 'channel', 'headless', 'maxSessions', 'args', 'viewportMode', 'viewportWidth', 'viewportHeight', 'userAgent', 'locale', 'timezoneId', 'proxyServer', 'proxyBypass', 'downloadDir', 'downloadMaxBytes', 'usagePolicy', 'automationAssets', 'authProfiles', 'defaultAuthProfile', 'loginProfiles', 'defaultLoginProfile', 'loginStrategies', 'loginScope', 'siteRates', 'warmTabs', 'loginPages', 'loginSuggestions', 'allowPrivateHosts', 'storageStatePath', 'prompts']) assert.ok(controls.includes(field), `${field} is a control`)
    for (const field of ['rulePacks', 'evaluateGrants', 'autoReview']) {
      assert.ok(notes.includes(field), `${field} has a note`)
      assert.ok(!controls.includes(field), `${field} cannot be edited on the card`)
    }
    assert.equal(html.includes(locale === 'zh' ? '配置文件' : 'config file'), true, 'the note says where to edit')
  }
  // Every key of the two policy objects has its own input in the card, and the raw box lists the keys the code accepts.
  const { ASSET_POLICY_KEYS, USAGE_POLICY_KEYS } = await import('../src/policy-keys.ts')
  const rendered = renderCard!({}).html
  const policyRows = (field: string) => [...rendered.matchAll(new RegExp(`data-dsb-policy-key="${field}\\.([A-Za-z]+)"`, 'g'))].map(match => match[1]!)
  assert.deepEqual(policyRows('usagePolicy'), [...USAGE_POLICY_KEYS], 'one row per usagePolicy key, in the code\'s order')
  assert.deepEqual(policyRows('automationAssets').toSorted(), [...ASSET_POLICY_KEYS].toSorted(), 'one row per automationAssets key')
  // The conditional rows are absent while they do not apply.
  const plain = fieldsRendered(renderCard!({}).html).controls
  for (const field of ['viewportWidth', 'viewportHeight', 'proxyServer', 'proxyBypass']) assert.equal(plain.includes(field), false, `${field} appears only when it applies`)
})

test('the policy boxes list every key the code accepts, in both locales (maxTestCredentials and minInputSetsForActivation included)', async (t) => {
  if (skip) return t.skip(skip)
  const { ASSET_POLICY_KEYS, USAGE_POLICY_KEYS } = await import('../src/policy-keys.ts')
  assert.ok(ASSET_POLICY_KEYS.includes('maxTestCredentials') && ASSET_POLICY_KEYS.includes('minInputSetsForActivation'))
  for (const locale of ['en', 'zh'] as const) {
    const { html } = renderCard!({ locale })
    const hintOf = (field: string) => html.match(new RegExp(`data-dsh-field="plugin-config-dsh-browser-${field}-json"[\\s\\S]*?<p>([^<]*)</p>`))?.[1] ?? ''
    for (const [field, keys] of [['automationAssets', ASSET_POLICY_KEYS], ['usagePolicy', USAGE_POLICY_KEYS]] as const) {
      const hint = hintOf(field)
      const listed = hint.slice(hint.lastIndexOf(locale === 'zh' ? '可用键名：' : 'Keys:')).replace(/^[^:：]*[:：]\s*/, '').split(/,\s*/)
      assert.deepEqual(listed, [...keys], `${field} hint (${locale}) lists exactly the code's keys`)
    }
  }
})

test('the policy overlay clear button is usable while a corrupt overlay file is being ignored (the warning tells people to use it)', (t) => {
  if (skip) return t.skip(skip)
  const clear = (html: string) => html.match(/<button[^>]*data-dsb-action="policy-clear"[^>]*>/)?.[0] ?? ''
  const disabled = (html: string) => /\sdisabled(=|\s|>)/.test(clear(html))
  for (const locale of ['en', 'zh'] as const) {
    assert.ok(clear(renderCard!({ locale }).html), 'the card has the clear button')
    assert.equal(disabled(renderCard!({ locale }).html), false, 'enabled while an overlay is active')
    // Nothing to clear: no overlay and no warning.
    assert.equal(disabled(renderCard!({ locale, policyReport: { overlayActive: false } }).html), true, 'disabled when there is nothing to clear')
    // The overlay file was edited outside the plugin: it is ignored, the report says so, and clearing is the way out.
    const ignored = renderCard!({ locale, policyReport: { overlayActive: false, warning: 'policy overlay was ignored: the checksum does not match' } }).html
    assert.equal(disabled(ignored), false, 'enabled while the overlay file is ignored with a warning')
    assert.ok(ignored.includes('data-dsh-browser-policy-warning'))
  }
})

test('the prompts group offers "Export default text" (the dialog is opened from it) and never asks anyone to run pnpm', (t) => {
  if (skip) return t.skip(skip)
  for (const locale of ['en', 'zh'] as const) {
    const { html } = renderCard!({ locale })
    assert.equal(/pnpm/i.test(html), false, `the ${locale} card never mentions pnpm`)
    assert.match(html, locale === 'zh' ? /导出默认文本/ : /Export default text/)
    assert.ok(html.includes('data-dsh-browser-prompts-export'))
    assert.equal(html.includes('data-dsh-browser-prompts-defaults'), false, 'the box lives in the dialog, which is closed')
  }
})

test('every text control of the card has an accessible name, in every state of the asset panel', (t) => {
  if (skip) return t.skip(skip)
  for (const [name, options] of Object.entries(variants)) {
    for (const locale of ['en', 'zh'] as const) {
      const { html, missingKeys } = renderCard!({ ...options, locale })
      assert.deepEqual(missingKeys, [], `${name}: no missing translations in ${locale}`)
      const controls = controlsOf(html)
      assert.ok(controls.length > 10, `${name}: the card has its controls (${controls.length})`)
      assert.deepEqual(controls.filter(control => !control.named).map(control => control.tag + '#' + (control.id ?? '(no id)')), [], `${name}/${locale}: controls without an accessible name`)
    }
  }
  // The asset editor and the test box are among them.
  const html = renderCard!({ ...variants['a v1 draft with a suspect test']! }).html
  const ids = controlsOf(html).map(control => control.id)
  assert.ok(ids.includes('dsh-browser-asset-editor'))
})

interface Control { tag: string; id?: string; named: boolean }

/** Every text-entry control in the markup with whether it has a name: aria-label, aria-labelledby, an enclosing label, or a label for its id. */
function controlsOf(html: string): Control[] {
  const controls: { control: Control; inLabel: boolean }[] = []
  const labels = new Map<string, string>()
  const stack: { for?: string; text: string; controls: Control[] }[] = []
  const attr = (attrs: string, name: string) => attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1]
  for (const match of html.matchAll(/<(\/?)([a-zA-Z0-9]+)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g)) {
    const [, closing, tag, attrs = '', text] = match
    if (text !== undefined) { for (const label of stack) label.text += text; continue }
    if (tag === 'label') {
      if (!closing) stack.push({ ...attr(attrs, 'for') ? { for: attr(attrs, 'for') } : {}, text: '', controls: [] })
      else {
        const label = stack.pop()!
        if (label.for && label.text.trim()) labels.set(label.for, label.text.trim())
        for (const control of label.controls) if (label.text.trim()) control.named = true
      }
      continue
    }
    if (closing || !['input', 'textarea', 'select'].includes(tag!)) continue
    if (tag === 'input' && ['hidden', 'submit', 'button'].includes(attr(attrs, 'type') ?? '')) continue
    const control: Control = { tag: tag!, ...attr(attrs, 'id') ? { id: attr(attrs, 'id')! } : {}, named: !!(attr(attrs, 'aria-label')?.trim() || attr(attrs, 'aria-labelledby')) }
    for (const label of stack) label.controls.push(control)
    controls.push({ control, inLabel: stack.length > 0 })
  }
  return controls.map(entry => ({ ...entry.control, named: entry.control.named || (!!entry.control.id && labels.has(entry.control.id)) }))
}

test('the default-parameters editor lists line-level problems with the line number and key, and warns about unknown keys', (t) => {
  if (skip) return t.skip(skip)
  const text = ['# comment', '', 'viewportMode = custom', 'viewportHeight = 600', 'proxyServer = ftp://127.0.0.1:1', 'downloadDir = relative/dir', 'headless = maybe', 'bogusKey = 1', 'enabled = false', 'not a line'].join('\n')
  for (const locale of ['en', 'zh'] as const) {
    const { html, missingKeys } = renderCard!({ locale, propertiesText: text, fieldTexts: { viewportMode: 'custom' } })
    assert.deepEqual(missingKeys, [], locale)
    assert.match(html, /data-dsh-browser-properties-errors/)
    assert.match(html, /line 5: proxyServer scheme must be one of http, https, socks5, socks4/)
    assert.match(html, /line 6: downloadDir must be an absolute directory path/)
    assert.match(html, /line 7: headless must be true or false/)
    assert.match(html, /line 10: expected &quot;key = value&quot;|line 10: expected "key = value"/)
    assert.match(html, /viewportMode=custom needs viewportWidth/)
    assert.doesNotMatch(html, /viewportMode=custom needs viewportHeight/)
    assert.match(html, /data-dsh-browser-properties-warnings/)
    assert.match(html, /line 8: unknown setting &quot;bogusKey&quot; is ignored|line 8: unknown setting "bogusKey" is ignored/)
    assert.match(html, /line 9: enabled is not a default parameter/)
    assert.match(html, /aria-invalid="true"/)
  }
  const clean = renderCard!({ fieldTexts: { viewportMode: 'window', proxyServer: 'http://127.0.0.1:7890' } })
  assert.doesNotMatch(clean.html, /data-dsh-browser-properties-errors/)
  assert.match(clean.html, /proxyServer = http:\/\/127\.0\.0\.1:7890/)
  assert.match(clean.html, /# userAgent =/)
  // Every key is preceded by its comment, in the card's language.
  const propertiesOf = (html: string) => (/<textarea[^>]*id="plugin-config-dsh-browser-properties"[^>]*>([\s\S]*?)<\/textarea>/.exec(html)?.[1] ?? '').replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&amp;', '&')
  assert.match(propertiesOf(clean.html), /# Proxy such as http:\/\/127\.0\.0\.1:7890[^\n]*\nproxyServer = http:\/\/127\.0\.0\.1:7890\n/)
  const zh = renderCard!({ locale: 'zh', fieldTexts: { viewportMode: 'custom' } })
  assert.match(propertiesOf(zh.html), /# 视口：window = 浏览器默认 \| 720p（1280x720）[^\n]*默认 window\nviewportMode = custom\n/)
})

test('configuration warnings of the running plugin are counted in the status summary (the list itself is in its dialog)', (t) => {
  if (skip) return t.skip(skip)
  const { html } = renderCard!({ configWarnings: ['config proxyServer="ftp://x" was ignored: scheme must be one of http, https, socks5, socks4; no proxy is used instead. Fix: ...'] })
  assert.match(html, /data-dsb-warnings-count="1"/)
  assert.match(renderCard!().html, /data-dsb-warnings-count="0"/)
})

test('the prompts group lists every text with its state, and only the entries that were changed', (t) => {
  if (skip) return t.skip(skip)
  const stored = { prompts: { rootNote: 'Prefer search first.', tools: { browser_index: { description: 'Short index.' } }, actions: { 'act.click': { summary: 'Click it' } }, errorHints: { DEADLINE: 'Wait longer.' } } }
  for (const locale of ['en', 'zh'] as const) {
    const { html, missingKeys } = renderCard!({ locale, values: stored })
    assert.deepEqual(missingKeys, [], locale)
    const list = html.slice(html.indexOf('data-dsb-prompt-list'), html.indexOf('data-dsb-entry-list'))
    for (const id of ['indexDescription', 'callDescription', 'rootGuide', 'rootNote', 'skillDescription', 'skillBodyFile', 'skillAppend']) assert.ok(list.includes(`data-dsb-item="${id}"`), `${id} is a row`)
    const row = (id: string) => list.slice(list.indexOf(`data-dsb-item="${id}"`)).split('data-dsb-item=')[1] ?? ''
    assert.match(row('rootNote'), locale === 'zh' ? /已覆盖/ : /overridden/)
    assert.match(row('indexDescription'), locale === 'zh' ? /已覆盖/ : /overridden/)
    assert.match(row('rootGuide'), locale === 'zh' ? /默认/ : /default/)
    assert.doesNotMatch(row('rootGuide'), locale === 'zh' ? /已覆盖/ : /overridden/)
    const entries = html.slice(html.indexOf('data-dsb-entry-list'))
    assert.ok(entries.includes('data-dsb-item="actions:act.click"') && entries.includes('data-dsb-item="errorHints:DEADLINE"'))
    assert.equal(entries.includes('data-dsb-item="groups:'), false, 'unchanged groups are not listed')
  }
  // Nothing overridden: the list says so.
  assert.match(renderCard!({}).html, /No entries changed/)
})

test('the status summary says when no browser can launch (a warning), when a system Chrome stands in, and when the optional OpenCLI is not installed (neither is a warning)', (t) => {
  if (skip) return t.skip(skip)
  const found = { browser: { ready: true, source: 'playwright-chromium' }, systemBrowsers: [], chromiumInstalled: true, opencli: { enabled: true, installed: true, source: 'path' } }
  const quiet = renderCard!({ runtime: found }).html
  assert.match(quiet, /data-dsb-warnings-count="0"/)
  assert.doesNotMatch(quiet, />OpenCLI not installed<|>No browser available<|>Browser: system Chrome \/ Edge</)

  const none = renderCard!({ runtime: { ...found, browser: { ready: false, source: 'none', installAdvice: 'No browser is available to launch. Do one of: (1) install Google Chrome' } } }).html
  assert.match(none, /data-dsb-warnings-count="1"/)
  assert.match(none, />No browser available</)

  const system = renderCard!({ runtime: { ...found, browser: { ready: true, source: 'system-browser', note: 'Playwright Chromium is not installed, so Google Chrome is used (nothing to download).' } } }).html
  assert.match(system, /data-dsb-warnings-count="0"/)
  assert.match(system, />Browser: system Chrome \/ Edge</)

  const noOpencli = renderCard!({ fieldTexts: { opencliEnabled: 'true' }, runtime: { ...found, opencli: { enabled: true, installed: false, hint: 'OpenCLI is not installed (it is optional). Install it with `npm i -g @jackwener/opencli@2`' } } }).html
  assert.match(noOpencli, /data-dsb-warnings-count="0"/)
  assert.match(noOpencli, />OpenCLI not installed</)
  // Switched off in the settings: the badge says off, not "not installed".
  assert.match(renderCard!({ fieldTexts: { opencliEnabled: 'false' }, runtime: { ...found, opencli: { enabled: false, installed: false } } }).html, /OpenCLI off/)
})

test('a long asset call shows a progress bar that names what runs and for how long; a call that answers at once shows none', (t) => {
  if (skip) return t.skip(skip)
  const testing = { busy: true, activity: { kind: 'test', startedAt: Date.now() - 12_400, runs: 3 } }
  const inDialog = renderCard!({ selected: draft, editor: { testUrl: 'https://example.com/' }, assets: testing }).html
  assert.match(inDialog, /data-dsb-progress="test"/)
  assert.match(inDialog, /role="progressbar" aria-label="Replaying for real: 3 input set\(s\), each opens the page and runs once"/)
  assert.match(inDialog, />12 s</)
  // Indeterminate: the plugin reports no partial progress, so the bar must not claim a value.
  assert.doesNotMatch(inDialog, /aria-valuenow/)
  assert.equal(inDialog.match(/data-dsb-progress=/g)?.length, 1, 'only inside the open editor, not also above the list')

  const zh = renderCard!({ locale: 'zh', selected: draft, editor: { testUrl: 'https://example.com/' }, assets: testing }).html
  assert.match(zh, /正在真实回放：3 组输入/)
  assert.match(zh, />已用 12 秒</)

  // Without the editor open (a candidate being summarized), the bar sits above the list.
  assert.match(renderCard!({ assets: { busy: true, activity: { kind: 'update', startedAt: Date.now() - 2_000 } } }).html, /data-dsb-progress="update"/)
  assert.doesNotMatch(renderCard!({ selected: draft, assets: { busy: true, activity: { kind: 'save', startedAt: Date.now() } } }).html, /data-dsb-progress=/)
  assert.doesNotMatch(renderCard!({ selected: draft, assets: { busy: false, activity: { kind: 'save', startedAt: Date.now() - 5_000 } } }).html, /data-dsb-progress=/)
})

test('the OpenCLI login-profile group: chips, connection, check buttons that lock while running, the answer, and nothing when the plugin cannot answer', (t) => {
  if (skip) return t.skip(skip)
  const now = new Date().toISOString()
  const loginView = {
    defaultProfile: 'work',
    profiles: [
      { id: 'work', label: 'Work', opencliProfile: 'work', platforms: ['zhihu', 'weibo', 'bilibili'], default: true, connected: 'yes', contextId: 'c1', status: [
        { platform: 'zhihu', action: 'search', state: 'ready', evidence: 'observed', at: now, lastOkAt: now },
        { platform: 'weibo', action: 'search', state: 'needs_login', evidence: 'checked', at: new Date(Date.now() - 3 * 3600_000).toISOString() },
      ] },
      { id: 'home', label: 'Home', platforms: [], default: false, connected: 'unknown', status: [] },
    ],
  }
  const check = (html: string, platform: string) => html.match(new RegExp(`data-dsb-login-platform="work\\.${platform}"[\\s\\S]*?<button[^>]*data-dsb-action="login-check"[^>]*>`))?.[0] ?? ''
  const disabled = (html: string, platform: string) => /\sdisabled(=|\s|>)/.test(check(html, platform).match(/<button[^>]*>$/)?.[0] ?? '')
  const words = { en: { ready: 'ready', needs: 'needs login', none: 'not checked', yes: 'connected', no: 'connection unknown', off: 'OpenCLI off', check: 'Check', checking: 'Checking…' }, zh: { ready: '可用', needs: '需要登录', none: '未检查', yes: '已连接', no: '连接未知', off: 'OpenCLI 已关', check: '检查', checking: '检查中…' } }
  for (const locale of ['en', 'zh'] as const) {
    const w = words[locale]
    const { html, missingKeys } = renderCard!({ locale, loginView, values: { opencliEnabled: true }, loginChecking: { 'work|weibo': true }, loginAnswers: { 'work|zhihu': { ok: true, state: 'ready', message: 'Logged in on zhihu in "Work".' } } })
    assert.deepEqual(missingKeys, [])
    const zhihu = html.match(/data-dsb-login-platform="work\.zhihu"[\s\S]*?<\/button>/)![0]
    assert.ok(zhihu.includes(w.ready) && zhihu.includes('Logged in on zhihu') && zhihu.includes(w.check), 'a ready chip, its answer and a check button')
    const weibo = html.match(/data-dsb-login-platform="work\.weibo"[\s\S]*?<\/button>/)![0]
    assert.ok(weibo.includes(w.needs) && weibo.includes(w.checking) && weibo.includes(locale === 'zh' ? '小时前' : 'h ago'), 'needs login, checked 3 hours ago, check running')
    assert.ok(html.match(/data-dsb-login-platform="work\.bilibili"[\s\S]*?<\/button>/)![0].includes(w.none), 'a platform with no row is "not checked"')
    assert.equal(disabled(html, 'weibo'), true, 'the running check is locked')
    assert.equal(disabled(html, 'zhihu'), false)
    assert.ok(html.includes('data-dsb-login-status-profile="work"') && html.includes('data-dsb-login-status-profile="home"'))
    assert.ok(html.includes(w.yes) && html.includes(w.no), 'the connection is shown')
    const off = renderCard!({ locale, loginView, values: { opencliEnabled: false } })
    const head = off.html.match(/data-dsb-login-status-profile="work"><div class="dsb-sub-head"[^]*?<\/div>/)?.[0] ?? ''
    assert.ok(head.includes(w.off) && !head.includes(w.yes), 'with OpenCLI off the connection reads as off')
    assert.equal((html.match(/data-dsb-action="login-check"/g) ?? []).length, 3, 'one check button per listed platform')
    // Without an answer from the plugin there is no status and no check button.
    const none = renderCard!({ locale })
    assert.equal(none.html.includes('data-dsb-action="login-check"'), false)
    assert.deepEqual(none.missingKeys, [])
    assert.ok(none.html.includes(locale === 'zh' ? '读不到状态' : 'could not be read'))
    // The staged profile list and the default pick are controls of their own fields.
    const staged = renderCard!({ locale, values: { loginProfiles: { work: { label: 'Work', platforms: ['zhihu'] } }, defaultLoginProfile: 'work' } })
    assert.ok(staged.html.includes('data-dsb-login-profiles') && staged.html.includes('data-dsb-item="work"'))
    assert.deepEqual(fieldsRendered(staged.html).controls.filter(id => id.startsWith('default') || id === 'loginProfiles').sort(), ['defaultAuthProfile', 'defaultLoginProfile', 'loginProfiles'])
  }
})

test('the login status shows login files (auth: records) under the file name, one line per platform', (t) => {
  if (skip) return t.skip(skip)
  const now = new Date().toISOString()
  const loginView = {
    profiles: [],
    authLogins: [{ id: 'wiki', platforms: ['jira', 'wiki'], status: [
      { platform: 'jira', action: 'search', state: 'needs_login', evidence: 'observed', at: now },
      { platform: 'wiki', action: 'search', state: 'ready', evidence: 'observed', at: new Date(Date.now() - 60_000).toISOString() },
      { platform: 'wiki', action: 'read', state: 'blocked', evidence: 'observed', at: now },
    ] }],
  }
  for (const locale of ['en', 'zh'] as const) {
    const { html, missingKeys } = renderCard!({ locale, loginView })
    assert.deepEqual(missingKeys, [])
    assert.ok(html.includes('data-dsb-login-status-auth="wiki"'))
    const jira = html.match(/data-dsb-login-platform="auth:wiki\.jira"[\s\S]*?<\/div><\/div>/)![0]
    assert.ok(jira.includes(locale === 'zh' ? '需要登录' : 'needs login'))
    const wiki = html.match(/data-dsb-login-platform="auth:wiki\.wiki"[\s\S]*?<\/div><\/div>/)![0]
    assert.ok(wiki.includes(locale === 'zh' ? '被拦' : 'blocked'), 'the newer of the search and read rows')
    assert.equal((html.match(/data-dsb-login-platform="auth:wiki\./g) ?? []).length, 2, 'one line per platform')
    assert.equal(html.includes(locale === 'zh' ? '保存 profile 后在这里显示状态' : 'Save a profile to see its status here'), false)
  }
})

test('the OpenCLI login routing rows: strategies, the scope line, site rates and warm tabs, in both locales, and each is one control', (t) => {
  if (skip) return t.skip(skip)
  const values = {
    loginProfiles: { work: { label: 'Work', platforms: ['zhihu'] }, home: { label: 'Home', platforms: [] } },
    loginStrategies: { zhihu: { mode: 'failover', profiles: ['work', 'home'] }, weibo: { mode: 'fixed', profiles: ['home'] } },
    loginScope: ['work'], siteRates: { zhihu: { minIntervalMs: 3000, maxIntervalMs: 6000 }, bilibili: { minIntervalMs: 0, maxIntervalMs: 0 } }, warmTabs: { enabled: false, idleSeconds: 90 },
  }
  const words = { en: { scope: 'Your scope: work', none: 'Not limited', failover: 'Failover', fixed: 'Fixed', rate: '3000–6000 ms', off: 'no spacing' }, zh: { scope: '你设的范围：work', none: '不限定', failover: '按序切换', fixed: '固定', rate: '3000–6000 毫秒', off: '不限速' } }
  for (const locale of ['en', 'zh'] as const) {
    const w = words[locale]
    const { html, missingKeys } = renderCard!({ locale, values })
    assert.deepEqual(missingKeys, [])
    assert.ok(html.includes(w.scope), 'the effective scope line')
    assert.ok(html.match(/data-dsb-item="zhihu"[\s\S]*?<\/div><\/div>/)![0].includes(w.failover) && html.includes('1. work') && html.includes('2. home'))
    assert.ok(html.match(/data-dsb-item="weibo"[\s\S]*?<\/div><\/div>/)![0].includes(w.fixed))
    assert.ok(html.includes(w.rate) && html.includes(w.off), 'a rate and a platform with spacing off')
    assert.ok(html.includes('data-dsb-site-rates') && html.includes('data-dsb-login-strategies'))
    assert.ok(/id="dsb-warm-idle"[^>]*value="90"/.test(html) || html.includes('value="90"'), 'the idle seconds')
    const { controls } = fieldsRendered(html)
    for (const field of ['loginStrategies', 'loginScope', 'siteRates', 'warmTabs']) assert.equal(controls.filter(id => id === field).length, 1, `${field} is one control`)
    // Without a scope the line says it is not limited.
    const bare = renderCard!({ locale, values: { ...values, loginScope: undefined } })
    assert.ok(bare.html.includes(w.none) && !bare.html.includes(w.scope))
    assert.deepEqual(renderCard!({ locale }).missingKeys, [])
  }
})

test('the status list shows a strategy platform after the listed ones, marked as strategy', (t) => {
  if (skip) return t.skip(skip)
  const at = new Date().toISOString()
  const loginView = { profiles: [{ id: 'wsp', label: 'Wsp', platforms: ['weibo'], strategyPlatforms: ['zhihu'], default: false, connected: 'yes', status: [{ platform: 'zhihu', action: 'search', state: 'needs_login', evidence: 'observed', at }] }] }
  for (const [locale, mark, word] of [['en', 'strategy', 'needs login'], ['zh', '策略', '需要登录']] as const) {
    const { html, missingKeys } = renderCard!({ locale, loginView })
    assert.deepEqual(missingKeys, [])
    const weibo = html.indexOf('data-dsb-login-platform="wsp.weibo"'), zhihu = html.indexOf('data-dsb-login-platform="wsp.zhihu"')
    assert.ok(weibo > 0 && zhihu > weibo, 'after the listed platform')
    const line = html.slice(zhihu, html.indexOf('</button>', zhihu))
    assert.ok(line.includes(mark) && line.includes(word))
    assert.equal(html.slice(weibo, zhihu).includes(`>${mark}<`), false, 'a listed platform is not marked')
  }
})

test('the login platform lines: an open-login button where the card can open the page, the address as text where it cannot (OpenCLI off or no known address), the waiting line, the mute switch, the quick-check source; both locales', (t) => {
  if (skip) return t.skip(skip)
  const at = new Date(Date.now() - 5 * 60_000).toISOString()
  const loginView = { profiles: [{
    id: 'work', label: 'Work', opencliProfile: 'work', platforms: ['zhihu', 'tieba', 'weibo'], default: true, connected: 'yes',
    status: [{ platform: 'weibo', action: 'search', state: 'unverified', evidence: 'probed', at, probedAt: at }],
    help: {
      zhihu: { loginUrl: 'https://www.zhihu.com/signin', registerUrl: 'https://www.zhihu.com/signup', canOpenLogin: true, muted: false },
      tieba: { loginUrl: 'https://passport.baidu.com/v2/?login', registerUrl: 'https://passport.baidu.com/v2/?reg', canOpenLogin: false, muted: false },
      weibo: { canOpenLogin: false, muted: false },
    },
  }] }
  const line = (html: string, platform: string) => { const start = html.indexOf(`data-dsb-login-platform="work.${platform}"`); return html.slice(start, html.indexOf('data-dsb-login-platform', start + 10) > 0 ? html.indexOf('data-dsb-login-platform', start + 10) : start + 4000) }
  const words = { en: { open: 'Open login page', opening: 'Waiting for you', waiting: 'Log in in the Chrome profile &quot;Work&quot;', probed: 'quick check', login: 'Login page', register: 'Register page', none: 'No known login address', mute: 'Do not suggest' }, zh: { open: '打开登录页', opening: '等你登录中', waiting: '在 Chrome profile「Work」里登录，最多等 5 分钟', probed: '快速检查', login: '登录页', register: '注册页', none: '没有已知的登录页地址', mute: '不再提示' } }
  for (const locale of ['en', 'zh'] as const) {
    const w = words[locale]
    const { html, missingKeys } = renderCard!({ locale, loginView, values: { loginSuggestions: { muted: ['weibo'] }, loginPages: { zhihu: { loginUrl: 'https://mine.example/login' } } } })
    assert.deepEqual(missingKeys, [], `every word exists in ${locale}`)
    const zhihu = line(html, 'zhihu'), tieba = line(html, 'tieba'), weibo = line(html, 'weibo')
    assert.ok(/data-dsb-action="login-open"[^>]*>[^<]*/.test(zhihu) && zhihu.includes(w.open), 'zhihu has the button')
    assert.equal(zhihu.includes('data-dsb-login-address'), false, 'no address text where the button works')
    assert.equal(tieba.includes('data-dsb-action="login-open"'), false, 'canOpenLogin false: no button')
    assert.ok(tieba.includes('data-dsb-login-url') && tieba.includes('https://passport.baidu.com/v2/?login') && tieba.includes(w.login), 'the address is shown as text')
    assert.ok(tieba.includes('data-dsb-register-url') && tieba.includes(w.register))
    assert.ok(weibo.includes(w.none), 'no known address says so')
    assert.ok(weibo.includes(w.probed), 'evidence probed reads as quick check')
    assert.equal(zhihu.includes('quick check') || zhihu.includes('快速检查'), false)
    const mute = (text: string) => text.match(new RegExp(`<input[^>]*role="switch"[^>]*aria-label="${w.mute}"[^>]*>`))?.[0] ?? ''
    assert.ok(mute(zhihu) !== '' && mute(weibo) !== '', 'every platform has the mute switch')
    assert.equal(/\bchecked(=|\s|>)/.test(mute(zhihu)), false, 'zhihu is not muted')
    assert.equal(/\bchecked(=|\s|>)/.test(mute(weibo)), true, 'weibo is muted (the staged setting)')
    // Rows of the two new settings, one control each.
    const { controls } = fieldsRendered(html)
    for (const field of ['loginPages', 'loginSuggestions']) assert.equal(controls.filter(id => id === field).length, 1, `${field} is one control`)
    assert.ok(html.includes('data-dsb-login-pages') && html.includes('https://mine.example/login'))
    // While a login is awaited: the waiting line, the running label, and every other open button of that profile is locked.
    const waiting = renderCard!({ locale, loginView, loginOpening: { 'work|zhihu': true } })
    const busyZhihu = line(waiting.html, 'zhihu')
    assert.ok(busyZhihu.includes('data-dsb-login-waiting') && busyZhihu.includes(w.waiting) && busyZhihu.includes(w.opening))
    assert.equal(line(waiting.html, 'weibo').includes('data-dsb-login-waiting'), false)
    // The answer of a finished attempt.
    const answered = renderCard!({ locale, loginView, loginOpenAnswers: { 'work|zhihu': { ok: false, result: 'timeout', message: 'TIMED-OUT-TEXT' } } })
    assert.ok(line(answered.html, 'zhihu').includes('TIMED-OUT-TEXT'))
    assert.equal(line(answered.html, 'zhihu').includes('data-dsb-login-opened'), false)
    // A page opened for a site with no quick check: the same line, marked, saying what to do next.
    const opened = renderCard!({ locale, loginView, loginOpenAnswers: { 'work|zhihu': { ok: true, result: 'opened', message: 'OPENED-TEXT' } } })
    assert.ok(line(opened.html, 'zhihu').includes('OPENED-TEXT') && line(opened.html, 'zhihu').includes('data-dsb-login-opened'))
  }
  // An older plugin sends no help: no button, no address, nothing breaks.
  const old = renderCard!({ locale: 'en', loginView: { profiles: [{ id: 'work', label: 'Work', platforms: ['zhihu'], default: true, connected: 'yes', status: [] }] } })
  assert.equal(old.html.includes('data-dsb-action="login-open"'), false)
  assert.deepEqual(old.missingKeys, [])
})

test('login status client: only a reply of the right shape is used', async () => {
  const { isLoginView, isCheckAnswer, isOpenAnswer } = await import('../src/client/login-status-client.ts')
  assert.equal(isOpenAnswer({ ok: false, message: 'x', loginUrl: 'https://a' }), true)
  assert.equal(isOpenAnswer({}), false)
  assert.equal(isOpenAnswer({ ok: true }), false)
  assert.equal(isLoginView({}), false, 'a bridge that answers {} to every endpoint')
  assert.equal(isLoginView(null), false)
  assert.equal(isLoginView({ profiles: [{ id: 'a' }] }), false)
  assert.equal(isLoginView({ profiles: [] }), true)
  assert.equal(isLoginView({ profiles: [{ id: 'a', platforms: [], status: [], connected: 'maybe' }] }), false)
  assert.equal(isLoginView({ profiles: [{ id: 'a', platforms: ['x'], status: [], connected: 'no' }] }), true)
  assert.equal(isCheckAnswer({ ok: true, message: 'x' }), true)
  assert.equal(isCheckAnswer({}), false)
})
