/**
 * Who still owns what, for work that waits.
 *
 * Everything here that waits (for a browser, a page, a save, a turn at a site, a model) can find on resuming that its
 * session was closed or evicted, the service was shut down, or its time ran out. So the owner hands out a lease, the
 * work takes it when it starts, and after every wait, before it does anything that others can see, it calls
 * {@link Lease.check}. Taking the lease anew after a wait would be wrong: by then it can belong to a successor.
 * @module dsh-browser/lease
 */
export class Lease {
  private readonly own = new AbortController()
  /** Aborts when the lease ends, for waits that can be cut short. */
  readonly signal: AbortSignal

  /** A lease also ends with the one it was made under, and when `cancelled` aborts (a single call that its caller gave up). */
  constructor(parent?: Lease, cancelled?: AbortSignal) {
    const signals = [this.own.signal, ...parent ? [parent.signal] : [], ...cancelled ? [cancelled] : []]
    this.signal = signals.length > 1 ? AbortSignal.any(signals) : this.own.signal
  }

  get ended(): boolean { return this.signal.aborted }

  /** End it, for good. `reason` is what {@link check} throws from now on; the first one stands. */
  end(reason: Error): void { this.own.abort(reason) }

  check(): void { if (this.signal.aborted) throw this.signal.reason }

  /** The work's outcome, or the end of the lease when that comes first. The work itself goes on, and has to check. */
  race<T>(work: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const end = () => reject(this.signal.reason)
      if (this.signal.aborted) end()
      else this.signal.addEventListener('abort', end, { once: true })
      const done = () => this.signal.removeEventListener('abort', end)
      work.then(value => { done(); resolve(value) }, error => { done(); reject(error) })
    })
  }
}

/** What work that waits needs of a lease. */
export type Claim = Pick<Lease, 'check' | 'signal'>
