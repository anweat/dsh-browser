/**
 * Pure helpers of the login-help controls (the login/register addresses `loginPages`, and the platforms muted in
 * `loginSuggestions`): reading the staged JSON and applying the server's rules (`../config-rules.ts`). Nothing here
 * touches the Host or the DOM.
 * @module dsh-browser/client/login-help-form
 */
import { LOGIN_MAX_PLATFORMS, LOGIN_PLATFORM_ID, LOGIN_URL_MAX, checkHttpsUrl } from "../config-rules.js";
export { LOGIN_URL_MAX };
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => { throw new Error(message); };
const refuses = (check) => { try {
    check();
    return false;
}
catch {
    return true;
} };
function parseRoot(text) {
    if (text.trim() === '')
        return undefined;
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
/** The addresses in a staged `loginPages` text; entries of the wrong shape are left out, unparsable text is none. */
export function parsePages(text) {
    const root = parseRoot(text);
    const out = {};
    if (!isRecord(root))
        return out;
    for (const [platform, entry] of Object.entries(root)) {
        if (!isRecord(entry))
            continue;
        out[platform] = { ...typeof entry.loginUrl === 'string' ? { loginUrl: entry.loginUrl } : {}, ...typeof entry.registerUrl === 'string' ? { registerUrl: entry.registerUrl } : {} };
    }
    return out;
}
/** The muted platforms in a staged `loginSuggestions` text. */
export function parseMuted(text) {
    const root = parseRoot(text);
    return isRecord(root) && Array.isArray(root.muted) ? root.muted.filter((id) => typeof id === 'string') : [];
}
/** Whether a text is a usable address: empty (use the built-in one) or an https address of at most 300 characters. */
export function pageUrlProblem(text) {
    return text.trim() !== '' && refuses(() => checkHttpsUrl(text, 'url', fail));
}
/** Whether a value is a map of well-formed pages (what a save may write for `loginPages`). */
export function validLoginPages(value) {
    const platforms = Object.keys(value);
    if (platforms.length > LOGIN_MAX_PLATFORMS)
        return false;
    return platforms.every(platform => {
        const entry = value[platform];
        if (!LOGIN_PLATFORM_ID.test(platform) || !isRecord(entry))
            return false;
        if (Object.keys(entry).some(key => key !== 'loginUrl' && key !== 'registerUrl'))
            return false;
        return ['loginUrl', 'registerUrl'].every(field => entry[field] === undefined || (typeof entry[field] === 'string' && !refuses(() => checkHttpsUrl(entry[field], field, fail))));
    });
}
/** Whether a value is a well-formed `loginSuggestions` (`{ muted: [platform ids] }`). */
export function validLoginSuggestions(value) {
    if (Object.keys(value).some(key => key !== 'muted'))
        return false;
    const muted = value.muted;
    return muted === undefined || (Array.isArray(muted) && muted.length <= LOGIN_MAX_PLATFORMS
        && muted.every(id => typeof id === 'string' && LOGIN_PLATFORM_ID.test(id)) && new Set(muted).size === muted.length);
}
/** Why a platform id is refused for a NEW address entry or a muted chip. */
export function helpPlatformProblem(platform, existing) {
    if (!LOGIN_PLATFORM_ID.test(platform) || platform in Object.prototype)
        return 'strategyPlatformInvalid';
    if (existing.includes(platform))
        return 'strategyPlatformExists';
    return existing.length >= LOGIN_MAX_PLATFORMS ? 'strategyPlatformLimit' : undefined;
}
//# sourceMappingURL=login-help-form.js.map