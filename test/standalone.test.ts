// The host-free entry (`@anweat/dsh-browser/standalone`): two tools with standard JSON Schema inputs, every path under
// the caller's dataDir (never $DSH_HOME), and no Cordis / dsh-tools in its import graph.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createStandaloneBrowser, toJsonSchema } from '../src/standalone.ts'

test('standalone: two tools with JSON Schema inputs, paths under dataDir, and an index that answers without a host', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-standalone-'))
  const homeBefore = fs.readdirSync(process.env.DSH_HOME!)
  const browser = createStandaloneBrowser({ dataDir })
  try {
    assert.deepEqual(browser.tools.map(tool => tool.name), ['browser_index', 'browser_call'])
    for (const tool of browser.tools) {
      assert.equal(tool.inputSchema.type, 'object')
      assert.doesNotMatch(JSON.stringify(tool.inputSchema), /"required":true/, 'the dsh shorthand is converted to a required list')
    }
    for (const dir of [browser.config.snapshotDir, browser.config.downloadDir]) assert.ok(dir.startsWith(dataDir), dir)
    const index = await browser.tools[0]!.handler({})
    assert.equal(index.isError, false)
    assert.match(index.text, /browser_call/)
    assert.deepEqual(fs.readdirSync(process.env.DSH_HOME!), homeBefore, 'nothing written under DSH_HOME')
  } finally {
    await browser.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('standalone: toJsonSchema moves `required: true` into the enclosing required list, recursively', () => {
  assert.deepEqual(toJsonSchema({ a: { type: 'string', required: true }, b: { type: 'object', properties: { c: { type: 'number', required: true } } } }), {
    type: 'object',
    properties: { a: { type: 'string' }, b: { type: 'object', properties: { c: { type: 'number' } }, required: ['c'] } },
    required: ['a'],
  })
})

test('standalone: the entry imports neither @deepseek-ai/cordis nor @deepseek-ai/dsh-tools', () => {
  const seen = new Set<string>()
  const offenders: string[] = []
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const text = fs.readFileSync(file, 'utf8')
    for (const match of text.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
      const spec = match[1]!
      if (/^@deepseek-ai\/(cordis|dsh-tools)(\/|$)/.test(spec) && !/^\s*import\s+type\s/.test(match[0])) offenders.push(`${path.basename(file)} -> ${spec}`)
      if (spec.startsWith('.')) visit(path.resolve(path.dirname(file), spec))
    }
  }
  visit(new URL('../src/standalone.ts', import.meta.url).pathname)
  assert.deepEqual(offenders, [])
})

test('standalone: the index says which OpenCLI version is installed when it is one the plugin refuses', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-standalone-opencli-'))
  const pkg = path.join(dir, 'opencli')
  fs.mkdirSync(pkg)
  fs.writeFileSync(path.join(pkg, 'main.js'), 'process.exit(1)\n')
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@jackwener/opencli', version: '3.1.0', bin: { opencli: 'main.js' } }))
  const previous = process.env.DSH_BROWSER_OPENCLI
  process.env.DSH_BROWSER_OPENCLI = pkg
  const browser = createStandaloneBrowser({ dataDir: path.join(dir, 'data') })
  try {
    assert.match((await browser.tools[0]!.handler({})).text, /OpenCLI 3\.1\.0 is installed but not supported yet/)
    const status = JSON.parse((await browser.tools[1]!.handler({ action: 'runtime.status' })).text).result ?? {}
    assert.equal(status.opencliVersion, '3.1.0')
    assert.match(status.opencliUnsupported, /OpenCLI 3\.1\.0 is installed, but dsh-browser supports OpenCLI >=1\.8\.0 <3 only/)
  } finally {
    if (previous === undefined) delete process.env.DSH_BROWSER_OPENCLI
    else process.env.DSH_BROWSER_OPENCLI = previous
    await browser.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
