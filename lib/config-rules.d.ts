/**
 * The value rules of the context and download settings, with no imports at all: the server (config parsing, per-call
 * arguments) and the settings card (inline validation before a save) run the same functions, so the two cannot drift.
 * The caller supplies `fail`, which throws whatever error type suits it.
 * @module dsh-browser/config-rules
 */
export declare const VIEWPORT_MODES: readonly ["window", "720p", "1080p", "custom"];
export type ViewportMode = typeof VIEWPORT_MODES[number];
/** Bounds of a custom viewport, in CSS pixels. */
export declare const VIEWPORT_LIMITS: {
    readonly minWidth: 200;
    readonly maxWidth: 7680;
    readonly minHeight: 200;
    readonly maxHeight: 4320;
};
/** Upper bound of downloadMaxBytes: 10 GiB. */
export declare const MAX_DOWNLOAD_BYTES_LIMIT: number;
export declare const PRESET_VIEWPORTS: Record<'720p' | '1080p', {
    width: number;
    height: number;
}>;
type Fail = (message: string) => never;
export declare function checkViewport(width: unknown, height: unknown, label: string, fail: Fail): {
    width: number;
    height: number;
};
export declare function checkUserAgent(value: unknown, label: string, fail: Fail): string;
export declare function checkLocale(value: unknown, label: string, fail: Fail): string;
export declare function checkTimezone(value: unknown, label: string, fail: Fail): string;
/**
 * A proxy server address: `http://host:port`, `https://...`, `socks5://...` or `socks4://...`; a bare
 * `host:port` means http. Anything carrying credentials is refused.
 */
export declare function checkProxyServer(value: unknown, label: string, fail: Fail): string;
export declare function checkProxyBypass(value: unknown, label: string, fail: Fail): string;
/** A directory setting must be an absolute path (POSIX, drive letter, or UNC); a relative one would depend on the host's working directory. */
export declare function checkAbsoluteDirectory(value: unknown, label: string, fail: Fail): string;
export declare const LOGIN_PROFILE_ID: RegExp;
export declare const LOGIN_PLATFORM_ID: RegExp;
export declare const LOGIN_MAX_PROFILES = 16;
export declare const LOGIN_MAX_PLATFORMS = 50;
export declare const LOGIN_LABEL_MAX = 40;
export declare const LOGIN_OPENCLI_PROFILE_MAX = 64;
/** One OpenCLI profile alias or contextId: trimmed, 1-64 characters, no whitespace, not starting with `-` (it is passed to `--profile`). */
export declare function checkOpencliProfile(value: unknown, label: string, fail: Fail): string;
export declare function checkLoginLabel(value: unknown, label: string, fail: Fail): string;
export declare const LOGIN_STRATEGY_MODES: readonly ["fixed", "failover"];
export type LoginStrategyMode = typeof LOGIN_STRATEGY_MODES[number];
/** A strategy lists 1 to 8 profiles. */
export declare const LOGIN_STRATEGY_MAX_PROFILES = 8;
/** The default spacing between two searches of one profile on one site, in milliseconds. */
export declare const SITE_RATE_DEFAULT: {
    readonly minIntervalMs: 2000;
    readonly maxIntervalMs: 4000;
};
export declare const SITE_RATE_LIMIT_MS = 600000;
export declare const WARM_IDLE_MIN_SECONDS = 30;
export declare const WARM_IDLE_MAX_SECONDS = 3600;
export declare const WARM_IDLE_DEFAULT_SECONDS = 300;
export declare function checkStrategyMode(value: unknown, label: string, fail: Fail): LoginStrategyMode;
/** One interval in milliseconds: a whole number from 0 to 600000. */
export declare function checkIntervalMs(value: unknown, label: string, fail: Fail): number;
/** A rate entry: `maxIntervalMs` is optional (it then equals the minimum) and may not be below the minimum. */
export declare function checkSiteRate(value: unknown, label: string, fail: Fail): {
    minIntervalMs: number;
    maxIntervalMs: number;
};
export declare function checkIdleSeconds(value: unknown, label: string, fail: Fail): number;
export declare const LOGIN_URL_MAX = 300;
/** One login or register address: `https` only, at most 300 characters, no whitespace or control characters, no user:password. */
export declare function checkHttpsUrl(value: unknown, label: string, fail: Fail): string;
/** The Fail type for callers that do not import it separately. */
export type RuleFail = Fail;
export {};
