import { RedisClient } from "bun"
import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test"
import { once } from "node:events"
import { type AddressInfo, createServer, type Server, type Socket } from "node:net"

import { Redis, type RedisOptions } from "ioredis"
import { createClient } from "redis"

import { openProxy, openRedis, redisUrl, toSendCommand } from "../../tests/redis"
import type { Store } from "../store"
import { StoreUnavailableError } from "../store"

import type { RedisSendCommand } from "./redis"
import { createRedisStore, releaseScript } from "./redis"

const failures = { key: "failures", capacity: 3, windowMs: 60_000, releaseOnSuccess: true }
const attempts = { key: "attempts", capacity: 3, windowMs: 30_000, releaseOnSuccess: false }

/** Returns the error with which `promise` rejects. */
async function catchError(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error("The promise is not rejected")
}

describe("counters", () => {
  const redis = openRedis()
  const store = createRedisStore({ sendCommand: toSendCommand(redis.client), timeout: "5s" })
  afterAll(() => redis[Symbol.asyncDispose]())

  /** Creates entries with keys that no other test uses. */
  function createEntries<T extends { key: string }[]>(...entries: T) {
    const id = crypto.randomUUID()
    return entries.map(entry => ({ ...entry, key: `${entry.key}:${id}` })) as T
  }

  async function reserve(...entries: Parameters<typeof store.reserve>[0]) {
    const reservation = await store.reserve(entries)
    if (!reservation.allowed) {
      throw new Error("The reservation is denied")
    }
    return reservation
  }

  test("expire with their windows", async () => {
    const [longer, shorter] = createEntries(failures, attempts)

    await reserve(longer, shorter)

    expect(await redis.client.pttl(longer.key)).toBeWithin(55_000, 60_001)
    expect(await redis.client.pttl(shorter.key)).toBeWithin(25_000, 30_001)
  })

  test("keep their expiration on reservations, denials, and releases", async () => {
    const [entry] = createEntries(failures)
    const { release } = await reserve(entry)
    await redis.client.pexpire(entry.key, 20_000)

    await reserve(entry)
    await reserve(entry)
    await store.reserve([entry])
    await release()

    expect(await redis.client.pttl(entry.key)).toBeWithin(15_000, 20_001)
  })

  test("are not created by a denied reservation", async () => {
    const [exhausted, absent] = createEntries({ ...attempts, capacity: 1 }, failures)
    await reserve(exhausted)

    const reservation = await store.reserve([absent, exhausted])

    expect(reservation.allowed).toBe(false)
    expect(await redis.client.exists(absent.key)).toBe(0)
    expect(await redis.client.hgetall(exhausted.key)).toEqual({ count: "1" })
  })

  describe("without the permission to expire", () => {
    let user: string
    let restrictedStore: Store

    beforeEach(async () => {
      user = `test-${crypto.randomUUID()}`
      const password = crypto.randomUUID()
      const permissions = ["+eval", "+pttl", "+hget", "+hset", "+hincrby"]
      await redis.admin.acl(
        "SETUSER",
        user,
        "on",
        `>${password}`,
        `~${redis.keyPrefix}*`,
        ...permissions,
      )
      const client = redis.connect()
      await client.auth(user, password)
      restrictedStore = createRedisStore({ sendCommand: toSendCommand(client), timeout: "5s" })
    })

    afterEach(() => redis.admin.acl("DELUSER", user))

    test("are not created or changed until it is granted", async () => {
      const [existing, absent] = createEntries(failures, attempts)
      await reserve(existing)

      const error = await catchError(restrictedStore.reserve([existing, absent]))

      expect(error).toMatchObject({ reason: "server" })
      expect(await redis.client.hget(existing.key, "count")).toBe("1")
      expect(await redis.client.exists(absent.key)).toBe(0)

      await redis.admin.acl("SETUSER", user, "+pexpire")

      expect((await restrictedStore.reserve([existing, absent])).allowed).toBe(true)
    })

    test("deny a reservation when one is exhausted", async () => {
      const [exhausted, absent] = createEntries({ ...attempts, capacity: 1 }, failures)
      await reserve(exhausted)

      const reservation = await restrictedStore.reserve([absent, exhausted])

      expect(reservation.allowed).toBe(false)
    })
  })

  test("mark only releasable points that are not released", async () => {
    const [releasable, permanent] = createEntries(failures, attempts)

    const { release } = await reserve(releasable, permanent)

    expect((await redis.client.hkeys(releasable.key)).toSorted()).toEqual([
      "count",
      expect.stringMatching(/^r:/) as string,
    ])
    expect(await redis.client.hgetall(permanent.key)).toEqual({ count: "1" })

    await release()

    expect(await redis.client.hgetall(releasable.key)).toEqual({ count: "0" })
    expect(await redis.client.hgetall(permanent.key)).toEqual({ count: "1" })
  })

  test("return a point once when the release script repeats", async () => {
    const [entry] = createEntries(failures)
    await reserve(entry)
    const marker = (await redis.client.hkeys(entry.key)).find(field => field !== "count")!
    await reserve(entry)

    for (let i = 0; i < 3; i++) {
      await redis.client.eval(releaseScript, 1, entry.key, marker)
    }

    expect(await redis.client.hget(entry.key, "count")).toBe("1")
  })

  test("are not recreated or changed by a release after their window", async () => {
    const [expired, recreated] = createEntries(failures, failures)
    const { release } = await reserve(expired, { ...recreated, key: `${recreated.key}:new` })
    await redis.client.del(expired.key, `${recreated.key}:new`)
    await reserve({ ...recreated, key: `${recreated.key}:new` })

    await release()

    expect(await redis.client.exists(expired.key)).toBe(0)
    expect(await redis.client.hget(`${recreated.key}:new`, "count")).toBe("1")
  })

  test.each([
    ["without expiration", { count: "1" }, undefined],
    ["without a count", { other: "1" }, 60_000],
    ["with a negative count", { count: "-1" }, 60_000],
    ["with a fractional count", { count: "1.5" }, 60_000],
    ["with a leading zero in the count", { count: "01" }, 60_000],
  ])("%s are rejected and not changed", async (_, fields, expiration) => {
    const [malformed, valid] = createEntries(failures, attempts)
    await redis.client.hset(malformed.key, fields)
    if (expiration) {
      await redis.client.pexpire(malformed.key, expiration)
    }

    const error = await catchError(store.reserve([valid, malformed]))

    expect(error).toMatchObject({ reason: "server", code: "INVALIDCOUNTER" })
    expect(await redis.client.hgetall(malformed.key)).toEqual(fields as Record<string, string>)
    expect(await redis.client.exists(valid.key)).toBe(0)
  })

  test("of another type are rejected", async () => {
    const [entry] = createEntries(failures)
    await redis.client.set(entry.key, "value", "EX", 60)

    const error = await catchError(store.reserve([entry]))

    expect(error).toMatchObject({ reason: "server", code: "WRONGTYPE" })
  })

  test("support clients that return numbers as strings", async () => {
    const client = redis.connect({ stringNumbers: true })
    const stringStore = createRedisStore({ sendCommand: toSendCommand(client), timeout: "5s" })
    const [entry] = createEntries({ ...attempts, capacity: 1 })

    expect((await stringStore.reserve([entry])).allowed).toBe(true)
    expect(await stringStore.reserve([entry])).toEqual({
      allowed: false,
      retryAfterMs: expect.any(Number) as number,
    })
  })
})

