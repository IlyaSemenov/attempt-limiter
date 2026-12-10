import type { Duration } from "../duration"
import { parseDuration } from "../duration"
import type { Store, StoreReservation } from "../store"
import { StoreUnavailableError } from "../store"

/** Options of {@link withFallback}. */
export interface FallbackOptions {
  /** How long new attempts use only the fallback store after the primary one fails. */
  readonly pause: Duration
  /** Receives each failure that switches to the fallback store; its own errors are ignored. */
  readonly onError: (error: StoreUnavailableError) => void
}

/**
 * State of the circuit breaker.
 *
 * Every transition creates a new object, so that an operation can tell whether the state in which it started is still current.
 */
type Circuit =
  | { readonly state: "closed" }
  /** Reservations use the fallback store; the first one after `until` probes the primary store. */
  | { readonly state: "open"; readonly until: number }
  /** A reservation is probing the primary store. */
  | { readonly state: "half-open" }

/**
 * Creates a store that uses `fallback` while `primary` is unavailable.
 *
 * The stores do not share counters, so limits are not enforced globally during an outage.
 */
export function withFallback(primary: Store, fallback: Store, options: FallbackOptions): Store {
  const pauseMs = parseDuration(options.pause)
  let circuit: Circuit = { state: "closed" }

  /** Opens the circuit after a failure of an operation that started in the `started` state, unless another one has already changed it. */
  function open(started: Circuit, error: StoreUnavailableError) {
    if (circuit === started) {
      circuit = { state: "open", until: performance.now() + pauseMs }
      void report(error)
    }
  }

  async function report(error: StoreUnavailableError) {
    try {
      // A callback declared as returning nothing can still return a promise.
      await options.onError(error)
    } catch {}
  }

  /** Releases a reservation of the primary store if possible; otherwise its points can stay consumed until their windows expire. */
  async function releasePrimary(release: () => Promise<void>) {
    if (circuit.state !== "closed") {
      return
    }
    const started = circuit
    try {
      await release()
    } catch (error) {
      if (!(error instanceof StoreUnavailableError)) {
        throw error
      }
      open(started, error)
    }
  }

  return {
    async reserve(entries) {
      if (circuit.state === "open" && circuit.until <= performance.now()) {
        circuit = { state: "half-open" }
      } else if (circuit.state !== "closed") {
        return fallback.reserve(entries)
      }

      const started = circuit
      // Nothing else changes the circuit during a probe, so it is still current when it ends.
      const isProbe = started.state === "half-open"

      let reservation: StoreReservation
      try {
        reservation = await primary.reserve(entries)
      } catch (error) {
        if (error instanceof StoreUnavailableError) {
          open(started, error)
          return fallback.reserve(entries)
        }
        if (isProbe) {
          // The error does not tell whether the primary store is available, so the next reservation probes it again.
          circuit = { state: "open", until: performance.now() }
        }
        throw error
      }

      if (isProbe) {
        circuit = { state: "closed" }
      }
      if (!reservation.allowed) {
        return reservation
      }
      const { release } = reservation
      return { allowed: true, release: () => releasePrimary(release) }
    },
  }
}
