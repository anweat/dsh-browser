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
export const SITE_WAIT_LIMIT_MS = 60_000
/** A turn that is not released within this long is released by force (a caller that crashed must not block the site). */
export const SITE_TURN_LIMIT_MS = 5 * 60_000

export interface TurnClock {
  now(): number
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const realClock: TurnClock = {
  now: () => Date.now(),
  setTimeout(run, ms) { const handle = setTimeout(run, ms); handle.unref?.(); return handle },
  clearTimeout(handle) { clearTimeout(handle as ReturnType<typeof setTimeout>) },
}

export interface SiteTurn { release(): void; waitedMs: number }

export interface SiteTurnsOptions {
  clock?: TurnClock
  random?: () => number
  /** The spacing of a platform, in milliseconds (read each time, so a settings edit applies at once). */
  rate: (platform: string) => { minIntervalMs: number; maxIntervalMs: number }
  /** A readable name for a profile, for messages. */
  labelOf?: (profile: string) => string
  log?: (message: string) => void
  /** A turn started / ended (released or forced); the warm-tab releaser follows these. */
  onStart?: (profile: string, platform: string) => void
  onEnd?: (profile: string, platform: string) => void
}

interface Waiter {
  profile: string
  platform: string
  enqueuedAt: number
  /** The spacing drawn for this turn, fixed once it is at the head of the queue. */
  gap?: number
  resolve(turn: SiteTurn): void
  reject(error: Error): void
  limit?: unknown
  signal?: AbortSignal
  onAbort?: () => void
}

interface Lane {
  profile: string
  platform: string
  queue: Waiter[]
  /** The turn in progress. A holder whose turn is no longer this one ends nothing. */
  active?: { force: unknown }
  lastStart?: number
  pump?: unknown
}

export const siteBusy = (platform: string, profileLabel: string): Error => Object.assign(
  new Error(`同一站点（${platform}，profile ${profileLabel}）的搜索在排队，等了 60 秒仍没轮到`), { code: 'SITE_BUSY' })

const abortError = (): Error => Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' })

export class SiteTurns {
  private readonly lanes = new Map<string, Lane>()
  private readonly clock: TurnClock
  private readonly random: () => number

  constructor(private readonly options: SiteTurnsOptions) {
    this.clock = options.clock ?? realClock
    this.random = options.random ?? Math.random
  }

  /** Wait for a turn. Resolves with `release()`; rejects with `SITE_BUSY` after 60 s, or with an AbortError. */
  turn(input: { platform: string; profile: string; signal?: AbortSignal }): Promise<SiteTurn> {
    const { platform, profile, signal } = input
    if (signal?.aborted) return Promise.reject(abortError())
    const lane = this.laneOf(profile, platform)
    return new Promise<SiteTurn>((resolve, reject) => {
      const waiter: Waiter = { profile, platform, enqueuedAt: this.clock.now(), resolve, reject, signal }
      waiter.limit = this.clock.setTimeout(() => {
        this.leave(lane, waiter)
        reject(siteBusy(platform, this.options.labelOf?.(profile) ?? profile))
      }, SITE_WAIT_LIMIT_MS)
      if (signal) {
        waiter.onAbort = () => { this.leave(lane, waiter); reject(abortError()) }
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      lane.queue.push(waiter)
      this.advance(lane)
    })
  }

  private laneOf(profile: string, platform: string): Lane {
    const key = `${profile}\u0000${platform}`
    let lane = this.lanes.get(key)
    if (!lane) this.lanes.set(key, lane = { profile, platform, queue: [] })
    return lane
  }

  /** Take a waiter out of its queue (it timed out or was aborted) and let the next one be considered. */
  private leave(lane: Lane, waiter: Waiter): void {
    const index = lane.queue.indexOf(waiter)
    if (index < 0) return
    lane.queue.splice(index, 1)
    this.dropWaiterHandles(waiter)
    if (index === 0 && lane.pump !== undefined) { this.clock.clearTimeout(lane.pump); lane.pump = undefined }
    this.advance(lane)
  }

  private dropWaiterHandles(waiter: Waiter): void {
    if (waiter.limit !== undefined) { this.clock.clearTimeout(waiter.limit); waiter.limit = undefined }
    if (waiter.onAbort) { waiter.signal?.removeEventListener('abort', waiter.onAbort); waiter.onAbort = undefined }
  }

  /** Start the head of the queue when the site is free and its spacing has passed; otherwise wait for that moment. */
  private advance(lane: Lane): void {
    if (lane.active || lane.pump !== undefined) return
    const head = lane.queue[0]
    if (!head) return
    const now = this.clock.now()
    if (head.gap === undefined) {
      const { minIntervalMs, maxIntervalMs } = this.options.rate(lane.platform)
      head.gap = Math.floor(minIntervalMs + this.random() * (Math.max(maxIntervalMs, minIntervalMs) - minIntervalMs))
    }
    const wait = lane.lastStart === undefined ? 0 : lane.lastStart + head.gap - now
    if (wait > 0) {
      lane.pump = this.clock.setTimeout(() => { lane.pump = undefined; this.advance(lane) }, wait)
      return
    }
    lane.queue.shift()
    this.dropWaiterHandles(head)
    lane.lastStart = now
    const active: NonNullable<Lane['active']> = { force: this.clock.setTimeout(() => {
      this.options.log?.(`dsh-browser: a turn on ${lane.platform} (profile ${lane.profile}) was not released within 5 minutes and was released by force`)
      release()
    }, SITE_TURN_LIMIT_MS) }
    const release = (): void => { if (lane.active === active) this.end(lane, active) }
    lane.active = active
    try { this.options.onStart?.(lane.profile, lane.platform) } catch { /* never breaks a turn */ }
    head.resolve({ release, waitedMs: Math.max(0, now - head.enqueuedAt) })
  }

  private end(lane: Lane, active: NonNullable<Lane['active']>): void {
    this.clock.clearTimeout(active.force)
    lane.active = undefined
    try { this.options.onEnd?.(lane.profile, lane.platform) } catch { /* never breaks a turn */ }
    this.advance(lane)
  }

  /**
   * Everything that waits is rejected with `reason`, turns in progress are over (a later `release()` of theirs does
   * nothing), timers are cleared. The spacing since the last start is kept for turns taken afterwards.
   */
  close(reason: Error): void {
    for (const lane of this.lanes.values()) {
      if (lane.pump !== undefined) { this.clock.clearTimeout(lane.pump); lane.pump = undefined }
      if (lane.active) { this.clock.clearTimeout(lane.active.force); lane.active = undefined }
      for (const waiter of lane.queue.splice(0)) { this.dropWaiterHandles(waiter); waiter.reject(reason) }
    }
  }
}
