import type { AttributeValue } from "./key"
import { createCounterKey } from "./key"
import type { Limit } from "./limit"
import { isSameLimit } from "./limit"
import type { Store } from "./store"

/** Options of {@link createAttemptLimiter}. */
export interface AttemptLimiterOptions {
  readonly store: Store
  /** Separates the counters of this limiter from others in the same store, such as those of another application. */
  readonly namespace?: string
}

/** Limits attempts of operations. */
export interface AttemptLimiter {
  /**
   * Starts an attempt if none of the `limits` is exhausted, consuming one point of each; otherwise, consumes nothing.
   *
   * `context` has the attributes that the limits require and an optional `scope`, whose counters are independent of other scopes.
   */
  start<L extends Limit, C extends AttemptContext<L>>(
    limits: readonly L[],
    context: C,
  ): Promise<Attempt>
}

/** Context attributes that the limits `L` require. */
export type AttemptContext<L extends Limit> = Readonly<
  Record<L extends Limit<infer Attribute> ? Attribute : never, AttributeValue>
> & {
  readonly scope?: AttributeValue
}

/** Result of {@link AttemptLimiter.start}. */
export type Attempt =
  | {
      readonly allowed: true
      /**
       * Marks the attempt as successful, so that it stops counting towards the limits of failures.
       *
       * An attempt that is never marked counts as failed.
       */
      readonly succeed: () => Promise<void>
    }
  | {
      readonly allowed: false
      /** Estimated time until the attempt can be allowed, in whole seconds. */
      readonly retryAfter: number
    }

/** Creates a limiter that keeps its counters in a store. */
export function createAttemptLimiter(options: AttemptLimiterOptions): AttemptLimiter {
  const { store, namespace } = options
  const knownLimits = new Map<string, Limit>()

  function checkLimits(limits: readonly Limit[]) {
    const names = new Set<string>()
    for (const limit of limits) {
      if (names.has(limit.name)) {
        throw new TypeError(`Limit "${limit.name}" is listed more than once`)
      }
      names.add(limit.name)

      const known = knownLimits.get(limit.name)
      if (known && !isSameLimit(known, limit)) {
        throw new TypeError(`Limit "${limit.name}" has conflicting definitions`)
      }
    }
  }

  return {
    async start(limits, context) {
      checkLimits(limits)
      const entries = limits.map(limit => ({
        key: createCounterKey(limit, context, namespace),
        capacity: limit.capacity,
        windowMs: limit.windowMs,
        releaseOnSuccess: limit.counts === "failures",
      }))
      for (const limit of limits) {
        knownLimits.set(limit.name, limit)
      }

      if (entries.length === 0) {
        return { allowed: true, succeed: async () => {} }
      }

      const reservation = await store.reserve(entries)
      if (!reservation.allowed) {
        // A counter about to expire can have less than a millisecond left.
        return {
          allowed: false,
          retryAfter: Math.max(1, Math.ceil(reservation.retryAfterMs / 1000)),
        }
      }
      if (!entries.some(entry => entry.releaseOnSuccess)) {
        return { allowed: true, succeed: async () => {} }
      }

      const { release } = reservation
      let completion: Promise<void> | undefined
      return { allowed: true, succeed: () => (completion ??= Promise.resolve().then(release)) }
    },
  }
}
