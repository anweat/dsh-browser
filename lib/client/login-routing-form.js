/**
 * Pure helpers of the login-routing controls (strategies, scope, site rates, warm tabs): reading the staged JSON, and
 * the same rules the server applies (`../config-rules.ts`). Nothing here touches the Host or the DOM.
 * @module dsh-browser/client/login-routing-form
 */
import { LOGIN_MAX_PLATFORMS, LOGIN_MAX_PROFILES, LOGIN_PLATFORM_ID, LOGIN_PROFILE_ID, LOGIN_STRATEGY_MAX_PROFILES, LOGIN_STRATEGY_MODES, SITE_RATE_DEFAULT, SITE_RATE_LIMIT_MS, WARM_IDLE_DEFAULT_SECONDS, WARM_IDLE_MAX_SECONDS, WARM_IDLE_MIN_SECONDS, checkIdleSeconds, checkSiteRate, checkStrategyMode, } from "../config-rules.js";
export { LOGIN_STRATEGY_MAX_PROFILES, LOGIN_STRATEGY_MODES, SITE_RATE_DEFAULT, SITE_RATE_LIMIT_MS, WARM_IDLE_DEFAULT_SECONDS, WARM_IDLE_MAX_SECONDS, WARM_IDLE_MIN_SECONDS };
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const refuses = (check) => { try {
    check();
    return false;
}
catch {
    return true;
} };
const fail = (message) => { throw new Error(message); };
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
/** The strategies in a staged `loginStrategies` text; entries of the wrong shape are left out, unparsable text is none. */
export function parseStrategies(text) {
    const root = parseRoot(text);
    const out = {};
    if (!isRecord(root))
        return out;
    for (const [platform, entry] of Object.entries(root)) {
        if (!isRecord(entry) || !LOGIN_STRATEGY_MODES.includes(entry.mode))
            continue;
        out[platform] = { mode: entry.mode, profiles: Array.isArray(entry.profiles) ? entry.profiles.filter((id) => typeof id === 'string') : [] };
    }
    return out;
}
export function parseRates(text) {
    const root = parseRoot(text);
    const out = {};
    if (!isRecord(root))
        return out;
    for (const [platform, entry] of Object.entries(root)) {
        if (!isRecord(entry) || typeof entry.minIntervalMs !== 'number')
            continue;
        out[platform] = { minIntervalMs: entry.minIntervalMs, ...typeof entry.maxIntervalMs === 'number' ? { maxIntervalMs: entry.maxIntervalMs } : {} };
    }
    return out;
}
/** The warm-tab setting with its defaults (on, 300 seconds) where nothing is staged. */
export function parseWarm(text) {
    const root = parseRoot(text);
    const entry = isRecord(root) ? root : {};
    return {
        enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
        idleSeconds: typeof entry.idleSeconds === 'number' ? entry.idleSeconds : WARM_IDLE_DEFAULT_SECONDS,
    };
}
export function parseScope(text) {
    const root = parseRoot(text);
    return Array.isArray(root) ? root.filter((id) => typeof id === 'string') : [];
}
/** Whether a value is a map of well-formed strategies (what a save may write for `loginStrategies`). */
export function validLoginStrategies(value) {
    const platforms = Object.keys(value);
    if (platforms.length > LOGIN_MAX_PLATFORMS)
        return false;
    return platforms.every(platform => {
        const entry = value[platform];
        if (!LOGIN_PLATFORM_ID.test(platform) || !isRecord(entry))
            return false;
        if (refuses(() => checkStrategyMode(entry.mode, 'mode', fail)))
            return false;
        const profiles = entry.profiles;
        return Array.isArray(profiles) && profiles.length >= 1 && profiles.length <= LOGIN_STRATEGY_MAX_PROFILES
            && profiles.every(id => typeof id === 'string' && LOGIN_PROFILE_ID.test(id)) && new Set(profiles).size === profiles.length;
    });
}
export function validSiteRates(value) {
    const platforms = Object.keys(value);
    if (platforms.length > LOGIN_MAX_PLATFORMS)
        return false;
    return platforms.every(platform => LOGIN_PLATFORM_ID.test(platform) && !refuses(() => checkSiteRate(value[platform], 'rate', fail)));
}
export function validWarmTabs(value) {
    if (Object.keys(value).some(key => key !== 'enabled' && key !== 'idleSeconds'))
        return false;
    if (value.enabled !== undefined && typeof value.enabled !== 'boolean')
        return false;
    return value.idleSeconds === undefined || !refuses(() => checkIdleSeconds(value.idleSeconds, 'idleSeconds', fail));
}
export function validLoginScope(value) {
    return value.length <= LOGIN_MAX_PROFILES && value.every(id => typeof id === 'string' && LOGIN_PROFILE_ID.test(id)) && new Set(value).size === value.length;
}
/** Why a platform is refused for a NEW strategy or rate. */
export function routingPlatformProblem(platform, existing) {
    if (!LOGIN_PLATFORM_ID.test(platform) || platform in Object.prototype)
        return 'strategyPlatformInvalid';
    if (existing.includes(platform))
        return 'strategyPlatformExists';
    return existing.length >= LOGIN_MAX_PLATFORMS ? 'strategyPlatformLimit' : undefined;
}
/** Why a profile id is refused in a strategy's list (limit 8) or in the scope (limit 16): it must be one of the saved profiles. */
export function routingProfileProblem(id, known, existing, limit) {
    if (!known.includes(id))
        return 'routingProfileUnknown';
    return existing.length >= limit && !existing.includes(id) ? 'routingProfileLimit' : undefined;
}
/** Text of a rate dialog box → a whole number of milliseconds, or undefined when it is not one (empty is not a number). */
export function intervalFromText(text) {
    const trimmed = text.trim();
    if (!/^\d{1,7}$/.test(trimmed))
        return undefined;
    const value = Number(trimmed);
    return value <= SITE_RATE_LIMIT_MS ? value : undefined;
}
/** The problem of a rate dialog's two boxes, or undefined. An empty maximum means "same as the minimum". */
export function rateProblem(min, max) {
    const low = intervalFromText(min);
    if (low === undefined)
        return 'rateMinInvalid';
    if (max.trim() === '')
        return undefined;
    const high = intervalFromText(max);
    if (high === undefined)
        return 'rateMaxInvalid';
    return high < low ? 'rateMaxBelowMin' : undefined;
}
/** The numbers of a rate that the dialog accepted. */
export function rateFromText(min, max) {
    if (rateProblem(min, max))
        return undefined;
    return { minIntervalMs: intervalFromText(min), ...max.trim() === '' ? {} : { maxIntervalMs: intervalFromText(max) } };
}
//# sourceMappingURL=login-routing-form.js.map