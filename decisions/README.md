# Decisions

## Accounting

- [Own accounting](accounting/own-accounting.md): the stores reserve and release points themselves rather than wrap a general-purpose rate limiter.
- [Reservation markers in Redis](accounting/reservation-markers.md): a releasable point has a hash field of its own, which makes its release idempotent.

## API

- [Redis client as a function](api/redis-client-as-function.md): the Redis store gets a function that sends a command rather than a client, and recognizes a reply of Redis by the message of the error.
- [Any failure of Redis is unavailability](api/any-failure-is-unavailability.md): the Redis store reports any error of Redis or its client as `StoreUnavailableError`, on which `withFallback` switches the store, rather than only temporary ones.
- [Test limiter without capacities](api/test-limiter-without-capacities.md): the test limiter allows any number of attempts until a test exhausts a limit, rather than counts them.
- [IP key as a separate function](api/ip-key.md): the application normalizes an IP address by calling `getIpKey` from `attempt-limiter/ip` rather than leaving it to the limiter.

## Testing

- [Package tests on the sources](testing/package-tests-on-sources.md): the tests resolve the package name to `src/`, and a package test of its own checks the packed package as a consumer installs it, rather than every test on the built package.

## Writing a decision

- Write each decision in a file of its own under its topic directory, such as `decisions/api/`, and list it in that topic's section of this index, above this one; add a topic only when none fits.
- Write in it the chosen design, the alternatives it weighs, and their costs.
- Mention another project only when its design is an alternative that the decision weighs.
- Add readable code examples where they make the designs easier to compare, such as the calls that users write.
- In a comment beside the code of a decision, state its reason in one clause; do not link the decision from the code.
