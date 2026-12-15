/**
 * Who still owns what, for work that waits.
 *
 * Everything here that waits (for a browser, a page, a save, a turn at a site, a model) can find on resuming that its
 * session was closed or evicted, the service was shut down, or its time ran out. So the owner hands out a lease, the
 * work takes it when it starts, and after every wait, before it does anything that others can see, it calls
 * {@link Lease.check}. Taking the lease anew after a wait would be wrong: by then it can belong to a successor.
 * @module dsh-browser/lease
 */
export declare class Lease {
    private readonly own;
    /** Aborts when the lease ends, for waits that can be cut short. */
    readonly signal: AbortSignal;
    /** A lease also ends with the one it was made under, and when `cancelled` aborts (a single call that its caller gave up). */
    constructor(parent?: Lease, cancelled?: AbortSignal);
    get ended(): boolean;
    /** End it, for good. `reason` is what {@link check} throws from now on; the first one stands. */
    end(reason: Error): void;
    check(): void;
    /** The work's outcome, or the end of the lease when that comes first. The work itself goes on, and has to check. */
    race<T>(work: Promise<T>): Promise<T>;
}
/** What work that waits needs of a lease. */
export type Claim = Pick<Lease, 'check' | 'signal'>;
