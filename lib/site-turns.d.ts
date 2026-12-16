/**
 * Turns on one site: one search at a time per login profile x platform, in arrival order, and a minimum (random)
 * spacing between two starts. A warm tab cannot serve two searches at once, and a site should not see a burst from one
 * account.
 *
 * Nothing here touches the network or the real clock directly: time, timers and randomness are injectable, so tests run
 * with a fake clock.
 * @module dsh-browser/site-turns
 */
/** A waiting search gives up after this long. */
export declare const SITE_WAIT_LIMIT_MS = 60000;
/** A turn that is not released within this long is released by force (a caller that crashed must not block the site). */
export declare const SITE_TURN_LIMIT_MS: number;
export interface TurnClock {
    now(): number;
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}
export declare const realClock: TurnClock;
export interface SiteTurn {
    release(): void;
    waitedMs: number;
}
export interface SiteTurnsOptions {
    clock?: TurnClock;
    random?: () => number;
    /** The spacing of a platform, in milliseconds (read each time, so a settings edit applies at once). */
    rate: (platform: string) => {
        minIntervalMs: number;
        maxIntervalMs: number;
    };
    /** A readable name for a profile, for messages. */
    labelOf?: (profile: string) => string;
    log?: (message: string) => void;
    /** A turn started / ended (released or forced); the warm-tab releaser follows these. */
    onStart?: (profile: string, platform: string) => void;
    onEnd?: (profile: string, platform: string) => void;
}
export declare const siteBusy: (platform: string, profileLabel: string) => Error;
export declare class SiteTurns {
    private readonly options;
    private readonly lanes;
    private readonly clock;
    private readonly random;
    constructor(options: SiteTurnsOptions);
    /** Wait for a turn. Resolves with `release()`; rejects with `SITE_BUSY` after 60 s, or with an AbortError. */
    turn(input: {
        platform: string;
        profile: string;
        signal?: AbortSignal;
    }): Promise<SiteTurn>;
    private laneOf;
    /** Take a waiter out of its queue (it timed out or was aborted) and let the next one be considered. */
    private leave;
    private dropWaiterHandles;
    /** Start the head of the queue when the site is free and its spacing has passed; otherwise wait for that moment. */
    private advance;
    private end;
    /**
     * Everything that waits is rejected with `reason`, turns in progress are over (a later `release()` of theirs does
     * nothing), timers are cleared. The spacing since the last start is kept for turns taken afterwards.
     */
    close(reason: Error): void;
}
