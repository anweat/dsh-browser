/**
 * OpenCLI login routing: which login profiles a platform search may try and in which order (`loginStrategies`,
 * `loginScope`), how fast one profile may search one site (`siteRates`) and whether warm tabs are kept (`warmTabs`).
 * Pure rules, no I/O: reading the four settings, and building a {@link LoginPlan} from them plus what is known of each
 * candidate.
 *
 * Failover never switches on a captcha, a risk-control page or a rate limit: another account would only be a way
 * around the site's protection. Only "not connected" and "needs login" move on to the next candidate, and that
 * switching is done by the caller (Web Search Pro) from the plan this module builds.
 * @module dsh-browser/login-routing
 */

import {
  LOGIN_PLATFORM_ID, LOGIN_MAX_PLATFORMS, LOGIN_STRATEGY_MAX_PROFILES, SITE_RATE_DEFAULT, WARM_IDLE_DEFAULT_SECONDS,
  checkIdleSeconds, checkSiteRate, checkStrategyMode, type LoginStrategyMode,
} from './config-rules.ts'
import { configProblem } from './context-options.ts'
import type { Connected } from './login-connectivity.ts'
import { pickLoginProfile, type ResolvedLoginProfiles } from './login-profiles.ts'

export interface LoginStrategy { mode: LoginStrategyMode; profiles: string[] }
export interface SiteRate { minIntervalMs: number; maxIntervalMs: number }
export interface WarmTabsConfig { enabled: boolean; idleSeconds: number }

export interface ResolvedLoginRouting {
  strategies: Record<string, LoginStrategy>
  /** The user's default scope (profile ids that exist); empty = none. */
  scope: string[]
  /** The ids of a `loginScope` in which not one profile exists. That is a limit nothing meets, not the absence of one. */
  missingScope?: string[]
  rates: Record<string, SiteRate>
  warm: WarmTabsConfig
  warnings: string[]
}

export interface LoginRoutingInput { strategies?: unknown; scope?: unknown; rates?: unknown; warm?: unknown }

class Refused extends Error {}
const refuse = (message: string): never => { throw new Refused(message) }
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const unset = (value: unknown): boolean => value === undefined || value === null

/**
 * Read the four settings against the profiles that exist. Never throws: an entry that is refused is dropped and
 * reported in `warnings`; ids that name no profile are dropped.
 */
