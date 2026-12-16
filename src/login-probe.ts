/**
 * Reading what OpenCLI answers to the login-related command the plugin runs:
 *
 * - `opencli [--profile X] auth status --site <site> -f json --timeout <s>`: the quick check before a search. Quick mode
 *   does not navigate: it reads the site's key cookies, so a "logged in" only means the cookies are there.
 *
 * Only the status fields are read. Whatever else the answers carry (an identity, a name, an id) is read past and
 * dropped: nothing of it reaches a return value, a status row or a log line.
 * @module dsh-browser/login-probe
 */

import { stripAnsi } from './actions/errors.ts'
import type { CliResult } from './deps.ts'
import { SAFE_CODE, yamlFailure } from './login-check.ts'
import { parseOpencliFailure } from './opencli-catalog.ts'

export type ProbeResult = 'not_logged_in' | 'cookie_present' | 'unknown' | 'unsupported' | 'not_connected' | 'error'

export interface ProbeVerdict {
  result: ProbeResult
  /** A short machine code, for `error` (and the OpenCLI code behind `not_connected`). */
  code?: string
  /** OpenCLI's own error message (never an answer row), for `not_connected` and `error`. */
  message?: string
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The rows of an answer: a bare object, an array (1.8), or `{ ok: true, data }` around either (2.x). undefined = not JSON of that shape. */
export function answerRows(stdout: string): Record<string, unknown>[] | undefined {
  const text = stdout.trim()
  if (!text) return undefined
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return undefined }
  if (record(parsed) && parsed.ok === true && 'data' in parsed) parsed = parsed.data
  if (Array.isArray(parsed)) return parsed.filter(record)
  return record(parsed) ? [parsed] : undefined
}

/** A failed run: the code and message OpenCLI gave (1.8 prints YAML on stderr, 2.x one JSON line on stdout). */
function failureOf(run: CliResult): { code?: string; message?: string } {
  const failure = parseOpencliFailure(run.stdout) ?? yamlFailure(stripAnsi(run.stderr))
  const code = failure.code && SAFE_CODE.test(failure.code) ? failure.code : undefined
  const message = stripAnsi(failure.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || undefined
  return { ...code ? { code } : {}, ...message ? { message } : {} }
}

const NOT_CONNECTED = (run: CliResult, code: string | undefined) => code === 'BROWSER_CONNECT' || run.code === 69
const UNKNOWN_COMMAND = (run: CliResult, code: string | undefined) => {
  const text = stripAnsi(`${run.stderr}\n${run.stdout}`)
  return code === 'unknown_command' || !!code?.startsWith('commander.') || /unknown command|no such (site|command|adapter)/i.test(text) || (run.code === 2 && !code)
}

/** Classify one finished `auth status --site <site>` run. */
export function interpretAuthStatus(run: CliResult, site: string): ProbeVerdict {
  if (run.timedOut) return { result: 'error', code: 'timeout', message: 'OpenCLI did not answer in time' }
  if (run.code !== 0) {
    const failure = failureOf(run)
    if (NOT_CONNECTED(run, failure.code)) return { result: 'not_connected', code: failure.code ?? 'BROWSER_CONNECT', ...failure.message ? { message: failure.message } : {} }
    // A OpenCLI without `auth status` at all cannot quick-check any site.
    if (UNKNOWN_COMMAND(run, failure.code)) return { result: 'unsupported', ...failure.code ? { code: failure.code } : {} }
    return { result: 'error', code: failure.code ?? `exit_${run.code}`, ...failure.message ? { message: failure.message } : {} }
  }
  const rows = answerRows(run.stdout)
  if (!rows) return { result: 'error', code: 'unexpected_output', message: 'OpenCLI answered, but not with login rows' }
  // A site without a whoami command is simply not in the rows.
  const row = rows.find(entry => entry.site === site)
  if (!row) return { result: 'unsupported' }
  const status = row.status
  const checked = row.checked
  const flag = row.logged_in
  const error = typeof row.error === 'string' ? stripAnsi(row.error).replace(/\s+/g, ' ').trim().slice(0, 300) : ''
  if (status === 'not_logged_in' || (status === undefined && flag === false)) return { result: 'not_logged_in' }
  if (status === 'logged_in' || (status === undefined && flag === true)) return { result: 'cookie_present' }
  if (status === 'unknown' || checked === 'skipped' || /quickCheck not implemented/i.test(error)) return { result: 'unsupported' }
  // The row's own error text is not passed on: only that it failed.
  return { result: 'error', code: status === 'error' ? 'auth_status_error' : 'unexpected_status' }
}