/** Connections to a Redis URL through every supported client library, with the options that the documentation recommends. */
const clients = {
  async ioredis(url: string) {
    const client = new Redis(url, {
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 1,
    }).on("error", () => {})
    await once(client, "ready")
    return { sendCommand: toSendCommand(client), close: () => client.disconnect() }
  },
  async "node-redis"(url: string) {
    const client = createClient({ url, disableOfflineQueue: true }).on("error", () => {})
    await client.connect()
    return {
      sendCommand: (args: string[]) => client.sendCommand(args),
      close: () => client.destroy(),
    }
  },
  async Bun(url: string) {
    const client = new RedisClient(url, { enableOfflineQueue: false })
    await client.connect()
    return {
      sendCommand: ([command, ...args]: string[]) => client.send(command!, args),
      close: () => client.close(),
    }
  },
}

describe.each(Object.entries(clients))("%s client", (_, connect) => {
  const redis = openRedis()
  const entry = { ...failures, key: `${redis.keyPrefix}failures`, capacity: 1 }
  let client: Awaited<ReturnType<typeof connect>>
  let store: Store

  beforeEach(async () => {
    client = await connect(redisUrl)
    store = createRedisStore({ sendCommand: client.sendCommand, timeout: "5s" })
    await redis.admin.del(entry.key)
  })
  afterEach(() => client.close())
  afterAll(() => redis[Symbol.asyncDispose]())

  test("reserves and releases", async () => {
    const reservation = await store.reserve([entry])
    expect(await store.reserve([entry])).toEqual({
      allowed: false,
      retryAfterMs: expect.any(Number) as number,
    })
    if (!reservation.allowed) {
      throw new Error("The reservation is denied")
    }

    await reservation.release()

    expect((await store.reserve([entry])).allowed).toBe(true)
  })

  test("reports an error that Redis replies with", async () => {
    await redis.admin.set(entry.key, "value", "EX", 60)

    const error = await catchError(store.reserve([entry]))

    expect(error).toBeInstanceOf(StoreUnavailableError)
    expect(error).toMatchObject({ operation: "reserve", reason: "server", code: "WRONGTYPE" })
  })

  test("reports a closed connection", async () => {
    client.close()

    const error = await catchError(store.reserve([entry]))

    expect(error).toBeInstanceOf(StoreUnavailableError)
    expect(error).toMatchObject({ operation: "reserve", reason: "connection" })
  })

  test("reports a connection lost during a command", async () => {
    using proxy = await openProxy()
    await using proxied = {
      ...(await connect(proxy.url)),
      async [Symbol.asyncDispose]() {
        this.close()
      },
    }
    const proxiedStore = createRedisStore({ sendCommand: proxied.sendCommand, timeout: "5s" })
    await proxiedStore.reserve([entry])

    const holding = proxy.hold()
    const reservation = catchError(proxiedStore.reserve([entry]))
    await holding
    proxy.disconnect()

    const error = await reservation
    expect(error).toBeInstanceOf(StoreUnavailableError)
    expect(error).toMatchObject({ operation: "reserve", reason: "connection" })
  })
})

