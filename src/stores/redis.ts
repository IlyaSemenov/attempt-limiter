import type { Duration } from "../duration"
import { parseDuration } from "../duration"
import type { Store, StoreOperation } from "../store"
import { StoreUnavailableError } from "../store"

/**
 * Function that sends one Redis command, given as its name followed by its arguments, and resolves to the reply.
 *
 * It adapts a client of any library, such as `args => client.sendCommand(args)` of node-redis.
 * It also gets one of the keys of the command, all of which have the same hash slot, for a cluster client that routes commands by key.
 * When Redis replies with an error, it should reject with an error whose message starts with the code of the reply, as the clients do by default, so that {@link StoreUnavailableError} has the code.
 */
export type RedisSendCommand = (args: string[], key: string) => Promise<unknown>

/** Options of {@link createRedisStore}. */
export interface RedisStoreOptions {
  /** Sends a command through the Redis client of the application. */
  readonly sendCommand: RedisSendCommand
  /** How long to wait for Redis; it does not cancel the command. */
  readonly timeout: Duration
}

// A counter is a hash that expires with its window: the `count` field has the consumed points, and every releasable point has a field with the unique marker of its reservation.
// A marker exists only in the window of its reservation, so it identifies both, and a repeated release does not find it.

/**
 * Reserves one point in every counter of `KEYS`, or none when any of them is exhausted.
 *
 * `ARGV` is the marker of the reservation, followed for every counter by its capacity, its window in milliseconds, and `1` when its point is releasable.
 * Returns the longest remaining time of the exhausted counters, or -1 when the reservation succeeds.
 */
export const reserveScript = `
local retry_after = -1
local ttls = {}

for i, key in ipairs(KEYS) do
  local ttl = redis.call("PTTL", key)
  ttls[i] = ttl
  if ttl ~= -2 then
    local count = redis.call("HGET", key, "count")
    -- HINCRBY fails on other notations of a number, such as with leading zeros.
    if ttl == -1 or not count or not (count == "0" or string.match(count, "^[1-9]%d*$")) then
      return redis.error_reply("INVALIDCOUNTER malformed attempt-limiter counter")
    end
    if tonumber(count) >= tonumber(ARGV[3 * i - 1]) then
      retry_after = math.max(retry_after, ttl)
    end
  end
end

if retry_after >= 0 then
  return retry_after
end

-- Check the permission for PEXPIRE before changing any counter; an absent key stays absent.
for i, key in ipairs(KEYS) do
  if ttls[i] == -2 then
    redis.call("PEXPIRE", key, ARGV[3 * i])
  end
end

for i, key in ipairs(KEYS) do
  redis.call("HINCRBY", key, "count", 1)
  if ttls[i] == -2 then
    redis.call("PEXPIRE", key, ARGV[3 * i])
  end
  if ARGV[3 * i + 1] == "1" then
    redis.call("HSET", key, ARGV[1], "")
  end
end

return -1
`

/** Returns the points of the reservation with the marker `ARGV[1]` to the counters of `KEYS`. */
export const releaseScript = `
for _, key in ipairs(KEYS) do
  -- Deleting the marker first keeps the point consumed if the decrement fails.
  if redis.call("HDEL", key, ARGV[1]) == 1 then
    redis.call("HINCRBY", key, "count", -1)
  end
end
`

/** Longest delay that JavaScript timers support. */
const maxTimerMs = 2 ** 31 - 1

/** Creates a store that keeps counters in Redis through a client of the application. */
export function createRedisStore({ sendCommand, timeout }: RedisStoreOptions): Store {
  const timeoutMs = parseDuration(timeout)
  if (timeoutMs > maxTimerMs) {
    throw new TypeError(`Redis store timeout must not exceed ${maxTimerMs} ms`)
  }

  async function run(
    operation: StoreOperation,
    script: string,
    keys: string[],
    args: (string | number)[],
  ): Promise<unknown> {
    try {
      return await withTimeout(
        sendCommand(["EVAL", script, String(keys.length), ...keys, ...args.map(String)], keys[0]!),
        timeoutMs,
        () => new StoreUnavailableError(operation, "timeout"),
      )
    } catch (error) {
      throw toUnavailableError(error, operation)
    }
  }

  return {
    async reserve(entries) {
      const marker = `r:${crypto.randomUUID()}`
      const reply = await run(
        "reserve",
        reserveScript,
        entries.map(entry => entry.key),
        [
          marker,
          ...entries.flatMap(entry => [
            entry.capacity,
            entry.windowMs,
            entry.releaseOnSuccess ? 1 : 0,
          ]),
        ],
      )
      // A client can return integers as strings, such as ioredis with its `stringNumbers` option.
      const retryAfterMs = typeof reply === "string" ? Number(reply) : reply
      if (
        typeof retryAfterMs !== "number" ||
        !Number.isInteger(retryAfterMs) ||
        retryAfterMs < -1
      ) {
        throw new Error("Redis failed to reserve attempts: unexpected reply")
      }
      if (retryAfterMs >= 0) {
        return { allowed: false, retryAfterMs }
      }

      return {
        allowed: true,
        async release() {
          await run(
            "release",
            releaseScript,
            entries.filter(entry => entry.releaseOnSuccess).map(entry => entry.key),
            [marker],
          )
        },
      }
    },
  }
}

/** Settles as `promise`, or rejects with the created error after `timeoutMs`, ignoring a later result or error of `promise`. */
function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  createError: () => Error,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(createError()), timeoutMs)
    promise.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/** Replaces an error of the client, which can contain the arguments of the command, with one that has only its code. */
function toUnavailableError(error: unknown, operation: StoreOperation): StoreUnavailableError {
  if (error instanceof StoreUnavailableError) {
    return error
  }
  const replyCode = findReplyCode(error)
  return replyCode
    ? new StoreUnavailableError(operation, "server", replyCode)
    : new StoreUnavailableError(operation, "connection", findClientCode(error))
}

/** Returns the code of an error that Redis replied with, such as `WRONGTYPE`, by which the message starts; the class and the properties of the error differ between clients. */
function findReplyCode(error: unknown): string | undefined {
  return error instanceof Error ? /^[A-Z]{2,}(?= |$)/.exec(error.message)?.[0] : undefined
}

/** Returns what identifies an error of the client: its code, such as `ECONNRESET`, or its class, such as `MaxRetriesPerRequestError`. */
function findClientCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) {
    return undefined
  }
  if ("code" in error && typeof error.code === "string" && /^[A-Z][A-Z\d_]+$/.test(error.code)) {
    return error.code
  }
  // Not every client sets the `name` of its errors.
  const className = error.constructor.name
  return className === "Error" ? undefined : className
}
