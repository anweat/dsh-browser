/** Bounded, approval-independent buffering for browser and crawler traffic. */
export interface UsagePolicyInput {
    minDelayMs?: number;
    maxConcurrency?: number;
    burst?: number;
    maxPagesPerRun?: number;
    maxDepth?: number;
    retryLimit?: number;
    backoffBaseMs?: number;
    cooldownMs?: number;
}
export interface UsagePolicy extends Record<string, number> {
    minDelayMs: number;
    maxConcurrency: number;
    burst: number;
    maxPagesPerRun: number;
    maxDepth: number;
    retryLimit: number;
    backoffBaseMs: number;
    cooldownMs: number;
}
export declare function resolveUsagePolicy(input: UsagePolicyInput | undefined): UsagePolicy;
export declare class UsageGovernor {
    policy: UsagePolicy;
    private active;
    private readonly globalWaiters;
    private readonly hosts;
    private queued;
    private totalRuns;
    private totalWaitMs;
    private backoffEvents;
    constructor(policy: UsagePolicy);
    /** Replace the limits (a policy overlay change). Queued waits keep their place; the next acquisition reads the new values. */
    setPolicy(policy: UsagePolicy): void;
    private host;
    private acquireGlobal;
    private releaseGlobal;
    private acquireHost;
    /** `skipHost`: the caller paces this host itself, so only the global concurrency slot is taken (no per-host delay, burst or cooldown). */
    run<T>(url: string, operation: () => Promise<T>, signal?: AbortSignal, opts?: {
        skipHost?: boolean;
    }): Promise<T>;
    /** How long the next navigation to this host will be held because of an earlier 429 / 502 / 503 / 504 (read-only; 0 when it is not). */
    cooldownRemainingMs(url: string): number;
    /** Record server pressure. Returns the applied host cooldown in milliseconds. */
    noteResponse(url: string, status: number, retryAfterMs?: number): number;
    snapshot(): {
        active: number;
        queued: number;
        trackedHosts: number;
        coolingHosts: number;
        totalRuns: number;
        totalWaitMs: number;
        backoffEvents: number;
    };
}
