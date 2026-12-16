// A fake OpenCLI (1.8.x and 2.x shapes). It opens nothing and visits nothing: every call is logged, the answer follows from the
// Chrome profile (--profile), the site and the query. Settings come from the launcher (the callers pass a clean environment on).
import fs from 'node:fs'

const version = process.env.IT_OPENCLI_VERSION, two = version.startsWith('2.')
const argv = process.argv.slice(2)
const log = extra => fs.appendFileSync(process.env.IT_OPENCLI_LOG, JSON.stringify({ at: Date.now(), pid: process.pid, argv, ...extra }) + '\n')
log({ event: 'start' })

let rest = [...argv], profile = 'op-home'
if (rest[0] === '--profile') { profile = rest[1]; rest = rest.slice(2) }
const [site, command, query] = rest

const done = code => { log({ event: 'end', code }); process.exitCode = code }
const ok = data => { console.log(JSON.stringify(two ? { ok: true, data } : data)); done(0) }
const fail = (code, message, exit) => {
  if (two) console.log(JSON.stringify({ ok: false, error: { code, message, exitCode: exit } }))
  else process.stderr.write(`ok: false\nerror:\n  code: ${code}\n  message: ${JSON.stringify(message)}\n  exitCode: ${exit}\n`)
  done(exit)
}

// op-work: no login on zhihu and douyin. op-gone: its Chrome is closed. Everything else is logged in.
const loggedIn = !(profile === 'op-work' && (site === 'zhihu' || site === 'douyin' || command === 'status'))
const rows = () => [1, 2, 3].map(rank => ({ rank, title: `${site} ${query} ${rank}`, author: 'someone', votes: rank, desc: `${site} ${query} ${rank}`, text: `${site} ${query} ${rank}`, id: String(rank), url: `https://${site}.example.test/${profile}/${rank}` }))

async function main() {
  if (rest.includes('--version')) { console.log(version); return done(0) }
  if (rest.includes('--help') && site === 'list') { console.log('Usage: opencli list [options]\n\nOptions:\n  -f, --format <fmt>  Output format: table, json, yaml'); return done(0) }
  if (rest.includes('--help')) {
    console.log(JSON.stringify({ site, name: 'search', access: 'read', browser: true, domain: `${site}.example.test`,
      positionals: [{ name: 'query', positional: true, required: true }], command_options: [{ name: 'limit' }],
      browser_common_options: [{ name: 'window' }, { name: 'site-session' }, { name: 'keep-tab' }], columns: ['rank', 'title', 'author', 'url'] }))
    return done(0)
  }
  if (site === 'list') return ok(two ? { commands: [], total: 0 } : [])
  if (profile === 'op-gone') return fail('BROWSER_CONNECT', `Browser profile "${profile}" is not connected`, 69)
  if (site === 'auth' && command === 'status') {
    const asked = rest[rest.indexOf('--site') + 1]
    // douyin has no quick check: only the search itself can tell.
    if (asked === 'douyin') return ok([{ site: asked, status: 'unknown', checked: 'skipped' }])
    return ok([{ site: asked, status: loggedIn ? 'logged_in' : 'not_logged_in', logged_in: loggedIn, identity: 'IDENTITY-MUST-NOT-APPEAR', checked: 'quick' }])
  }
  if (command === 'whoami') return loggedIn ? ok([{ logged_in: true, name: 'IDENTITY-MUST-NOT-APPEAR' }]) : fail('AUTH_REQUIRED', 'Not logged in', 77)
  if (command === 'search') {
    await new Promise(resolve => setTimeout(resolve, 300))
    if (!loggedIn) return fail('AUTH_REQUIRED', `Not logged in to ${site}`, 77)
    if (query.startsWith('captcha')) return fail('SECURITY_BLOCK', 'The site shows a captcha', 1)
    if (query.startsWith('risk')) return fail('SECURITY_BLOCK', 'Blocked by the site: unusual activity', 1)
    if (query.startsWith('limited')) return fail('RATE_LIMITED', 'HTTP 429 Too Many Requests', 1)
    if (query.startsWith('slow')) return fail('TIMEOUT', 'The page did not finish loading', 75)
    return ok(rows())
  }
  return fail('unknown_command', `Unknown command ${rest.join(' ')}`, 2)
}
await main()
