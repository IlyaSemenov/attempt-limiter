# Own accounting

The stores reserve one point in every counter of an attempt in one step, or none, and a release returns the points to the windows in which they were reserved.

The alternatives:

- Wrapping [rate-limiter-flexible](https://github.com/animir/node-rate-limiter-flexible) would leave the storages and their maintenance to a mature library.
  But its `consume()` counts rejected attempts too and takes one counter, so several limits would need compensating `reward()` calls, between which parallel attempts are falsely denied.
  `reward()` does not know the window of the attempt, so it can decrement a later one.
- Checking the limits before the operation and counting a failure after it, as [`penalize()` of @adonisjs/limiter](https://github.com/adonisjs/limiter/blob/v3.0.1/src/limiter.ts) does, needs no release.
  But parallel attempts pass the check together and exceed the limit.
- Resetting a counter on success needs no reservation identity.
  But a success of one user erases the failures of others who share the counter, such as by an IP address.
