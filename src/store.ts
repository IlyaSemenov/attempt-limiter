/** Storage of attempt counters. */
export interface Store {
  /**
   * Atomically reserves one point in every counter, or none when any of them is exhausted; the list is not empty.
   *
   * Rejects with {@link StoreUnavailableError} when the storage cannot be reached.
   */
  reserve(entries: readonly StoreEntry[]): Promise<StoreReservation>
}

/** One counter to reserve a point in; the keys of one reservation are unique. */
export interface StoreEntry {
  readonly key: string
  /** Maximum number of points per window. */
  readonly capacity: number
  /** Duration of a window that this reservation starts. */
  readonly windowMs: number
  /** Whether the release of the reservation returns the point. */
  readonly releaseOnSuccess: boolean
}

/** Result of {@link Store.reserve}. */
export type StoreReservation =
  | {
      readonly allowed: true
      /** Returns the releasable points to their original windows; the limiter calls it at most once, and only if there are such points. */
      readonly release: () => Promise<void>
    }
  | {
      readonly allowed: false
      /** Longest remaining time of the exhausted counters. */
      readonly retryAfterMs: number
    }

/** An operation of a store. */
export type StoreOperation = "reserve" | "release"

/** Why a store is unavailable: it timed out, could not be reached, or its server refuses to work. */
export type StoreUnavailableReason = "timeout" | "connection" | "server"

/**
 * A failure to perform an operation because the storage is unavailable.
 *
 * The operation may still have been performed, or may be performed later.
 */
export class StoreUnavailableError extends Error {
  override readonly name = "StoreUnavailableError"

  constructor(
    readonly operation: StoreOperation,
    readonly reason: StoreUnavailableReason,
  ) {
    super(`Attempt limiter store is unavailable: ${operation} failed (${reason})`)
  }
}
