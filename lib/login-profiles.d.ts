/**
 * OpenCLI login profiles: which Chrome profile (an OpenCLI "profile") a platform search should use, so that a
 * platform the user is logged in to in one Chrome profile is searched there. Pure rules: reading the configuration
 * and picking a profile for a platform. No I/O.
 *
 * These are NOT `authProfiles` (Playwright storageState files): they only name an OpenCLI profile; the logins stay in
 * the user's Chrome.
 * @module dsh-browser/login-profiles
 */
import { LOGIN_LABEL_MAX, LOGIN_MAX_PLATFORMS, LOGIN_MAX_PROFILES, LOGIN_PLATFORM_ID, LOGIN_PROFILE_ID } from './config-rules.ts';
export { LOGIN_LABEL_MAX, LOGIN_MAX_PLATFORMS, LOGIN_MAX_PROFILES, LOGIN_PLATFORM_ID, LOGIN_PROFILE_ID };
/** One configured login profile, after validation. */
export interface LoginProfileConfig {
    label: string;
    /** OpenCLI alias or contextId, for `--profile`; absent = OpenCLI's own default profile. */
    opencliProfile?: string;
    /** wsp platform ids this profile is logged in for. */
    platforms: string[];
}
export interface ResolvedLoginProfiles {
    /** Valid profiles by id; iteration order is by id (the order `loginProfileFor` falls back on). */
    profiles: Record<string, LoginProfileConfig>;
    defaultProfile?: string;
    warnings: string[];
}
/**
 * Read `loginProfiles` and `defaultLoginProfile` from the configuration. Never throws: an entry that is refused is
 * dropped and reported in `warnings`; a default that names no profile is treated as unset; with exactly one profile
 * that profile is the default.
 */
export declare function resolveLoginProfiles(rawProfiles: unknown, rawDefault: unknown): ResolvedLoginProfiles;
/**
 * The profile a platform should run in. Exactly one profile lists it: that one. Several: the default if it is among
 * them, else the first by id. None lists it: the default profile. No profiles: undefined.
 */
export declare function pickLoginProfile(resolved: ResolvedLoginProfiles, platform: string): {
    id: string;
    label: string;
    opencliProfile?: string;
} | undefined;
