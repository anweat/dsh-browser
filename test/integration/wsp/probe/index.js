// Test plugin, no model: runs the steps of a scenario through the host's own `ctx.tools.execute` (what the agent's tool calls go through),
// and records every call that crosses the `browser` service, so a check can prove which method the search plugin used.
import fs from 'node:fs'

export const name = 'dsh-browser-it-probe'
export const inject = ['tools']

const METHODS = ['searchPage', 'searchResults', 'render', 'snapshot', 'loginPlan', 'siteTurn', 'loginProbe', 'loginHelp', 'authProfileView', 'loginProfiles', 'loginProfileFor', 'reportLoginOutcome', 'opencli']

export function apply(ctx) {
  const out = process.env.IT_PROBE_OUT
  if (!out) return
  const steps = JSON.parse(fs.readFileSync(process.env.IT_PROBE_STEPS, 'utf8'))
  const log = { steps: {}, service: [], missing: [], browser: false }
  let started = false, seq = 0

  const one = async step => {
    if (step.sleep) return void await new Promise(resolve => setTimeout(resolve, step.sleep))
    // Replaces text in a fixture file (the login file of the fixture site), e.g. to let the login expire.
    if (step.edit) { fs.writeFileSync(step.edit.file, fs.readFileSync(step.edit.file, 'utf8').replace(step.edit.from, step.edit.to)); return }
    const row = log.steps[step.k] = { from: Date.now() }
    try {
      const batch = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: `it-${++seq}`, name: step.tool, arguments: JSON.stringify(step.args) }], signal: new AbortController().signal })
      const result = batch.results[0].result
      row.isError = result.isError === true
      row.text = (result.content ?? []).map(part => part.text ?? '').join('')
      if (result.error) row.error = typeof result.error === 'string' ? result.error : JSON.stringify(result.error)
    } catch (error) { row.isError = true; row.error = String(error?.stack ?? error) }
    row.to = Date.now()
  }

  const record = service => {
    log.browser = true
    for (const method of METHODS) {
      const original = service[method]
      if (typeof original !== 'function') { log.missing.push(method); continue }
      service[method] = function (...args) {
        const row = { method, at: Date.now() }
        row.args = JSON.parse(JSON.stringify(args, (key, value) => key === 'signal' ? undefined : value) ?? '[]')
        log.service.push(row)
        const keep = value => { row.end = Date.now(); row.result = (JSON.stringify(value) ?? 'undefined').slice(0, 1200); if (method === 'loginProfiles') row.raw = value; if (value?.finalUrl) row.finalUrl = value.finalUrl; return value }
        const value = original.apply(this, args)
        return typeof value?.then === 'function' ? value.then(keep, error => { row.error = String(error).slice(0, 400); throw error }) : keep(value)
      }
    }
  }

  const run = async () => {
    if (started) return
    started = true
    try {
      log.tools = (ctx.tools.getAll?.() ?? ctx.tools.schemas()).map(tool => tool.name)
      const service = ctx.get('browser')
      if (service) record(service)
      for (const step of steps) await (Array.isArray(step) ? Promise.all(step.map(one)) : one(step))
    } catch (error) { log.fatal = String(error?.stack ?? error) }
    fs.writeFileSync(`${out}.tmp`, JSON.stringify(log, null, 2))
    fs.renameSync(`${out}.tmp`, out)
  }
  setTimeout(run, 5_000)
}
