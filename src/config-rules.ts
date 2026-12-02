/**
 * The value rules of the context and download settings, with no imports at all: the server (config parsing, per-call
 * arguments) and the settings card (inline validation before a save) run the same functions, so the two cannot drift.
 * The caller supplies `fail`, which throws whatever error type suits it.
 * @module dsh-browser/config-rules
 */

export const VIEWPORT_MODES = ['window', '720p', '1080p', 'custom'] as const
export type ViewportMode = typeof VIEWPORT_MODES[number]

/** Bounds of a custom viewport, in CSS pixels. */
export const VIEWPORT_LIMITS = { minWidth: 200, maxWidth: 7680, minHeight: 200, maxHeight: 4320 } as const

/** Upper bound of downloadMaxBytes: 10 GiB. */
export const MAX_DOWNLOAD_BYTES_LIMIT = 10 * 1024 * 1024 * 1024

export const PRESET_VIEWPORTS: Record<'720p' | '1080p', { width: number; height: number }> = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
}

// A user agent is one header value; control characters would split it.
const CONTROL = /[\u0000-\u001f\u007f]/
const PROXY_SCHEMES = ['http:', 'https:', 'socks5:', 'socks4:']

type Fail = (message: string) => never

function checkInteger(value: unknown, label: string, min: number, max: number, fail: Fail): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(`${label} must be an integer from ${min} to ${max}`)
  }
  return value as number
}

export function checkViewport(width: unknown, height: unknown, label: string, fail: Fail): { width: number; height: number } {
  return {
    width: checkInteger(width, `${label} width`, VIEWPORT_LIMITS.minWidth, VIEWPORT_LIMITS.maxWidth, fail),
    height: checkInteger(height, `${label} height`, VIEWPORT_LIMITS.minHeight, VIEWPORT_LIMITS.maxHeight, fail),
  }
}

export function checkUserAgent(value: unknown, label: string, fail: Fail): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || CONTROL.test(value)) {
    fail(`${label} must be 1 to 512 characters without control characters`)
  }
  return (value as string).trim()
}

export function checkLocale(value: unknown, label: string, fail: Fail): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} must be a BCP 47 language tag such as en-US or zh-CN`)
  try {
    const [canonical] = Intl.getCanonicalLocales((value as string).trim())
    if (canonical) return canonical
  } catch { /* falls through to the failure below */ }
  return fail(`${label} "${String(value)}" is not a valid BCP 47 language tag (examples: en-US, zh-CN, de-DE)`)
}

export function checkTimezone(value: unknown, label: string, fail: Fail): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} must be an IANA time zone such as Asia/Shanghai or America/New_York`)
  const zone = (value as string).trim()
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return zone
  } catch {
    return fail(`${label} "${zone}" is not a known IANA time zone (examples: Asia/Shanghai, America/New_York, UTC)`)
  }
}

/**
 * A proxy server address: `http://host:port`, `https://...`, `socks5://...` or `socks4://...`; a bare
 * `host:port` means http. Anything carrying credentials is refused.
 */
export function checkProxyServer(value: unknown, label: string, fail: Fail): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || CONTROL.test(value)) {
    fail(`${label} must be a proxy address such as http://127.0.0.1:7890 or socks5://127.0.0.1:1080`)
  }
  const raw = (value as string).trim()
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'http://' + raw
  let parsed: URL
  try { parsed = new URL(withScheme) } catch { return fail(`${label} "${raw}" is not a valid proxy address (expected scheme://host:port)`) }
  if (!PROXY_SCHEMES.includes(parsed.protocol)) fail(`${label} scheme must be one of http, https, socks5, socks4 (got ${parsed.protocol.replace(':', '')})`)
  if (parsed.username || parsed.password) fail(`${label} must not contain credentials; proxy accounts are not supported`)
  if (!parsed.hostname) fail(`${label} "${raw}" has no host`)
  if ((parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash) fail(`${label} must be only scheme://host:port, without a path or query`)
  return `${parsed.protocol}//${parsed.host}`
}

export function checkProxyBypass(value: unknown, label: string, fail: Fail): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1_000 || CONTROL.test(value)) {
    fail(`${label} must be a comma-separated host list of up to 1000 characters, such as example.com,.internal.test`)
  }
  return (value as string).split(',').map(part => part.trim()).filter(Boolean).join(',')
}


const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/]|\\\\)/

/** A directory setting must be an absolute path (POSIX, drive letter, or UNC); a relative one would depend on the host's working directory. */
export function checkAbsoluteDirectory(value: unknown, label: string, fail: Fail): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1_000 || CONTROL.test(value)) fail(`${label} must be an absolute directory path of up to 1000 characters`)
  const text = (value as string).trim()
  if (!ABSOLUTE_PATH.test(text)) fail(`${label} must be an absolute directory path (got a relative one: ${text.slice(0, 60)})`)
  return text
}

