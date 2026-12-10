# Reservation markers in Redis

A releasable point of a Redis counter has a hash field named after the unique marker of its reservation:

```text
count    = 2
r:<uuid> = ""
r:<uuid> = ""
```

The release script decrements `count` only if it has deleted the marker, so a repeated release or a release after the window does nothing.

The alternatives:

- A counter with only the count takes less memory, because a failed attempt leaves nothing but a number.
  But a command that the client sends again after a reconnection would release the point of another attempt.
- A generation identifier of the window, stored in the counter and captured by the reservation, states explicitly which window a release belongs to.
  But a marker is unique and expires with its window, so it already identifies the window, and the identifier would only add state to validate.
