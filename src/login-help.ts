/**
 * Login help: where a person goes to log in to (or register on) a platform, whether the settings card can open the
 * login page for them through OpenCLI, and which platforms they asked not to be reminded about. Pure rules and
 * constants, no I/O: reading `loginPages` and `loginSuggestions`, and building the answer of `loginHelp`.
 *
 * Nothing here visits a site, and nothing here stores a credential: the addresses are public pages.
 * @module dsh-browser/login-help
 */

import { LOGIN_MAX_PLATFORMS, LOGIN_PLATFORM_ID, checkHttpsUrl } from './config-rules.ts'
import { configProblem } from './context-options.ts'

export interface LoginPages { loginUrl?: string; registerUrl?: string }

/**
 * The built-in addresses. They are the commonly used ones and were NOT opened and checked one by one: a site moves its
 * login page now and then, and `loginPages` overrides each address per platform.
 */
export const BUILTIN_LOGIN_PAGES: Readonly<Record<string, Required<Pick<LoginPages, 'loginUrl'>> & Pick<LoginPages, 'registerUrl'>>> = {
  zhihu: { loginUrl: 'https://www.zhihu.com/signin', registerUrl: 'https://www.zhihu.com/signup' },
  weibo: { loginUrl: 'https://passport.weibo.com/sso/signin', registerUrl: 'https://weibo.com/signup/signup.php' },
  // The login dialog opens on the explore page.
  xiaohongshu: { loginUrl: 'https://www.xiaohongshu.com/explore' },
  douyin: { loginUrl: 'https://www.douyin.com/' },
  bilibili: { loginUrl: 'https://passport.bilibili.com/login', registerUrl: 'https://passport.bilibili.com/register/phone.html' },
  reddit: { loginUrl: 'https://www.reddit.com/login/', registerUrl: 'https://www.reddit.com/register/' },
  twitter: { loginUrl: 'https://x.com/i/flow/login', registerUrl: 'https://x.com/i/flow/signup' },
  douban: { loginUrl: 'https://accounts.douban.com/passport/login', registerUrl: 'https://accounts.douban.com/passport/register' },
  tieba: { loginUrl: 'https://passport.baidu.com/v2/?login', registerUrl: 'https://passport.baidu.com/v2/?reg' },
}