describe("unavailable Redis", () => {
  const clients: Redis[] = []
  const servers: Server[] = []
  const sockets: Socket[] = []
  afterAll(() => {
    clients.forEach(client => client.disconnect())
    sockets.forEach(socket => socket.destroy())
    servers.forEach(server => server.close())
  })

  /** Returns a port that accepts connections but never replies. */
  async function listenSilently() {
    const server = createServer(socket => sockets.push(socket))
    servers.push(server)
    await once(server.listen(0, "127.0.0.1"), "listening")
    return (server.address() as AddressInfo).port
  }

  /** Connects to a port of this host, ignoring connection errors. */
  function connect(port: number, options: RedisOptions) {
    const client = new Redis({ host: "127.0.0.1", port, ...options }).on("error", () => {})
    clients.push(client)
    return client
  }

  test.each([{ enableOfflineQueue: true }, { enableOfflineQueue: false }])(
    "is reported with %p",
    async options => {
      const client = connect(await listenSilently(), options)
      const store = createRedisStore({ sendCommand: toSendCommand(client), timeout: "50ms" })

      const error = await catchError(store.reserve([failures]))

      expect(error).toBeInstanceOf(StoreUnavailableError)
      expect(error).toMatchObject({
        operation: "reserve",
        reason: options.enableOfflineQueue ? "timeout" : "connection",
      })
    },
  )

  test("is reported when the connection is refused", async () => {
    const server = createServer()
    await once(server.listen(0, "127.0.0.1"), "listening")
    const { port } = server.address() as AddressInfo
    await once(server.close(), "close")
    const store = createRedisStore({
      sendCommand: toSendCommand(connect(port, { maxRetriesPerRequest: 0 })),
      timeout: "5s",
    })

    const error = await catchError(store.reserve([failures]))

    expect(error).toMatchObject({ operation: "reserve", reason: "connection" })
  })

  test("is reported when the client is closed", async () => {
    await using redis = openRedis()
    const client = redis.connect()
    const store = createRedisStore({ sendCommand: toSendCommand(client), timeout: "5s" })
    const reservation = await store.reserve([failures])
    client.disconnect()

    expect(await catchError(store.reserve([failures]))).toMatchObject({ operation: "reserve" })
    if (!reservation.allowed) {
      throw new Error("The reservation is denied")
    }
    const error = await catchError(reservation.release())
    expect(error).toBeInstanceOf(StoreUnavailableError)
    expect(error).toMatchObject({ operation: "release", reason: "connection" })
  })
})

