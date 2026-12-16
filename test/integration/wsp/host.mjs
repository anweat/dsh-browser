// Isolated DSH homes: install packed plugins into one, boot it, stop it. Nothing of the machine's own ~/.dsh, ~/.opencli or environment
// is read: the child processes get a small environment of their own.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ALIASES } from './fixtures/servers.mjs'

export const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO = path.resolve(HERE, '../../..')
const PNPM = 'pnpm@11.7.0'

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const script = (file, text) => { fs.writeFileSync(file, text); fs.chmodSync(file, 0o755) }

export class Bench {
  constructor({ work, dsh, ports }) {
    this.work = work; this.dsh = dsh; this.ports = ports
    this.bin = path.join(work, 'bin'); this.user = path.join(work, 'user'); this.logs = path.join(work, 'logs')
    for (const dir of [this.bin, path.join(this.user, '.opencli'), this.logs, path.join(work, 'homes')]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(this.user, '.opencli', 'browser-profiles.json'), JSON.stringify(ALIASES))
    script(path.join(this.bin, 'pnpm'), `#!/bin/sh\nexec npx -y ${PNPM} "$@"\n`)
    this.opencliLog = path.join(this.logs, 'opencli.jsonl'); this.blockedLog = path.join(this.logs, 'blocked.jsonl')
  }

  /** The fake OpenCLI of the host, in the output shape of `version`: a package directory and a launcher on the PATH, like an npm install. */
  opencli(version) {
    const dir = path.join(this.work, 'opencli', 'node_modules', '@jackwener', 'opencli'), launcher = path.join(this.bin, 'opencli')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@jackwener/opencli', version, type: 'module', bin: { opencli: 'main.js' } }))
    script(path.join(dir, 'main.js'), `#!/usr/bin/env node\nprocess.env.IT_OPENCLI_VERSION = ${JSON.stringify(version)}\nprocess.env.IT_OPENCLI_LOG = ${JSON.stringify(this.opencliLog)}\nawait import(${JSON.stringify(pathToFileURL(path.join(HERE, 'fixtures/fake-opencli.mjs')).href)})\n`)
    fs.rmSync(launcher, { force: true })
    fs.symlinkSync(path.join(dir, 'main.js'), launcher)
  }

  home(name) { return path.join(this.work, 'homes', name) }

  env(home, { install = false } = {}) {
    const keep = ['LANG', 'TMPDIR', ...install ? ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'] : []]
    return {
      ...Object.fromEntries(keep.filter(key => process.env[key]).map(key => [key, process.env[key]])),
      PATH: [this.bin, path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter),
      HOME: this.user, DSH_HOME: home, CI: '1', npm_config_cache: path.join(this.work, 'npm-cache'),
      ...install ? {} : {
        NODE_OPTIONS: `--import=${pathToFileURL(path.join(HERE, 'fixtures/guard.mjs')).href}`,
        IT_SITE_PORT: String(this.ports.site), IT_DAEMON_PORT: String(this.ports.daemon), IT_BLOCKED_LOG: this.blockedLog,
        DSH_BROWSER_OPENCLI: path.join(this.bin, 'opencli'), WSP_OPENCLI_SYSTEM_BINS: '',
      },
    }
  }

  /** `dsh plugin add` of the packed plugins, as a user would do it. */
  install(name, profile, packages, log = name) {
    const home = this.home(name)
    fs.mkdirSync(home, { recursive: true })
    const output = execFileSync(this.dsh, ['plugin', '--profile', profile, 'add', ...packages.map(file => `file:${file}`)], { env: this.env(home, { install: true }), cwd: this.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 })
    fs.writeFileSync(path.join(this.logs, `install-${log}.log`), output)
    return output
  }

  /** Where a plugin was installed in a home. */
  installed(name, profile, plugin) { return fs.realpathSync(path.join(this.home(name), 'profiles', profile, 'node_modules', plugin)) }

  configure(name, profile, rows, { clean = true } = {}) {
    const home = this.home(name)
    if (clean) for (const dir of ['data', 'storages', 'sessions']) fs.rmSync(path.join(home, dir), { recursive: true, force: true })
    const off = profile === 'headless' ? ['llm-deepseek', 'llm-deepseek-account', 'headless-runner'].map(id => ({ id, disabled: true })) : []
    fs.writeFileSync(path.join(home, 'profiles', profile, 'cordis.patch.yml'), [...off, ...rows].map(row => `- ${JSON.stringify(row)}`).join('\n') + '\n')
  }

  start(name, profile, args = [], env = {}, log = name) {
    const file = path.join(this.logs, `${log}.log`), out = fs.openSync(file, 'w')
    const child = spawn(this.dsh, ['--profile', profile, ...args], { env: { ...this.env(this.home(name)), ...env }, cwd: this.work, stdio: ['ignore', out, out], detached: true })
    fs.closeSync(out)
    const exited = new Promise(resolve => child.once('exit', resolve))
    return {
      file, child, exited,
      async stop() {
        const kill = signal => { try { process.kill(-child.pid, signal) } catch { /* gone */ } }
        kill('SIGTERM')
        await Promise.race([exited, sleep(8_000)])
        kill('SIGKILL')
      },
    }
  }
}
export const readLines = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