// -- OpenCLI login profiles (`loginProfiles`): the rules the server and the settings card share --------------------

export const LOGIN_PROFILE_ID = /^[a-z0-9_-]{1,32}$/
export const LOGIN_PLATFORM_ID = /^[a-z0-9_-]{1,32}$/
export const LOGIN_MAX_PROFILES = 16
export const LOGIN_MAX_PLATFORMS = 50
export const LOGIN_LABEL_MAX = 40
export const LOGIN_OPENCLI_PROFILE_MAX = 64

/** One OpenCLI profile alias or contextId: trimmed, 1-64 characters, no whitespace, not starting with `-` (it is passed to `--profile`). */
export function checkOpencliProfile(value: unknown, label: string, fail: Fail): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > LOGIN_OPENCLI_PROFILE_MAX || /\s/.test(text) || CONTROL.test(text) || text.startsWith('-')) {
    fail(`${label} must be 1 to ${LOGIN_OPENCLI_PROFILE_MAX} characters without whitespace and not starting with "-"`)
  }
  return text
}

export function checkLoginLabel(value: unknown, label: string, fail: Fail): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > LOGIN_LABEL_MAX || CONTROL.test(text)) fail(`${label} must be 1 to ${LOGIN_LABEL_MAX} characters`)
  return text
}

// -- OpenCLI login routing: strategies, scope, site rates, warm tabs (the rules the server and the card share) -------

export const LOGIN_STRATEGY_MODES = ['fixed', 'failover'] as const
export type LoginStrategyMode = typeof LOGIN_STRATEGY_MODES[number]
/** A strategy lists 1 to 8 profiles. */
export const LOGIN_STRATEGY_MAX_PROFILES = 8
/** The default spacing between two searches of one profile on one site, in milliseconds. */
export const SITE_RATE_DEFAULT = { minIntervalMs: 2000, maxIntervalMs: 4000 } as const
export const SITE_RATE_LIMIT_MS = 600_000
export const WARM_IDLE_MIN_SECONDS = 30
export const WARM_IDLE_MAX_SECONDS = 3600
export const WARM_IDLE_DEFAULT_SECONDS = 300

export function checkStrategyMode(value: unknown, label: string, fail: Fail): LoginStrategyMode {
  if (!LOGIN_STRATEGY_MODES.includes(value as LoginStrategyMode)) fail(`${label} must be "fixed" or "failover"`)
  return value as LoginStrategyMode
}

/** One interval in milliseconds: a whole number from 0 to 600000. */
export function checkIntervalMs(value: unknown, label: string, fail: Fail): number {
  return checkInteger(value, label, 0, SITE_RATE_LIMIT_MS, fail)
}

/** A rate entry: `maxIntervalMs` is optional (it then equals the minimum) and may not be below the minimum. */
export function checkSiteRate(value: unknown, label: string, fail: Fail): { minIntervalMs: number; maxIntervalMs: number } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return fail(`${label} must be an object with minIntervalMs`) as never
  const entry = value as Record<string, unknown>
  const minIntervalMs = checkIntervalMs(entry.minIntervalMs, `${label}.minIntervalMs`, fail)
  const maxIntervalMs = entry.maxIntervalMs === undefined || entry.maxIntervalMs === null ? minIntervalMs : checkIntervalMs(entry.maxIntervalMs, `${label}.maxIntervalMs`, fail)
  if (maxIntervalMs < minIntervalMs) fail(`${label}.maxIntervalMs must not be below minIntervalMs`)
  return { minIntervalMs, maxIntervalMs }
}

export function checkIdleSeconds(value: unknown, label: string, fail: Fail): number {
  return checkInteger(value, label, WARM_IDLE_MIN_SECONDS, WARM_IDLE_MAX_SECONDS, fail)
}

// -- OpenCLI login help: the pages a user is sent to (`loginPages`) and the platforms muted from suggestions ----------

export const LOGIN_URL_MAX = 300

/** One login or register address: `https` only, at most 300 characters, no whitespace or control characters, no user:password. */
export function checkHttpsUrl(value: unknown, label: string, fail: Fail): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > LOGIN_URL_MAX || CONTROL.test(text) || /\s/.test(text)) return fail(`${label} must be an https address of up to ${LOGIN_URL_MAX} characters`)
  let url: URL
  try { url = new URL(text) } catch { return fail(`${label} is not a web address`) }
  if (url.protocol !== 'https:' || !url.hostname) return fail(`${label} must start with https://`)
  if (url.username || url.password) return fail(`${label} must not carry a user name or password`)
  return text
}

/** The Fail type for callers that do not import it separately. */
export type RuleFail = Fail
