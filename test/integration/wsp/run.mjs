#!/usr/bin/env node
// Integration of this plugin with dsh-web-search-pro in a real, isolated DSH host. See README.md in this directory.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { runCards } from './cards.mjs'
import { LOGIN_COOKIE, SAVED, startDaemon, startSite } from './fixtures/servers.mjs'
import { Bench, HERE, REPO, readLines, sleep } from './host.mjs'
import { runMcp } from './mcp.mjs'
import { Evidence, SCENARIOS, browserRow, wspRow } from './scenarios.mjs'

const DSH_VERSION = '0.3.0-rc.1', WSP = 'dsh-web-search-pro@0.3.2', OLD = '@anweat/dsh-browser@0.3.2'

const { values: options } = parseArgs({ options: {
  work: { type: 'string' }, dsh: { type: 'string' }, browser: { type: 'string' }, wsp: { type: 'string' }, old: { type: 'string' },
  only: { type: 'string' }, keep: { type: 'boolean', default: false }, help: { type: 'boolean', default: false },
} })
if (options.help) { console.log(fs.readFileSync(path.join(HERE, 'README.md'), 'utf8')); process.exit(0) }
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 24 || (major === 24 && minor < 22)) { console.error(`DSH ${DSH_VERSION} needs Node 24.22.3 or newer; this is ${process.versions.node}`); process.exit(2) }

const work = options.work ? path.resolve(options.work) : fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-it-'))
const packs = path.join(work, 'packs')
fs.mkdirSync(packs, { recursive: true })
const only = options.only?.split(',')
const wanted = id => !only || only.includes(id)
console.log(`work directory: ${work}`)

const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
/** Packs a directory or a published version under a name of its own: a host keeps the old content of a tarball whose name it knows. */
function pack(spec, name, cwd) {
  const file = npm(['pack', spec, '--ignore-scripts', '--silent', '--pack-destination', packs], cwd).trim().split('\n').at(-1)
  const target = path.join(packs, `${name}-${Date.now()}.tgz`)
  fs.renameSync(path.join(packs, file), target)
  return target
}
const given = file => { const target = path.join(packs, `${path.basename(file, '.tgz')}-${Date.now()}.tgz`); fs.copyFileSync(file, target); return target }

function hostBinary() {
  if (options.dsh) return path.resolve(options.dsh)
  const dir = path.join(work, 'dsh'), bin = path.join(dir, 'node_modules', '.bin', 'dsh')
  if (!fs.existsSync(bin)) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}'); npm(['install', `@deepseek-ai/dsh@${DSH_VERSION}`, '--no-audit', '--no-fund'], dir) }
  return bin
}
const dsh = hostBinary()
const version = JSON.parse(fs.readFileSync(path.join(fs.realpathSync(dsh).split(`${path.sep}lib${path.sep}`)[0].split(`${path.sep}bin${path.sep}`)[0], 'package.json'), 'utf8')).version
if (version !== DSH_VERSION) console.log(`note: the host is dsh ${version}, the list was written for ${DSH_VERSION}`)

const tgz = {
  browser: options.browser ? given(options.browser) : pack('.', 'browser-new', REPO),
  wsp: options.wsp ? given(options.wsp) : pack(WSP, 'wsp', work),
  probe: pack(path.join(HERE, 'probe'), 'probe', work),
}
const site = await startSite(), daemon = await startDaemon()
const bench = new Bench({ work, dsh, ports: { site: site.port, daemon: daemon.port } })
const results = []
const report = (scenario, id, title, status, detail) => {
  results.push({ scenario, id, title, status, ...detail ? { detail } : {} })
  console.log(`${status === 'pass' ? '  通过' : status === 'fail' ? '  失败' : '  没验证'}  ${scenario}/${id}  ${title}${detail ? `\n        ${detail.replace(/\n/g, '\n        ')}` : ''}`)
}

const installed = new Set()
function ensureHome(name) {
  if (installed.has(name)) return
  const old = () => options.old ? given(options.old) : pack(OLD, 'browser-old', work)
  bench.install(name, 'headless', [...name === 'new' ? [tgz.browser] : name === 'old' ? [old()] : [], tgz.wsp, tgz.probe])
  installed.add(name)
}

