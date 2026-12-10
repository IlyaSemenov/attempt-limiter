import type { Store } from "../store"

/** Store created by {@link createMemoryStore}. */
export interface MemoryStore extends Store {
  /** Removes all counters, such as between tests. */
  clear(): void
}

/** State of one counter during one window. */
export interface MemoryCounter {
  count: number
  readonly expiresAt: number
}

const sweepIntervalMs = 60_000

/** Creates a store that keeps counters in the memory of the process. */
export function createMemoryStore(): MemoryStore {
  return createStoreWithCounters(new Map())
}

/** Creates a store that keeps counters in `counters`. */
export function createStoreWithCounters(counters: Map<string, MemoryCounter>): MemoryStore {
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
              // This is the original counter, so decrementing it does not affect one created after it expires or the store is cleared.
              counter.count--
            }
          }
        },
      }
    },
    clear() {
      counters.clear()
    },
  }
}
