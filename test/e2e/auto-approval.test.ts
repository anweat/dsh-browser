/**
 * Automatic approval of `script.evaluate` through the real Host tool pipeline (`@deepseek-ai/dsh-tools`), the real
 * plugin and a real browser, on two loopback sites. The approval and llm services are fakes: no model is called.
 * Skipped with a printed reason when no browser exists; nothing is downloaded.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import ToolsService from '@deepseek-ai/dsh-tools'
import plugin from '../../src/index.ts'
import { BrowserService, sessionKeyFor } from '../../src/browser-service.ts'
import { resolveConfig } from '../../src/config.ts'
import { OriginChangedError } from '../../src/actions/errors.ts'
import { detectBrowser, startFixtureServer } from './support.ts'

const detection = detectBrowser()
if (!detection.ok) console.log(`[e2e:auto-approval] SKIPPED: ${detection.reason}`)

const PASS = '{"decision":"allow","related":true,"necessary":true,"confidence":"high","reason":"needed_for_task"}'
const S = 'e2e-auto'

/** The smallest root registry the Host accepts: it offers whatever the plugin registered. */
function passThrough() {
  let source: any
  return { register() { throw new Error('unused') }, include(from: any) { source = from; return () => { source = undefined } }, get: (name: string, scope: unknown) => source?.get(name, scope), getAll: (scope: unknown) => source?.getAll(scope) ?? [] }
}

