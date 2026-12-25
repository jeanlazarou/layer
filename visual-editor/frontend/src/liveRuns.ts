/** While dragging, a run slower than this stops live runs until the release: programs run on the main thread. */
export const SLOW_LIVE_RUN_MS = 150

/**
 * Re-runs the program while something is dragged (a scrubbed number, the XY
 * pad). At most one run waits in the queue, and it applies the latest change
 * when it starts, so changes made meanwhile are not lost. After a slow run the
 * rest wait for the release, which runs the final change once.
 */
export class LiveRuns {
  private active = false
  private dirty = false
  private waiting = false
  private slow = false

  constructor(
    private readonly enqueue: (task: () => Promise<void>) => Promise<void>,
    private readonly run: () => Promise<void>,
  ) {}

  /** A drag starts. */
  start() {
    this.active = true
    this.slow = false
  }

  /** The drag ended (call request() to run its last change). */
  stop() {
    this.active = false
  }

  /** Something changed since the last run. */
  mark() {
    this.dirty = true
  }

  /** Run if something changed, unless a run is waiting or runs are slow. */
  request() {
    if (!this.dirty || this.waiting || (this.active && this.slow)) return
    this.waiting = true
    void this.enqueue(async () => {
      this.waiting = false
      this.dirty = false
      const started = performance.now()
      await this.run()
      if (performance.now() - started > SLOW_LIVE_RUN_MS) this.slow = true
    })
  }
}
