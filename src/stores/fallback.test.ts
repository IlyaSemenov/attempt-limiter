import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"

import { controlClock } from "../../tests/clock"
import type { Store, StoreReservation } from "../store"
import { StoreUnavailableError } from "../store"

import { withFallback } from "./fallback"

const entries = [
  { key: "failures", capacity: 1, windowMs: 60_000, releaseOnSuccess: true },
  { key: "attempts", capacity: 2, windowMs: 30_000, releaseOnSuccess: false },
]
const unavailable = new StoreUnavailableError("reserve", "timeout")
const releaseUnavailable = new StoreUnavailableError("release", "timeout")
const pauseMs = 30_000

/** Creates a store that allows reservations until `reserve` or `release` is replaced. */
function createFakeStore() {
  const release = mock(async () => {})
  const reserve = mock(async (): Promise<StoreReservation> => ({ allowed: true, release }))
  return { reserve, release }
}

let clock: ReturnType<typeof controlClock>
let primary: ReturnType<typeof createFakeStore>
let fallback: ReturnType<typeof createFakeStore>
let onError: ReturnType<typeof mock<(error: StoreUnavailableError) => void>>
let store: Store

beforeEach(() => {
  clock = controlClock()
  primary = createFakeStore()
  fallback = createFakeStore()
  onError = mock()
  store = withFallback(primary, fallback, { pause: "30s", onError })
})

afterEach(() => clock[Symbol.dispose]())

/** Makes the next reservation in the primary store wait until it is settled. */
function holdPrimary() {
  const { promise, resolve, reject } = Promise.withResolvers<StoreReservation>()
  primary.reserve.mockImplementationOnce(() => promise)
  return { allow: () => resolve({ allowed: true, release: primary.release }), reject }
}

/** Reserves in the store while the primary one fails. */
function failPrimary() {
  primary.reserve.mockRejectedValueOnce(unavailable)
  return store.reserve(entries)
}

/** Returns the store that performs the next reservation. */
async function findActiveStore() {
  const primaryCalls = primary.reserve.mock.calls.length
  await store.reserve(entries)
  return primary.reserve.mock.calls.length > primaryCalls ? "primary" : "fallback"
}

async function reserveAllowed() {
  const reservation = await store.reserve(entries)
  if (!reservation.allowed) {
    throw new Error("The reservation is denied")
  }
  return reservation
}

describe("closed circuit", () => {
  test("uses the primary store", async () => {
    await store.reserve(entries)

    expect(primary.reserve.mock.calls).toEqual([[entries]] as unknown as [])
    expect(fallback.reserve).not.toHaveBeenCalled()
  })

  test("returns a denial of the primary store", async () => {
    primary.reserve.mockResolvedValueOnce({ allowed: false, retryAfterMs: 5 })

    expect(await store.reserve(entries)).toEqual({ allowed: false, retryAfterMs: 5 })
    expect(fallback.reserve).not.toHaveBeenCalled()
  })

  test("passes the whole reservation to the fallback store after a failure", async () => {
    await failPrimary()

    expect(fallback.reserve.mock.calls).toEqual([[entries]] as unknown as [])
    expect(onError.mock.calls).toEqual([[unavailable]])
  })

  test("propagates unexpected errors", async () => {
    const error = new Error("Broken")
    primary.reserve.mockRejectedValueOnce(error)

    await expect(store.reserve(entries)).rejects.toBe(error)
    expect(fallback.reserve).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(await findActiveStore()).toBe("primary")
  })

  test("propagates errors of the fallback store", async () => {
    const error = new Error("Broken")
    fallback.reserve.mockRejectedValueOnce(error)

    await expect(failPrimary()).rejects.toBe(error)
  })

  test("opens once for concurrent failures without extending the pause", async () => {
    const [operation1, operation2, operation3] = [holdPrimary(), holdPrimary(), holdPrimary()]
    const reservations = [1, 2, 3].map(() => store.reserve(entries))

    operation1.allow()
    await reservations[0]
    operation2.reject(unavailable)
    await reservations[1]
    clock.advance(pauseMs / 2)
    operation3.reject(unavailable)
    await reservations[2]

    expect(onError).toHaveBeenCalledTimes(1)
    expect(fallback.reserve).toHaveBeenCalledTimes(2)
    // The second failure must not extend the pause.
    clock.advance(pauseMs / 2)
    expect(await findActiveStore()).toBe("primary")
  })
})

describe("open circuit", () => {
  test("uses the fallback store during the pause", async () => {
    await failPrimary()

    clock.advance(pauseMs - 1000)

    expect(await findActiveStore()).toBe("fallback")
  })

  test("stays open after a success that started before it", async () => {
    const operation = holdPrimary()
    const reservation = store.reserve(entries)
    await failPrimary()

    operation.allow()
    await reservation

    expect(await findActiveStore()).toBe("fallback")
  })
})

