# Test limiter without capacities

`createTestAttemptLimiter()` allows any number of attempts, and a test exhausts a limit explicitly:

```ts
limiter.exhaust(loginLimit)
await expect(logIn(limiter, credentials)).rejects.toThrow(TooManyAttemptsError)
```

The alternative is a limiter that counts attempts in memory and additionally records them:

```ts
for (let i = 0; i < 10; i++) {
  await logIn(limiter, wrongCredentials)
}
await expect(logIn(limiter, credentials)).rejects.toThrow(TooManyAttemptsError)
```

It would check the capacities of the limits too.
But tests that share a limiter would exhaust the limits of one another, and a test of a denial would depend on a capacity; `createMemoryStore()` already serves tests of the limits themselves.
