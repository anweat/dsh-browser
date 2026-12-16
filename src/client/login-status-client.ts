import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ClientConnectionRpc } from '@deepseek-ai/dsh-client-connection/client'
import { localStore } from './automation-assets-client.ts'

/** What `loginProfiles` reports (see BrowserService.loginProfiles); the card shows it and never writes it. */
export interface LoginStatusRowView { platform: string; action: string; state: string; evidence: 'observed' | 'checked' | 'probed'; at: string; lastOkAt?: string; probedAt?: string; code?: string }
/** Where to log in for one platform and whether the card can open the login page itself. */
export interface LoginHelpView { loginUrl?: string; registerUrl?: string; canOpenLogin: boolean; muted: boolean }
export interface LoginProfileViewRow {
  id: string; label: string; opencliProfile?: string; platforms: string[]; strategyPlatforms?: string[]; default: boolean
  connected: 'yes' | 'no' | 'unknown'; contextId?: string; status: LoginStatusRowView[]
  /** By platform; an older plugin sends none. */
  help?: Record<string, LoginHelpView>
}
/**
 * The answer of the "open login page" button: a message (Chinese, from the plugin) and, when the page could not be opened, the address to open by hand.
 * `opened` means the page was opened for a site with no quick check: the window stays and the person presses "check" after logging in.
 */
export interface LoginOpenAnswer { ok: boolean; result?: 'login_complete' | 'needs_login' | 'opened' | 'timeout' | 'not_connected' | 'unsupported' | 'busy' | 'refused' | 'error' | (string & {}); message: string; loginUrl?: string }

/** Platforms used with one login file (AuthProfile), with what searches and reads last saw. An older plugin sends none. */
export interface AuthLoginViewRow { id: string; platforms: string[]; status: LoginStatusRowView[] }

export interface LoginProfilesViewState { defaultProfile?: string; profiles: LoginProfileViewRow[]; authLogins?: AuthLoginViewRow[] }

/** The answer of a check: `ok` and a message are always there; `state` only when the check settled it. */
export interface LoginCheckAnswer { ok: boolean; state?: 'ready' | 'needs_login'; result?: string; message: string }

/** Only a reply of the right shape is used: an older plugin, or a bridge that answers `{}` to every endpoint, must not break the card. */
export function isLoginView(value: unknown): value is LoginProfilesViewState {
  const view = value as Partial<LoginProfilesViewState> | null
  return typeof view === 'object' && view !== null && Array.isArray(view.profiles) && view.profiles.every(profile =>
    profile && typeof profile.id === 'string' && Array.isArray(profile.platforms) && Array.isArray(profile.status)
    && (profile.connected === 'yes' || profile.connected === 'no' || profile.connected === 'unknown'))
}

export function isCheckAnswer(value: unknown): value is LoginCheckAnswer {
  const answer = value as Partial<LoginCheckAnswer> | null
  return typeof answer === 'object' && answer !== null && typeof answer.ok === 'boolean' && typeof answer.message === 'string'
}

export function isOpenAnswer(value: unknown): value is LoginOpenAnswer {
  const answer = value as Partial<LoginOpenAnswer> | null
  return typeof answer === 'object' && answer !== null && typeof answer.ok === 'boolean' && typeof answer.message === 'string'
}

export interface LoginStatusState {
  loading: boolean
  /** The plugin did not answer (or answered with another shape): the card then shows no status. */
  failed: boolean
  view?: LoginProfilesViewState
  /** Checks in flight, by `profile|platform`. */
  checking: Record<string, boolean>
  /** The last answer of each check, by `profile|platform`. */
  answers: Record<string, LoginCheckAnswer>
  /** Login pages being waited for, by `profile|platform`. */
  opening: Record<string, boolean>
  /** The last answer of each "open login page", by `profile|platform`. */
  openAnswers: Record<string, LoginOpenAnswer>
}

const CHANNEL = '/dsh-browser-assets'
export const checkKey = (profile: string, platform: string): string => `${profile}|${platform}`

/** Reads the login profiles' status and runs the user's checks. A check only ever runs because a button was pressed. */
export class LoginStatusController {
  private readonly store: SnapshotStore<LoginStatusState> = localStore<LoginStatusState>({ loading: true, failed: false, checking: {}, answers: {}, opening: {}, openAnswers: {} })
  private disposed = false

  constructor(private readonly rpc: ClientConnectionRpc) { void this.refresh() }

  inject() {
    return {
      hooks: { loginStatus: this.store },
      refreshLoginStatus: () => { void this.refresh() },
      checkLogin: (profile: string, platform: string) => this.check(profile, platform),
      openLogin: (profile: string, platform: string) => this.open(profile, platform),
    }
  }

  snapshot(): LoginStatusState { return this.store.getSnapshot() }
  dispose(): void { this.disposed = true }

  async refresh(): Promise<void> {
    this.publish({ ...this.store.getSnapshot(), loading: true })
    try {
      const result = await this.rpc.call(CHANNEL, 'loginProfiles', {})
      if (!result.ok || !isLoginView(result.value)) throw new Error('no login view')
      this.publish({ ...this.store.getSnapshot(), loading: false, failed: false, view: result.value })
    } catch {
      this.publish({ ...this.store.getSnapshot(), loading: false, failed: true })
    }
  }

  async check(profile: string, platform: string): Promise<void> {
    const key = checkKey(profile, platform)
    if (this.store.getSnapshot().checking[key]) return
    this.publish({ ...this.store.getSnapshot(), checking: { ...this.store.getSnapshot().checking, [key]: true } })
    let answer: LoginCheckAnswer
    try {
      const result = await this.rpc.call(CHANNEL, 'loginCheck', { profile, platform })
      answer = result.ok ? (isCheckAnswer(result.value) ? result.value : { ok: false, message: 'unexpected answer' }) : { ok: false, message: result.error.message }
    } catch (error) {
      answer = { ok: false, message: String(error instanceof Error ? error.message : error).slice(0, 200) }
    }
    const { [key]: _done, ...rest } = this.store.getSnapshot().checking
    this.publish({ ...this.store.getSnapshot(), checking: rest, answers: { ...this.store.getSnapshot().answers, [key]: answer } })
    await this.refresh()
  }

  /** The "open login page" button. The call lasts until the person has logged in, five minutes, or (a site with no quick check) a few seconds until `opened`; only one runs per profile. */
  async open(profile: string, platform: string): Promise<void> {
    const key = checkKey(profile, platform)
    const busyProfile = Object.keys(this.store.getSnapshot().opening).some(other => other.startsWith(`${profile}|`))
    if (busyProfile) return
    this.publish({ ...this.store.getSnapshot(), opening: { ...this.store.getSnapshot().opening, [key]: true } })
    let answer: LoginOpenAnswer
    try {
      const result = await this.rpc.call(CHANNEL, 'loginOpen', { profile, platform })
      answer = result.ok ? (isOpenAnswer(result.value) ? result.value : { ok: false, message: 'unexpected answer' }) : { ok: false, message: result.error.message }
    } catch (error) {
      answer = { ok: false, message: String(error instanceof Error ? error.message : error).slice(0, 200) }
    }
    const { [key]: _done, ...rest } = this.store.getSnapshot().opening
    this.publish({ ...this.store.getSnapshot(), opening: rest, openAnswers: { ...this.store.getSnapshot().openAnswers, [key]: answer } })
    await this.refresh()
  }

  private publish(state: LoginStatusState): void { if (!this.disposed) this.store.set(state) }
}
