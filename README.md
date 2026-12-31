# attempt-limiter

Declarative, outcome-aware rate limiting for TypeScript.

Limit total or failed attempts by several attributes at once, such as an IP address and an email, with counters in memory or Redis.

```ts
const attempt = await limiter.start([ipLimit, loginLimit], { ip: getIpKey(ip), email })
if (!attempt.allowed) {
  throw new TooManyAttemptsError(attempt.retryAfter)
}

const user = await checkPassword(email, password)
if (user) {
  await attempt.succeed()
}
```

## Install

```sh
npm install attempt-limiter
```

attempt-limiter runs on Node.js 22 or newer and Bun 1.4 or newer.
The package is published as ESM only.

The type definitions require TypeScript 6.0 or newer.

## Limit failed attempts

To slow down password guessing, limit the failed attempts: successful logins do not count.

Define the limits and create a limiter:

```ts
import { createAttemptLimiter, createMemoryStore, defineLimit } from "attempt-limiter"

// Attempts from one IP for all accounts.
const ipLimit = defineLimit("login.ip", {
  by: ["ip"],
  failures: 100,
  per: "15m",
})

// Attempts from one IP for one account.
const loginLimit = defineLimit("login.ip-email", {
  by: ["ip", "email"],
  failures: 10,
  per: "15m",
})

const limiter = createAttemptLimiter({ store: createMemoryStore() })
```

Start an attempt before the operation, and mark it as successful after:

```ts
import type { AttemptLimiter } from "attempt-limiter"
import { getIpKey } from "attempt-limiter/ip"

async function logIn(limiter: AttemptLimiter, { ip, email, password }: LoginRequest) {
  const attempt = await limiter.start([ipLimit, loginLimit], { ip: getIpKey(ip), email })
  if (!attempt.allowed) {
    throw new TooManyAttemptsError(attempt.retryAfter)
  }

  const user = await checkPassword(email, password)
  if (!user) {
    return null
  }

  await attempt.succeed()
  return user
}
```

Do nothing when the operation fails: an attempt counts as failed until you call `succeed()`.
An attempt in progress counts too, so parallel requests cannot exceed the limit.

The attempt is denied if any of its limits is exhausted, and then it counts towards none of them.
`retryAfter` is the estimated number of seconds to wait, suitable for the `Retry-After` header; an attempt in progress can succeed and make room earlier.

`succeed()` removes only its own attempt from the failures.
Otherwise, an attacker guessing the passwords of many users from one IP address could erase the failures of that address by logging in to an account of their own.

## Limit all attempts

To limit an operation that is costly even when it succeeds, such as sending an email, limit `attempts` instead of `failures`:

```ts
const resetLimit = defineLimit("password-reset", {
  by: ["email"],
  attempts: 3,
  per: "1h",
})

const attempt = await limiter.start([resetLimit], { email })
if (!attempt.allowed) {
  throw new TooManyAttemptsError(attempt.retryAfter)
}
await sendPasswordReset(email)
```

These attempts count regardless of their outcome, so calling `succeed()` is not necessary.
When limits of both kinds apply to one operation, pass them to `start()` together.

## Define a limit

Give every limit a unique name, which identifies its counters:

```ts
const reportLimit = defineLimit("reports.generate", {
  by: ["organizationId", "reportType"],
  attempts: 20,
  per: "1h",
})
```

List in `by` the attributes to count by: every combination of their values has a counter of its own.
Use `by: []` for a single counter.

Write `per` as a whole number of milliseconds, seconds, minutes, hours, or days: `"500ms"`, `"30s"`, `"15m"`, `"1h"`, or `"7d"`, up to `"365d"`.
It is the duration of a window that starts with the first allowed attempt; when it ends, the counter starts from zero.
Because windows do not slide, a limit can be reached twice in a short time around the end of a window.

When you change a limit, change its name too: counters that exist under the old name keep their windows.

