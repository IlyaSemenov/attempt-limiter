import type { Store } from "../store"

/** State of one counter during one window. */
export interface MemoryCounter {
  count: number
  readonly expiresAt: number
}

const sweepIntervalMs = 60_000

/** Creates a store that keeps counters in the memory of the process. */
export function memoryStore(): Store {
  return createMemoryStore(new Map())
}

/** Creates a store that keeps counters in `counters`. */
export function createMemoryStore(counters: Map<string, MemoryCounter>): Store {
  let nextSweepAt = -Infinity

  /** Removes expired counters once per interval, instead of keeping a timer that would retain an abandoned store. */
  function sweep(now: number) {
    if (now < nextSweepAt) {
      return
    }
    nextSweepAt = now + sweepIntervalMs
    for (const [key, counter] of counters) {
      if (counter.expiresAt <= now) {
        counters.delete(key)
      }
    }
  }

  return {
    // The function never awaits, so that no other reservation runs between the check and the increments.
    async reserve(entries) {
      const now = performance.now()
      sweep(now)

      let retryAfterMs: number | undefined
      const reserved = entries.map(entry => {
        const live = counters.get(entry.key)
        const counter =
          live && live.expiresAt > now ? live : { count: 0, expiresAt: now + entry.windowMs }
        if (counter.count >= entry.capacity) {
          retryAfterMs = Math.max(retryAfterMs ?? 0, counter.expiresAt - now)
        }
        return { entry, counter }
      })

      if (retryAfterMs !== undefined) {
        return { allowed: false, retryAfterMs }
      }

      for (const { entry, counter } of reserved) {
        counter.count++
        counters.set(entry.key, counter)
      }

      return {
        allowed: true,
        async release() {
          for (const { entry, counter } of reserved) {
            if (entry.releaseOnSuccess) {
              // The counter of an expired window is never read again, so decrementing it cannot affect a later window.
              counter.count--
            }
          }
        },
      }
    },
  }
}
