import { describe, expect, mock, test } from "bun:test"

import { defineLimit } from "./limit"
import { createAttemptLimiter } from "./limiter"
import type { StoreEntry, StoreReservation } from "./store"

const attempts = defineLimit("attempts", { by: ["ip"], attempts: 1, per: "1m" })
const failures = defineLimit("failures", { by: ["ip"], failures: 1, per: "1m" })
const context = { ip: "a" }

function createLimiter(result?: StoreReservation) {
  const release = mock(async () => {})
  const reserve = mock(
    async (_entries: readonly StoreEntry[]): Promise<StoreReservation> =>
      result ?? { allowed: true, release },
  )
  return { limiter: createAttemptLimiter({ store: { reserve } }), reserve, release }
}

describe("start", () => {
  test("reserves all limits at once", async () => {
    const { limiter, reserve } = createLimiter()

    await limiter.start([attempts, failures], context)

    const key = expect.any(String) as string
    expect(reserve.mock.calls).toEqual([
      [
        [
          { key, capacity: 1, windowMs: 60_000, releaseOnSuccess: false },
          { key, capacity: 1, windowMs: 60_000, releaseOnSuccess: true },
        ],
      ],
    ])
  })

  test("does not use the store without limits", async () => {
    const { limiter, reserve } = createLimiter()

    expect((await limiter.start([], {})).allowed).toBe(true)
    expect(reserve).not.toHaveBeenCalled()
  })

  test.each([
    [0, 1],
    [0.4, 1],
    [1000, 1],
    [1000.1, 2],
    [59_999, 60],
  ])("rounds the retry time of %p ms to %p s", async (retryAfterMs, retryAfter) => {
    const { limiter } = createLimiter({ allowed: false, retryAfterMs })

    expect(await limiter.start([attempts], context)).toEqual({ allowed: false, retryAfter })
  })

  test("propagates errors of the store", async () => {
    const error = new Error("Broken")
    const limiter = createAttemptLimiter({ store: { reserve: () => Promise.reject(error) } })

    await expect(limiter.start([attempts], context)).rejects.toBe(error)
  })

  test("rejects a limit listed twice", async () => {
    const { limiter, reserve } = createLimiter()

    await expect(limiter.start([attempts, attempts], context)).rejects.toThrow(
      'Limit "attempts" is listed more than once',
    )
    expect(reserve).not.toHaveBeenCalled()
  })

  test("rejects a conflicting definition of a limit", async () => {
    const { limiter, reserve } = createLimiter()
    const conflicting = defineLimit("attempts", { by: ["ip"], attempts: 2, per: "1m" })
    await limiter.start([attempts], context)

    await expect(limiter.start([failures, conflicting], context)).rejects.toThrow(
      'Limit "attempts" has conflicting definitions',
    )
    expect(reserve).toHaveBeenCalledTimes(1)
  })

  test("does not remember limits of a call with an invalid context", async () => {
    const { limiter } = createLimiter()
    const other = defineLimit("attempts", { by: ["ip"], attempts: 2, per: "1m" })
    // @ts-expect-error The context lacks `ip`.
    await expect(limiter.start([other], {})).rejects.toThrow(TypeError)

    await limiter.start([attempts], context)
  })

  test("rejects an incomplete context", async () => {
    const { limiter, reserve } = createLimiter()

    // @ts-expect-error The context lacks `ip`.
    await expect(limiter.start([attempts], {})).rejects.toThrow(TypeError)
    expect(reserve).not.toHaveBeenCalled()
  })
})

describe("succeed", () => {
  const error = new Error("Broken")

  test("releases the reservation once", async () => {
    const { limiter, release } = createLimiter()
    const attempt = await limiter.start([attempts, failures], context)
    if (!attempt.allowed) {
      throw new Error("The attempt is denied")
    }

    await Promise.all([attempt.succeed(), attempt.succeed()])
    await attempt.succeed()

    expect(release).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["rejection", () => Promise.reject(error)],
    [
      "exception",
      () => {
        throw error
      },
    ],
  ])("repeats the %s of the release without retrying", async (_, fail) => {
    const release = mock(fail)
    const { limiter } = createLimiter({ allowed: true, release })
    const attempt = await limiter.start([failures], context)
    if (!attempt.allowed) {
      throw new Error("The attempt is denied")
    }

    await expect(attempt.succeed()).rejects.toBe(error)
    await expect(attempt.succeed()).rejects.toBe(error)
    expect(release).toHaveBeenCalledTimes(1)
  })

  test("does not use the store for limits of attempts", async () => {
    const { limiter, release } = createLimiter()
    const attempt = await limiter.start([attempts], context)
    if (!attempt.allowed) {
      throw new Error("The attempt is denied")
    }

    await attempt.succeed()

    expect(release).not.toHaveBeenCalled()
  })
})
