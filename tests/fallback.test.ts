import { expect, mock, test } from "bun:test"
import { once } from "node:events"

import type { StoreUnavailableError } from "attempt-limiter"
import {
  createAttemptLimiter,
  createMemoryStore,
  createRedisStore,
  defineLimit,
  withFallback,
} from "attempt-limiter"
import { Redis } from "ioredis"

import { controlClock } from "./clock"
import { openProxy, openRedis, toSendCommand } from "./redis"

test("a Redis outage switches to memory and back", async () => {
  await using redis = openRedis()
  using proxy = await openProxy()
  using clock = controlClock()
  const client = new Redis(proxy.url, { keyPrefix: redis.keyPrefix })
  await once(client, "ready")

  const onError = mock((_error: StoreUnavailableError) => {})
  const limiter = createAttemptLimiter({
    store: withFallback(
      createRedisStore({ sendCommand: toSendCommand(client), timeout: "300ms" }),
      createMemoryStore(),
      {
        pause: "30s",
        onError,
      },
    ),
  })
  const limit = defineLimit("limit", { by: ["secretEmail"], failures: 5, per: "1h" })
  const context = { secretEmail: "secret@example.com" }

  async function start() {
    const attempt = await limiter.start([limit], context)
    if (!attempt.allowed) {
      throw new Error("The attempt is denied")
    }
    return attempt
  }

  async function countInRedis() {
    const [key] = await redis.findKeys()
    return Number(await redis.admin.hget(key!, "count"))
  }

  try {
    const redisAttempt = await start()
    expect(await countInRedis()).toBe(1)

    const holding = proxy.hold()
    const memoryAttempt = await start()
    await holding
    const error = onError.mock.calls[0]![0]
    expect(error).toMatchObject({ operation: "reserve", reason: "timeout" })
    expect(Bun.inspect(error)).not.toMatch(/secret|attempt-limiter:v1/)

    // Redis executes the command that has timed out; nothing returns its point.
    proxy.resume()
    await client.ping()
    expect(await countInRedis()).toBe(2)

    // The circuit is open, so the release of the attempt in Redis is skipped.
    await redisAttempt.succeed()
    await memoryAttempt.succeed()
    expect(await countInRedis()).toBe(2)

    clock.advance(30_000)
    const recoveredAttempt = await start()
    expect(await countInRedis()).toBe(3)
    await recoveredAttempt.succeed()
    expect(await countInRedis()).toBe(2)
    expect(onError).toHaveBeenCalledTimes(1)
  } finally {
    client.disconnect()
  }
})
