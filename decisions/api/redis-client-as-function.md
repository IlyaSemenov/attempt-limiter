# Redis client as a function

The Redis store gets a function that sends one command:

```ts
redisStore({ sendCommand: args => redis.sendCommand(args), timeout: "1s" })
```

It works with any client library whose error messages start with the code of the error reply, and the package depends on none of them.

The store must distinguish an error that Redis replied with, such as `WRONGTYPE`, from a lost connection, which `withFallback` hides.
ioredis, node-redis, and Bun keep the text of the reply, which starts with an uppercase code, as the message of the error, so the store recognizes the reply by it.

The alternatives:

- Passing the client is shorter and lets the store check whether it is connected before sending a command:

  ```ts
  redisStore(redis, { timeout: "1s" })
  ```

  But the clients have different methods, so the store would need to support each of them.

- Recognizing a reply by the class or the name of the error would not depend on its text.
  But these differ between clients: the name is `ReplyError` in ioredis, `Error` in node-redis, and `RedisError` in Bun, where a lost connection has it too.