describe("errors of the client", () => {
  function createStore(sendCommand: RedisSendCommand) {
    return createRedisStore({ sendCommand, timeout: "20ms" })
  }

  test.each([
    ["a code of a reply", new Error("NOPERM secret"), "server", "NOPERM"],
    [
      "a code of the client",
      Object.assign(new Error("secret"), { code: "ECONNRESET" }),
      "connection",
      "ECONNRESET",
    ],
    [
      "a class of the client",
      new (class ClientOfflineError extends Error {})("secret"),
      "connection",
      "ClientOfflineError",
    ],
    ["both codes", Object.assign(new Error("ERR secret"), { code: "ERR_REDIS" }), "server", "ERR"],
    ["no code", new Error("secret"), "connection", undefined],
    ["a value that is not an error", "secret", "connection", undefined],
  ])("are reported by %s", async (_, cause, reason, code) => {
    const store = createStore(() => Promise.reject(cause))

    const error = await catchError(store.reserve([failures]))

    expect(error).toBeInstanceOf(StoreUnavailableError)
    expect(error).toMatchObject({ operation: "reserve", reason })
    expect((error as StoreUnavailableError).code).toBe(code)
  })

  test.each([
    ["a message", new Error("secret")],
    ["a reply", new Error("ERR secret")],
    ["a command", Object.assign(new Error(), { command: { name: "EVAL", args: ["secret"] } })],
    ["a code", Object.assign(new Error(), { code: "secret" })],
    ["a name", Object.assign(new Error(), { name: "secret" })],
    ["a cause", new Error("Broken", { cause: new Error("secret") })],
    ["a value that is not an error", "secret"],
  ])("do not expose private text from %s", async (_, cause) => {
    const store = createStore(() => Promise.reject(cause))

    const error = await catchError(store.reserve([failures]))

    expect(Bun.inspect(error)).not.toContain("secret")
  })

  test("include one thrown synchronously", async () => {
    const store = createStore(() => {
      throw new TypeError("secret")
    })

    const error = await catchError(store.reserve([failures]))

    expect(error).toMatchObject({ reason: "connection", code: "TypeError" })
  })

  test("after a timeout are ignored", async () => {
    let fail!: (error: Error) => void
    const store = createStore(() => new Promise((_, reject) => (fail = reject)))

    const error = await catchError(store.reserve([failures]))
    fail(new Error("Late"))
    // An unhandled rejection would fail the test.
    await Bun.sleep(0)

    expect(error).toMatchObject({ reason: "timeout" })
  })
})

test.each([undefined, null, false, "OK", [[-1]], Infinity, -2])(
  "rejects an unexpected reply %p",
  async reply => {
    const store = createRedisStore({ sendCommand: async () => reply, timeout: "1s" })

    const error = await catchError(store.reserve([failures]))

    expect(error).not.toBeInstanceOf(StoreUnavailableError)
    expect(error.message).toBe("Redis failed to reserve attempts: unexpected reply")
  },
)

test("does not leave a timer after a reply", async () => {
  jest.useFakeTimers()
  try {
    const store = createRedisStore({ sendCommand: async () => -1, timeout: "1s" })

    await store.reserve([failures])

    expect(jest.getTimerCount()).toBe(0)
  } finally {
    jest.useRealTimers()
  }
})

test("passes a command of strings with one of its keys", async () => {
  const sendCommand = mock<RedisSendCommand>(async () => -1)
  const store = createRedisStore({ sendCommand, timeout: "1s" })

  await store.reserve([failures, attempts])

  const [args, key] = sendCommand.mock.calls[0]!
  expect(args.slice(2)).toEqual([
    "2",
    "failures",
    "attempts",
    expect.stringMatching(/^r:/) as string,
    "3",
    "60000",
    "1",
    "3",
    "30000",
    "0",
  ])
  expect(key).toBe("failures")
})

test.each(["0s", "25d"] as const)("rejects the timeout %s", timeout => {
  expect(() => createRedisStore({ sendCommand: async () => -1, timeout })).toThrow(TypeError)
})
