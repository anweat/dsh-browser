/**
 * Pure helpers of the login-help controls (the login/register addresses `loginPages`, and the platforms muted in
 * `loginSuggestions`): reading the staged JSON and applying the server's rules (`../config-rules.ts`). Nothing here
 * touches the Host or the DOM.
 * @module dsh-browser/client/login-help-form
 */
import { LOGIN_URL_MAX } from '../config-rules.ts';
export { LOGIN_URL_MAX };
export interface PageEntry {
    loginUrl?: string;
    registerUrl?: string;
}
/** The addresses in a staged `loginPages` text; entries of the wrong shape are left out, unparsable text is none. */
export declare function parsePages(text: string): Record<string, PageEntry>;
/** The muted platforms in a staged `loginSuggestions` text. */
export declare function parseMuted(text: string): string[];
/** Whether a text is a usable address: empty (use the built-in one) or an https address of at most 300 characters. */
export declare function pageUrlProblem(text: string): boolean;
/** Whether a value is a map of well-formed pages (what a save may write for `loginPages`). */
export declare function validLoginPages(value: Record<string, unknown>): boolean;
/** Whether a value is a well-formed `loginSuggestions` (`{ muted: [platform ids] }`). */
export declare function validLoginSuggestions(value: Record<string, unknown>): boolean;
/** Why a platform id is refused for a NEW address entry or a muted chip. */
export declare function helpPlatformProblem(platform: string, existing: readonly string[]): 'strategyPlatformInvalid' | 'strategyPlatformExists' | 'strategyPlatformLimit' | undefined;