const loginFile = path.join(work, 'wiki-login.json')
/** Login files with `persistState: true`, one per host of SAVED. */
const savedFiles = Object.fromEntries(Object.keys(SAVED).map(host => [host, path.join(work, `${host.split('.')[0]}-login.json`)]))
const env = { sitePort: site.port, loginFile, savedFiles }
/** A login for wiki.localhost, and one for another site that the profile does not allow: it must never be sent. */
function writeLoginFile() {
  const cookie = (name, value, domain) => ({ name, value, domain, path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' })
  fs.writeFileSync(loginFile, JSON.stringify({ cookies: [cookie('sid', LOGIN_COOKIE, 'wiki.localhost'), cookie('other', 'must-not-be-sent', 'pub.localhost')], origins: [] }))
  for (const [host, file] of Object.entries(savedFiles)) fs.writeFileSync(file, JSON.stringify({ cookies: [cookie('sid', LOGIN_COOKIE, host), cookie('keep', 'old', host)], origins: [] }))
}

/** Boots a headless host with this configuration, runs the steps in it and returns everything that was recorded (undefined = it did not get through). */
async function runSteps({ id, home, opencli, browser, steps }) {
  ensureHome(home)
  writeLoginFile()
  for (const file of [bench.opencliLog, bench.blockedLog]) fs.rmSync(file, { force: true })
  site.hits.length = 0; daemon.calls.length = 0
  const readFiles = () => Object.fromEntries(Object.entries(savedFiles).map(([host, file]) => [host, fs.readFileSync(file, 'utf8')])), before = readFiles()
  bench.opencli(opencli)
  bench.configure(home, 'headless', [...browser ? [browserRow(env, typeof browser === 'function' ? browser(env) : browser)] : [], wspRow(env)])
  const file = path.join(work, 'steps.json'), out = path.join(bench.logs, `${id}.json`)
  fs.writeFileSync(file, JSON.stringify(steps)); fs.rmSync(out, { force: true })
  const host = bench.start(home, 'headless', [], { IT_PROBE_STEPS: file, IT_PROBE_OUT: out }, id)
  for (let i = 0; i < 1_200 && !fs.existsSync(out) && host.child.exitCode === null; i++) await sleep(250)
  await host.stop()
  if (!fs.existsSync(out)) throw new Error(`the host did not get through the steps: ${fs.readFileSync(host.file, 'utf8').slice(-1500)}`)
  const log = JSON.parse(fs.readFileSync(out, 'utf8')), cli = readLines(bench.opencliLog)
  fs.writeFileSync(out, JSON.stringify({ ...log, cli, hits: site.hits, daemon: daemon.calls, blocked: readLines(bench.blockedLog) }, null, 2))
  if (log.fatal) throw new Error(log.fatal)
  return new Evidence({ log, cli, hits: [...site.hits], daemon: [...daemon.calls], files: { before, after: readFiles() } })
}

async function runScenario(scenario) {
  console.log(`\n${scenario.id}: ${scenario.title}`)
  const evidence = await runSteps({ ...scenario, steps: scenario.steps(env) })
  for (const [id, title, check] of scenario.checks) {
    try { check(evidence); report(scenario.id, id, title, 'pass') } catch (error) { report(scenario.id, id, title, 'fail', String(error?.message ?? error).slice(0, 900)) }
  }
}

try {
  for (const scenario of SCENARIOS) if (wanted(scenario.id)) {
    try { await runScenario(scenario) } catch (error) { report(scenario.id, 'run', '场景能跑', 'fail', String(error?.stack ?? error).slice(0, 1500)) }
  }
  for (const [id, title, run] of [['cards', '两个插件的设置卡片（真实宿主网页）', runCards], ['mcp', 'standalone 入口与搜索插件的 MCP 入口', runMcp]]) if (wanted(id)) {
    console.log(`\n${id}: ${title}`)
    try { await run({ bench, env, tgz, site, runSteps, writeLoginFile, report: (...row) => report(id, ...row), ensureHome }) } catch (error) { report(id, 'run', '场景能跑', 'fail', String(error?.stack ?? error).slice(0, 1500)) }
  }
} finally { site.close(); daemon.close() }

const count = status => results.filter(row => row.status === status).length
console.log(`\n通过 ${count('pass')}，失败 ${count('fail')}，没验证 ${count('skip')}`)
fs.writeFileSync(path.join(work, 'results.json'), JSON.stringify(results, null, 2))
if (!options.work && !options.keep && count('fail') === 0) fs.rmSync(work, { recursive: true, force: true })
else console.log(`evidence: ${work}`)
process.exit(count('fail') ? 1 : 0)