export function resolveLoginRouting(input: LoginRoutingInput, profileIds: readonly string[]): ResolvedLoginRouting {
  const warnings: string[] = []
  const known = new Set(profileIds)

  // loginStrategies
  const strategies: Record<string, LoginStrategy> = {}
  if (!unset(input.strategies)) {
    if (!isRecord(input.strategies)) {
      warnings.push(configProblem('loginStrategies', input.strategies, 'it is not a map of platforms', 'no strategy is used', 'write it as {"zhihu": {"mode": "failover", "profiles": ["work", "home"]}}'))
    } else {
      for (const platform of Object.keys(input.strategies).sort()) {
        const key = `loginStrategies.${platform.slice(0, 40)}`
        const raw = input.strategies[platform]
        const fix = 'use {"mode": "fixed" or "failover", "profiles": [1 to 8 existing profile ids]}'
        try {
          if (!LOGIN_PLATFORM_ID.test(platform)) refuse('the platform id must be lowercase letters, digits, - and _ (1 to 32 characters)')
          if (Object.keys(strategies).length >= LOGIN_MAX_PLATFORMS) refuse(`at most ${LOGIN_MAX_PLATFORMS} platforms are allowed`)
          if (!isRecord(raw)) refuse('it is not an object')
          const entry = raw as Record<string, unknown>
          const mode = checkStrategyMode(entry.mode, 'mode', refuse)
          if (!Array.isArray(entry.profiles) || entry.profiles.some(id => typeof id !== 'string')) refuse('profiles must be a list of profile ids')
          const listed = [...new Set((entry.profiles as string[]).map(id => id.trim()))]
          if (listed.length > LOGIN_STRATEGY_MAX_PROFILES) refuse(`at most ${LOGIN_STRATEGY_MAX_PROFILES} profiles are allowed`)
          const unknown = listed.filter(id => !known.has(id))
          const profiles = listed.filter(id => known.has(id))
          if (unknown.length) warnings.push(configProblem(`${key}.profiles`, unknown, 'these ids name no login profile', 'they are left out', 'use ids from loginProfiles'))
          if (profiles.length === 0) refuse('no listed profile exists')
          strategies[platform] = { mode, profiles }
        } catch (error) {
          if (!(error instanceof Refused)) throw error
          warnings.push(configProblem(key, raw, error.message, 'this platform has no strategy', fix))
        }
      }
    }
  }

  // loginScope
  let scope: string[] = []
  let missingScope: string[] | undefined
  if (!unset(input.scope)) {
    if (!Array.isArray(input.scope) || input.scope.some(id => typeof id !== 'string')) {
      warnings.push(configProblem('loginScope', input.scope, 'it is not a list of profile ids', 'the scope is not limited', 'write it as ["work"], or leave it empty'))
    } else {
      const listed = [...new Set((input.scope as string[]).map(id => id.trim()).filter(id => id !== ''))]
      const unknown = listed.filter(id => !known.has(id))
      scope = listed.filter(id => known.has(id))
      if (unknown.length) warnings.push(configProblem('loginScope', unknown, 'these ids name no login profile', scope.length ? 'they are left out' : 'no login profile is used for platform searches', scope.length ? 'use ids from loginProfiles' : 'use ids from loginProfiles, or leave it empty for no limit'))
      if (!scope.length && listed.length) missingScope = listed
    }
  }

  // siteRates
  const rates: Record<string, SiteRate> = {}
  if (!unset(input.rates)) {
    if (!isRecord(input.rates)) {
      warnings.push(configProblem('siteRates', input.rates, 'it is not a map of platforms', 'the default 2000-4000 ms applies', 'write it as {"zhihu": {"minIntervalMs": 3000, "maxIntervalMs": 6000}}'))
    } else {
      for (const platform of Object.keys(input.rates).sort()) {
        const key = `siteRates.${platform.slice(0, 40)}`
        const raw = input.rates[platform]
        try {
          if (!LOGIN_PLATFORM_ID.test(platform)) refuse('the platform id must be lowercase letters, digits, - and _ (1 to 32 characters)')
          if (Object.keys(rates).length >= LOGIN_MAX_PLATFORMS) refuse(`at most ${LOGIN_MAX_PLATFORMS} platforms are allowed`)
          rates[platform] = checkSiteRate(raw, 'rate', refuse)
        } catch (error) {
          if (!(error instanceof Refused)) throw error
          warnings.push(configProblem(key, raw, error.message, `the default ${SITE_RATE_DEFAULT.minIntervalMs}-${SITE_RATE_DEFAULT.maxIntervalMs} ms applies`, 'use {"minIntervalMs": 0 to 600000, "maxIntervalMs": not below the minimum}; 0 and 0 turn pacing off'))
        }
      }
    }
  }

  // warmTabs
  const warm: WarmTabsConfig = { enabled: true, idleSeconds: WARM_IDLE_DEFAULT_SECONDS }
  if (!unset(input.warm)) {
    if (!isRecord(input.warm)) {
      warnings.push(configProblem('warmTabs', input.warm, 'it is not an object', 'the defaults apply (on, 300 seconds)', 'write it as {"enabled": true, "idleSeconds": 300}'))
    } else {
      if (!unset(input.warm.enabled)) {
        if (typeof input.warm.enabled === 'boolean') warm.enabled = input.warm.enabled
        else warnings.push(configProblem('warmTabs.enabled', input.warm.enabled, 'it must be true or false', 'it stays on', 'use true or false'))
      }
      if (!unset(input.warm.idleSeconds)) {
        try { warm.idleSeconds = checkIdleSeconds(input.warm.idleSeconds, 'idleSeconds', refuse) } catch (error) {
          if (!(error instanceof Refused)) throw error
          warnings.push(configProblem('warmTabs.idleSeconds', input.warm.idleSeconds, error.message, `${WARM_IDLE_DEFAULT_SECONDS} seconds apply`, 'use a whole number of seconds from 30 to 3600'))
        }
      }
    }
  }
  return { strategies, scope, ...missingScope ? { missingScope } : {}, rates, warm, warnings }
}

