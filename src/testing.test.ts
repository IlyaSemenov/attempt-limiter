import { describe, expect, test } from "bun:test"

import { defineLimit } from "./limit"
import { createTestAttemptLimiter } from "./testing"

const ipLimit = defineLimit("ip", { by: ["ip"], attempts: 1, per: "1m" })
const loginLimit = defineLimit("login", { by: ["email"], failures: 1, per: "15m" })

test("records attempts and their success", async () => {
  const limiter = createTestAttemptLimiter()
  const attempt1 = await limiter.start([ipLimit, loginLimit], { ip: "a", email: "b" })
  await limiter.start([ipLimit], { ip: "c", scope: "d" })

  if (attempt1.allowed) {
    await attempt1.succeed()
  }

  expect(limiter.attempts).toEqual([
    {
      limits: [ipLimit, loginLimit],
      context: { ip: "a", email: "b" },
      allowed: true,
      succeeded: true,
    },
    { limits: [ipLimit], context: { ip: "c", scope: "d" }, allowed: true, succeeded: false },
  ])
})

test("records a context with inherited attributes", async () => {
  class Request {
    get ip() {
      return "a"
    }
  }
  const limiter = createTestAttemptLimiter()

  await limiter.start([ipLimit], new Request())

  expect(limiter.attemptsFor(ipLimit)[0]!.context.ip).toBe("a")
})

test("ignores capacities", async () => {
  const limiter = createTestAttemptLimiter()

  for (let i = 0; i < 3; i++) {
    expect((await limiter.start([ipLimit], { ip: "a" })).allowed).toBe(true)
  }
})

test("checks limits and contexts", async () => {
  const limiter = createTestAttemptLimiter()

  // @ts-expect-error The context lacks `ip`.
  await expect(limiter.start([ipLimit], {})).rejects.toThrow(TypeError)
  await expect(limiter.start([ipLimit, ipLimit], { ip: "a" })).rejects.toThrow(TypeError)
  expect(limiter.attempts).toEqual([])
})

describe("attemptsFor", () => {
  test("returns attempts started with the limit", async () => {
    const limiter = createTestAttemptLimiter()
    await limiter.start([ipLimit], { ip: "a" })
    await limiter.start([ipLimit, loginLimit], { ip: "b", email: "c" })

    const emails: (string | number)[] = limiter
      .attemptsFor(loginLimit)
      .map(attempt => attempt.context.email)

    expect(emails).toEqual(["c"])
    expect(limiter.attemptsFor(ipLimit)).toHaveLength(2)
  })

  test("ignores attempts with another definition of the limit", async () => {
    const limiter = createTestAttemptLimiter()
    await limiter.start([ipLimit], { ip: "a" })

    const other = defineLimit("ip", { by: ["email"], attempts: 1, per: "1m" })

    expect(limiter.attemptsFor(other)).toEqual([])
  })
})

describe("exhaust", () => {
  test("denies attempts with the limit, returning its window as the retry time", async () => {
    const limiter = createTestAttemptLimiter()
    limiter.exhaust(loginLimit)

    expect(await limiter.start([ipLimit, loginLimit], { ip: "a", email: "b" })).toEqual({
      allowed: false,
      retryAfter: 900,
    })
    expect((await limiter.start([ipLimit], { ip: "a" })).allowed).toBe(true)
    expect(limiter.attempts.map(attempt => attempt.allowed)).toEqual([false, true])

    limiter.exhaust(ipLimit)

    expect((await limiter.start([ipLimit], { ip: "a" })).allowed).toBe(false)
    expect((await limiter.start([loginLimit], { email: "b" })).allowed).toBe(false)
  })

  test("compares whole definitions of limits", async () => {
    const limiter = createTestAttemptLimiter()
    limiter.exhaust(defineLimit("ip", { by: ["ip"], attempts: 1, per: "1m" }))
    limiter.exhaust(defineLimit("login", { by: ["email"], failures: 2, per: "15m" }))

    expect((await limiter.start([ipLimit], { ip: "a" })).allowed).toBe(false)
    expect((await limiter.start([loginLimit], { email: "b" })).allowed).toBe(true)
  })
})

describe("reset", () => {
  test("forgets attempts and exhausted limits", async () => {
    const limiter = createTestAttemptLimiter()
    const { attempts } = limiter
    limiter.exhaust(ipLimit)
    await limiter.start([ipLimit], { ip: "a" })

    limiter.reset()

    expect(attempts).toEqual([])
    expect((await limiter.start([ipLimit], { ip: "a" })).allowed).toBe(true)
  })

  test("allows another definition of a limit", async () => {
    const limiter = createTestAttemptLimiter()
    await limiter.start([ipLimit], { ip: "a" })

    limiter.reset()

    const other = defineLimit("ip", { by: ["ip"], attempts: 2, per: "1m" })
    expect((await limiter.start([other], { ip: "a" })).allowed).toBe(true)
  })
})
