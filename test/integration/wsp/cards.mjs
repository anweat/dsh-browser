// Both plugins' settings cards in the real web host: the new groups show what the search plugin did before, save, and are still there
// after reopening the page and after restarting the host.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { REPO, sleep } from './host.mjs'
import { LOGIN, browserRow, createWiki, search, wspRow } from './scenarios.mjs'

const { chromium } = createRequire(path.join(REPO, 'package.json'))('playwright')
const launch = () => chromium.launch({ headless: true }).catch(() => chromium.launch({ headless: true, channel: 'chrome' }))

async function startWeb(bench, log) {
  const host = bench.start('new', 'web', ['--no-open', '--port', '0'], {}, log)
  for (let i = 0; i < 240; i++) {
    const url = fs.readFileSync(host.file, 'utf8').match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+\/\?token=\S+/)?.[0]
    if (url) return { ...host, url }
    if (host.child.exitCode !== null) break
    await sleep(250)
  }
  await host.stop()
  throw new Error(`the web host did not start: ${fs.readFileSync(host.file, 'utf8').slice(-1200)}`)
}

/** Opens the settings card of one plugin in a fresh page. */
async function openCard(browser, url, title, ready) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: 'zh-CN' })
  const page = await context.newPage(), problems = []
  page.on('pageerror', error => problems.push(error.message))
  await page.goto(url)
  const plugins = page.getByText('插件', { exact: true }).first()
  await plugins.waitFor({ timeout: 60_000 })
  await page.waitForTimeout(2_000)
  // First-run dialogs of the host.
  for (let i = 0; i < 10 && await page.locator('[role=presentation], [role=dialog]').count(); i++) {
    for (const name of ['继续', '稍后配置', '跳过', '关闭', '我知道了', '稍后']) await page.getByRole('button', { name }).first().click({ timeout: 400 }).catch(() => {})
    await page.keyboard.press('Escape'); await page.waitForTimeout(500)
  }
  await plugins.click()
  await page.getByText(title).first().click()
  await page.locator(ready).first().waitFor({ timeout: 30_000 })
  return { page, problems, close: () => context.close() }
}
const openGroup = async (page, selector) => {
  const group = page.locator(selector)
  if (!await group.evaluate(node => node.open)) await group.locator('summary').first().click()
  return group
}
const until = async (what, test) => { for (let i = 0; i < 60; i++) { if (await test()) return; await sleep(250) } throw new Error(`not seen: ${what}`) }

export async function runCards({ bench, env, tgz, report, runSteps }) {
  const shots = path.join(bench.logs, 'cards'); fs.mkdirSync(shots, { recursive: true })
  // What there is to show: a platform, its expired login file and searches in two Chrome profiles, all through the public actions.
  const seed = await runSteps({ id: 'cards-seed', home: 'new', opencli: '1.8.8', browser: LOGIN, steps: [
    ...createWiki(env), search('weibo', 'weibo', 'first'), search('zhihu', 'zhihu', 'first'),
    { edit: { file: env.loginFile, from: '"good"', to: '"expired"' } }, search('expired', 'wiki', 'x', { entry: 'pages' }),
    { sleep: 4_000 }, // login states are written a moment later
  ] })
  seed.good('rate'); seed.good('weibo')
  bench.install('new', 'web', [tgz.browser, tgz.wsp], 'cards-install')
  bench.configure('new', 'web', [browserRow(env, LOGIN), wspRow(env)], { clean: false })
  const patch = () => fs.readFileSync(path.join(bench.home('new'), 'profiles', 'web', 'cordis.patch.yml'), 'utf8')

  let host = await startWeb(bench, 'web-1')
  const browser = await launch()
  const card = title => openCard(browser, host.url, ...title)
  const DSB = ['@anweat/dsh-browser', '[data-dsb-group=login]'], WSP = ['Web Search Pro 增强搜索', '[data-wsp-group=platforms]']
  const check = async (id, title, run) => { try { await run(); report(id, title, 'pass') } catch (error) { report(id, title, 'fail', String(error?.message ?? error).slice(0, 900)) } }
  try {
    await check('M4.1', '浏览器插件：登录分组显示档案、策略和搜索留下的状态', async () => {
      const { page, problems, close } = await card(DSB)
      try {
        const group = await openGroup(page, DSB[1])
        await group.locator('[data-dsb-login-platform="media.weibo"]').waitFor()
        const row = async key => (await group.locator(`[data-dsb-login-platform="${key}"]`).innerText())
        assert.match(await row('media.weibo'), /可用/); assert.match(await row('work.zhihu'), /需要登录/); assert.match(await row('auth:wiki.wiki'), /需要登录/)
        assert.match(await group.locator('[data-dsb-login-status-profile=gone]').innerText(), /未连接/)
        assert.match(await group.locator('[data-dsb-login-strategies]').innerText(), /zhihu/)
        await group.screenshot({ path: path.join(shots, 'browser-login.png') })
        assert.deepEqual(problems, [])
      } finally { await close() }
    })
    await check('M4.2', '浏览器插件：改闲置时间并保存，写进配置', async () => {
      const { page, close } = await card(DSB)
      try {
        const group = await openGroup(page, DSB[1])
        await group.locator('#dsb-warm-idle').fill('77'); await group.locator('#dsb-warm-idle').blur()
        await page.getByRole('button', { name: '保存', exact: true }).click()
        await until('77 in the saved configuration', () => /idleSeconds:\s*77/.test(patch()))
      } finally { await close() }
    })
    await check('M4.3', '搜索插件：自有平台分组显示平台、登录状态和限速', async () => {
      const { page, problems, close } = await card(WSP)
      try {
        const group = await openGroup(page, WSP[1])
        const item = group.locator('[data-wsp-platform=wiki]')
        assert.match(await item.innerText(), /内部文档[\s\S]*需要登录/); assert.match(await item.innerText(), /限速已定/)
        await group.screenshot({ path: path.join(shots, 'search-platforms.png') })
        assert.deepEqual(problems, [])
      } finally { await close() }
    })
    await check('M4.4', '搜索插件：改限速并保存', async () => {
      const { page, close } = await card(WSP)
      try {
        const group = await openGroup(page, WSP[1])
        await group.locator('[data-wsp-platform=wiki] summary').first().click()
        await group.locator('[data-wsp-action=platform-rate]').click()
        await page.locator('#wsp-rate-minGapMs').fill('4321')
        await page.getByRole('dialog').locator('[data-wsp-action=platform-save]').click()
        await page.locator('#wsp-rate-minGapMs').waitFor({ state: 'detached' })
      } finally { await close() }
    })
    const still = async () => {
      const dsb = await card(DSB)
      try { const group = await openGroup(dsb.page, DSB[1]); await until('77 in the card', async () => await group.locator('#dsb-warm-idle').inputValue() === '77') } finally { await dsb.close() }
      const wsp = await card(WSP)
      try {
        const group = await openGroup(wsp.page, WSP[1])
        await group.locator('[data-wsp-platform=wiki] summary').first().click()
        await until('4321 in the card', async () => /4321/.test(await group.innerText()))
      } finally { await wsp.close() }
    }
    await check('M4.5', '两边的改动：重新打开页面还在', still)
    await host.stop(); host = await startWeb(bench, 'web-2')
    await check('M4.6', '两边的改动：重启宿主还在', still)
  } finally { await browser.close(); await host.stop() }
}