describe("probe", () => {
  beforeEach(async () => {
    await failPrimary()
    clock.advance(pauseMs)
  })

  test("is the only reservation in the primary store", async () => {
    const operation = holdPrimary()
    const probe = store.reserve(entries)

    expect(await findActiveStore()).toBe("fallback")
    expect(await findActiveStore()).toBe("fallback")

    operation.allow()
    await probe
    expect(await findActiveStore()).toBe("primary")
  })

  test("closes the circuit by a denial", async () => {
    primary.reserve.mockResolvedValueOnce({ allowed: false, retryAfterMs: 5 })

    expect(await store.reserve(entries)).toEqual({ allowed: false, retryAfterMs: 5 })
    expect(await findActiveStore()).toBe("primary")
  })

  test("opens the circuit for another pause when it fails", async () => {
    await failPrimary()

    clock.advance(pauseMs - 1000)
    expect(await findActiveStore()).toBe("fallback")
    clock.advance(1000)
    expect(await findActiveStore()).toBe("primary")
    expect(onError).toHaveBeenCalledTimes(2)
  })

  test("repeats after an unexpected error", async () => {
    const error = new Error("Broken")
    primary.reserve.mockRejectedValueOnce(error)

    await expect(store.reserve(entries)).rejects.toBe(error)

    const operation = holdPrimary()
    const probe = store.reserve(entries)
    expect(await findActiveStore()).toBe("fallback")
    operation.allow()
    await probe
    expect(await findActiveStore()).toBe("primary")
  })
})

test.each(["success", "failure"])(
  "ignores a %s of a reservation that started before the circuit opened while probing",
  async outcome => {
    const stale = holdPrimary()
    const staleReservation = store.reserve(entries)
    await failPrimary()
    clock.advance(pauseMs)
    const operation = holdPrimary()
    const probe = store.reserve(entries)

    if (outcome === "success") {
      stale.allow()
    } else {
      stale.reject(unavailable)
    }
    await staleReservation

    expect(await findActiveStore()).toBe("fallback")
    operation.allow()
    await probe
    expect(await findActiveStore()).toBe("primary")
    expect(onError).toHaveBeenCalledTimes(1)
  },
)

describe("release", () => {
  test("uses the primary store for its reservation", async () => {
    const reservation = await reserveAllowed()

    await reservation.release()

    expect(primary.release).toHaveBeenCalledTimes(1)
    expect(fallback.release).not.toHaveBeenCalled()
  })

  test("uses the fallback store for its reservation after the primary one recovers", async () => {
    await failPrimary()
    const reservation = await reserveAllowed()
    clock.advance(pauseMs)
    expect(await findActiveStore()).toBe("primary")

    await reservation.release()

    expect(fallback.release).toHaveBeenCalledTimes(1)
    expect(primary.release).not.toHaveBeenCalled()
  })

  test("uses the fallback store while the circuit is open", async () => {
    await failPrimary()
    const reservation = await reserveAllowed()

    await reservation.release()

    expect(fallback.release).toHaveBeenCalledTimes(1)
  })

  test("skips the primary store while the circuit is open", async () => {
    const reservation = await reserveAllowed()
    await failPrimary()

    await reservation.release()

    expect(primary.release).not.toHaveBeenCalled()
    expect(fallback.release).not.toHaveBeenCalled()
  })

  test("reports a failure of the primary store and opens the circuit", async () => {
    const reservation = await reserveAllowed()
    primary.release.mockRejectedValueOnce(releaseUnavailable)

    await reservation.release()

    expect(onError.mock.calls).toEqual([[releaseUnavailable]])
    expect(fallback.release).not.toHaveBeenCalled()
    expect(await findActiveStore()).toBe("fallback")
  })

  test("ignores a failure that started before the circuit opened and closed", async () => {
    const reservation = await reserveAllowed()
    const { promise, reject } = Promise.withResolvers<void>()
    primary.release.mockImplementationOnce(() => promise)
    const release = reservation.release()
    await failPrimary()
    clock.advance(pauseMs)
    await store.reserve(entries)

    reject(releaseUnavailable)
    await release

    expect(await findActiveStore()).toBe("primary")
    expect(onError.mock.calls).toEqual([[unavailable]])
  })

  test("propagates unexpected errors", async () => {
    const error = new Error("Broken")
    const reservation = await reserveAllowed()
    primary.release.mockRejectedValueOnce(error)

    await expect(reservation.release()).rejects.toBe(error)
    expect(onError).not.toHaveBeenCalled()
  })
})

test.each([
  [
    "throws",
    () => {
      throw new Error("Broken")
    },
  ],
  ["rejects", () => Promise.reject(new Error("Broken"))],
])("ignores onError that %s", async (_, implementation) => {
  onError.mockImplementationOnce(implementation as () => void)

  const reservation = await failPrimary()
  // An unhandled rejection would fail the test.
  await Bun.sleep(0)

  expect(reservation.allowed).toBe(true)
})