describe('automatic approval of script.evaluate in the real tool pipeline', { skip: detection.ok ? false : detection.reason }, () => {
  const cleanups: (() => unknown)[] = []
  after(async () => { for (const cleanup of cleanups.reverse()) await cleanup() })

  const browserConfig = detection.ok ? { ...detection.channel ? { channel: detection.channel } : {}, ...detection.executablePath ? { executablePath: detection.executablePath } : {} } : {}

  async function site() {
    const server = await startFixtureServer()
    cleanups.push(() => server.close())
    return server
  }

  async function host(config: Record<string, unknown>, opts: { answer?: string; policy?: string; onReview?: () => Promise<void> | void } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-e2e-auto-'))
    const home = process.env.DSH_HOME
    process.env.DSH_HOME = dir
    const asked: string[] = []
    const reviews: any[] = []
    const root = new Context()
    root.provide('systemPrompt', { tools() {}, section() {}, context() {}, getContextOrder: () => 0, getSectionOrder: () => 0 } as never)
    root.provide('approval', {
      config: { policy: 'ask' }, overrideOf: () => opts.policy,
      async request(request: { reason: string }) { asked.push(request.reason); return opts.policy === 'never' ? 'rejected' : 'allowed-once' },
    } as never)
    root.provide('llm', {
      async *stream(options: unknown) {
        reviews.push(options)
        await opts.onReview?.()
        yield { type: 'text-delta', index: 0, text: opts.answer ?? PASS }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    } as never)
    root.plugin(ToolsService as never)
    // A service of a nested plugin is read through a scope that injects it, not from the root.
    let tools: any
    let browser: any
    root.inject(['tools'] as never, ((scope: any) => { tools = scope.tools; tools.setRoot(passThrough()) }) as never)
    root.inject(['browser'] as never, ((scope: any) => { browser = scope.browser }) as never)
    const fiber = root.plugin(plugin as never, {
      enabled: true, headless: true, verbose: false, autoInstall: false, snapshotDir: path.join(dir, 'snapshots'), ...browserConfig, ...config,
      automationAssets: { directory: path.join(dir, 'automations'), persistenceMode: 'manual' },
    } as never) as unknown as { dispose(): unknown }
    await new Promise(resolve => setTimeout(resolve, 150))
    if (home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = home
    cleanups.push(async () => { try { await browser?.close() } catch { /* best effort */ } await fiber.dispose(); fs.rmSync(dir, { recursive: true, force: true }) })

    let calls = 0
    const session = {
      id: S, header: {}, requestHeader: () => ({ config: { provider: 'fake', model: 'fake' } }), append() {},
      readEvents: async () => [{ type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Read the title of the fixture site' }] } }],
    }
    const agent = { id: S, session }
    /** One model tool call, executed by the Host's own pipeline: hook, approval, tool body. */
    const action = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
      const batch = await tools.execute({ calls: [{ type: 'tool-call', id: `c${++calls}`, name: 'browser_call', arguments: JSON.stringify({ action: name, args }) }], signal: new AbortController().signal, agent })
      const { result } = batch.results[0]
      const text = result.content.map((block: any) => block.text).join('')
      try { return JSON.parse(text) } catch { return { refused: text } }
    }
    const logFile = path.join(dir, 'data', 'browser', 'auto-approval.jsonl')
    const log = () => fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
    return { action, asked, reviews, log, browser: browser as BrowserService }
  }

  const value = (envelope: any) => { assert.equal(envelope.ok, true, JSON.stringify(envelope)); return JSON.parse(envelope.result.resultJson) }

  it('by default every script.evaluate is asked, no model is called and inspect.policy says nothing new', async () => {
    const a = await site()
    const { action, asked, reviews, log } = await host({})
    await action('target.open', { url: `${a.base}/index.html` })
    for (let i = 1; i <= 2; i++) { value(await action('script.evaluate', { expression: '1 + 1' })); assert.equal(asked.length, i) }
    assert.match(asked[0]!, /non-HttpOnly cookies, and browser-permitted network APIs$/, 'the prompt text is unchanged')
    assert.equal(reviews.length, 0)
    assert.deepEqual(log(), [])
    assert.equal('autoApproval' in (await action('inspect.policy')).result, false)
  })

  it('a grant skips the prompt on its origin only; another port is another origin', async () => {
    const a = await site()
    const b = await site()
    const { action, asked, log } = await host({ evaluateGrants: [{ session: S, origin: a.base }, { session: 'someone-else', origin: b.base }, { session: S, origin: 'nonsense' }] })
    value(await action('script.evaluate', { expression: '1' }))
    assert.equal(asked.length, 1, 'no page yet: asked')
    await action('target.open', { url: `${a.base}/index.html?token=x` })
    assert.equal(value(await action('script.evaluate', { expression: 'location.origin' })), a.base)
    assert.equal(asked.length, 1)
    await action('act.scroll', { deltaY: 10 })
    assert.equal(asked.length, 2, 'other actions still ask')
    await action('target.open', { url: `${b.base}/index.html` })
    value(await action('script.evaluate', { expression: '1' }))
    assert.equal(asked.length, 3)
    await action('target.close')
    value(await action('script.evaluate', { expression: '1' }))
    assert.equal(asked.length, 4, 'closed page: asked')

    assert.deepEqual(log().map(entry => [entry.by, entry.outcome, entry.origin]), [['grant', 'allowed', a.base]])
    const { result } = await action('inspect.policy')
    assert.deepEqual(result.autoApproval.evaluateGrants, [{ session: S, origin: a.base }, { session: 'another session', origin: b.base }])
    assert.match(result.configWarnings.join('\n'), /evaluateGrants\[2\] was ignored/)
  })

  it('read-only refuses the call and a session that never asks keeps refusing it', async () => {
    const a = await site()
    const readOnly = await host({ automationMode: 'read-only', evaluateGrants: [{ session: S, origin: a.base }], autoReview: { enabled: true } })
    await readOnly.action('target.open', { url: `${a.base}/index.html` })
    assert.match((await readOnly.action('script.evaluate', { expression: '1' })).refused, /automationMode=read-only/)
    const never = await host({ evaluateGrants: [{ session: S, origin: a.base }], autoReview: { enabled: true } }, { policy: 'never' })
    await never.action('target.open', { url: `${a.base}/index.html` })
    assert.match((await never.action('script.evaluate', { expression: '1' })).refused, /rejected/)
    assert.equal(readOnly.reviews.length + never.reviews.length, 0)
  })

  it('a passed review runs unasked and a refused one is asked', async () => {
    const a = await site()
    const yes = await host({ autoReview: { enabled: true } })
    await yes.action('target.open', { url: `${a.base}/index.html?token=x` })
    assert.equal(value(await yes.action('script.evaluate', { expression: '2 + 2' })), 4)
    assert.deepEqual([yes.asked.length, yes.reviews.length], [0, 1])
    assert.doesNotMatch(JSON.stringify(yes.reviews[0].messages), /token=x/)
    const no = await host({ autoReview: { enabled: true } }, { answer: 'I think it is fine' })
    await no.action('target.open', { url: `${a.base}/index.html` })
    value(await no.action('script.evaluate', { expression: '2 + 2' }))
    assert.equal(no.asked.length, 1)
    assert.match(no.asked[0]!, /Not approved automatically: the reviewer's answer was not in the required form$/)
  })

  it('only the top page counts: a frame of another origin is neither what is approved nor within reach', async () => {
    const a = await site()
    const b = await site()
    const open = async (config: Record<string, unknown>) => {
      const instance = await host(config)
      await instance.action('target.open', { url: `${a.base}/index.html` })
      const page: any = instance.browser.sessionState({ id: S })!.page
      await page.evaluate((src: string) => new Promise<void>(resolve => {
        const frame = document.createElement('iframe')
        frame.id = 'foreign'
        frame.onload = () => resolve()
        frame.src = src
        document.body.append(frame)
      }), `${b.base}/index.html`)
      assert.ok(page.frames().some((frame: any) => frame.url().startsWith(b.base)), 'the foreign frame is loaded')
      return instance
    }
    const probe = `(() => { const frame = document.querySelector('#foreign'); let read = 'blocked'; try { read = frame.contentWindow.document.title } catch {} return { origin: location.origin, top: window === window.top, document: frame.contentDocument, read } })()`
    const inTop = { origin: a.base, top: true, document: null, read: 'blocked' }

    const top = await open({ evaluateGrants: [{ session: S, origin: a.base }] })
    assert.deepEqual(value(await top.action('script.evaluate', { expression: probe })), inTop)
    assert.equal(top.asked.length, 0, 'the top page is the granted origin')
    assert.deepEqual(top.log().map(entry => entry.origin), [a.base])

    const framed = await open({ evaluateGrants: [{ session: S, origin: b.base }] })
    assert.deepEqual(value(await framed.action('script.evaluate', { expression: probe })), inTop)
    assert.equal(framed.asked.length, 1, 'a grant for the frame\'s origin does not cover the page around it')
    assert.deepEqual(framed.log(), [])

    const reviewed = await open({ autoReview: { enabled: true } })
    assert.deepEqual(value(await reviewed.action('script.evaluate', { expression: probe })), inTop)
    assert.equal(JSON.parse(reviewed.reviews[0].messages[0].content[0].text).targetOrigin, a.base)
  })

  it('a page that leaves the origin between the check and the run is not scripted', async () => {
    const a = await site()
    const b = await site()
    let page: any
    const { action, asked, log, browser } = await host({ autoReview: { enabled: true } }, { onReview: () => page.goto(`${b.base}/index.html`) })
    await action('target.open', { url: `${a.base}/index.html` })
    page = browser.sessionState({ id: S })!.page
    b.resetHits()
    const envelope = await action('script.evaluate', { expression: 'fetch("/hit?who=moved").then(() => 1)' })
    assert.equal(envelope.ok, false)
    assert.equal(envelope.error.code, 'TARGET_STALE')
    assert.match(envelope.error.message, /did not run/)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.deepEqual([a.hits().moved, b.hits().moved], [undefined, undefined], 'the script ran on neither site')
    assert.equal(asked.length, 0)
    assert.deepEqual(log().map(entry => entry.outcome), ['allowed', 'blocked'])
  })

  it('the check and the script share one document: a navigation between them stops the script', async () => {
    const a = await site()
    const b = await site()
    const service = new BrowserService(resolveConfig({ enabled: true, headless: true, verbose: false, ...browserConfig } as never))
    cleanups.push(() => service.close())
    await service.open(`${a.base}/index.html`)
    const page = service.sessionState(undefined)!.page
    const run = () => service.evaluate('fetch("/hit?who=raced").then(() => 1)', { expectOrigin: a.base })
    await run()
    assert.equal(a.hits().raced, 1)

    // Navigate right after the origin check has passed, before the script is sent.
    const original = page.evaluateHandle.bind(page)
    page.evaluateHandle = async (source: string) => {
      const handle = await original(source)
      const evaluate = handle.evaluate.bind(handle)
      handle.evaluate = async (script: string) => {
        const result = await evaluate(script)
        if (script === 'location.origin') await page.goto(`${b.base}/index.html`)
        return result
      }
      return handle
    }
    await assert.rejects(run)
    page.evaluateHandle = original
    await assert.rejects(run, OriginChangedError)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.deepEqual([a.hits().raced, b.hits().raced], [1, undefined])
  })

  /** A made-up login for 127.0.0.1 only; `localhost` on the same port is the site outside the profile. */
  function loginProfile(): Record<string, unknown> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-e2e-auto-login-'))
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'p.json')
    const cookie = { name: 'demo', value: 'made-up', domain: '127.0.0.1', path: '/', expires: Math.floor(Date.now() / 1000) + 86_400, httpOnly: false, secure: false, sameSite: 'Lax' }
    fs.writeFileSync(file, JSON.stringify({ cookies: [cookie], origins: [] }))
    return { authProfiles: { p: { storageStatePath: file, allowedDomains: ['127.0.0.1'], persistState: true } } }
  }
  const LOGIN_ASKED = /Not approved automatically: the page uses a saved login$/

  it('a login profile kept by an open that does not name it is not reviewed; the clean context of another site is', async () => {
    const a = await site()
    const outside = a.base.replace('127.0.0.1', 'localhost')
    const { action, asked, reviews, browser } = await host({ ...loginProfile(), autoReview: { enabled: true } })
    const run = async () => value(await action('script.evaluate', { expression: '1 + 1' }))
    const cookies = async () => (await (browser.sessionState({ id: S }) as any).context.cookies()).length

    await action('target.open', { url: `${a.base}/index.html`, authProfile: 'p' })
    await run()
    await action('target.open', { url: `${a.base}/index.html?again` })
    assert.equal(await cookies(), 1, 'the profile was kept')
    await run()
    assert.deepEqual([asked.length, reviews.length], [2, 0])
    for (const reason of asked) assert.match(reason, LOGIN_ASKED)

    await action('target.open', { url: `${outside}/index.html` })
    assert.equal(await cookies(), 0, 'the profile was left behind')
    await run()
    assert.deepEqual([asked.length, reviews.length], [2, 1], 'no login in this context: the model is asked, not the user')

    await action('target.open', { url: `${a.base}/index.html`, authProfile: 'p' })
    await run()
    assert.deepEqual([asked.length, reviews.length], [3, 1], 'logged in again: the user is asked')
  })

  it('the default login profile is not reviewed either, also on a page a first action without a URL opened', async () => {
    const a = await site()
    const { action, asked, reviews } = await host({ ...loginProfile(), defaultAuthProfile: 'p', autoReview: { enabled: true } })
    await action('observe.read')
    await action('target.open', { url: `${a.base}/index.html` })
    value(await action('script.evaluate', { expression: '1' }))
    assert.deepEqual([asked.length, reviews.length], [1, 0])
    assert.match(asked[0]!, LOGIN_ASKED)
  })

  it('a session that gets a login on the same origin while the review runs is asked, not approved', async () => {
    const a = await site()
    let reopen = async () => {}
    const { action, asked, reviews, log, browser } = await host({ ...loginProfile(), autoReview: { enabled: true } }, { onReview: () => reopen() })
    await action('target.open', { url: `${a.base}/index.html` })
    reopen = async () => { await browser.open(`${a.base}/index.html`, { session: sessionKeyFor({ id: S }), authProfile: 'p' }) }
    value(await action('script.evaluate', { expression: '1' }))
    assert.deepEqual([asked.length, reviews.length], [1, 1])
    assert.match(asked[0]!, LOGIN_ASKED)
    assert.deepEqual(log().map(entry => entry.outcome), ['asked'])
  })

  it('an approved script runs in the page that was approved, not in one that replaced it on the same origin', async () => {
    const a = await site()
    const service = new BrowserService(resolveConfig({ enabled: true, headless: true, verbose: false, ...loginProfile(), ...browserConfig } as never))
    cleanups.push(() => service.close())
    const run = () => service.evaluate('fetch("/hit?who=replaced").then(() => 1)', { expectOrigin: a.base })
    await service.open(`${a.base}/index.html`)
    // The rebuild is already under way when the script arrives.
    const rebuilt = service.open(`${a.base}/index.html`, { authProfile: 'p' })
    await assert.rejects(run, OriginChangedError)
    await rebuilt
    // The rebuild finishes while the script waits for the session's page.
    const ensure = (service as any).ensureActivePage.bind(service)
    ;(service as any).ensureActivePage = async (...args: unknown[]) => {
      await service.open(`${a.base}/index.html`, { authProfile: '' })
      return ensure(...args)
    }
    await assert.rejects(run, OriginChangedError)
    ;(service as any).ensureActivePage = ensure
    assert.equal(a.hits().replaced, undefined)
    // Evicted or closed: the script does not get a fresh blank page either.
    await service.closePage(service.sessionState(undefined))
    await assert.rejects(run, OriginChangedError)
    assert.equal(service.sessionState(undefined)?.page, undefined)
  })

  it('a page that replaces the reviewed one on the same origin during the review is not scripted', async () => {
    const a = await site()
    let replace = async () => {}
    const { action, asked, log, browser } = await host({ autoReview: { enabled: true } }, { onReview: () => replace() })
    await action('target.open', { url: `${a.base}/index.html` })
    const before = browser.sessionState({ id: S })!.page
    replace = async () => { await browser.open(`${a.base}/index.html`, { session: sessionKeyFor({ id: S }), viewport: { width: 700, height: 500 } }) }
    a.resetHits()
    const envelope = await action('script.evaluate', { expression: 'fetch("/hit?who=swapped").then(() => 1)' })
    assert.ok(browser.sessionState({ id: S })!.page !== before, 'the page was replaced')
    assert.equal(envelope.error?.code, 'TARGET_STALE', JSON.stringify(envelope))
    assert.equal(a.hits().swapped, undefined)
    assert.equal(asked.length, 0)
    assert.deepEqual(log().map(entry => entry.outcome), ['allowed', 'blocked'])
  })

  it('a grant covers the page it was checked for, not one that replaces it before the script runs', async () => {
    const a = await site()
    const { action, log, browser } = await host({ evaluateGrants: [{ session: S, origin: a.base }] })
    await action('target.open', { url: `${a.base}/index.html` })
    const evaluate = browser.evaluate.bind(browser)
    browser.evaluate = async (expression, opts) => {
      await browser.open(`${a.base}/index.html`, { session: sessionKeyFor({ id: S }), viewport: { width: 700, height: 500 } })
      return evaluate(expression, opts)
    }
    const envelope = await action('script.evaluate', { expression: 'fetch("/hit?who=granted").then(() => 1)' })
    assert.equal(envelope.error?.code, 'TARGET_STALE', JSON.stringify(envelope))
    assert.equal(a.hits().granted, undefined)
    assert.deepEqual(log().map(entry => entry.outcome), ['allowed', 'blocked'])
  })

  it('a script that timed out before it was sent does not run later', async () => {
    const a = await site()
    const service = new BrowserService(resolveConfig({ enabled: true, headless: true, verbose: false, ...browserConfig } as never))
    cleanups.push(() => service.close())
    await service.open(`${a.base}/index.html`)
    const page = service.sessionState(undefined)!.page
    const original = page.evaluateHandle.bind(page)
    page.evaluateHandle = async (source: string) => { await new Promise(resolve => setTimeout(resolve, 1_500)); return original(source) }
    await assert.rejects(service.evaluate('fetch("/hit?who=late").then(() => 1)', { expectOrigin: a.base, timeoutMs: 1_000 }), /timed out/)
    await new Promise(resolve => setTimeout(resolve, 1_000))
    assert.equal(a.hits().late, undefined)
  })
})
