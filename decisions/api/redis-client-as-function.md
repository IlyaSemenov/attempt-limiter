# Redis client as a function

The Redis store gets a function that sends one command:

```ts
createRedisStore({ sendCommand: args => redis.sendCommand(args), timeout: "1s" })
```

It works with any client library, and the package depends on none of them.

The store reports whether a failure is an error that Redis replied with, such as `NOPERM`, or a failure of the client, such as a lost connection.
ioredis, node-redis, and Bun keep the text of the reply, which starts with an uppercase code, as the message of the error, so the store recognizes the reply by it.

The alternatives:

- Passing the client is shorter and lets the store check whether it is connected before sending a command:

  ```ts
  createRedisStore(redis, { timeout: "1s" })
  ```

  But the clients have different methods, so the store would need to support each of them.

- Recognizing a reply by the class or the name of the error would not depend on its text.
  But these differ between clients: the name is `ReplyError` in ioredis, `Error` in node-redis, and `RedisError` in Bun, where a lost connection has it too.
