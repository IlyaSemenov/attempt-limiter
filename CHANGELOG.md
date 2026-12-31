# attempt-limiter

## 2.1.0

### Minor Changes

- b2308a6: Add `getIpKey` in `attempt-limiter/ip` to count attempts by an IP address, grouping IPv6 addresses by their `/64` network.

## 2.0.0

### Major Changes

- 3f1b0c6: Rename `memoryStore` to `createMemoryStore` and `redisStore` to `createRedisStore`.

## 1.1.0

### Minor Changes

- 00cb9e5: Add a `clear()` method that removes all counters of a memory store.
- d00c4c9: Make `withFallback` use the fallback store on any Redis error, including a permanent one, such as `NOPERM`.
- d00c4c9: Add the `code` of the failure, such as `NOPERM`, to `StoreUnavailableError`.

### Patch Changes

- d00c4c9: Fix Redis counters never expiring when attempts start without the permission to run `PEXPIRE`.

## 1.0.0

### Major Changes

- 173bdb4: Initial release.
