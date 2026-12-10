# Any failure of Redis is unavailability

The Redis store reports any error of Redis or its client as `StoreUnavailableError`, and `withFallback` switches to the fallback store:

```ts
withFallback(createRedisStore({ sendCommand, timeout: "1s" }), createMemoryStore(), {
  pause: "30s",
  onError: error => reportError(error), // reserve failed (server, NOPERM)
})
```

Applications that use `withFallback` prioritize availability over exact limits, regardless of why Redis fails.

The alternatives:

- Switching only on temporary failures, such as a lost connection, makes a permanent one, such as a missing ACL permission or a bug in `sendCommand`, impossible to overlook.
  But it makes every login fail because of the limiter, while `onError` already reports the failure.
- Letting the application choose, such as by `fallbackOn: "any-error"`, lets each one choose which failures switch the store.
  But the default would surprise the application in production, and the choice has no known use.
