import type { Limit } from "./limit"
import { isSameLimit } from "./limit"
import type { AttemptContext, AttemptLimiter } from "./limiter"
import { createAttemptLimiter } from "./limiter"

/** An attempt started through a test limiter. */
export interface TestAttempt<Context = Readonly<Record<string, unknown>>> {
  readonly limits: readonly Limit[]
  /** The context object that the application passed, not a copy. */
  readonly context: Context
  readonly allowed: boolean
  /** Whether the application has marked the attempt as successful. */
  readonly succeeded: boolean
}

/**
 * Attempt limiter for tests of an application.
 *
 * Pass it to code that accepts an {@link AttemptLimiter}.
 */
export interface TestAttemptLimiter extends AttemptLimiter {
  /** Recorded attempts, including denied ones. */
  readonly attempts: readonly TestAttempt[]
  /** Returns the recorded attempts that include `limit`. */
  attemptsFor<L extends Limit>(
    limit: L,
  ): readonly TestAttempt<
    // Distributes over a union, so that the attempt has the attributes of one of its limits rather than of all.
    L extends Limit ? AttemptContext<L> : never
  >[]
  /** Denies attempts with `limit` until `reset()`, as if its window had just started. */
  exhaust(limit: Limit): void
  /** Forgets the recorded attempts, the exhausted limits, and the definitions of limits. */
  reset(): void
}

/** Creates a limiter that records attempts and allows them unless a test exhausts a limit, regardless of capacities. */
export function createTestAttemptLimiter(): TestAttemptLimiter {
  const exhausted: Limit[] = []
  const attempts: TestAttempt[] = []
  let checker = createChecker()

  return {
    attempts,
    async start(limits, context) {
      await checker.start(limits, context)

      const exhaustedLimits = limits.filter(limit => hasLimit(exhausted, limit))
      const allowed = exhaustedLimits.length === 0
      const attempt = { limits: [...limits], context, allowed, succeeded: false }
      attempts.push(attempt)

      if (!allowed) {
        const windowMs = Math.max(...exhaustedLimits.map(limit => limit.windowMs))
        return { allowed: false, retryAfter: Math.ceil(windowMs / 1000) }
      }
      return {
        allowed: true,
        async succeed() {
          attempt.succeeded = true
        },
      }
    },
    attemptsFor(limit) {
      // The checker guarantees that the context has the attributes of the limit.
      return attempts.filter(attempt =>
        hasLimit(attempt.limits, limit),
      ) as readonly TestAttempt<any>[]
    },
    exhaust(limit) {
      exhausted.push(limit)
    },
    reset() {
      attempts.length = 0
      exhausted.length = 0
      checker = createChecker()
    },
  }
}

/** Returns whether `limits` include a definition identical to `limit`. */
function hasLimit(limits: readonly Limit[], limit: Limit) {
  return limits.some(other => isSameLimit(other, limit))
}

/** Creates a limiter that checks the limits and the context as in production but allows any attempt. */
function createChecker(): AttemptLimiter {
  return createAttemptLimiter({
    store: {
      async reserve() {
        return { allowed: true, release: async () => {} }
      },
    },
  })
}
