import type { Duration } from "./duration"
import { parseDuration } from "./duration"

/** Options of {@link defineLimit}. */
export type LimitOptions<By extends readonly string[] = readonly string[]> = {
  /** Context attributes whose values select a counter; an empty list makes one counter for the whole scope. */
  readonly by: By
  /** Duration of the window, which starts with the first admitted attempt. */
  readonly per: Duration
} & (
  | {
      /** Number of attempts allowed per window, regardless of their outcome. */
      readonly attempts: number
      readonly failures?: never
    }
  | {
      /** Number of attempts allowed per window that failed or are still in progress. */
      readonly failures: number
      readonly attempts?: never
    }
)

/**
 * A limit created by {@link defineLimit}, requiring the context attributes `Attribute`.
 *
 * Do not copy it with other properties: the limiter does not validate them.
 */
export interface Limit<out Attribute extends string = string> {
  readonly name: string
  readonly by: readonly Attribute[]
  /** Which attempts consume the capacity. */
  readonly counts: "attempts" | "failures"
  readonly capacity: number
  readonly windowMs: number
}

/**
 * Defines a limit of total or failed attempts.
 *
 * The name identifies the counters of the limit, so definitions with the same name must be identical.
 */
export function defineLimit<const By extends readonly string[]>(
  name: string,
  options: LimitOptions<By>,
): Limit<By[number]> {
  if (typeof name !== "string" || name === "") {
    throw new TypeError("Limit name must be a non-empty string")
  }

  const { by, attempts, failures, per } = options

  if (!Array.isArray(by) || by.some(attribute => typeof attribute !== "string" || !attribute)) {
    throw new TypeError(`Limit "${name}": "by" must be a list of attribute names`)
  }
  if (by.includes("scope")) {
    throw new TypeError(`Limit "${name}": "scope" is a part of every counter, so omit it from "by"`)
  }
  if (new Set(by).size !== by.length) {
    throw new TypeError(`Limit "${name}": "by" has duplicate attributes`)
  }

  if ((attempts === undefined) === (failures === undefined)) {
    throw new TypeError(`Limit "${name}" must have either "attempts" or "failures"`)
  }
  const capacity = attempts ?? failures
  if (!Number.isSafeInteger(capacity) || capacity! <= 0) {
    throw new TypeError(`Limit "${name}": the number of attempts must be a positive integer`)
  }

  return Object.freeze({
    name,
    by: Object.freeze([...by]),
    counts: attempts === undefined ? "failures" : "attempts",
    capacity: capacity!,
    windowMs: parseDuration(per),
  })
}

/** Returns whether two definitions of a limit are interchangeable. */
export function isSameLimit(a: Limit, b: Limit): boolean {
  return (
    a === b ||
    (a.name === b.name &&
      a.counts === b.counts &&
      a.capacity === b.capacity &&
      a.windowMs === b.windowMs &&
      a.by.length === b.by.length &&
      a.by.every((attribute, i) => attribute === b.by[i]))
  )
}
