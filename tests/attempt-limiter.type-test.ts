import { RedisClient } from "bun"

import type { Attempt, AttemptLimiter, Limit } from "attempt-limiter"
import { createRedisStore, defineLimit } from "attempt-limiter"
import type { Cluster, Redis } from "ioredis"
import { createClient, createCluster, createSentinel } from "redis"

declare const limiter: AttemptLimiter

const ipLimit = defineLimit("ip", { by: ["ip"], failures: 10, per: "1m" })
const loginLimit = defineLimit("login", { by: ["ip", "email"], attempts: 5, per: "1m" })
const emailLimit = defineLimit("email", { by: ["email"], failures: 5, per: "1m" })
const globalLimit = defineLimit("global", { by: [], attempts: 5, per: "1m" })

const typedLimit: Limit<"ip" | "email"> = loginLimit
void typedLimit

// Required attributes
void limiter.start([ipLimit], { ip: "127.0.0.1" })
void limiter.start([ipLimit, loginLimit, globalLimit], { ip: 1, email: "a@example.com" })
void limiter.start([globalLimit], {})
void limiter.start([], {})

// @ts-expect-error `email` is missing.
void limiter.start([ipLimit, loginLimit], { ip: "127.0.0.1" })

// @ts-expect-error `ip` is missing.
void limiter.start([ipLimit], {})

// @ts-expect-error `ip` can be undefined.
void limiter.start([ipLimit], { ip: "127.0.0.1" as string | undefined })

// @ts-expect-error An attribute must be a string or a number.
void limiter.start([ipLimit], { ip: null })

// @ts-expect-error The scope must be a string or a number.
void limiter.start([ipLimit], { ip: "127.0.0.1", scope: {} })

// Limits in variables
const limits = [ipLimit, loginLimit]
void limiter.start(limits, { ip: "127.0.0.1", email: "a@example.com" })

// @ts-expect-error `email` is missing.
void limiter.start(limits, { ip: "127.0.0.1" })

const disjointLimits = [ipLimit, emailLimit]
void limiter.start(disjointLimits, { ip: "127.0.0.1", email: "a@example.com" })

// @ts-expect-error `email` is missing.
void limiter.start(disjointLimits, { ip: "127.0.0.1" })

// @ts-expect-error `ip` is missing.
void limiter.start(disjointLimits, { email: "a@example.com" })

const conditionalLimits = [ipLimit, ...(Math.random() > 0.5 ? [loginLimit] : [])]

// @ts-expect-error `email` is missing.
void limiter.start(conditionalLimits, { ip: "127.0.0.1" })

// Additional attributes
interface RequestContext {
  ip: string
  scope: number
  headers: object
}
declare const requestContext: RequestContext
void limiter.start([ipLimit], requestContext)
void limiter.start([globalLimit], requestContext)
void limiter.start([globalLimit], { userAgent: null })

// Options of a limit
// @ts-expect-error A limit has either attempts or failures.
defineLimit("both", { by: ["ip"], attempts: 1, failures: 1, per: "1m" })

// @ts-expect-error A limit must have attempts or failures.
defineLimit("none", { by: ["ip"], per: "1m" })

// @ts-expect-error The unit of the duration is unknown.
defineLimit("unit", { by: ["ip"], attempts: 1, per: "15 minutes" })

// Narrowing of an attempt
declare const attempt: Attempt
if (attempt.allowed) {
  void attempt.succeed()
  // @ts-expect-error An allowed attempt has no retry time.
  void attempt.retryAfter
} else {
  const retryAfter: number = attempt.retryAfter
  void retryAfter
  // @ts-expect-error A denied attempt cannot succeed.
  void attempt.succeed
}

// Redis clients
declare const ioredis: Redis
declare const ioredisCluster: Cluster
const nodeRedis = createClient()
const nodeRedisSentinel = createSentinel({ name: "main", sentinelRootNodes: [] })
const nodeRedisCluster = createCluster({ rootNodes: [] })
const bunRedis = new RedisClient()

createRedisStore({
  sendCommand: ([command, ...args]) => ioredis.call(command!, args),
  timeout: "1s",
})
createRedisStore({
  sendCommand: ([command, ...args]) => ioredisCluster.call(command!, args),
  timeout: "1s",
})
createRedisStore({ sendCommand: args => nodeRedis.sendCommand(args), timeout: "1s" })
createRedisStore({ sendCommand: args => nodeRedisSentinel.sendCommand(false, args), timeout: "1s" })
createRedisStore({
  sendCommand: (args, key) => nodeRedisCluster.sendCommand(key, false, args),
  timeout: "1s",
})
createRedisStore({
  sendCommand: ([command, ...args]) => bunRedis.send(command!, args),
  timeout: "1s",
})
