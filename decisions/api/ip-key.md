# IP key as a separate function

The `attempt-limiter/ip` entry point exports `getIpKey`.
It converts IPv4-mapped addresses to IPv4, groups other IPv6 addresses by a fixed `/64` prefix, and preserves strings that are not IP addresses:

```ts
import { getIpKey } from "attempt-limiter/ip"

await limiter.start([ipLimit], { ip: getIpKey(ip) })

getIpKey("2001:db8::1") // 2001:db8::/64
getIpKey("unknown") // unknown
```

The limiter uses attribute values as they are, and an application without a known address passes a constant.

The package has a helper only for a kind of attribute where a mistake silently defeats the limit and the right normalization does not depend on the application.
An email is not one: applications differ in whether they ignore dots and tags in it.

The alternatives:

- Exporting the function from `attempt-limiter` saves an import and an entry point.
  But it would present a helper for one kind of attribute as a part of the limiter, which does not depend on what the attributes mean, and removing it from there would be a breaking change, unlike adding it later.
- A recipe in the user documentation keeps the API smaller.
  But applications would copy code that is easy to get wrong, such as by missing the hexadecimal form of an IPv4-mapped address.
- Grouping in the limiter, such as by a type of the attribute in `defineLimit`, makes the step impossible to forget once the limit declares it.
  But the limiter would need to interpret attribute values, for the sake of one kind of them.
- An option for the prefix length suits clients that have a `/56` or a `/48`, which can still use many `/64` networks.
  But it has no known use, and a longer prefix than `/64` would let a client bypass the limit; the option can be added without breaking the API.
- Throwing on a string that is not an address reveals a mistake, such as an address with a port, which otherwise gets a counter for every port.
  But every application without a known address would need a branch around the call, and a malformed header would fail the request.
- Using `URL` to normalize IPv6 addresses requires less parsing code.
  But `URL` in Bun 1.4.5 throws on some valid addresses, such as `1:2:3:4::192.0.2.1`, which a client can send in a header.
