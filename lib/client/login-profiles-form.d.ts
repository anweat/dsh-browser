/**
 * Pure helpers of the OpenCLI login-profile list and its dialog: reading the staged `loginProfiles` JSON, the same
 * rules the server applies (`../config-rules.ts`), and how the status chips are worded. Nothing here touches the Host
 * or the DOM.
 * @module dsh-browser/client/login-profiles-form
 */
import { LOGIN_LABEL_MAX, LOGIN_MAX_PLATFORMS, LOGIN_MAX_PROFILES } from '../config-rules.ts';
export { LOGIN_LABEL_MAX, LOGIN_MAX_PLATFORMS, LOGIN_MAX_PROFILES };
/** One OpenCLI login profile as the configuration holds it. */
export interface LoginProfileEntry {
    label: string;
    opencliProfile?: string;
    platforms: string[];
}
/** The profiles in a staged `loginProfiles` text; entries that are not objects are left out, and unparsable text is no profiles. */
export declare function parseLoginProfiles(text: string): Record<string, LoginProfileEntry>;
/** Whether a value is a map of well-formed login profiles (what a save may write for `loginProfiles`). */
export declare function validLoginProfiles(value: Record<string, unknown>): boolean;
export type LoginIdProblem = 'loginIdInvalid' | 'loginIdExists' | 'loginIdLimit';
/** Why a name is refused for a NEW login profile. */
export declare function loginIdProblem(id: string, existing: readonly string[]): LoginIdProblem | undefined;
export declare function loginPlatformProblem(value: string, existing: readonly string[]): 'loginPlatformInvalid' | 'loginPlatformLimit' | undefined;
/** Why an OpenCLI profile text is refused (empty is fine: OpenCLI's own default). */
export declare function loginOpencliProblem(value: string): boolean;
export declare function loginLabelProblem(value: string): boolean;
/** A relative time as `{ unit, n }` for the dictionary ("3 minutes ago"); `now` is the clock. */
export declare function relativeAge(at: string, now: number): {
    unit: 'now' | 'minutes' | 'hours' | 'days';
    n: number;
} | undefined;
