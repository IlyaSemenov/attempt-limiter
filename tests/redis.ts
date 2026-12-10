import { once } from "node:events"
import { type AddressInfo, connect as connectSocket, createServer, type Socket } from "node:net"

import { Redis, type RedisOptions } from "ioredis"

export const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379"

/** Opens an isolated part of the test Redis database, which is removed when disposed. */
export function openRedis() {
  const keyPrefix = `test:${crypto.randomUUID()}:`
  // Unlike the clients of `connect`, it addresses keys by their full names.
  const admin = new Redis(redisUrl)
  const clients = [admin]

  function connect(options: RedisOptions = {}) {
    const client = new Redis(redisUrl, { keyPrefix, ...options })
    clients.push(client)
    return client
  }

  return {
    keyPrefix,
    client: connect(),
    /** Opens one more connection. */
    connect,
    admin,
    /** Returns the full names of all keys. */
    findKeys: () => admin.keys(`${keyPrefix}*`),
    /** Moves the expiration of all keys closer, as if time passed. */
    async advance(ms: number) {
      for (const key of await this.findKeys()) {
        const ttl = await admin.pttl(key)
        // A non-positive expiration deletes the key.
        await admin.pexpire(key, ttl - ms)
      }
    },
    async [Symbol.asyncDispose]() {
      const keys = await this.findKeys()
      if (keys.length > 0) {
        await admin.del(...keys)
      }
      for (const client of clients) {
        client.disconnect()
      }
    },
  }
}

/** Adapts an ioredis client to the Redis store. */
export function toSendCommand(client: Redis) {
  return ([command, ...args]: string[]) => client.call(command!, args)
}

/** Opens a proxy to the test Redis that controls the traffic of its last client. */
export async function openProxy() {
  const url = new URL(redisUrl)
  const { hostname, port } = url
  const sockets: Socket[] = []
  let client: Socket
  let upstream: Socket

  const server = createServer(socket => {
    client = socket
    upstream = connectSocket(Number(port || 6379), hostname)
    client.pipe(upstream).pipe(client)
    for (const socket of [client, upstream]) {
      socket.on("error", () => {})
      sockets.push(socket)
    }
  })
  await once(server.listen(0, "127.0.0.1"), "listening")
  url.hostname = "127.0.0.1"
  url.port = String((server.address() as AddressInfo).port)

  return {
    url: url.href,
    /** Stops delivering commands to Redis, resolving when the first one arrives. */
    async hold() {
      client.unpipe(upstream)
      const arrival = once(client, "data")
      client.resume()
      const [data] = (await arrival) as [Buffer]
      client.pause()
      client.unshift(data)
    },
    /** Delivers the delayed and the following commands. */
    resume: () => client.pipe(upstream),
    /** Breaks the connection of the client. */
    disconnect: () => client.destroy(),
    [Symbol.dispose]() {
      sockets.forEach(socket => socket.destroy())
      server.close()
    },
  }
}
