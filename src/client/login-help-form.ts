/**
 * Pure helpers of the login-help controls (the login/register addresses `loginPages`, and the platforms muted in
 * `loginSuggestions`): reading the staged JSON and applying the server's rules (`../config-rules.ts`). Nothing here
 * touches the Host or the DOM.
 * @module dsh-browser/client/login-help-form
 */

import { LOGIN_MAX_PLATFORMS, LOGIN_PLATFORM_ID, LOGIN_URL_MAX, checkHttpsUrl } from '../config-rules.ts'

export { LOGIN_URL_MAX }

export interface PageEntry { loginUrl?: string; registerUrl?: string }

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = (message: string): never => { throw new Error(message) }
const refuses = (check: () => unknown): boolean => { try { check(); return false } catch { return true } }

function parseRoot(text: string): unknown {
  if (text.trim() === '') return undefined
  try { return JSON.parse(text) } catch { return undefined }
}

/** The addresses in a staged `loginPages` text; entries of the wrong shape are left out, unparsable text is none. */
export function parsePages(text: string): Record<string, PageEntry> {
  const root = parseRoot(text)
  const out: Record<string, PageEntry> = {}
  if (!isRecord(root)) return out
  for (const [platform, entry] of Object.entries(root)) {
    if (!isRecord(entry)) continue
    out[platform] = { ...typeof entry.loginUrl === 'string' ? { loginUrl: entry.loginUrl } : {}, ...typeof entry.registerUrl === 'string' ? { registerUrl: entry.registerUrl } : {} }
  }
  return out
}

/** The muted platforms in a staged `loginSuggestions` text. */
export function parseMuted(text: string): string[] {
  const root = parseRoot(text)
  return isRecord(root) && Array.isArray(root.muted) ? root.muted.filter((id): id is string => typeof id === 'string') : []
}

/** Whether a text is a usable address: empty (use the built-in one) or an https address of at most 300 characters. */
export function pageUrlProblem(text: string): boolean {
  return text.trim() !== '' && refuses(() => checkHttpsUrl(text, 'url', fail))
}

/** Whether a value is a map of well-formed pages (what a save may write for `loginPages`). */
export function validLoginPages(value: Record<string, unknown>): boolean {
  const platforms = Object.keys(value)
  if (platforms.length > LOGIN_MAX_PLATFORMS) return false
  return platforms.every(platform => {
    const entry = value[platform]
    if (!LOGIN_PLATFORM_ID.test(platform) || !isRecord(entry)) return false
    if (Object.keys(entry).some(key => key !== 'loginUrl' && key !== 'registerUrl')) return false
    return (['loginUrl', 'registerUrl'] as const).every(field => entry[field] === undefined || (typeof entry[field] === 'string' && !refuses(() => checkHttpsUrl(entry[field], field, fail))))
  })
}

/** Whether a value is a well-formed `loginSuggestions` (`{ muted: [platform ids] }`). */
export function validLoginSuggestions(value: Record<string, unknown>): boolean {
  if (Object.keys(value).some(key => key !== 'muted')) return false
  const muted = value.muted
  return muted === undefined || (Array.isArray(muted) && muted.length <= LOGIN_MAX_PLATFORMS
    && muted.every(id => typeof id === 'string' && LOGIN_PLATFORM_ID.test(id)) && new Set(muted).size === muted.length)
}

/** Why a platform id is refused for a NEW address entry or a muted chip. */
export function helpPlatformProblem(platform: string, existing: readonly string[]): 'strategyPlatformInvalid' | 'strategyPlatformExists' | 'strategyPlatformLimit' | undefined {
  if (!LOGIN_PLATFORM_ID.test(platform) || platform in Object.prototype) return 'strategyPlatformInvalid'
  if (existing.includes(platform)) return 'strategyPlatformExists'
  return existing.length >= LOGIN_MAX_PLATFORMS ? 'strategyPlatformLimit' : undefined
}
