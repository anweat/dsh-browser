/**
 * Pure helpers of the login-routing controls (strategies, scope, site rates, warm tabs): reading the staged JSON, and
 * the same rules the server applies (`../config-rules.ts`). Nothing here touches the Host or the DOM.
 * @module dsh-browser/client/login-routing-form
 */
import { LOGIN_STRATEGY_MAX_PROFILES, LOGIN_STRATEGY_MODES, SITE_RATE_DEFAULT, SITE_RATE_LIMIT_MS, WARM_IDLE_DEFAULT_SECONDS, WARM_IDLE_MAX_SECONDS, WARM_IDLE_MIN_SECONDS, type LoginStrategyMode } from '../config-rules.ts';
export { LOGIN_STRATEGY_MAX_PROFILES, LOGIN_STRATEGY_MODES, SITE_RATE_DEFAULT, SITE_RATE_LIMIT_MS, WARM_IDLE_DEFAULT_SECONDS, WARM_IDLE_MAX_SECONDS, WARM_IDLE_MIN_SECONDS };
export interface StrategyEntry {
    mode: LoginStrategyMode;
    profiles: string[];
}
export interface RateEntry {
    minIntervalMs: number;
    maxIntervalMs?: number;
}
export interface WarmEntry {
    enabled: boolean;
    idleSeconds: number;
}
/** The strategies in a staged `loginStrategies` text; entries of the wrong shape are left out, unparsable text is none. */
export declare function parseStrategies(text: string): Record<string, StrategyEntry>;
export declare function parseRates(text: string): Record<string, RateEntry>;
/** The warm-tab setting with its defaults (on, 300 seconds) where nothing is staged. */
export declare function parseWarm(text: string): WarmEntry;
export declare function parseScope(text: string): string[];
/** Whether a value is a map of well-formed strategies (what a save may write for `loginStrategies`). */
export declare function validLoginStrategies(value: Record<string, unknown>): boolean;
export declare function validSiteRates(value: Record<string, unknown>): boolean;
export declare function validWarmTabs(value: Record<string, unknown>): boolean;
export declare function validLoginScope(value: unknown[]): boolean;
/** Why a platform is refused for a NEW strategy or rate. */
export declare function routingPlatformProblem(platform: string, existing: readonly string[]): 'strategyPlatformInvalid' | 'strategyPlatformExists' | 'strategyPlatformLimit' | undefined;
/** Why a profile id is refused in a strategy's list (limit 8) or in the scope (limit 16): it must be one of the saved profiles. */
export declare function routingProfileProblem(id: string, known: readonly string[], existing: readonly string[], limit: number): 'routingProfileUnknown' | 'routingProfileLimit' | undefined;
/** Text of a rate dialog box → a whole number of milliseconds, or undefined when it is not one (empty is not a number). */
export declare function intervalFromText(text: string): number | undefined;
/** The problem of a rate dialog's two boxes, or undefined. An empty maximum means "same as the minimum". */
export declare function rateProblem(min: string, max: string): 'rateMinInvalid' | 'rateMaxInvalid' | 'rateMaxBelowMin' | undefined;
/** The numbers of a rate that the dialog accepted. */
export declare function rateFromText(min: string, max: string): RateEntry | undefined;