Attribute values are strings or numbers, and the limiter uses them as they are.
Normalize them first, such as by lowercasing an email or passing an IP address through [`getIpKey`](#count-by-ip-address).
Values are stored as a part of the counter key, so pass an HMAC of a value that must stay confidential.

## Count by IP address

Use `getIpKey` to prevent clients from bypassing the limit by switching IPv6 addresses within the same `/64`:

```ts
import { getIpKey } from "attempt-limiter/ip"

await limiter.start([ipLimit], { ip: getIpKey(ip) })
```

Remove the port and spaces around the address first.

Do not use the first address of `X-Forwarded-For` unless your proxy overwrites the header: a client can send the header itself, and many proxies append the real address to its end.
See [how to select the address](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-For#selecting_an_ip_address) behind your proxies.

## Isolate counters

To give each tenant counters of its own, pass its identifier as `scope`:

```ts
await limiter.start([ipLimit], { scope: tenantId, ip: getIpKey(ip) })
```

The scope applies to all limits of the attempt.

To share one Redis database between applications, give each limiter a namespace:

```ts
const limiter = createAttemptLimiter({ store, namespace: "my-app" })
```

## Keep counters in memory

Use `createMemoryStore()` for a single-process application:

```ts
const limiter = createAttemptLimiter({ store: createMemoryStore() })
```

Active counters are never evicted, so the memory grows with the number of different attribute values within a window.

## Keep counters in Redis

To share counters between processes, pass a function that sends a command through your Redis or Valkey client:

```ts
import { createAttemptLimiter, createRedisStore } from "attempt-limiter"
import { createClient } from "redis"

const redis = await createClient({ url: redisUrl, disableOfflineQueue: true })
  .on("error", reportError)
  .connect()

const limiter = createAttemptLimiter({
  store: createRedisStore({
    sendCommand: args => redis.sendCommand(args),
    timeout: "1s",
  }),
})
```

The function depends on the client:

```ts
// node-redis: createClient()
const sendCommand = (args: string[]) => redis.sendCommand(args)

// node-redis: createSentinel()
const sendCommand = (args: string[]) => sentinel.sendCommand(false, args)

// node-redis: createCluster()
const sendCommand = (args: string[], key: string) => cluster.sendCommand(key, false, args)

// ioredis or iovalkey: Redis or Cluster, including Sentinel connections
const sendCommand = ([command, ...args]: string[]) => redis.call(command!, args)

// Bun: RedisClient
const sendCommand = ([command, ...args]: string[]) => redis.send(command!, args)
```

Create a separate client with these options, so that attempts do not wait for a disconnected Redis:

- node-redis: `disableOfflineQueue: true`.
- ioredis or iovalkey: `enableOfflineQueue: false`, `autoResendUnfulfilledCommands: false`, and `maxRetriesPerRequest: 1`.
- Bun: `enableOfflineQueue: false`.

To use the application's existing client instead, check that it is ready before sending a command:

```ts
// ioredis or iovalkey
const sendCommand = async ([command, ...args]: string[]) => {
  if (redis.status !== "ready") {
    throw new Error("Redis is not ready")
  }
  return redis.call(command!, args)
}
```

In node-redis, check `redis.isReady`, and in Bun, `redis.connected`.

Unless the application must [continue without Redis](#continue-without-redis), wait for the client to connect before accepting requests.

When Redis does not respond within the `timeout`, is disconnected, or replies with an error, `start()` and `succeed()` can reject with `StoreUnavailableError`.

With Redis ACL, the limiter needs access to the keys `attempt-limiter:*` and to the commands `EVAL`, `PTTL`, `PEXPIRE`, `HGET`, `HSET`, `HINCRBY`, and `HDEL`.

Redis can lose counters by eviction or failover; set its `maxmemory-policy` to `noeviction` to prevent the former.

Counters of one namespace and scope occupy one hash slot of Redis Cluster, so a cluster distributes the load only between scopes.
The package is not tested with Redis Cluster.

## Continue without Redis

To keep serving requests when Redis fails, let the limiter use memory in the meantime:

```ts
import {
  createAttemptLimiter,
  createMemoryStore,
  createRedisStore,
  withFallback,
} from "attempt-limiter"

const limiter = createAttemptLimiter({
  store: withFallback(createRedisStore({ sendCommand, timeout: "1s" }), createMemoryStore(), {
    pause: "30s",
    onError: error => reportError(error),
  }),
})
```

Connect the client without waiting for it, so that the application can start during an outage too:

```ts
const redis = createClient({ url: redisUrl, disableOfflineQueue: true }).on("error", reportError)
redis.connect().catch(reportError)
```

After a failure of Redis, new attempts use memory for the `pause`, and the next attempt after it tries Redis again.
The errors passed to `onError` contain no attribute values.

Use it only where availability is more important than exact limits:

- During an outage, every process has its own counters, so more attempts are allowed than the limits define.
- After the outage, the counters in memory are not added to the ones in Redis.
- An attempt during which Redis fails can stay counted there as failed even if it succeeds.

## Test your application

Replace the limiter with a test limiter, which allows attempts regardless of their number and records them:

```ts
import { createTestAttemptLimiter } from "attempt-limiter/testing"

const limiter = createTestAttemptLimiter()

afterEach(() => limiter.reset())

test("marks a successful login", async () => {
  await logIn(limiter, { ip: "127.0.0.1", email: "user@example.com", password: "correct" })

  expect(limiter.attemptsFor(loginLimit)).toMatchObject([
    { context: { email: "user@example.com" }, succeeded: true },
  ])
})
```

Call `exhaust()` to deny attempts with a limit until `reset()`:

```ts
test("rejects too many logins", async () => {
  limiter.exhaust(loginLimit)

  await expect(logIn(limiter, credentials)).rejects.toThrow(TooManyAttemptsError)
})
```

`attempts` lists the attempts with any limits, including the denied ones.

To test the limits themselves, use a limiter with `createMemoryStore()`, and clear it after each test:

```ts
const store = createMemoryStore()
const limiter = createAttemptLimiter({ store })

afterEach(() => store.clear())
```