export interface ResolvedLoginHelpConfig {
  /** Per platform: the addresses the user set (a field left out falls back to the built-in one). */
  pages: Record<string, LoginPages>
  /** Platforms the user does not want login suggestions for. */
  muted: string[]
  warnings: string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const unset = (value: unknown): boolean => value === undefined || value === null

class Refused extends Error {}
const refuse = (message: string): never => { throw new Refused(message) }

/**
 * Read `loginPages` and `loginSuggestions`. Never throws: an entry that is refused is dropped (or, for one bad
 * address, that address alone) and reported in `warnings`.
 */
export function resolveLoginHelpConfig(rawPages: unknown, rawSuggestions: unknown): ResolvedLoginHelpConfig {
  const warnings: string[] = []
  const pages: Record<string, LoginPages> = {}
  if (!unset(rawPages)) {
    if (!isRecord(rawPages)) {
      warnings.push(configProblem('loginPages', rawPages, 'it is not a map of platforms', 'the built-in addresses apply', 'write it as {"zhihu": {"loginUrl": "https://...", "registerUrl": "https://..."}}'))
    } else {
      for (const platform of Object.keys(rawPages).sort()) {
        const key = `loginPages.${platform.slice(0, 40)}`
        const raw = rawPages[platform]
        try {
          if (!LOGIN_PLATFORM_ID.test(platform)) refuse('the platform id must be lowercase letters, digits, - and _ (1 to 32 characters)')
          if (Object.keys(pages).length >= LOGIN_MAX_PLATFORMS) refuse(`at most ${LOGIN_MAX_PLATFORMS} platforms are allowed`)
          if (!isRecord(raw)) refuse('it is not an object')
          const entry = raw as Record<string, unknown>
          const page: LoginPages = {}
          for (const field of ['loginUrl', 'registerUrl'] as const) {
            if (unset(entry[field]) || (typeof entry[field] === 'string' && (entry[field] as string).trim() === '')) continue
            try { page[field] = checkHttpsUrl(entry[field], field, refuse) } catch (error) {
              if (!(error instanceof Refused)) throw error
              warnings.push(configProblem(`${key}.${field}`, entry[field], error.message, 'the built-in address applies', 'use an https address of up to 300 characters'))
            }
          }
          if (page.loginUrl || page.registerUrl) pages[platform] = page
        } catch (error) {
          if (!(error instanceof Refused)) throw error
          warnings.push(configProblem(key, raw, error.message, 'the built-in addresses apply', 'use {"loginUrl": "https://...", "registerUrl": "https://..."}'))
        }
      }
    }
  }

  const muted: string[] = []
  if (!unset(rawSuggestions)) {
    if (!isRecord(rawSuggestions)) {
      warnings.push(configProblem('loginSuggestions', rawSuggestions, 'it is not an object', 'nothing is muted', 'write it as {"muted": ["zhihu"]}'))
    } else if (!unset(rawSuggestions.muted)) {
      if (!Array.isArray(rawSuggestions.muted)) {
        warnings.push(configProblem('loginSuggestions.muted', rawSuggestions.muted, 'it is not a list of platform ids', 'nothing is muted', 'write it as ["zhihu", "weibo"]'))
      } else {
        const bad: unknown[] = []
        for (const item of rawSuggestions.muted) {
          const id = typeof item === 'string' ? item.trim() : ''
          if (!LOGIN_PLATFORM_ID.test(id)) bad.push(item)
          else if (!muted.includes(id) && muted.length < LOGIN_MAX_PLATFORMS) muted.push(id)
        }
        if (bad.length) warnings.push(configProblem('loginSuggestions.muted', bad, 'these are not platform ids (lowercase letters, digits, - and _, 1 to 32 characters)', 'they are left out', 'use ids like zhihu'))
      }
    }
  }
  return { pages, muted, warnings }
}

/** What `loginHelp` answers. */
export interface LoginHelp {
  platform: string
  /** The login profile to log in in: the one asked about, else the first the platform's plan would try. */
  profile?: { id: string; label: string }
  loginUrl?: string
  registerUrl?: string
  /** The settings card can open the login page itself (OpenCLI is on and there is a login address to open). */
  canOpenLogin: boolean
  /** The user asked not to be reminded to log in to this platform. */
  muted: boolean
  /** Asked about a login file (`profile: 'auth:<id>'`): there is no button, the login is saved to the file with `saveLoginCommand`. */
  auth?: true
  /** Login files only: the command that saves the login file (Web Search Pro's `scripts/save-login.mjs`); present when the caller gave the login page and domains and the file has a path. */
  saveLoginCommand?: string
}

const SAFE_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/
/** One command-line argument, single-quoted unless it is plainly safe. */
function quoteArg(value: string): string { return SAFE_ARG.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'` }

/** `node scripts/save-login.mjs --url <loginUrl> --domains <d1,d2> <storageStatePath>`; the script path is relative (the caller makes it absolute). */
export function saveLoginCommand(input: { loginUrl: string; domains: readonly string[]; storageStatePath: string }): string {
  return ['node', 'scripts/save-login.mjs', '--url', quoteArg(input.loginUrl), '--domains', quoteArg(input.domains.join(',')), quoteArg(input.storageStatePath)].join(' ')
}

export function buildLoginHelp(input: { platform: string; profile?: { id: string; label: string }; config: ResolvedLoginHelpConfig; opencliOn: boolean }): LoginHelp {
  const builtin = Object.hasOwn(BUILTIN_LOGIN_PAGES, input.platform) ? BUILTIN_LOGIN_PAGES[input.platform] : undefined
  const set = Object.hasOwn(input.config.pages, input.platform) ? input.config.pages[input.platform] : undefined
  const loginUrl = set?.loginUrl ?? builtin?.loginUrl
  const registerUrl = set?.registerUrl ?? builtin?.registerUrl
  return {
    platform: input.platform,
    ...input.profile ? { profile: { id: input.profile.id, label: input.profile.label } } : {},
    ...loginUrl ? { loginUrl } : {},
    ...registerUrl ? { registerUrl } : {},
    canOpenLogin: input.opencliOn && !!loginUrl,
    muted: input.config.muted.includes(input.platform),
  }
}
