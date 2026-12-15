/**
 * Configuration of the two opt-in ways a `script.evaluate` call may run without a prompt: `evaluateGrants` (an exact
 * session + origin list) and `autoReview` (a model judges the call first). Both are read from the profile config file
 * only: neither key is `.volatile()`, so the settings card cannot write them, and no browser action can either.
 *
 * A value that cannot be used is dropped and reported; it never widens anything, so the call asks as before. The
 * warnings name the entry by position and never repeat its text, which may hold an account in a pasted URL.
 * @module dsh-browser/auto-approval-config
 */

/** One operator grant: this DSH session may run `script.evaluate` on this origin unasked. */
export interface EvaluateGrant {
  /** Exact DSH session id. */
  session: string
  /** Exact origin: scheme + host + port. */
  origin: string
}

export interface AutoReviewInput {
  enabled?: boolean
  /** How long one review may take before the call falls back to asking the user, 1000-120000 ms. Default 30000. */
  timeoutMs?: number
  /** How long a passed review is reused for the same session, origin, action, script and task, 0-3600000 ms (0 = never). Default 600000. */
  reuseMs?: number
}

export interface AutoReviewPolicy { enabled: boolean; timeoutMs: number; reuseMs: number }

const DEFAULTS: AutoReviewPolicy = { enabled: false, timeoutMs: 30_000, reuseMs: 600_000 }
const BOUNDS = { timeoutMs: [1_000, 120_000], reuseMs: [0, 3_600_000] } as const

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The http(s) origin of a URL text; undefined for anything else (about:blank, file:, an unreadable URL). */
export function httpOrigin(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : undefined
  } catch { return undefined }
}

function grantProblem(entry: unknown): string | undefined {
  if (!isRecord(entry)) return 'it is not an object with session and origin'
  if (Object.keys(entry).some(key => key !== 'session' && key !== 'origin')) return 'it has a key other than session and origin'
  const { session, origin } = entry
  if (typeof session !== 'string' || !session || session !== session.trim()) return 'session must be an exact DSH session id'
  if (typeof origin !== 'string' || !httpOrigin(origin)) return 'origin must be an http(s) origin such as https://example.com'
  const parsed = new URL(origin)
  if (origin.includes('*')) return 'origin cannot contain a wildcard'
  if (parsed.username || parsed.password || parsed.pathname !== '/' || /[?#]/.test(origin)) return 'origin must be only scheme, host and port'
  return undefined
}

export function resolveEvaluateGrants(value: unknown): { grants: EvaluateGrant[]; warnings: string[] } {
  if (value === undefined || value === null) return { grants: [], warnings: [] }
  if (!Array.isArray(value)) return { grants: [], warnings: ['config evaluateGrants was ignored: it must be a list of { session, origin }; script.evaluate asks as usual'] }
  const grants = new Map<string, EvaluateGrant>()
  const warnings: string[] = []
  value.forEach((entry: unknown, index) => {
    const problem = grantProblem(entry)
    if (problem) {
      warnings.push(`config evaluateGrants[${index}] was ignored: ${problem}; its calls ask as usual`)
      return
    }
    const { session, origin } = entry as EvaluateGrant
    const grant = { session, origin: httpOrigin(origin)! }
    grants.set(JSON.stringify([grant.session, grant.origin]), grant)
  })
  return { grants: [...grants.values()], warnings }
}

export function resolveAutoReview(value: unknown): { policy: AutoReviewPolicy; warnings: string[] } {
  if (value === undefined || value === null) return { policy: { ...DEFAULTS }, warnings: [] }
  const off = (reason: string) => ({ policy: { ...DEFAULTS }, warnings: [`config autoReview was ignored and stays off: ${reason}`] })
  if (!isRecord(value)) return off('it must be an object such as { enabled: true }')
  const unknown = Object.keys(value).find(key => !Object.hasOwn(DEFAULTS, key))
  if (unknown !== undefined) return off('its keys are enabled, timeoutMs and reuseMs')
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return off('enabled must be true or false')
  const policy: AutoReviewPolicy = { ...DEFAULTS, enabled: value.enabled === true }
  for (const key of ['timeoutMs', 'reuseMs'] as const) {
    const given = value[key]
    if (given === undefined) continue
    const [min, max] = BOUNDS[key]
    if (typeof given !== 'number' || !Number.isInteger(given) || given < min || given > max) return off(`${key} must be an integer from ${min} to ${max}`)
    policy[key] = given
  }
  return { policy, warnings: [] }
}
