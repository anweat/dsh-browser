// The host-free pair: the search plugin's MCP server with the standalone entry of this plugin, both from the packed files.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { HERE, readLines } from './host.mjs'
import { LOGIN, browserRow, createWiki, wspRow } from './scenarios.mjs'

class Client {
  constructor(command, args, options) {
    this.child = spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
    this.stderr = ''; this.next = 0; this.waiting = new Map()
    this.exited = new Promise(resolve => this.child.once('exit', code => { resolve(code); for (const answer of this.waiting.values()) answer({ error: `the server exited (${code}): ${this.stderr.slice(-800)}` }) }))
    this.child.stdin.on('error', () => {})
    this.child.stderr.on('data', chunk => { this.stderr += chunk })
    readline.createInterface({ input: this.child.stdout }).on('line', line => { const message = JSON.parse(line); this.waiting.get(message.id)?.(message) })
  }
  request(method, params = {}) {
    if (this.child.exitCode !== null) return Promise.reject(new Error(`the server is not running: ${this.stderr.slice(-400)}`))
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method}: no answer in 90 s\n${this.stderr.slice(-800)}`)), 90_000)
      this.waiting.set(id, message => { clearTimeout(timer); message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result) })
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }
  async open() {
    await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'integration', version: '0' } })
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  }
  async call(name, action, args = {}) {
    const result = await this.request('tools/call', { name, arguments: action ? { action, args } : args })
    const text = result.content.map(part => part.text ?? '').join('')
    assert.ok(!result.isError && !/^\s*\{"ok":\s*false/.test(text), `${action ?? name}: ${text.slice(0, 500)}`)
    return text
  }
  async close() { this.child.stdin.end(); const timer = setTimeout(() => this.child.kill('SIGKILL'), 10_000); const code = await this.exited; clearTimeout(timer); return code }
}

const PEERS = ['@deepseek-ai/schemastery@3.20.0', '@deepseek-ai/dsh-credentials@0.3.0-rc.1', '@deepseek-ai/dsh-tools@0.3.0-rc.1', '@deepseek-ai/cordis@4.2.0']
/** Both packages in a directory of their own, plus the optional peers the search plugin imports at run time: outside a DSH host nobody provides them. */
function installPair(bench, tgz) {
  const dir = path.join(bench.work, 'mcp-install')
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}')
  execFileSync('npm', ['install', tgz.browser, tgz.wsp, ...PEERS, '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, env: bench.env(dir, { install: true }), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return name => path.join(dir, 'node_modules', name)
}

export async function runMcp({ bench, env, tgz, report, writeLoginFile }) {
  const installed = installPair(bench, tgz)
  writeLoginFile(); bench.opencli('1.8.8')
  fs.rmSync(bench.opencliLog, { force: true })
  const home = path.join(bench.work, 'mcp'), serviceLog = path.join(bench.logs, 'mcp-service.jsonl')
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(serviceLog, { force: true }); fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ search: wspRow(env).config, browser: browserRow(env, LOGIN).config }))
  const wsp = installed('dsh-web-search-pro'), browser = installed('@anweat/dsh-browser')
  // `DSH_WEB_BROWSER_MODULE` is not set at first: the search plugin finds the standalone entry by its package name.
  const start = (extra = {}) => new Client(process.execPath, [path.join(wsp, 'bin/dsh-web-mcp.mjs')], { cwd: bench.work, env: {
    ...bench.env(path.join(bench.work, 'no-dsh-home')), DSH_WEB_HOME: home, DSH_WEB_APPROVAL: 'client', DSH_WEB_DSH_CREDENTIALS: 'off',
    ...extra } })
  const check = async (id, title, run) => { try { await run(); report(id, title, 'pass') } catch (error) { report(id, title, 'fail', String(error?.message ?? error).slice(0, 900)) } }

  let client = start()
  await check('tools', 'MCP 入口加载 standalone 入口，两边的工具都在', async () => {
    await client.open()
    const names = (await client.request('tools/list')).tools.map(tool => tool.name)
    for (const name of ['web_call', 'web_admin', 'web_index', 'browser_index', 'browser_call']) assert.ok(names.includes(name), `${name} missing: ${names} ${client.stderr.slice(-500)}`)
  })
  await check('version', 'runtime.status 给出 OpenCLI 版本', async () => assert.match(await client.call('browser_call', 'runtime.status'), /"opencliVersion":"1\.8\.8"/))
  await client.close()
  bench.opencli('3.0.0'); client = start()
  await check('unsupported', '不支持的 OpenCLI（3.x）在 browser_index 里说明', async () => { await client.open(); assert.match(await client.call('browser_index'), /OpenCLI 3\.0\.0 is installed but not supported/) })
  await client.close(); bench.opencli('1.8.8')

  client = start({ DSH_WEB_BROWSER_MODULE: path.join(HERE, 'fixtures/recording-browser.mjs'), IT_STANDALONE: path.join(browser, 'lib/standalone.js'), IT_SERVICE_LOG: serviceLog })
  await client.open()
  const used = method => readLines(serviceLog).filter(row => row.method === method)
  await check('login', '登录档案：选档案、快速检查、建议、状态', async () => {
    const text = await client.call('web_call', 'search.run', { query: 'mcp', platform: 'zhihu' })
    assert.match(text, /建议登录[\s\S]*zhihu mcp 1/)
    assert.match(await client.call('web_call', 'sources.status', { detail: true }), /工作[\s\S]*个人|个人[\s\S]*工作/)
    for (const method of ['loginPlan', 'loginProbe', 'loginHelp', 'reportLoginOutcome', 'loginProfiles']) assert.ok(used(method).length, method)
    const searches = readLines(bench.opencliLog).filter(row => row.event === 'start' && row.argv.includes('search') && !row.argv.includes('--help'))
    assert.deepEqual(searches.map(row => row.argv[1]), ['op-home'])
  })
  await check('own', '自有平台：新建、搜索、读取都带登录档案', async () => {
    for (const step of createWiki(env)) await client.call('web_admin', step.args.action, step.args.args)
    assert.match(await client.call('web_call', 'search.run', { query: '部署', platform: 'wiki', entry: 'pages' }), /部署 结果 1/)
    assert.match(await client.call('web_call', 'read.fetch', { url: `http://wiki.localhost:${env.sitePort}/page/1` }), /正文/)
    assert.ok(used('searchPage').some(row => row.args[2]?.authProfile === 'wiki' && row.args[2]?.pacedBy === 'caller')); assert.ok(used('authProfileView').length)
  })
  await check('ordinary', '普通搜索照常', async () => assert.match(await client.call('web_call', 'search.run', { query: 'ordinary words' }), /ordinary words plain 1/))
  await check('close', '关闭输入后进程正常退出', async () => assert.equal(await client.close(), 0))
}
