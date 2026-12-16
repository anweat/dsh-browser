export interface AuthProfileConfig {
  storageStatePath: string
  allowedDomains: string[]
  /** Merge changed cookies/localStorage back into the file when a context closes (see auth-state.ts). Defaults to false. */
  persistState?: boolean
}

export interface ResolvedAuthProfile extends AuthProfileConfig {
  id: string
  persistState: boolean
}

export function hostAllowed(hostname: string, domains: readonly string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return domains.some(value => {
    const domain = value.toLowerCase().trim().replace(/^\*\./, '').replace(/\.$/, '')
    return domain.length > 0 && (host === domain || host.endsWith('.' + domain))
  })
}

export class AuthProfileStore {
  constructor(private profiles: Record<string, AuthProfileConfig> = {}) {}

  /** Swap in the effective profiles (baseline plus policy overlay); sessions resolve against them from the next call on. */
  replace(profiles: Record<string, AuthProfileConfig>): void { this.profiles = profiles }

  get(id: string): AuthProfileConfig | undefined { return Object.hasOwn(this.profiles, id) ? this.profiles[id] : undefined }

  /** The profile for a URL of its domains; without a URL (a page opened blank) only the profile itself is checked. Errors do not name the state file's path. */
  resolve(id: string, targetUrl?: string): ResolvedAuthProfile {
    const profile = this.profiles[id]
    if (!profile) throw new Error('unknown auth profile: ' + id)
    if (targetUrl !== undefined) {
      const { hostname } = new URL(targetUrl)
      if (!hostAllowed(hostname, profile.allowedDomains ?? [])) throw new Error('auth profile ' + id + ' is not allowed for ' + hostname)
    }
    if (!profile.storageStatePath?.trim()) throw new Error('auth profile ' + id + ' has no storageStatePath')
    const persistState = profile.persistState ?? false
    if (!fs.existsSync(profile.storageStatePath)) {
      if (!persistState) throw new Error('auth profile ' + id + ' storageState file does not exist')
    } else if (!fs.statSync(profile.storageStatePath).isFile()) {
      throw new Error('auth profile ' + id + ' storageState path is not a file')
    }
    return { id, ...profile, persistState }
  }

  list(): { id: string; allowedDomains: string[]; persistState: boolean }[] {
    return Object.entries(this.profiles).sort(([a], [b]) => a.localeCompare(b)).map(([id, profile]) => ({ id, allowedDomains: [...(profile.allowedDomains ?? [])], persistState: profile.persistState ?? false }))
  }
}
import fs from 'node:fs'