/** The pacing of a platform: its own entry, else the default. */
export function rateFor(routing: ResolvedLoginRouting, platform: string): SiteRate {
  return routing.rates[platform] ?? { ...SITE_RATE_DEFAULT }
}

// -- the plan ---------------------------------------------------------------------------------------------------------

/** How long a "needs login" seen by a search or a check keeps a candidate out of the plan. */
export const NEEDS_LOGIN_SKIP_MS = 6 * 3_600_000

/** A "unknown" or "unverified" state is looked at again by a quick check after this long. */
export const PROBE_RECHECK_MS = 30 * 60_000
/** A search that worked this recently makes a quick check pointless. */
export const PROBE_FRESH_OK_MS = 24 * 3_600_000

/** The id of the implicit candidate: no login profile serves the platform, so OpenCLI's own default Chrome profile is used. Never a configured profile id (those cannot contain `@`). */
export const IMPLICIT_PROFILE_ID = '@default'
export const IMPLICIT_PROFILE_LABEL = 'OpenCLI 默认'

export interface LoginPlanCandidate {
  id: string
  label: string
  opencliProfile?: string
  /** No login profile serves this platform: OpenCLI's own default Chrome profile, no --profile; only for kept tabs and pacing, never probed or reported. */
  implicit?: true
  skip?: { reason: 'disconnected' | 'needs_login'; since?: string }
  /** Stands for a scope in which no profile exists: always skipped, and the only candidate. Nothing may be searched with. */
  missing?: true
  /** The caller should run `loginProbe` for this candidate before searching (never set together with `skip`). */
  probe?: true
}

export interface LoginPlan {
  /** `single` = the platform has no strategy: the profile the M1 rule picks. */
  mode: 'fixed' | 'failover' | 'single'
  /** In the order to try; empty when no profile is configured. */
  candidates: LoginPlanCandidate[]
  scope: { source: 'user' | 'model' | 'none'; profiles: string[]; /** Ids the model gave that were not used (outside the user's scope, or unknown). */ ignored?: string[] }
  /** Whether warm tabs are on (`warmTabs.enabled`). */
  warm: boolean
  note?: string
}

export interface PlanFacts {
  profiles: ResolvedLoginProfiles
  routing: ResolvedLoginRouting
  platform: string
  /** The scope the model asked for (not trusted: unknown ids and ids outside the user's scope are ignored). */
  modelScope?: unknown
  connected: (profile: string) => Connected
  /** The state a search or check last saw for (profile, platform, search). */
  lastSearch: (profile: string) => { state: string; at: string; lastOkAt?: string; probedAt?: string } | undefined
  now: number
  /** Whether a quick check can be asked for at all: OpenCLI is on and the site is not known (this run) to have no quick check. */
  probeable?: boolean
}

/** Whether a candidate with this last-seen row should be quick-checked before a search. */
export function needsProbe(seen: { state: string; at: string; lastOkAt?: string; probedAt?: string } | undefined, now: number): boolean {
  const age = (iso: string | undefined) => { const at = iso ? Date.parse(iso) : NaN; return Number.isNaN(at) ? Infinity : now - at }
  // Nothing is known: look.
  if (!seen) return true
  // A search that worked within the day: no need.
  if (age(seen.lastOkAt) <= PROBE_FRESH_OK_MS) return false
  if (seen.state === 'unknown' || seen.state === 'unverified') return age(seen.probedAt) > PROBE_RECHECK_MS
  // The skip window of a "needs login" has passed: ask cheaply instead of paying for a full search.
  if (seen.state === 'needs_login') return age(seen.at) > NEEDS_LOGIN_SKIP_MS
  // ready: the cookies were seen to work; blocked: a quick check cannot say anything about it.
  return false
}

/**
 * The plan of a scope in which not one profile exists. A caller that gets no candidate goes by its older rule and would
 * use the default profile, outside the scope; so there is one candidate, and it is to be skipped. Its label is what the
 * caller's message shows.
 */
