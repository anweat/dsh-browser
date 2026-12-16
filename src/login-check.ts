/**
 * Reading the answer of `opencli [--profile X] <site> whoami -f json` for the settings card's "check" button.
 *
 * Only whether the profile is logged in is taken from the answer. Whatever else whoami prints (names, ids, avatars)
 * is read past and discarded; nothing of it reaches a return value, a row or a log line.
 * @module dsh-browser/login-check
 */

import { parseOpencliFailure } from './opencli-catalog.ts'
import { stripAnsi } from './actions/errors.ts'

export type WhoamiKind = 'logged_in' | 'logged_out' | 'needs_login' | 'not_connected' | 'unsupported' | 'error'

export interface WhoamiVerdict {
  kind: WhoamiKind
  /** A short machine code for `error` (and the OpenCLI code behind the others, when there is one). */
  code?: string
  /** OpenCLI's own error message (not the whoami answer), for `not_connected` and `error`. */
  message?: string
}

interface Run { code: number; stdout: string; stderr: string; timedOut: boolean }

/** `logged_in` of a whoami answer: 1.8 prints a bare object or an array of one row, 2.x wraps it as `{ok:true,data}`. undefined = no such field. */
export function loggedInOf(stdout: string): boolean | undefined {
  const text = stdout.trim()
  if (!text) return undefined
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return undefined }
  const unwrap = (value: unknown): unknown => value && typeof value === 'object' && !Array.isArray(value) && (value as Record<string, unknown>).ok === true && 'data' in (value as object) ? (value as Record<string, unknown>).data : value
  let row = unwrap(parsed)
  if (Array.isArray(row)) row = row[0]
  if (!row || typeof row !== 'object') return undefined
  const flag = (row as Record<string, unknown>).logged_in
  return typeof flag === 'boolean' ? flag : undefined
}

/** 1.8 prints a failure as YAML on stderr (`error:\n  code: X\n  message: Y`); this reads those two fields, tolerantly. */
export function yamlFailure(text: string): { code?: string; message?: string } {
  const code = /^\s*code:\s*['"]?([A-Za-z0-9_.:-]{1,64})['"]?\s*$/m.exec(text)?.[1]
  const message = /^\s*message:\s*(.+?)\s*$/m.exec(text)?.[1]?.replace(/^['"]|['"]$/g, '')
  return { ...code ? { code } : {}, ...message ? { message } : {} }
}

export const SAFE_CODE = /^[A-Za-z0-9_.:-]{1,64}$/

/** Classify one finished `whoami` run. */
export function interpretWhoami(run: Run): WhoamiVerdict {
  if (run.timedOut) return { kind: 'error', code: 'timeout', message: 'OpenCLI did not answer in time' }
  if (run.code === 0) {
    const flag = loggedInOf(run.stdout)
    if (flag === true) return { kind: 'logged_in' }
    if (flag === false) return { kind: 'logged_out' }
    return { kind: 'error', code: 'unexpected_output', message: 'OpenCLI answered, but not with a login state' }
  }
  const failure = parseOpencliFailure(run.stdout) ?? yamlFailure(stripAnsi(run.stderr))
  const code = failure.code && SAFE_CODE.test(failure.code) ? failure.code : undefined
  const message = stripAnsi(failure.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || undefined
  const text = stripAnsi(`${run.stderr}\n${run.stdout}`)
  if (code === 'AUTH_REQUIRED' || run.code === 77) return { kind: 'needs_login', code: code ?? 'AUTH_REQUIRED' }
  if (code === 'BROWSER_CONNECT' || run.code === 69) return { kind: 'not_connected', code: code ?? 'BROWSER_CONNECT', ...message ? { message } : {} }
  if (code === 'unknown_command' || code?.startsWith('commander.') || /unknown command|no such (site|command|adapter)/i.test(text) || (run.code === 2 && !code)) {
    return { kind: 'unsupported', ...code ? { code } : {} }
  }
  return { kind: 'error', code: code ?? `exit_${run.code}`, ...message ? { message } : {} }
}
