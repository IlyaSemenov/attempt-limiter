import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import type { AttemptContext, AttemptLimiter, Limit, Store } from "attempt-limiter"
import {
  createAttemptLimiter,
  createMemoryStore,
  createRedisStore,
  defineLimit,
} from "attempt-limiter"

import { controlClock } from "./clock"
import { openRedis, toSendCommand } from "./redis"

interface TestStorage {
  /** Connects to the storage as one more process would, if the storage is shared by processes. */
  connect(): Store
  advance(ms: number): Promise<void>
  close(): Promise<void>
}

function openMemoryStorage(): TestStorage {
  const clock = controlClock()
  const store = createMemoryStore()
  return {
    connect: () => store,
    advance: async ms => clock.advance(ms),
    close: async () => clock[Symbol.dispose](),
  }
}

function openRedisStorage(): TestStorage {
  const redis = openRedis()
  return {
    connect: () => createRedisStore({ sendCommand: toSendCommand(redis.connect()), timeout: "5s" }),
    advance: ms => redis.advance(ms),
    close: () => redis[Symbol.asyncDispose](),
  }
}

describe.each([
  ["memory store", openMemoryStorage],
  ["Redis store", openRedisStorage],
])("%s", (_, openStorage) => {
  let storage: TestStorage
  let store: Store
  let limiter: AttemptLimiter

  beforeEach(() => {
    storage = openStorage()
    store = storage.connect()
    limiter = createAttemptLimiter({ store })
  })

  afterEach(() => storage.close())

  /** Starts an attempt that must be allowed. */
  async function allow<L extends Limit, C extends AttemptContext<L>>(
    limits: readonly L[],
    context: C,
  ) {
    const attempt = await limiter.start(limits, context)
    if (!attempt.allowed) {
      throw new Error("The attempt is denied")
    }
    return attempt
  }

  /** Starts an attempt that must be denied, returning its retry time. */
  async function deny<L extends Limit, C extends AttemptContext<L>>(
    limits: readonly L[],
    context: C,
  ) {
    const attempt = await limiter.start(limits, context)
    if (attempt.allowed) {
      throw new Error("The attempt is allowed")
    }
    return attempt.retryAfter
  }

  /** Starts attempts until one is denied, returning the number of allowed ones. */
  async function countRemaining(limit: Limit<never>) {
    let count = 0
    while ((await limiter.start([limit], {})).allowed) {
      count++
      // Endless attempts of the memory store would not let the test time out.
      if (count > limit.capacity) {
        throw new Error("The capacity is exceeded")
      }
    }
    return count
  }

  describe("accounting", () => {
    const attempts = defineLimit("attempts", { by: [], attempts: 3, per: "1h" })
    const failures = defineLimit("failures", { by: [], failures: 3, per: "1h" })

    test.each([attempts, failures])("admits attempts up to the capacity of $name", async limit => {
      expect(await countRemaining(limit)).toBe(3)
    })

    test("counts outstanding and failed attempts towards failures", async () => {
      const attempt1 = await allow([failures], {})
      await allow([failures], {})
      const attempt3 = await allow([failures], {})
      await deny([failures], {})

      await attempt1.succeed()
      await attempt3.succeed()

      expect(await countRemaining(failures)).toBe(2)
    })

    test("counts successful attempts towards attempts", async () => {
      await (await allow([attempts], {})).succeed()

      expect(await countRemaining(attempts)).toBe(2)
    })

    test("accounts limits of both kinds separately", async () => {
      await (await allow([attempts, failures], {})).succeed()

      expect(await countRemaining(attempts)).toBe(2)
      expect(await countRemaining(failures)).toBe(3)
    })

    test("does not count denied attempts", async () => {
      const attempt = await allow([failures], {})
      await countRemaining(failures)
      await deny([failures], {})

      await attempt.succeed()

      expect(await countRemaining(failures)).toBe(1)
    })

    test("releases an attempt once", async () => {
      await allow([failures], {})
      await allow([failures], {})
      const attempt = await allow([failures], {})

      await Promise.all([attempt.succeed(), attempt.succeed()])
      await attempt.succeed()

      expect(await countRemaining(failures)).toBe(1)
    })

    test("allows an attempt without limits", async () => {
      await (await allow([], {})).succeed()
    })
  })

  describe("several limits", () => {
    const exhausted = defineLimit("exhausted", { by: [], attempts: 1, per: "1h" })
    const attempts = defineLimit("attempts", { by: [], attempts: 2, per: "1m" })
    const failures = defineLimit("failures", { by: [], failures: 2, per: "1m" })

    beforeEach(() => allow([exhausted], {}))

    test.each([
      ["first", [exhausted, attempts, failures]],
      ["in the middle", [attempts, exhausted, failures]],
      ["last", [attempts, failures, exhausted]],
    ])("consume nothing when the exhausted one is %s", async (_, limits) => {
      await allow([attempts, failures], {})

      await deny(limits, {})

      expect(await countRemaining(attempts)).toBe(1)
      expect(await countRemaining(failures)).toBe(1)
    })

    test("do not start a window when one is exhausted", async () => {
      await deny([attempts, exhausted], {})
      await storage.advance(50_000)
      await allow([attempts], {})
      await allow([attempts], {})

      await storage.advance(50_000)

      await deny([attempts], {})
    })
  })

  describe("concurrency", () => {
    const failures = defineLimit("failures", { by: [], failures: 10, per: "1h" })

    test("admits parallel attempts of several limiters up to the capacity", async () => {
      const limiters = Array.from({ length: 4 }, () =>
        createAttemptLimiter({ store: storage.connect() }),
      )

      const attempts = await Promise.all(
        Array.from({ length: 100 }, (_, i) => limiters[i % 4]!.start([failures], {})),
      )

      expect(attempts.filter(attempt => attempt.allowed)).toHaveLength(10)
    })

    test("releases exactly the parallel successful attempts", async () => {
      const attempts = await Promise.all(Array.from({ length: 10 }, () => allow([failures], {})))

      await Promise.all(attempts.slice(0, 6).map(attempt => attempt.succeed()))

      expect(await countRemaining(failures)).toBe(6)
    })

    test("admits overlapping sets of limits in different orders", async () => {
      const other = defineLimit("other", { by: [], attempts: 15, per: "1h" })
      const limiters = [limiter, createAttemptLimiter({ store: storage.connect() })]

      const attempts = await Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          limiters[i % 2]!.start(i % 2 ? [failures, other] : [other, failures], {}),
        ),
      )

      expect(attempts.filter(attempt => attempt.allowed)).toHaveLength(10)
      expect(await countRemaining(other)).toBe(5)
    })
  })

  describe("window", () => {
    const failures = defineLimit("failures", { by: [], failures: 2, per: "1m" })

    test("starts with the first attempt and lasts for its duration", async () => {
      await allow([failures], {})
      await storage.advance(40_000)
      await allow([failures], {})
      await deny([failures], {})

      await storage.advance(10_000)
      await deny([failures], {})
      await storage.advance(10_000)

      expect(await countRemaining(failures)).toBe(2)
    })

    test("is not extended or restarted by success of all attempts", async () => {
      const attempt = await allow([failures], {})
      await storage.advance(40_000)
      await attempt.succeed()
      expect(await countRemaining(failures)).toBe(2)

      await storage.advance(20_000)

      expect(await countRemaining(failures)).toBe(2)
    })

    test("ignores success of an attempt of an expired window", async () => {
      const attempt = await allow([failures], {})
      await storage.advance(60_000)

      await attempt.succeed()

      expect(await countRemaining(failures)).toBe(2)
    })

    test("ignores success of an attempt of a previous window", async () => {
      const attempt = await allow([failures], {})
      await storage.advance(60_000)
      await allow([failures], {})
      await allow([failures], {})

      await attempt.succeed()

      await deny([failures], {})
    })
  })

  describe("windows of several limits", () => {
    const long = defineLimit("long", { by: [], failures: 2, per: "1h" })
    const short = defineLimit("short", { by: [], failures: 2, per: "1m" })

    test("expire independently of one another", async () => {
      const attempt = await allow([long, short], {})
      await storage.advance(60_000)
      await allow([long, short], {})
      await deny([long], {})
      await allow([short], {})

      await attempt.succeed()

      expect(await countRemaining(long)).toBe(1)
      expect(await countRemaining(short)).toBe(0)
    })
  })

  describe("retry time", () => {
    const long = defineLimit("long", { by: [], attempts: 2, per: "1h" })
    const medium = defineLimit("medium", { by: [], attempts: 1, per: "10m" })
    const short = defineLimit("short", { by: [], attempts: 1, per: "1m" })

    test("is the remaining time of the window in seconds", async () => {
      await allow([short], {})

      await storage.advance(30_000)

      expect(await deny([short], {})).toBeWithin(20, 31)
    })

    test.each([
      ["first", [medium, short, long]],
      ["last", [long, short, medium]],
    ])("is the longest one of the exhausted limits when it is %s", async (_, limits) => {
      await allow([long, medium, short], {})

      expect(await deny(limits, {})).toBeWithin(590, 601)
    })

    test("does not prevent an earlier attempt after a success", async () => {
      const failures = defineLimit("failures", { by: [], failures: 1, per: "1h" })
      const attempt = await allow([failures], {})
      await deny([failures], {})

      await attempt.succeed()

      await allow([failures], {})
    })
  })

  describe("counter identity", () => {
    const one = { attempts: 1, per: "1h" } as const
    const limit = defineLimit("limit", { by: ["ip", "email"], ...one })
    const context = { ip: "a", email: "b" }

    beforeEach(() => allow([limit], context))

    test.each([
      ["another attribute value", { ip: "a", email: "c" }],
      ["swapped attribute values", { ip: "b", email: "a" }],
      ["a scope", { ...context, scope: "a" }],
      ["an empty scope", { ...context, scope: "" }],
    ])("is different for %s", async (_, otherContext) => {
      await allow([limit], otherContext)
      await deny([limit], otherContext)
    })

    test("is different for another limit", async () => {
      await allow([defineLimit("other", { by: ["ip", "email"], ...one })], context)
    })

    test("is different for another namespace", async () => {
      const other = createAttemptLimiter({ store, namespace: "other" })

      expect((await other.start([limit], context)).allowed).toBe(true)
    })

    test("is the same for an identical definition", async () => {
      await deny([defineLimit("limit", { by: ["ip", "email"], ...one })], context)
    })

    test("ignores attributes that the limit does not require", async () => {
      await deny([limit], { ...context, userAgent: "curl", session: null })
    })

    test("distinguishes values with separators", async () => {
      await allow([limit], { ip: "a:b", email: "c" })
      await allow([limit], { ip: "a", email: "b:c" })
    })

    test("distinguishes numbers from strings", async () => {
      await allow([limit], { ip: 1, email: "a" })
      await allow([limit], { ip: "1", email: "a" })
    })

    test("supports braces", async () => {
      const braces = { ip: "}{", email: "{a}", scope: "}{b}{" }
      await allow([limit, defineLimit("other", { by: ["ip"], ...one })], braces)
      await deny([limit], braces)
    })
  })

  test("consumes nothing when a limit or the context is invalid", async () => {
    const limit = defineLimit("limit", { by: [], attempts: 1, per: "1h" })
    const ipLimit = defineLimit("ip", { by: ["ip"], attempts: 1, per: "1h" })

    // @ts-expect-error The context lacks `ip`.
    await expect(limiter.start([limit, ipLimit], {})).rejects.toThrow(TypeError)
    await expect(limiter.start([limit, limit], {})).rejects.toThrow(TypeError)

    await allow([limit], {})
  })
})