function nothingInScope(mode: LoginPlan['mode'], source: 'user' | 'model', ids: string[], warm: boolean): LoginPlan {
  const names = ids.slice(0, LOGIN_STRATEGY_MAX_PROFILES).map(id => id.slice(0, 32)).join('、')
  return {
    mode,
    candidates: [{ id: ids.find(id => LOGIN_PLATFORM_ID.test(id)) ?? 'missing', label: `${names}（登录范围里的这些 profile 不存在，请改 loginScope）`, missing: true, skip: { reason: 'disconnected' } }],
    scope: { source, profiles: [...ids] }, warm,
    note: `登录范围里的 ${names} 都不存在，所以没有用任何登录 profile。请在${source === 'user' ? '设置里改 loginScope' : '调用时改 loginScope'}，或留空表示不限定。`,
  }
}

export function buildLoginPlan(facts: PlanFacts): LoginPlan {
  const { profiles, routing, platform } = facts
  const known = (id: string) => Object.hasOwn(profiles.profiles, id)

  // The effective scope.
  const asked = Array.isArray(facts.modelScope) ? [...new Set((facts.modelScope as unknown[]).filter((id): id is string => typeof id === 'string').map(id => id.trim()).filter(id => id !== ''))] : []
  const strategy = routing.strategies[platform]
  if (routing.missingScope?.length) return nothingInScope(strategy?.mode ?? 'single', 'user', routing.missingScope, routing.warm.enabled)
  if (routing.scope.length === 0 && asked.length > 0 && !asked.some(known)) return nothingInScope(strategy?.mode ?? 'single', 'model', asked, routing.warm.enabled)
  let scope: LoginPlan['scope']
  let note: string | undefined
  if (routing.scope.length > 0) {
    const ignored = asked.filter(id => !routing.scope.includes(id))
    scope = { source: 'user', profiles: [...routing.scope], ...ignored.length ? { ignored } : {} }
    if (ignored.length) note = `已忽略模型给的范围里的 ${ignored.join('、')}：你在设置里限定了范围（${routing.scope.join('、')}），只在其中选 profile。`
  } else {
    const usable = asked.filter(known)
    const ignored = asked.filter(id => !known(id))
    scope = usable.length ? { source: 'model', profiles: usable } : { source: 'none', profiles: [] }
    if (ignored.length) {
      scope.ignored = ignored
      note = `已忽略模型给的范围里的 ${ignored.join('、')}：没有这样的登录 profile。`
    }
  }

  // The base order.
  let mode: LoginPlan['mode']
  let base: string[]
  if (strategy) {
    mode = strategy.mode
    base = strategy.mode === 'fixed' ? strategy.profiles.slice(0, 1) : [...strategy.profiles]
  } else {
    mode = 'single'
    const picked = pickLoginProfile(profiles, platform)
    base = picked ? [picked.id] : []
  }

  // The scope narrows it. Nothing outside the scope is ever listed.
  let order = base
  if (scope.profiles.length > 0) {
    order = base.filter(id => scope.profiles.includes(id))
    if (order.length === 0) order = mode === 'failover' ? [...scope.profiles] : scope.profiles.slice(0, 1)
  }

  // No profile serves the platform and no scope is in effect: one implicit candidate, so kept tabs and pacing still apply.
  if (order.length === 0 && scope.profiles.length === 0) {
    return { mode, candidates: [{ id: IMPLICIT_PROFILE_ID, label: IMPLICIT_PROFILE_LABEL, implicit: true }], scope, warm: routing.warm.enabled, ...note ? { note } : {} }
  }

  const candidates = order.map((id): LoginPlanCandidate => {
    const profile = profiles.profiles[id]!
    const candidate: LoginPlanCandidate = { id, label: profile.label, ...profile.opencliProfile ? { opencliProfile: profile.opencliProfile } : {} }
    if (facts.connected(id) === 'no') candidate.skip = { reason: 'disconnected' }
    else {
      const seen = facts.lastSearch(id)
      const at = seen ? Date.parse(seen.at) : NaN
      if (seen && seen.state === 'needs_login' && !Number.isNaN(at) && facts.now - at <= NEEDS_LOGIN_SKIP_MS) candidate.skip = { reason: 'needs_login', since: seen.at }
      else if (facts.probeable && needsProbe(seen, facts.now)) candidate.probe = true
    }
    return candidate
  })
  return { mode, candidates, scope, warm: routing.warm.enabled, ...note ? { note } : {} }
}
