/**
 * OpenCLI login profiles: which Chrome profile (an OpenCLI "profile") a platform search should use, so that a
 * platform the user is logged in to in one Chrome profile is searched there. Pure rules: reading the configuration
 * and picking a profile for a platform. No I/O.
 *
 * These are NOT `authProfiles` (Playwright storageState files): they only name an OpenCLI profile; the logins stay in
 * the user's Chrome.
 * @module dsh-browser/login-profiles
 */

import {
  LOGIN_LABEL_MAX, LOGIN_MAX_PLATFORMS, LOGIN_MAX_PROFILES, LOGIN_PLATFORM_ID, LOGIN_PROFILE_ID,
  checkLoginLabel, checkOpencliProfile,
} from './config-rules.ts'
import { configProblem } from './context-options.ts'

export { LOGIN_LABEL_MAX, LOGIN_MAX_PLATFORMS, LOGIN_MAX_PROFILES, LOGIN_PLATFORM_ID, LOGIN_PROFILE_ID }

/** One configured login profile, after validation. */
export interface LoginProfileConfig {
  label: string
  /** OpenCLI alias or contextId, for `--profile`; absent = OpenCLI's own default profile. */
  opencliProfile?: string
  /** wsp platform ids this profile is logged in for. */
  platforms: string[]
}

export interface ResolvedLoginProfiles {
  /** Valid profiles by id; iteration order is by id (the order `loginProfileFor` falls back on). */
  profiles: Record<string, LoginProfileConfig>
  defaultProfile?: string
  warnings: string[]
}

class Refused extends Error {}
const refuse = (message: string): never => { throw new Refused(message) }

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Checks one entry; throws {@link Refused} with the reason. */
function checkEntry(entry: unknown): LoginProfileConfig {
  if (!isRecord(entry)) return refuse('it is not an object')
  const label = checkLoginLabel(entry.label, 'label', refuse)
  const opencliRaw = entry.opencliProfile
  const opencliProfile = opencliRaw === undefined || opencliRaw === null || (typeof opencliRaw === 'string' && opencliRaw.trim() === '')
    ? undefined
    : checkOpencliProfile(opencliRaw, 'opencliProfile', refuse)
  const raw = entry.platforms ?? []
  if (!Array.isArray(raw)) return refuse('platforms must be a list of platform ids')
  const platforms: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !LOGIN_PLATFORM_ID.test(item)) return refuse(`platform ${JSON.stringify(String(item).slice(0, 40))} is not a platform id (lowercase letters, digits, - and _, 1 to 32 characters)`)
    if (!platforms.includes(item)) platforms.push(item)
  }
  if (platforms.length > LOGIN_MAX_PLATFORMS) return refuse(`at most ${LOGIN_MAX_PLATFORMS} platforms are allowed`)
  return { label, ...opencliProfile ? { opencliProfile } : {}, platforms }
}

/**
 * Read `loginProfiles` and `defaultLoginProfile` from the configuration. Never throws: an entry that is refused is
 * dropped and reported in `warnings`; a default that names no profile is treated as unset; with exactly one profile
 * that profile is the default.
 */
export function resolveLoginProfiles(rawProfiles: unknown, rawDefault: unknown): ResolvedLoginProfiles {
  const warnings: string[] = []
  const profiles: Record<string, LoginProfileConfig> = {}
  if (rawProfiles !== undefined && rawProfiles !== null) {
    if (!isRecord(rawProfiles)) {
      warnings.push(configProblem('loginProfiles', rawProfiles, 'it is not a map of profiles', 'no login profile is used', 'write it as {"<id>": {"label": "...", "platforms": [...]}}'))
    } else {
      for (const id of Object.keys(rawProfiles).sort()) {
        const fix = 'use a profile like {"label": "Work", "opencliProfile": "work", "platforms": ["zhihu"]}'
        if (!LOGIN_PROFILE_ID.test(id)) { warnings.push(configProblem(`loginProfiles.${id.slice(0, 40)}`, rawProfiles[id], 'the profile id must be lowercase letters, digits, - and _ (1 to 32 characters)', 'this profile is dropped', 'rename it')); continue }
        if (Object.keys(profiles).length >= LOGIN_MAX_PROFILES) { warnings.push(configProblem(`loginProfiles.${id}`, rawProfiles[id], `at most ${LOGIN_MAX_PROFILES} profiles are allowed`, 'this profile is dropped', 'remove another one first')); continue }
        try { profiles[id] = checkEntry(rawProfiles[id]) } catch (error) {
          if (!(error instanceof Refused)) throw error
          warnings.push(configProblem(`loginProfiles.${id}`, rawProfiles[id], error.message, 'this profile is dropped', fix))
        }
      }
    }
  }
  const ids = Object.keys(profiles)
  let defaultProfile: string | undefined
  const named = typeof rawDefault === 'string' ? rawDefault.trim() : ''
  if (rawDefault !== undefined && rawDefault !== null && rawDefault !== '' && (typeof rawDefault !== 'string' || !Object.hasOwn(profiles, named))) {
    warnings.push(configProblem('defaultLoginProfile', rawDefault, 'it names no valid login profile', ids.length === 1 ? 'the only profile is the default' : 'no default is used', 'pick one of the profiles, or clear the field'))
  } else if (named) defaultProfile = named
  if (!defaultProfile && ids.length === 1) defaultProfile = ids[0]
  return { profiles, ...defaultProfile ? { defaultProfile } : {}, warnings }
}

/**
 * The profile a platform should run in. Exactly one profile lists it: that one. Several: the default if it is among
 * them, else the first by id. None lists it: the default profile. No profiles: undefined.
 */
export function pickLoginProfile(resolved: ResolvedLoginProfiles, platform: string): { id: string; label: string; opencliProfile?: string } | undefined {
  const ids = Object.keys(resolved.profiles).sort()
  if (ids.length === 0) return undefined
  const listing = ids.filter(id => resolved.profiles[id]!.platforms.includes(platform))
  const id = listing.length === 1 ? listing[0]!
    : listing.length > 1 ? (resolved.defaultProfile && listing.includes(resolved.defaultProfile) ? resolved.defaultProfile : listing[0]!)
    : resolved.defaultProfile
  if (!id) return undefined
  const profile = resolved.profiles[id]!
  return { id, label: profile.label, ...profile.opencliProfile ? { opencliProfile: profile.opencliProfile } : {} }
}
