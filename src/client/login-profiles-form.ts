/**
 * Pure helpers of the OpenCLI login-profile list and its dialog: reading the staged `loginProfiles` JSON, the same
 * rules the server applies (`../config-rules.ts`), and how the status chips are worded. Nothing here touches the Host
 * or the DOM.
 * @module dsh-browser/client/login-profiles-form
 */

import {
  LOGIN_LABEL_MAX, LOGIN_MAX_PLATFORMS, LOGIN_MAX_PROFILES, LOGIN_PLATFORM_ID, LOGIN_PROFILE_ID, checkLoginLabel, checkOpencliProfile,
} from '../config-rules.ts'

export { LOGIN_LABEL_MAX, LOGIN_MAX_PLATFORMS, LOGIN_MAX_PROFILES }

/** One OpenCLI login profile as the configuration holds it. */
export interface LoginProfileEntry {
  label: string
  opencliProfile?: string
  platforms: string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The profiles in a staged `loginProfiles` text; entries that are not objects are left out, and unparsable text is no profiles. */
export function parseLoginProfiles(text: string): Record<string, LoginProfileEntry> {
  if (text.trim() === '') return {}
  let root: unknown
  try { root = JSON.parse(text) } catch { return {} }
  if (!isRecord(root)) return {}
  const out: Record<string, LoginProfileEntry> = {}
  for (const [id, entry] of Object.entries(root)) {
    if (!isRecord(entry)) continue
    out[id] = {
      label: typeof entry.label === 'string' ? entry.label : '',
      ...typeof entry.opencliProfile === 'string' && entry.opencliProfile !== '' ? { opencliProfile: entry.opencliProfile } : {},
      platforms: Array.isArray(entry.platforms) ? entry.platforms.filter((platform): platform is string => typeof platform === 'string') : [],
    }
  }
  return out
}

const refuses = (check: () => unknown): boolean => { try { check(); return false } catch { return true } }
const fail = (message: string): never => { throw new Error(message) }

/** Whether a value is a map of well-formed login profiles (what a save may write for `loginProfiles`). */
export function validLoginProfiles(value: Record<string, unknown>): boolean {
  const ids = Object.keys(value)
  if (ids.length > LOGIN_MAX_PROFILES) return false
  return ids.every(id => {
    const entry = value[id]
    if (!LOGIN_PROFILE_ID.test(id) || !isRecord(entry)) return false
    if (refuses(() => checkLoginLabel(entry.label, 'label', fail))) return false
    if (entry.opencliProfile !== undefined && entry.opencliProfile !== '' && refuses(() => checkOpencliProfile(entry.opencliProfile, 'opencliProfile', fail))) return false
    const platforms = entry.platforms
    if (platforms === undefined) return true
    return Array.isArray(platforms) && platforms.length <= LOGIN_MAX_PLATFORMS && platforms.every(platform => typeof platform === 'string' && LOGIN_PLATFORM_ID.test(platform)) && new Set(platforms).size === platforms.length
  })
}

export type LoginIdProblem = 'loginIdInvalid' | 'loginIdExists' | 'loginIdLimit'

/** Why a name is refused for a NEW login profile. */
export function loginIdProblem(id: string, existing: readonly string[]): LoginIdProblem | undefined {
  if (!LOGIN_PROFILE_ID.test(id) || id in Object.prototype) return 'loginIdInvalid'
  if (existing.includes(id)) return 'loginIdExists'
  return existing.length >= LOGIN_MAX_PROFILES ? 'loginIdLimit' : undefined
}

export function loginPlatformProblem(value: string, existing: readonly string[]): 'loginPlatformInvalid' | 'loginPlatformLimit' | undefined {
  if (!LOGIN_PLATFORM_ID.test(value)) return 'loginPlatformInvalid'
  return existing.length >= LOGIN_MAX_PLATFORMS && !existing.includes(value) ? 'loginPlatformLimit' : undefined
}

/** Why an OpenCLI profile text is refused (empty is fine: OpenCLI's own default). */
export function loginOpencliProblem(value: string): boolean {
  return value.trim() !== '' && refuses(() => checkOpencliProfile(value, 'opencliProfile', fail))
}

export function loginLabelProblem(value: string): boolean {
  return refuses(() => checkLoginLabel(value, 'label', fail))
}

/** A relative time as `{ unit, n }` for the dictionary ("3 minutes ago"); `now` is the clock. */
export function relativeAge(at: string, now: number): { unit: 'now' | 'minutes' | 'hours' | 'days'; n: number } | undefined {
  const time = Date.parse(at)
  if (Number.isNaN(time)) return undefined
  const seconds = Math.max(0, Math.round((now - time) / 1000))
  if (seconds < 60) return { unit: 'now', n: 0 }
  if (seconds < 3600) return { unit: 'minutes', n: Math.floor(seconds / 60) }
  if (seconds < 86_400) return { unit: 'hours', n: Math.floor(seconds / 3600) }
  return { unit: 'days', n: Math.floor(seconds / 86_400) }
}
